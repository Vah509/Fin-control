// Стандартный XLSX «наш формат»: шаблон выгружается из приложения, владелец (или ИИ) заполняет, файл загружается как обычная выписка.
// Листы: «Инструкция», «Операции», «Справочники», «Сверка». Подробно: docs/STATEMENT-XLSX.md, раздел 30.
// Парсер чистый (без базы): счета, теги и плановость сверяются со списками из листа «Справочники» самого файла;
// сопоставление с базой (тег -> id) делает resolveOwnMarks при сохранении выписки.
import type { CoreContext } from '../context'
import { fail } from '../errors'
import { parseMinor } from '../money'
import { tagTree } from '../tags'
import { tagLabel } from './counterparties'
import type { ParsedStatement, StatementAccount, StatementRow } from './types'

export const OWN_SHEETS = { help: 'Инструкция', ops: 'Операции', dict: 'Справочники', recon: 'Сверка' } as const
export const OWN_HEAD = ['№', 'Дата', 'Время', 'Счёт', 'Контрагент', 'Сумма', 'Валюта', 'Остаток после', 'Описание', 'Тег', 'Плановость', 'Комментарий'] as const
type Col = (typeof OWN_HEAD)[number]
const RECON_HEAD = ['Счёт', 'Начальный остаток', 'Конечный остаток', 'Период с', 'Период по'] as const
const DICT_HEAD = { acc: ['Счёт', 'Код', 'Валюта'], tag: 'Тег', plan: 'Плановость', cp: 'Контрагент' } as const
const MAX_ROWS = 2000

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const loadExcel = async (): Promise<any> => {
  try { const m: any = await import('exceljs'); return m.default ?? m } catch {
    throw new Error('Не удалось загрузить модуль Excel. Закройте приложение полностью и откройте снова (возможно, вышла новая версия)')
  }
}
const txt = (v: unknown): string => (v == null ? '' : typeof v === 'object' && !(v instanceof Date) && 'text' in (v as object) ? String((v as { text: unknown }).text) : v instanceof Date ? '' : String(v)).normalize('NFC').replace(/[\s\u00a0\u202f]+/g, ' ').trim()
const nm = (v: unknown) => txt(v).toLowerCase().replace(/ё/g, 'е')
const empty = (v: unknown) => v == null || (v instanceof Date ? false : txt(v) === '')

function minor(v: unknown): number | null {
  if (empty(v)) return null
  if (typeof v === 'number') return parseMinor(v.toFixed(2), 2)
  const t = txt(v).replace(/ /g, '').replace(',', '.').replace(/[−–]/g, '-')
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) return NaN
  return parseMinor(t, 2)
}
const p2 = (n: number | string) => String(n).padStart(2, '0')
/** Дата ячейки: Date, серийный номер Excel, «дд.мм.гггг», «гггг-мм-дд»; иначе null. */
function dateOf(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10)
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10)
  const t = txt(v)
  let m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})/.exec(t)
  if (m) return `${m[3]}-${p2(m[2]!)}-${p2(m[1]!)}`
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}
/** Время ячейки: Date (дата Excel 1899), доля суток, «чч:мм[:сс]»; пусто = null; мусор = undefined. */
function timeOf(v: unknown, dateCell: unknown): string | null | undefined {
  if (empty(v)) {
    if (dateCell instanceof Date) { const s = dateCell.toISOString().slice(11, 19); return s === '00:00:00' ? null : s }
    return null
  }
  if (v instanceof Date) return v.toISOString().slice(11, 19)
  if (typeof v === 'number' && v >= 0 && v < 1) { const s = Math.round(v * 86400); return `${p2(Math.floor(s / 3600))}:${p2(Math.floor((s % 3600) / 60))}:${p2(s % 60)}` }
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(txt(v))
  return m && +m[1]! < 24 && +m[2]! < 60 ? `${p2(m[1]!)}:${m[2]}:${m[3] ?? '00'}` : undefined
}

// ---------- шаблон ----------

export const OWN_INSTRUCTION: string[] = [
  'ИНСТРУКЦИЯ (этот лист не менять и не удалять; при передаче файла ИИ скопируйте её целиком)',
  '',
  '1. ЗАДАЧА',
  'Заполнить лист «Операции» данными из банковской выписки или своих записей и вернуть файл. Файл загружается в приложение: Выписки → Новая загрузка. Дальше как с обычной выпиской: разбор, сверка, контрагенты, «Сохранить выписку», «Встроить в учёт».',
  '',
  '2. ЛИСТЫ',
  '«Операции»: рабочий лист, одна строка = одна операция. «Справочники»: счета, теги, плановость и контрагенты из базы на момент выгрузки, только читать. «Сверка»: начальный и конечный остатки по каждому счёту. «Инструкция»: этот текст.',
  '',
  '3. КОЛОНКИ ЛИСТА «ОПЕРАЦИИ» (заголовки не менять, колонки не переставлять и не удалять)',
  '№: любой порядковый номер, можно пусто. Порядок операций при загрузке: по дате, внутри дня по порядку строк в файле (как в выписке).',
  'Дата (обязательно): дд.мм.гггг.',
  'Время: чч:мм или чч:мм:сс, можно пусто. Если время известно, ставьте его. Порядок операций за день берётся из порядка строк в файле (как в выписке банка), а не из времени: цепочка «Остаток после» должна идти по строкам.',
  'Счёт (обязательно): название из листа «Справочники» (колонка A), символ в символ. Выпадающий список. В одном файле может быть несколько счетов.',
  'Контрагент: имя из листа «Справочники» (колонка I). Нового контрагента впишите своим названием: он попадёт в шаг «Контрагенты» и будет создан. Пусто допустимо. Тег для нового контрагента ИИ сначала согласует с владельцем (предлагает списком «контрагент → тег», ждёт ответа), сам не выбирает.',
  'Сумма (обязательно): со знаком. Приход плюс, расход минус. Ноль нельзя. Десятичный разделитель: точка или запятая. Сумма в валюте счёта.',
  'Валюта (обязательно): код валюты счёта (EUR, UAH, USD). Должна совпадать с валютой счёта в «Справочниках».',
  'Остаток после: остаток счёта после этой операции. Нужен для сверки до копейки. Если пусто во всех строках счёта, остаток считается от начального остатка листа «Сверка».',
  'Описание: текст из выписки как есть (по нему отличаются одинаковые по сумме операции и находятся дубли при повторной загрузке).',
  'Тег: «Группа › Тег» из листа «Справочники» (колонка E), выпадающий список. Пусто = тег берётся у контрагента. Тег только для этой операции.',
  'Плановость: значение из листа «Справочники» (колонка G). Пусто = не задана.',
  'Комментарий: любой текст.',
  '',
  '4. ЛИСТ «СВЕРКА»',
  'По каждому счёту, который есть в «Операциях»: «Начальный остаток» (на начало периода, до первой операции) и «Конечный остаток» (после последней операции). Период с/по можно не заполнять: берутся даты первой и последней операции. Если заполнены «Остаток после» в строках, начальный остаток можно не указывать, он вычислится по первой строке. Конечный остаток, если указан, обязан сойтись с расчётным: иначе файл не загрузится.',
  '',
  '5. ПРАВИЛА',
  '— Тип операции приложение определяет по знаку суммы (плюс приход, минус расход). Переводы между своими счетами: контрагент «Свій рахунок •••• NNNN» или другой «свой счёт» из справочника, строка пишется на счёт своего файла. Тег у таких строк оставляйте пустым: «Перевод между своими» подтянется сам. Служебные теги («Перевод между своими», «Введение остатка», «Комиссия фирмы») назначает приложение, в колонке «Тег» их не указывать.',
  '— Комиссию банка записывайте отдельной строкой-расходом (сумма со знаком минус), контрагент всегда «Комиссия банка». Не пишите в контрагенте название банка («Slovenská sporiteľňa» и т.п.): приложение примет его за свой счёт. Пример: строка «Základné potvrdenie k Účtu» (-10,00) → контрагент «Комиссия банка», сумма -10,00.',
  '— Не добавляйте и не удаляйте листы, не меняйте заголовки, названия листов и выпадающие списки.',
  '— Не выдумывайте данные. Не пишите полные номера карт и счетов, паспортные и налоговые номера.',
  '— Любая ошибка в файле (неверная дата, счёт не из списка, ноль, неизвестный тег, расхождение сверки) отклоняет весь файл, ничего не записывается; в сообщении указан номер строки Excel.',
  '',
  '6. ПРИМЕР (первые строки листа «Операции»)',
  '№ | Дата | Время | Счёт | Контрагент | Сумма | Валюта | Остаток после | Описание | Тег | Плановость | Комментарий',
  '1 | 03.11.2026 | 09:15 | Наличные EUR | Lidl | -23,40 | EUR | 176,60 | Покупки | Еда › Продукты | Плановая |',
  '2 | 05.11.2026 |  | Наличные EUR | Зарплата | 500,00 | EUR | 676,60 | Приход наличными | | |',
  'Лист «Сверка»: Наличные EUR | начальный остаток 200,00 | конечный остаток 676,60.',
  '',
  '7. ЧТО ВЕРНУТЬ (если файл заполнял ИИ)',
  'Один XLSX с тем же именем и теми же листами. В тексте ответа максимум две строки: сколько операций внесено и что осталось неясным.',
]

interface AccRef { name: string; key: string; currency: string }

/** Выгрузка шаблона: справочники берутся из базы (активные счета, теги, плановость, контрагенты). */
export async function buildOwnTemplate(ctx: CoreContext): Promise<Uint8Array> {
  const ExcelJS = await loadExcel()
  const s = ctx.storage
  const accounts = [...(await s.list('accounts'))].filter((a) => !a.archivedAt).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru'))
  const idents = await s.listAccountIdentifiers()
  const used = new Set(idents.filter((i) => i.kind === 'account_number' && i.last4 && !i.validTo).map((i) => i.last4!.toLowerCase()))
  const refs: AccRef[] = []
  const names = new Set<string>()
  for (const a of accounts) {
    const real = idents.filter((i) => i.accountId === a.id && i.kind === 'account_number' && i.last4 && !i.validTo).map((i) => i.last4!.toLowerCase())
    let key = real[0]
    if (!key) {
      const raw = (a.id.replace(/[^a-z0-9]/gi, '').toLowerCase() + '0000').padEnd(8, '0')
      for (let i = 0; i + 4 <= raw.length && !key; i++) { const k = raw.slice(i, i + 4); if (!used.has(k)) key = k }
      key ??= `z${String(refs.length).padStart(3, '0')}`
      used.add(key)
    }
    const name = names.has(a.name) ? `${a.name} (${key})` : a.name
    names.add(name)
    refs.push({ name, key, currency: a.currencyKey.toUpperCase() })
  }
  const tree = tagTree(await s.list('tagGroups'), await s.list('tags'))
  const tagLabels = tree.flatMap(({ group, tags }) => tags.filter((t) => !t.archivedAt).map((t) => tagLabel(group.name, t.name)))
  const plans = [...(await s.list('planTypes'))].sort((a, b) => a.sortOrder - b.sortOrder).map((p) => p.name)
  const cps = [...(await s.list('counterparties'))].sort((a, b) => a.name.localeCompare(b.name, 'ru')).map((c) => c.name)

  const wb = new ExcelJS.Workbook()
  const head = (ws: any, r: number, vals: readonly string[]) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const row = ws.getRow(r); vals.forEach((v, i) => { const c = row.getCell(i + 1); c.value = v; c.font = { bold: true }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E2F3' } } })
  }

  const help = wb.addWorksheet(OWN_SHEETS.help)
  help.getColumn(1).width = 130
  OWN_INSTRUCTION.forEach((l, i) => { const c = help.getCell(i + 1, 1); c.value = l; c.alignment = { wrapText: true, vertical: 'top' }; if (/^\d\. |^ИНСТРУКЦИЯ/.test(l)) c.font = { bold: true } })

  const ops = wb.addWorksheet(OWN_SHEETS.ops, { views: [{ state: 'frozen', ySplit: 1 }] })
  head(ops, 1, OWN_HEAD)
  const widths = [5, 12, 10, 24, 28, 14, 9, 14, 40, 28, 14, 30]
  widths.forEach((w, i) => { ops.getColumn(i + 1).width = w })
  ops.getColumn(2).numFmt = 'DD.MM.YYYY'; ops.getColumn(3).numFmt = 'HH:MM:SS'
  ops.getColumn(6).numFmt = '#,##0.00;-#,##0.00'; ops.getColumn(8).numFmt = '#,##0.00;-#,##0.00'

  const dict = wb.addWorksheet(OWN_SHEETS.dict, { views: [{ state: 'frozen', ySplit: 1 }] })
  head(dict, 1, DICT_HEAD.acc)
  dict.getCell('E1').value = DICT_HEAD.tag; dict.getCell('G1').value = DICT_HEAD.plan; dict.getCell('I1').value = DICT_HEAD.cp
  for (const a of ['E1', 'G1', 'I1']) { dict.getCell(a).font = { bold: true }; dict.getCell(a).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E2F3' } } }
  refs.forEach((r, i) => { dict.getCell(i + 2, 1).value = r.name; dict.getCell(i + 2, 2).value = r.key; dict.getCell(i + 2, 3).value = r.currency })
  tagLabels.forEach((t, i) => { dict.getCell(i + 2, 5).value = t })
  plans.forEach((t, i) => { dict.getCell(i + 2, 7).value = t })
  cps.forEach((t, i) => { dict.getCell(i + 2, 9).value = t })
  ;[28, 8, 9, 3, 34, 3, 16, 3, 40].forEach((w, i) => { dict.getColumn(i + 1).width = w })

  const rec = wb.addWorksheet(OWN_SHEETS.recon, { views: [{ state: 'frozen', ySplit: 1 }] })
  head(rec, 1, RECON_HEAD)
  refs.forEach((r, i) => { rec.getCell(i + 2, 1).value = r.name })
  ;[28, 18, 18, 12, 12].forEach((w, i) => { rec.getColumn(i + 1).width = w })
  rec.getColumn(2).numFmt = '#,##0.00;-#,##0.00'; rec.getColumn(3).numFmt = '#,##0.00;-#,##0.00'
  rec.getColumn(4).numFmt = 'DD.MM.YYYY'; rec.getColumn(5).numFmt = 'DD.MM.YYYY'

  const list = (col: string, n: number, warn = false) => (n ? { type: 'list', allowBlank: true, formulae: [`${OWN_SHEETS.dict}!$${col}$2:$${col}$${n + 1}`], showErrorMessage: true, errorStyle: warn ? 'warning' : 'stop', errorTitle: 'Нет в списке', error: warn ? 'Такого контрагента нет в справочнике: он будет создан как новый.' : 'Выберите значение из списка листа «Справочники».' } : null)
  const vAcc = list('A', refs.length), vTag = list('E', tagLabels.length), vPlan = list('G', plans.length), vCp = list('I', cps.length, true)
  for (let r = 2; r <= MAX_ROWS + 1; r++) {
    if (vAcc) ops.getCell(r, 4).dataValidation = vAcc
    if (vCp) ops.getCell(r, 5).dataValidation = vCp
    if (vTag) ops.getCell(r, 10).dataValidation = vTag
    if (vPlan) ops.getCell(r, 11).dataValidation = vPlan
  }
  return new Uint8Array(await wb.xlsx.writeBuffer())
}

// ---------- разбор ----------

export async function parseOwnStatement(bytes: Uint8Array): Promise<ParsedStatement> {
  const ExcelJS = await loadExcel()
  const wb = new ExcelJS.Workbook()
  try { await wb.xlsx.load(bytes) } catch { fail('STATEMENT_UNRECOGNIZED', 'не удалось открыть файл как XLSX') }
  const sheet = (n: string) => wb.worksheets.find((w: { name: string }) => nm(w.name) === nm(n))
  const ops = sheet(OWN_SHEETS.ops), dict = sheet(OWN_SHEETS.dict)
  if (!ops || !dict) return fail('STATEMENT_UNRECOGNIZED', 'не стандартный файл (нет листов «Операции» и «Справочники»)')
  const rec = sheet(OWN_SHEETS.recon)
  const errs: string[] = []
  const err = (rowNo: number, what: string) => { errs.push(`строка ${rowNo}: ${what}`) }

  // справочники из файла
  const accByName = new Map<string, AccRef>(), accByKey = new Map<string, AccRef>()
  const tags = new Set<string>(), plans = new Set<string>()
  for (let r = 2; r <= dict.rowCount; r++) {
    const a = txt(dict.getCell(r, 1).value), k = txt(dict.getCell(r, 2).value).toLowerCase(), c = txt(dict.getCell(r, 3).value).toUpperCase()
    if (a && /^[a-z0-9]{4}$/.test(k) && c) { const ref = { name: a, key: k, currency: c }; accByName.set(nm(a), ref); accByKey.set(k, ref) }
    if (!empty(dict.getCell(r, 5).value)) tags.add(nm(dict.getCell(r, 5).value))
    if (!empty(dict.getCell(r, 7).value)) plans.add(nm(dict.getCell(r, 7).value))
  }
  if (!accByName.size) return fail('STATEMENT_PARSE', 'лист «Справочники»: нет счетов (колонки «Счёт», «Код», «Валюта»)')

  // шапка операций
  const idx = {} as Record<Col, number>
  const hdr = ops.getRow(1)
  hdr.eachCell({ includeEmpty: false }, (c: { value: unknown }, n: number) => { const h = OWN_HEAD.find((x) => nm(x) === nm(c.value)); if (h) idx[h] = n })
  for (const h of ['Дата', 'Счёт', 'Сумма', 'Валюта'] as const) if (!idx[h]) return fail('STATEMENT_PARSE', `лист «Операции»: нет колонки «${h}» (заголовки менять нельзя)`)
  const cell = (r: number, h: Col) => (idx[h] ? ops.getCell(r, idx[h]).value : null)

  interface Raw { rowNo: number; i: number; date: string; time: string | null; acc: AccRef; cp: string; amount: number; balance: number | null; desc: string; tag?: string; plan?: string; comment?: string }
  const raws: Raw[] = []
  for (let r = 2; r <= ops.rowCount; r++) {
    if (!['Дата', 'Счёт', 'Сумма', 'Контрагент', 'Описание', 'Остаток после'].some((h) => !empty(cell(r, h as Col)))) continue   // пустая строка
    const date = dateOf(cell(r, 'Дата'))
    if (!date) { err(r, `не дата «${txt(cell(r, 'Дата')) || 'пусто'}» (нужно дд.мм.гггг)`); continue }
    const time = timeOf(cell(r, 'Время'), cell(r, 'Дата'))
    if (time === undefined) { err(r, `не время «${txt(cell(r, 'Время'))}» (нужно чч:мм или чч:мм:сс)`); continue }
    const accText = txt(cell(r, 'Счёт'))
    const acc = accByName.get(nm(accText)) ?? accByKey.get(accText.toLowerCase())
    if (!acc) { err(r, `счёт «${accText || 'пусто'}» не из листа «Справочники»`); continue }
    const amount = minor(cell(r, 'Сумма'))
    if (amount === null || Number.isNaN(amount)) { err(r, `не сумма «${txt(cell(r, 'Сумма')) || 'пусто'}»`); continue }
    if (amount === 0) { err(r, 'сумма равна нулю'); continue }
    const cur = txt(cell(r, 'Валюта')).toUpperCase()
    if (cur !== acc.currency) { err(r, `валюта «${cur || 'пусто'}», у счёта «${acc.name}» ${acc.currency}`); continue }
    const balance = minor(cell(r, 'Остаток после'))
    if (Number.isNaN(balance)) { err(r, `не остаток «${txt(cell(r, 'Остаток после'))}»`); continue }
    const tag = txt(cell(r, 'Тег')), plan = txt(cell(r, 'Плановость'))
    if (tag && tags.size && !tags.has(nm(tag))) { err(r, `тег «${tag}» не из листа «Справочники»`); continue }
    if (plan && plans.size && !plans.has(nm(plan))) { err(r, `плановость «${plan}» не из листа «Справочники»`); continue }
    const comment = txt(cell(r, 'Комментарий'))
    raws.push({ rowNo: r, i: raws.length, date, time, acc, cp: txt(cell(r, 'Контрагент')), amount, balance: balance as number | null, desc: txt(cell(r, 'Описание')), ...(tag ? { tag } : {}), ...(plan ? { plan } : {}), ...(comment ? { comment } : {}) })
  }

  // сверка: начальный и конечный остатки
  const recon = new Map<string, { opening: number | null; closing: number | null; from: string | null; to: string | null }>()
  if (rec) for (let r = 2; r <= rec.rowCount; r++) {
    const name = txt(rec.getCell(r, 1).value)
    if (!name) continue
    const acc = accByName.get(nm(name)) ?? accByKey.get(name.toLowerCase())
    if (!acc) { if (!empty(rec.getCell(r, 2).value) || !empty(rec.getCell(r, 3).value)) err(r, `лист «Сверка»: счёт «${name}» не из справочника`); continue }
    const o = minor(rec.getCell(r, 2).value), c = minor(rec.getCell(r, 3).value)
    if (Number.isNaN(o) || Number.isNaN(c)) { err(r, 'лист «Сверка»: остаток не число'); continue }
    const f = empty(rec.getCell(r, 4).value) ? null : dateOf(rec.getCell(r, 4).value), t = empty(rec.getCell(r, 5).value) ? null : dateOf(rec.getCell(r, 5).value)
    if ((!empty(rec.getCell(r, 4).value) && !f) || (!empty(rec.getCell(r, 5).value) && !t)) { err(r, 'лист «Сверка»: не дата периода'); continue }
    recon.set(acc.key, { opening: o, closing: c, from: f, to: t })
  }
  if (!errs.length && !raws.length) return fail('STATEMENT_PARSE', 'в листе «Операции» нет строк с данными')

  const accounts: StatementAccount[] = []
  for (const key of [...new Set(raws.map((x) => x.acc.key))]) {
    const own = raws.filter((x) => x.acc.key === key).sort((a, b) => a.date.localeCompare(b.date) || a.i - b.i)   // порядок: день, затем порядок строк файла (как в выписке); время не сортирует: у карточных операций это время покупки, а не проводки банка
    const acc = own[0]!.acc, rc = recon.get(key)
    const first = own[0]!
    const opening = rc?.opening ?? (first.balance !== null ? first.balance - first.amount : null)
    if (opening === null) { errs.push(`счёт «${acc.name}»: нет начального остатка (лист «Сверка») и нет «Остаток после» в первой строке`); continue }
    let prev = opening, dep = 0, wd = 0
    const rows: StatementRow[] = own.map((x, k) => {
      const bal = x.balance ?? prev + x.amount
      prev = bal
      if (x.amount > 0) dep += x.amount; else wd -= x.amount
      return {
        n: k + 1, accountKey: key, valueDate: x.date, bookingDate: x.date, time: x.time, title: '',
        counterparty: { kind: 'xlsx', name: x.cp, iban: null }, cardMask: null, description: x.desc || x.cp,
        amountMinor: x.amount, feeMinor: 0, balanceAfterMinor: bal, currency: acc.currency,
        ...(x.tag ? { tag: x.tag } : {}), ...(x.plan ? { planType: x.plan } : {}), ...(x.comment ? { comment: x.comment } : {}),
      }
    })
    accounts.push({
      number: key, key, title: acc.name, holderName: '', currency: acc.currency,
      periodStart: rc?.from ?? first.date, periodEnd: rc?.to ?? own[own.length - 1]!.date,
      openingMinor: opening, closingMinor: rc?.closing ?? prev, depositsMinor: dep, withdrawalsMinor: wd, rows,
    })
  }
  if (errs.length) fail('STATEMENT_PARSE', `${errs.slice(0, 8).join('; ')}${errs.length > 8 ? `; … и ещё ${errs.length - 8}` : ''}. Файл не загружен, исправьте и выберите заново`)
  return { bank: 'own', accounts }
}

// ---------- сопоставление с базой ----------

export interface OwnMark { tagId: string | null; planType: string | null; comment: string | null }

/** Теги и плановость строк -> id/ключи базы. Ключ результата: «ключ счёта|номер строки». Неизвестное значение: отказ. */
export async function resolveOwnMarks(ctx: CoreContext, st: ParsedStatement): Promise<Map<string, OwnMark>> {
  const out = new Map<string, OwnMark>()
  if (st.bank !== 'own') return out
  const tree = tagTree(await ctx.storage.list('tagGroups'), await ctx.storage.list('tags'))
  const byLabel = new Map<string, string>()
  for (const { group, tags } of tree) for (const t of tags) if (!t.archivedAt) byLabel.set(nm(tagLabel(group.name, t.name)), t.id)
  const plans = new Map<string, string>()
  for (const p of await ctx.storage.list('planTypes')) { plans.set(nm(p.key), p.key); plans.set(nm(p.name), p.key) }
  for (const a of st.accounts) for (const r of a.rows) {
    if (!r.tag && !r.planType && !r.comment) continue
    const tagId = r.tag ? (byLabel.get(nm(r.tag)) ?? fail('STATEMENT_PARSE', `${r.bookingDate} ${(r.amountMinor / 100).toFixed(2)}: тега «${r.tag}» нет в базе (возможно, он в архиве)`)) : null
    const planType = r.planType ? (plans.get(nm(r.planType)) ?? fail('STATEMENT_PARSE', `${r.bookingDate} ${(r.amountMinor / 100).toFixed(2)}: плановости «${r.planType}» нет в базе`)) : null
    out.set(`${a.key}|${r.n}`, { tagId, planType, comment: r.comment ?? null })
  }
  return out
}

/** Проверка до создания задачи: все теги и плановость найдутся в базе. */
export async function validateOwnStatement(ctx: CoreContext, st: ParsedStatement): Promise<void> { await resolveOwnMarks(ctx, st) }

