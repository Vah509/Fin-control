// Проверка счетов (docs/ACCOUNT-CHECK.md): только чтение. Ищет ошибки целостности, дыры по месяцам и справочные замечания.
import type { Account, BalancePeriod, StatementDocAccount, Transaction } from '../data/types'
import type { CoreContext } from './context'
import { fail } from './errors'
import { formatMinor } from './money'
import { readSettings, resolveTimeZone } from './settings'
import { endOfLocalDayMs, localDateOf, startOfLocalDayMs } from './time'

export type CheckSeverity = 'error' | 'gap' | 'info'
export type CheckCode =
  | 'CHAIN_BREAK' | 'STATEMENT_MISMATCH' | 'ROWS_NOT_BUILT' | 'ORPHAN_ROW' | 'DUPLICATE_HASH' | 'BAD_OPERATION' | 'MANY_OPENINGS'
  | 'NO_STATEMENT' | 'PARTIAL_STATEMENT' | 'DOC_NOT_BUILT' | 'MANUAL_OUTSIDE' | 'STALE' | 'NO_ANCHOR'
  | 'OVERLAP' | 'UNTAGGED' | 'POSSIBLE_DUP' | 'DELETED' | 'INVALID_PERIODS'

export interface CheckDef { code: CheckCode; severity: CheckSeverity; title: string }
/** Каталог проверок: порядок = порядок в отчёте. */
export const CHECKS: CheckDef[] = [
  { code: 'CHAIN_BREAK', severity: 'error', title: 'Разрыв цепочки остатков между выписками' },
  { code: 'STATEMENT_MISMATCH', severity: 'error', title: 'Выписка не сходится с учётом (начало + операции ≠ конец)' },
  { code: 'ROWS_NOT_BUILT', severity: 'error', title: 'Строки встроенной выписки не попали в учёт' },
  { code: 'ORPHAN_ROW', severity: 'error', title: 'Операция ссылается на несуществующую строку выписки' },
  { code: 'DUPLICATE_HASH', severity: 'error', title: 'Дубли операций (одинаковый отпечаток)' },
  { code: 'BAD_OPERATION', severity: 'error', title: 'Неверная валюта, знак или нулевая сумма операции' },
  { code: 'MANY_OPENINGS', severity: 'error', title: 'Несколько начальных корректировок' },
  { code: 'NO_STATEMENT', severity: 'gap', title: 'Нет выписки за месяц' },
  { code: 'PARTIAL_STATEMENT', severity: 'gap', title: 'Выписка покрывает месяц частично' },
  { code: 'DOC_NOT_BUILT', severity: 'gap', title: 'Выписка загружена, но не встроена в учёт' },
  { code: 'MANUAL_OUTSIDE', severity: 'info', title: 'Ручные операции вне периодов выписок (это нормально)' },
  { code: 'STALE', severity: 'gap', title: 'Давно нет новой выписки' },
  { code: 'NO_ANCHOR', severity: 'info', title: 'Есть операции, но нет точки отсчёта остатка (счёт ведётся вручную)' },
  { code: 'OVERLAP', severity: 'info', title: 'Выписки перекрываются' },
  { code: 'UNTAGGED', severity: 'info', title: 'Операции без тега' },
  { code: 'POSSIBLE_DUP', severity: 'info', title: 'Возможные дубли (совпали время, сумма, контрагент)' },
  { code: 'DELETED', severity: 'info', title: 'Операции, помеченные на удаление' },
  { code: 'INVALID_PERIODS', severity: 'info', title: 'Недействительные периоды остатков' },
]
const DEF = new Map(CHECKS.map((c) => [c.code, c]))
/** Выписки старше стольких дней считаются давними (только если проверка доходит до сегодня). */
export const STALE_DAYS = 45

export interface CheckIssue {
  code: CheckCode; severity: CheckSeverity; accountId: string
  /** ГГГГ-ММ или null, если проблема не привязана к месяцу */
  month: string | null; count: number; message: string; amountMinor: number | null
  /** разница равна сумме ручных корректировок внутри интервала: корректировка, вероятно, задвоила выписку */
  redundantAdj?: boolean
}
/** before = до первой выписки (не проверяется), current = текущий месяц и далее (не проверяется), n/a = счёт «только остатки» */
export type CoverState = 'full' | 'partial' | 'none' | 'n/a' | 'before' | 'current'
export type MonthStatus = 'ok' | CheckSeverity
export interface MonthCell { month: string; state: CoverState; status: MonthStatus; uncovered: string[] }
export interface AccountCheck {
  accountId: string; name: string; currency: string; decimals: number; movements: boolean
  months: MonthCell[]; issues: CheckIssue[]
  /** месяц самой ранней выписки (ГГГГ-ММ) или null; месяцы до него не проверяются */
  firstStatementMonth: string | null
  /** пошаговый план: что сделать, чтобы счёт прошёл проверку (пусто = ничего не нужно) */
  todo: string[]
  /** результат по каждой проверке каталога: count = 0 значит «проблемы нет» */
  checks: { code: CheckCode; severity: CheckSeverity; title: string; count: number }[]
}
export interface CheckReport { fromYear: number; toYear: number; rangeStart: string; rangeEnd: string; generatedAt: string; accounts: AccountCheck[] }

const dayNum = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86400000)
const monthOf = (d: string) => d.slice(0, 7)
const lastDayOfMonth = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10)
const sevRank: Record<MonthStatus, number> = { ok: 0, info: 1, gap: 2, error: 3 }
/** «2026-01, 2026-02, 2026-04» -> «2026-01 – 2026-02; 2026-04» */
export function monthRanges(months: string[]): string {
  const idx = (m: string) => +m.slice(0, 4) * 12 + +m.slice(5, 7)
  const out: string[] = []
  let s = 0
  for (let i = 1; i <= months.length; i++) {
    if (i === months.length || idx(months[i]!) !== idx(months[i - 1]!) + 1) { out.push(i - 1 === s ? months[s]! : `${months[s]} – ${months[i - 1]}`); s = i }
  }
  return out.join('; ')
}

/** План действий по найденным проблемам счёта, по порядку важности. */
function buildTodo(name: string, issues: CheckIssue[]): string[] {
  const by = (c: CheckCode) => issues.filter((i) => i.code === c)
  const months = (c: CheckCode) => monthRanges(by(c).map((i) => i.month ?? '').filter(Boolean).sort())
  const n = (c: CheckCode) => by(c).reduce((s, i) => s + i.count, 0)
  const out: string[] = []
  const miss = [...by('NO_STATEMENT'), ...by('PARTIAL_STATEMENT')].map((i) => i.month!).sort()
  if (miss.length) out.push(`Загрузить недостающие выписки за месяцы: ${monthRanges([...new Set(miss)])}.`)
  for (const i of by('DOC_NOT_BUILT')) out.push(`Встроить в учёт уже загруженную выписку (${i.message.replace(/^Выписка /, '').replace(/ не встроена в учёт$/, '')}): Выписки → выписка → «Встроить в учёт».`)
  if (n('ROWS_NOT_BUILT')) out.push(`Перестроить выписки с пропавшими строками (${months('ROWS_NOT_BUILT')}): ${n('ROWS_NOT_BUILT')} строк не попали в учёт.`)
  for (const i of [...by('STATEMENT_MISMATCH'), ...by('CHAIN_BREAK')]) if (i.redundantAdj) out.push(`Удалить ручную корректировку, задвоившую выписку: ${i.message}`)
    else out.push(`Разобрать расхождение: ${i.message}. Загрузите недостающие выписки и проверьте снова; если выписок нет, создайте корректировку на эту сумму.`)
  if (n('ORPHAN_ROW')) out.push(`Исправить операции, чья строка выписки пропала (${months('ORPHAN_ROW')}): ${n('ORPHAN_ROW')} шт.; проще всего перевстроить выписку.`)
  if (n('DUPLICATE_HASH')) out.push(`Удалить дубли операций (${months('DUPLICATE_HASH')}): ${n('DUPLICATE_HASH')} операций с одинаковым отпечатком.`)
  if (n('BAD_OPERATION')) out.push(`Исправить операции с неверной валютой или знаком суммы (${months('BAD_OPERATION')}): ${n('BAD_OPERATION')} шт.`)
  if (n('MANY_OPENINGS')) out.push('Оставить одну начальную корректировку, лишние удалить.')
  if (n('STALE')) out.push('Загрузить свежую выписку (последняя слишком давняя).')
  if (n('UNTAGGED')) out.push(`Проставить теги: ${n('UNTAGGED')} операций без тега (${months('UNTAGGED')}).`)
  if (n('POSSIBLE_DUP')) out.push(`Проверить возможные дубли: ${n('POSSIBLE_DUP')} операций совпали по времени, сумме и контрагенту (${months('POSSIBLE_DUP')}).`)
  return out
}

const ru = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`

function monthsBetween(a: string, b: string): string[] {
  const out: string[] = []
  let y = +a.slice(0, 4), m = +a.slice(5, 7)
  const ey = +b.slice(0, 4), em = +b.slice(5, 7)
  while (y < ey || (y === ey && m <= em)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++ } }
  return out
}

type Iv = [number, number]
function mergeIv(list: Iv[]): Iv[] {
  const s = [...list].sort((a, b) => a[0] - b[0]), out: Iv[] = []
  for (const x of s) { const l = out[out.length - 1]; if (l && x[0] <= l[1] + 1) l[1] = Math.max(l[1], x[1]); else out.push([x[0], x[1]]) }
  return out
}
const dateOfNum = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10)

interface Pt { atMs: number; balance: number; created: string; periodId: string; side: 'open' | 'close' | 'manual' }

export async function checkAccounts(ctx: CoreContext, accountIds: string[], fromYear: number, toYear: number): Promise<CheckReport> {
  if (!Number.isInteger(fromYear) || !Number.isInteger(toYear) || fromYear < 1990 || toYear > 2100 || fromYear > toYear) fail('INVALID_FIELD', 'годы заданы неверно')
  if (accountIds.length === 0) fail('INVALID_FIELD', 'не выбран ни один счёт')
  const st = ctx.storage
  const [accounts, countries, currencies, settingsRows, periods, saccs, srows, cps] = await Promise.all([
    st.list('accounts'), st.list('countries'), st.list('currencies'), st.list('appSettings'),
    st.list('balancePeriods'), st.list('statementAccounts'), st.list('statementRows'), st.list('counterparties'),
  ])
  const settings = readSettings(settingsRows)
  const cpTag = new Map(cps.map((c) => [c.id, c.defaultTagId]))
  const rowIds = new Set(srows.map((r) => r.id))
  const nowMs = ctx.now().getTime()
  const out: AccountCheck[] = []
  let rangeStart = `${fromYear}-01-01`, rangeEnd = `${toYear}-12-31`

  for (const id of accountIds) {
    const acc: Account = accounts.find((a) => a.id === id) ?? fail('NOT_FOUND', `счёт ${id} не найден`)
    const tz = resolveTimeZone(acc, countries, settings)
    const today = localDateOf(nowMs, tz)
    const rs = `${fromYear}-01-01`, re = `${toYear}-12-31` < today ? `${toYear}-12-31` : today
    if (id === accountIds[0]) { rangeStart = rs; rangeEnd = re }
    const dec = currencies.find((c) => c.key === acc.currencyKey)?.decimals ?? 2
    const fm = (n: number) => `${formatMinor(n, dec)} ${acc.currencyKey.toUpperCase()}`
    const movements = acc.trackingMode === 'balance_and_movements'
    const all: Transaction[] = await st.listTransactions({ accountId: id, includeDeleted: true })
    const act = all.filter((t) => !t.deletedAt)
    const localDay = (t: Transaction) => localDateOf(Date.parse(t.bookedAt), tz)
    const inRange = (d: string) => d >= rs && d <= re
    const issues: CheckIssue[] = []
    const agg = new Map<string, CheckIssue>()
    const add = (code: CheckCode, month: string | null, message: string, amountMinor: number | null = null, count = 1, aggregate = false) => {
      const sev = DEF.get(code)!.severity
      if (aggregate) {
        const k = `${code}|${month}`, ex = agg.get(k)
        if (ex) { ex.count += count; return }
        const it: CheckIssue = { code, severity: sev, accountId: id, month, count, message, amountMinor }
        agg.set(k, it); issues.push(it); return
      }
      issues.push({ code, severity: sev, accountId: id, month, count, message, amountMinor })
    }

    // 1. Точки остатка: выписки и ручные фиксации (так же, как в расчёте остатка)
    const pds: BalancePeriod[] = periods.filter((p) => p.accountId === id)
    const active = pds.filter((p) => p.status === 'active')
    const pts: Pt[] = []
    for (const p of active) {
      if (p.source === 'statement') pts.push({ atMs: startOfLocalDayMs(p.periodStart, tz) - 1, balance: p.openingMinor, created: p.createdAt, periodId: p.id, side: 'open' })
      let closeMs = endOfLocalDayMs(p.periodEnd, tz)
      if (p.source === 'statement' && p.ref) {
        // Выписка могла быть снята в середине последнего дня: операции этого дня из другой выписки идут после её остатка
        const own = new Set(srows.filter((r) => r.statementAccountId === p.ref).map((r) => r.id))
        const dayStart = startOfLocalDayMs(p.periodEnd, tz)
        const onDay = act.filter((t) => { const m = Date.parse(t.bookedAt); return m >= dayStart && m <= closeMs && !!t.statementRowId })
        if (own.size && onDay.some((t) => !own.has(t.statementRowId!))) {
          const mine = onDay.filter((t) => own.has(t.statementRowId!)).map((t) => Date.parse(t.bookedAt))
          closeMs = mine.length ? Math.max(...mine) : dayStart - 1
        }
      }
      pts.push({ atMs: closeMs, balance: p.closingMinor, created: p.createdAt, periodId: p.id, side: p.source === 'statement' ? 'close' : 'manual' })
    }
    pts.sort((a, b) => a.atMs - b.atMs || a.created.localeCompare(b.created))
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!, b = pts[i]!
      const moved = act.reduce((s, t) => { const m = Date.parse(t.bookedAt); return m > a.atMs && m <= b.atMs ? s + t.amountMinor : s }, 0)
      const gap = b.balance - (a.balance + moved)
      if (gap === 0) continue
      const da = localDateOf(a.atMs + 1, tz), db = localDateOf(b.atMs, tz)
      if (db < rs || da > re) continue
      const same = a.periodId === b.periodId && a.side === 'open' && b.side === 'close'
      const sg = `${gap > 0 ? '+' : ''}${fm(gap)}`
      const da2 = localDateOf(a.atMs, tz)
      const adj = act.filter((t) => { const m = Date.parse(t.bookedAt); return t.type === 'adjustment' && !t.statementRowId && m > a.atMs && m <= b.atMs })
      const adjSum = adj.reduce((x, t) => x + t.amountMinor, 0)
      const adjText = adj.length ? `; ручные корректировки в интервале: ${adj.map((t) => `${t.amountMinor > 0 ? '+' : ''}${fm(t.amountMinor)} от ${ru(localDay(t))}`).join(', ')}${gap === -adjSum ? ' (разница равна их сумме: корректировка, вероятно, лишняя, удалите её)' : ''}` : ''
      const man = act.filter((t) => { const m = Date.parse(t.bookedAt); return t.type !== 'adjustment' && !t.statementRowId && t.source === 'manual' && m > a.atMs && m <= b.atMs })
      const manText = man.length ? `; ручных операций в интервале: ${man.length} на ${fm(man.reduce((x, t) => x + t.amountMinor, 0))} (выписка за эти даты их не содержит: сверьте или удалите)` : ''
      add(same ? 'STATEMENT_MISMATCH' : 'CHAIN_BREAK', monthOf(db < re ? db : re),
        `остаток на конец ${ru(da2)}: ${fm(a.balance)}; на конец ${ru(db)}: ${fm(b.balance)}; операций между датами на ${fm(moved)}; неучтено ${sg}${same ? ' (выписка не сходится сама с собой)' : ''}${adjText}${manText}`, gap)
      if (adj.length && gap === -adjSum) issues[issues.length - 1]!.redundantAdj = true
    }
    const invalid = pds.filter((p) => p.status === 'invalid')
    if (invalid.length) add('INVALID_PERIODS', null, `Недействительных периодов остатков: ${invalid.length}`, null, invalid.length)

    // 2. Покрытие выписками по дням
    const stPeriods = active.filter((p) => p.source === 'statement').map((p) => [p.periodStart, p.periodEnd] as const)
    const docAccs: StatementDocAccount[] = saccs.filter((s) => s.accountId === id)
    for (const s of docAccs) if (s.periodStart && s.periodEnd) stPeriods.push([s.periodStart, s.periodEnd])
    const cover = mergeIv(stPeriods.map(([a, b]) => [dayNum(a), dayNum(b)] as Iv))
    const covered = (d: string) => { const n = dayNum(d); return cover.some(([a, b]) => n >= a && n <= b) }
    const months = monthsBetween(rs, re)
    const cells: MonthCell[] = []
    // первая выписка: месяцы до неё не проверяются; текущий месяц и далее тоже (выписка за него будет в следующем месяце)
    const firstDay = cover.length ? dateOfNum(cover[0]![0]) : null
    const todayMonth = monthOf(today)
    const chkStart = firstDay && firstDay > rs ? firstDay : rs
    const chkEnd = todayMonth + '-01' <= re ? dateOfNum(dayNum(todayMonth + '-01') - 1) : re
    for (const m of months) {
      if (!movements) { cells.push({ month: m, state: 'n/a', status: 'ok', uncovered: [] }); continue }
      if (m >= todayMonth) { cells.push({ month: m, state: 'current', status: 'ok', uncovered: [] }); continue }
      if (!firstDay || lastDayOfMonth(m) < firstDay) { cells.push({ month: m, state: 'before', status: 'ok', uncovered: [] }); continue }
      const a = m + '-01' < chkStart ? chkStart : m + '-01', b = lastDayOfMonth(m) > re ? re : lastDayOfMonth(m)
      const total = dayNum(b) - dayNum(a) + 1
      let cov = 0
      const unc: Iv[] = []
      for (let n = dayNum(a); n <= dayNum(b); n++) {
        if (cover.some(([x, y]) => n >= x && n <= y)) { cov++; continue }
        const l = unc[unc.length - 1]
        if (l && l[1] === n - 1) l[1] = n; else unc.push([n, n])
      }
      const ranges = unc.map(([x, y]) => (x === y ? ru(dateOfNum(x)) : `${ru(dateOfNum(x))} – ${ru(dateOfNum(y))}`))
      const state: CoverState = cov === total ? 'full' : cov === 0 ? 'none' : 'partial'
      cells.push({ month: m, state, status: 'ok', uncovered: state === 'full' ? [] : ranges })
      if (state === 'none') add('NO_STATEMENT', m, `Нет выписки за ${m}`)
      if (state === 'partial') add('PARTIAL_STATEMENT', m, `Выписка за ${m} частично; не покрыто: ${ranges.join(', ')}`)
    }
    if (movements) {
      if (rangeEnd === re && re === today && cover.length) {
        const last = dateOfNum(cover[cover.length - 1]![1])
        const days = dayNum(today) - dayNum(last)
        if (days > STALE_DAYS) add('STALE', monthOf(today), `Последняя выписка по ${ru(last)}, прошло дней: ${days}`)
      }
      const manual = new Map<string, number>()
      for (const t of act) {
        if (t.isOpening || t.statementRowId) continue
        const d = localDay(t)
        if (d < chkStart || d > chkEnd || !inRange(d) || covered(d)) continue
        manual.set(monthOf(d), (manual.get(monthOf(d)) ?? 0) + 1)
      }
      for (const [m, n] of manual) add('MANUAL_OUTSIDE', m, `Операций не из выписок вне покрытых дат: ${n}`, null, n)
      if (act.some((t) => inRange(localDay(t))) && pts.length === 0 && !act.some((t) => t.isOpening)) add('NO_ANCHOR', null, 'Есть операции, но нет ни одной выписки, ручной точки остатка или начальной корректировки')
    }

    // 3. Выписки и строки
    const sorted = [...active.filter((p) => p.source === 'statement')].sort((a, b) => a.periodStart.localeCompare(b.periodStart))
    for (let i = 1; i < sorted.length; i++) {
      const p = sorted[i - 1]!, q = sorted[i]!
      let maxEnd = p.periodEnd
      for (let k = 0; k < i; k++) if (sorted[k]!.periodEnd > maxEnd) maxEnd = sorted[k]!.periodEnd
      if (q.periodStart <= maxEnd && q.periodStart <= re && maxEnd >= rs) add('OVERLAP', monthOf(q.periodStart), `Выписки перекрываются с ${ru(q.periodStart)} по ${ru(q.periodEnd < maxEnd ? q.periodEnd : maxEnd)} (если итоги сходятся, это нормально)`)
    }
    const txByRow = new Set(act.map((t) => t.statementRowId).filter((x): x is string => !!x))
    for (const s of docAccs) {
      const end = s.periodEnd ?? s.periodStart
      if (!end || end < rs || (s.periodStart ?? end) > re) continue
      const mo = monthOf(end < re ? end : re)
      if (s.builtInAt) {
        const lost = srows.filter((r) => r.statementAccountId === s.id && !r.duplicateOf && !txByRow.has(r.id) && !(r.amountMinor === 0 && r.feeMinor === 0))
        if (lost.length) add('ROWS_NOT_BUILT', mo, `В выписке по ${ru(end)} строк без операции в учёте: ${lost.length}`, null, lost.length, true)
      } else if (s.rowCount > 0) add('DOC_NOT_BUILT', mo, `Выписка по ${ru(end)} (${s.rowCount} строк) не встроена в учёт`)
    }

    // 4. Операции
    const hashes = new Map<string, number>(), loose = new Map<string, number>()
    for (const t of act) {
      const d = localDay(t), m = monthOf(d), here = inRange(d)
      if (t.statementRowId && !rowIds.has(t.statementRowId)) add('ORPHAN_ROW', m, `Операций без строки выписки: 1`, null, 1, true)
      if (here) {
        if (t.dedupeHash) hashes.set(t.dedupeHash, (hashes.get(t.dedupeHash) ?? 0) + 1)
        const k = `${t.bookedAt}|${t.amountMinor}|${t.counterpartyId}|${t.type}`
        loose.set(k, (loose.get(k) ?? 0) + 1)
        const bad = t.currencyKey !== acc.currencyKey || t.amountMinor === 0 || ((t.type === 'income') && t.amountMinor < 0) || ((t.type === 'expense' || t.type === 'fee') && t.amountMinor > 0)
        if (bad) add('BAD_OPERATION', m, 'Операций с неверной валютой или знаком суммы: 1', null, 1, true)
        if (t.type !== 'transfer' && t.type !== 'adjustment' && !t.tagId && !(t.counterpartyId && cpTag.get(t.counterpartyId))) add('UNTAGGED', m, 'Операций без тега: 1', null, 1, true)
      }
    }
    for (const t of act) {
      const d = localDay(t)
      if (!inRange(d)) continue
      if (t.dedupeHash && (hashes.get(t.dedupeHash) ?? 0) > 1) { add('DUPLICATE_HASH', monthOf(d), 'Операций с одинаковым отпечатком: 1', null, 1, true) }
      const k = `${t.bookedAt}|${t.amountMinor}|${t.counterpartyId}|${t.type}`
      if ((loose.get(k) ?? 0) > 1 && !(t.dedupeHash && (hashes.get(t.dedupeHash) ?? 0) > 1)) add('POSSIBLE_DUP', monthOf(d), 'Операций с совпавшими временем, суммой и контрагентом: 1', null, 1, true)
    }
    if (act.filter((t) => t.isOpening).length > 1) add('MANY_OPENINGS', null, 'У счёта несколько начальных корректировок')
    for (const t of all) if (t.deletedAt && inRange(localDay(t))) add('DELETED', monthOf(localDay(t)), 'Операций, помеченных на удаление: 1', null, 1, true)

    // 5. Итог по месяцам и проверкам
    for (const c of cells) {
      let w: MonthStatus = 'ok'
      for (const i of issues) if (i.month === c.month && sevRank[i.severity] > sevRank[w]) w = i.severity
      c.status = w
    }
    issues.sort((a, b) => (a.month ?? '9999').localeCompare(b.month ?? '9999') || sevRank[b.severity] - sevRank[a.severity])
    out.push({
      accountId: id, name: acc.name, currency: acc.currencyKey.toUpperCase(), decimals: dec, movements, months: cells, firstStatementMonth: movements && firstDay ? monthOf(firstDay) : null, issues, todo: buildTodo(acc.name, issues),
      checks: CHECKS.map((c) => ({ ...c, count: issues.filter((i) => i.code === c.code).reduce((s, i) => s + i.count, 0) })),
    })
  }
  return { fromYear, toYear, rangeStart, rangeEnd, generatedAt: ctx.now().toISOString(), accounts: out }
}
