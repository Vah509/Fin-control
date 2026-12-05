// Excel-отчёт проверки счетов: листы «Сводка», «Что сделать», «Проверки», «Проблемы», «Дыры».
import { fail } from './errors'
import { formatMinor } from './money'
import { CHECKS, type CheckReport, type CheckSeverity, type MonthStatus } from './accountCheck'

const SEV_TEXT: Record<CheckSeverity, string> = { error: 'ошибка', gap: 'дыра', info: 'инфо' }
const FILL: Record<MonthStatus, string> = { ok: 'FFC6EFCE', info: 'FFD9D9D9', gap: 'FFFFEB9C', error: 'FFFFC7CE' }
const CELL_TEXT: Record<MonthStatus, string> = { ok: '✓', info: 'инфо', gap: 'дыра', error: 'ошибка' }
const STATE_TEXT = { none: 'нет выписки', partial: 'частично', full: 'есть', 'n/a': 'не применимо', before: 'до первой выписки', current: 'текущий месяц' } as const

export const checkFileName = (r: CheckReport) => `account-check_${r.fromYear}-${r.toYear}.xlsx`

export async function buildCheckWorkbook(r: CheckReport): Promise<Uint8Array> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ExcelJS: any = await import('exceljs').then((m: any) => m.default ?? m).catch(() => fail('INVALID_FIELD', 'Не удалось загрузить модуль Excel. Закройте приложение полностью и откройте снова'))
  const wb = new ExcelJS.Workbook()
  const head = (ws: { getRow: (n: number) => { font: unknown }; views: unknown }, row = 1) => { ws.getRow(row).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: row }] }

  const sum = wb.addWorksheet('Сводка')
  const months = r.accounts[0]?.months.map((m) => m.month) ?? []
  sum.addRow([`Проверка счетов за ${r.fromYear}–${r.toYear} (по ${r.rangeEnd}), сформирована ${r.generatedAt.slice(0, 16).replace('T', ' ')} UTC`])
  sum.addRow(['Счёт', 'Валюта', 'Ошибок', 'Дыр', 'Инфо', ...months])
  sum.columns = [{ width: 30 }, { width: 8 }, { width: 8 }, { width: 8 }, { width: 8 }, ...months.map(() => ({ width: 9 }))]
  for (const a of r.accounts) {
    const n = (s: CheckSeverity) => a.issues.filter((i) => i.severity === s).reduce((t, i) => t + i.count, 0)
    const row = sum.addRow([a.name, a.currency, n('error'), n('gap'), n('info'), ...a.months.map((m) => (m.state === 'before' ? '–' : m.state === 'current' ? 'тек.' : CELL_TEXT[m.status]))])
    a.months.forEach((m, i) => { const c = row.getCell(6 + i); c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: m.state === 'before' || m.state === 'current' ? 'FFF2F2F2' : FILL[m.status] } }; c.alignment = { horizontal: 'center' } })
  }
  head(sum, 2)

  const chk = wb.addWorksheet('Проверки')
  chk.columns = ['Счёт', 'Проверка', 'Тип', 'Результат'].map((header, i) => ({ header, width: [30, 62, 9, 16][i] }))
  for (const a of r.accounts) for (const c of a.checks) {
    const row = chk.addRow([a.name, c.title, SEV_TEXT[c.severity], c.count === 0 ? 'проблемы нет' : `найдено: ${c.count}`])
    row.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c.count === 0 ? FILL.ok : FILL[c.severity] } }
  }
  head(chk)

  const todo = wb.addWorksheet('Что сделать')
  todo.columns = ['Счёт', '№', 'Что сделать'].map((header, i) => ({ header, width: [30, 5, 120][i] }))
  for (const a of r.accounts) {
    if (!a.todo.length) todo.addRow([a.name, '', 'Ничего делать не нужно'])
    a.todo.forEach((t, i) => todo.addRow([a.name, i + 1, t]))
  }
  head(todo)

  const iss = wb.addWorksheet('Проблемы')
  iss.columns = ['Счёт', 'Месяц', 'Тип', 'Проверка', 'Кол-во', 'Сумма', 'Описание'].map((header, i) => ({ header, width: [30, 9, 9, 52, 8, 16, 80][i] }))
  const title = new Map(CHECKS.map((c) => [c.code, c.title]))
  for (const a of r.accounts) for (const i of a.issues) {
    if (i.severity === 'info' && i.code === 'OVERLAP') continue
    iss.addRow([a.name, i.month ?? '', SEV_TEXT[i.severity], title.get(i.code) ?? i.code, i.count, i.amountMinor === null ? '' : formatMinor(i.amountMinor, a.decimals), i.message])
  }
  head(iss)

  const gaps = wb.addWorksheet('Дыры')
  gaps.columns = ['Счёт', 'Месяц', 'Выписка', 'Не покрыто'].map((header, i) => ({ header, width: [30, 9, 14, 70][i] }))
  for (const a of r.accounts) for (const m of a.months) if (m.state === 'none' || m.state === 'partial') gaps.addRow([a.name, m.month, STATE_TEXT[m.state], m.state === 'none' ? 'весь месяц' : m.uncovered.join(', ')])
  head(gaps)
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer)
}
