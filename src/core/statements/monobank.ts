// Разбор XLSX monobank («Рух коштів по картці»). Подробно: docs/STATEMENT-XLSX.md, раздел 29.
// Одна карта, новые операции сверху. В шапке (до таблицы): карта, период, баланс начала и конца. Полный IBAN и личные данные не читаются.
// Кешбек в остаток не входит (информационная колонка). Комиссия: если остаток сходится без неё, она уже в сумме.
import { fail } from '../errors'
import { parseMinor } from '../money'
import { parseOwnStatement } from './ownXlsx'
import { parsePrivatStatement } from './privat'
import type { ParsedStatement, StatementRow } from './types'

const HEAD = ['Дата', 'Деталі операції', 'MCC', 'Сума в валюті картки', 'Сума в валюті операції', 'Валюта', 'Курс', 'Сума комісій', 'Сума кешбеку', 'Залишок після операції'] as const
type Col = (typeof HEAD)[number]
const TRANSFER_MCC = new Set(['4829', '6012'])

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loadExcel = async (): Promise<any> => {
  try { const m: any = await import('exceljs'); return m.default ?? m } catch {
    throw new Error('Не удалось загрузить модуль Excel. Закройте приложение полностью и откройте снова (возможно, вышла новая версия)')
  }
}
const txt = (v: unknown): string => (v == null ? '' : typeof v === 'object' && 'text' in (v as object) ? String((v as { text: unknown }).text) : String(v)).normalize('NFC').replace(/[\s\u00a0\u202f]+/g, ' ').trim()
/** для сравнения названий: регистр, неразрывные пробелы и латинская «i» вместо «і» (в файлах monobank встречаются обе; «ї» бывает разложена на «і» и диерезис) */
const nm = (v: string) => v.normalize('NFC').toLowerCase().replace(/[\s\u00a0\u202f]+/g, ' ').replace(/i/g, 'і').trim()
const isDash = (v: unknown) => ['', '—', '–', '-'].includes(txt(v))

function minor(v: unknown, what: string): number {
  if (typeof v === 'number') return parseMinor(v.toFixed(2), 2)
  const t = txt(v).replace(/ /g, '').replace(',', '.').replace(/[−–]/g, '-')
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) return fail('STATEMENT_PARSE', `${what}: не сумма «${txt(v)}»`)
  return parseMinor(t, 2)
}
function dateTime(v: unknown, rowNo: number): { date: string; time: string } {
  if (v instanceof Date) { const s = v.toISOString(); return { date: s.slice(0, 10), time: s.slice(11, 19) } }
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(txt(v))
  if (!m) return fail('STATEMENT_PARSE', `строка ${rowNo}: не дата «${txt(v)}»`)
  return { date: `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`, time: `${(m[4] ?? '0').padStart(2, '0')}:${m[5] ?? '00'}:${m[6] ?? '00'}` }
}

/** Порядок строк одной секунды, при котором каждый остаток = предыдущий + сумма (± комиссия). Не нашли: порядок как есть. */
function chainOrder<T extends { amount: number; fee: number; balance: number }>(group: T[], start: number): T[] {
  const left = [...group], out: T[] = []
  let prev = start
  while (left.length) {
    const k = left.findIndex((x) => prev + x.amount === x.balance || prev + x.amount - x.fee === x.balance)
    if (k < 0) return group
    const [x] = left.splice(k, 1); out.push(x!); prev = x!.balance
  }
  return out
}

export async function parseMonobankStatement(bytes: Uint8Array): Promise<ParsedStatement> {
  const ExcelJS = await loadExcel()
  const wb = new ExcelJS.Workbook()
  try { await wb.xlsx.load(bytes) } catch { fail('STATEMENT_UNRECOGNIZED', 'не удалось открыть файл как XLSX') }
  const ws = wb.worksheets[0]
  if (!ws) return fail('STATEMENT_UNRECOGNIZED', 'в файле нет листов')

  // шапка таблицы и строки метаданных над ней
  let headRow = 0
  const idx = {} as Record<Col, number>
  const meta: string[] = []
  for (let r = 1; r <= Math.min(60, ws.rowCount) && !headRow; r++) {
    const cells: string[] = []
    const byName = new Map<string, number>()
    ws.getRow(r).eachCell({ includeEmpty: false }, (c: { value: unknown }, n: number) => { const t = txt(c.value); cells.push(t); byName.set(t, n) })
    const find = (h: Col) => [...byName].find(([k]) => nm(k).startsWith(nm(h)) && (h !== 'Дата' || /операці/.test(nm(k))))?.[1]
    if (HEAD.every((h) => find(h) !== undefined)) { headRow = r; for (const h of HEAD) idx[h] = find(h)! } else meta.push(cells[0] ?? '')
  }
  if (!headRow) return fail('STATEMENT_UNRECOGNIZED', 'не выписка monobank (нет колонок «Дата і час операції», «Залишок після операції»…)')

  const mask = /(\d{4})\s*\*{2,4}\s*\*{0,4}\s*\*{0,4}\s*(\d{4})\b/.exec(meta.find((l) => /карт/.test(nm(l))) ?? '')?.[0]?.replace(/\s+/g, ' ')
  const key = /(\d{4})$/.exec(mask ?? '')?.[1] ?? fail('STATEMENT_PARSE', 'в шапке не найдена карта («Інформація по картці: 4441 **** **** 1234»)')
  const per = /(\d{2})\.(\d{2})\.(\d{4})\s*[–—-]\s*(\d{2})\.(\d{2})\.(\d{4})/.exec(meta.find((l) => /^період/.test(nm(l))) ?? '')
  const bal = (re: RegExp) => { const m = /(-?[\d\s.,]+)\s*([A-Z]{3})/.exec(meta.find((l) => re.test(nm(l))) ?? ''); return m ? { v: minor(m[1], 'шапка'), cur: m[2]! } : null }
  const opening = bal(/^баланс на початок/), closing = bal(/^баланс на кінець/)
  const curHead = /\(([A-Z]{3})\)/.exec(txt(ws.getRow(headRow).getCell(idx['Сума в валюті картки']).value))?.[1]
  const cur = (curHead ?? opening?.cur ?? closing?.cur ?? fail('STATEMENT_PARSE', 'не найдена валюта карты')).toUpperCase()

  type Raw = { rowNo: number; date: string; time: string; desc: string; mcc: string; amount: number; txAmount: number; txCur: string; fee: number; balance: number }
  const raws: Raw[] = []
  for (let r = headRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const cell = (h: Col) => row.getCell(idx[h]).value
    if (isDash(cell('Дата')) || isDash(cell('Залишок після операції'))) continue
    const { date, time } = dateTime(cell('Дата'), r)
    raws.push({
      rowNo: r, date, time, desc: txt(cell('Деталі операції')), mcc: txt(cell('MCC')),
      amount: minor(cell('Сума в валюті картки'), `строка ${r}`), txAmount: minor(cell('Сума в валюті операції'), `строка ${r}`),
      txCur: txt(cell('Валюта')).toUpperCase(), fee: isDash(cell('Сума комісій')) ? 0 : Math.abs(minor(cell('Сума комісій'), `строка ${r}`)),
      balance: minor(cell('Залишок після операції'), `строка ${r}`),
    })
  }
  if (!raws.length) return fail('STATEMENT_PARSE', 'в выписке нет операций')

  // новые сверху: хронология; порядок внутри секунды обратный файловому
  const sorted = [...raws].reverse().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
  // Строки одной секунды банк иногда отдаёт не в порядке цепочки остатков: внутри секунды порядок берём по остаткам
  const chrono: Raw[] = []
  for (let i = 0; i < sorted.length;) {
    let j = i + 1
    while (j < sorted.length && sorted[j]!.date + sorted[j]!.time === sorted[i]!.date + sorted[i]!.time) j++
    const group = sorted.slice(i, j)
    const start = chrono.length ? chrono[chrono.length - 1]!.balance : null
    chrono.push(...(group.length > 1 && start !== null ? chainOrder(group, start) : group))
    i = j
  }
  const fmt = (m: number) => (Math.abs(m) / 100).toFixed(2)
  // Шапка банка иногда ошибается в остатке начала (замечено: на 18,75). Если от остатка первой строки все строки доходят до остатка конца, а от шапки нет, берём остаток первой строки.
  const f0 = chrono[0]!
  const rowsOpening = f0.balance - f0.amount
  const total = chrono.reduce((t, x) => t + x.amount, 0)
  const fees = chrono.reduce((t, x) => t + x.fee, 0)
  const endV = closing?.v ?? chrono[chrono.length - 1]!.balance
  const openingUsed = opening && opening.v + total !== endV && opening.v + total - fees !== endV && rowsOpening + total === endV ? rowsOpening : opening?.v ?? rowsOpening
  let prev = openingUsed
  const rows: StatementRow[] = chrono.map((x, i) => {
    // комиссия отдельно, только если остаток сходится лишь с ней; иначе она уже в сумме
    const feeMinor = x.fee && prev + x.amount !== x.balance && prev + x.amount - x.fee === x.balance ? -x.fee : 0
    prev = x.balance
    const transfer = TRANSFER_MCC.has(x.mcc)
    const name = x.desc.replace(/^Від:?\s+/i, '')
    return {
      n: i + 1, accountKey: key, valueDate: x.date, bookingDate: x.date, time: x.time, title: x.mcc ? `MCC ${x.mcc}` : '',
      counterparty: { kind: transfer ? 'other' : 'card', name, iban: null },
      cardMask: mask ?? null,
      description: x.txCur && x.txCur !== cur ? `${x.desc} (${fmt(x.txAmount)} ${x.txCur})` : x.desc,
      amountMinor: x.amount, feeMinor, balanceAfterMinor: x.balance, currency: cur,
    }
  })
  let dep = 0, wd = 0
  for (const r of rows) for (const v of [r.amountMinor, r.feeMinor]) { if (v > 0) dep += v; else wd -= v }
  const first = rows[0]!, last = rows[rows.length - 1]!
  return {
    bank: 'monobank',
    accounts: [{
      number: mask ?? key, key, title: `monobank •••• ${key}`, holderName: '', currency: cur,
      periodStart: per ? `${per[3]}-${per[2]}-${per[1]}` : first.bookingDate, periodEnd: per ? `${per[6]}-${per[5]}-${per[4]}` : last.bookingDate,
      openingMinor: openingUsed, closingMinor: closing?.v ?? last.balanceAfterMinor,
      depositsMinor: dep, withdrawalsMinor: wd, rows,
    }],
  }
}

/** Любой XLSX: сначала наш стандартный шаблон, затем monobank, при чужой раскладке ПриватБанк. */
export async function parseXlsxStatement(bytes: Uint8Array): Promise<ParsedStatement> {
  const unrec = (e: unknown) => (e as { code?: string }).code === 'STATEMENT_UNRECOGNIZED'
  try { return await parseOwnStatement(bytes) } catch (e) { if (!unrec(e)) throw e }
  try { return await parseMonobankStatement(bytes) } catch (e) {
    if (!unrec(e)) throw e
    return parsePrivatStatement(bytes)
  }
}
