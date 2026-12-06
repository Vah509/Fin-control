// Встраивание документов выписок в учёт (docs/STATEMENT-DOCS.md, этап 2): по кнопке, по одному счёту документа.
// Каждая строка пишется только на свой счёт выписки: приход (income) или расход (expense), контрагент из строки (для переводов между своими
// счетами это контрагент «свой счёт»). Парных записей на второй счёт нет (решение владельца 28.11.2026), чтобы остаток счёта шёл по его выписке
// и не было дублей. Строки-дубли (duplicateOf) и строки, уже имеющие операцию в учёте, пропускаются. Остатки начала и конца периода
// записываются в balance_periods (точки отсчёта). Правки операций (row_marks) подставляются по ключу строки.
import type { Account, BalancePeriod, StatementDocAccount, StatementDocRow, Transaction } from '../data/types'
import { auditEntry } from './audit'
import type { CoreContext } from './context'
import { fail } from './errors'
import { assertUnlocked } from './locks'
import { reconcileAdjustments } from './adjustments'
import { checkTransactionShape } from './transactions'

export interface BuildResult { created: number; duplicates: number; rows: number; notes: string[] }

export async function buildStatementAccountIntoLedger(ctx: CoreContext, statementAccountId: string): Promise<BuildResult> {
  if (!ctx.actor.isOwner) fail('FORBIDDEN', 'встраивать выписки может только владелец')
  const s = ctx.storage
  const sa = (await s.list('statementAccounts')).find((a) => a.id === statementAccountId) ?? fail('NOT_FOUND', 'счёт выписки не найден')
  if (sa.builtInAt) fail('INVALID_FIELD', 'эта часть выписки уже встроена в учёт')
  const accounts = await s.list('accounts')
  const acc = accounts.find((a) => a.id === sa.accountId) ?? fail('NOT_FOUND', 'счёт не найден в базе')
  if (acc.archivedAt) fail('ACCOUNT_ARCHIVED', `счёт «${acc.name}» архивный`)
  const allRows = (await s.list('statementRows')).filter((r) => r.statementAccountId === sa.id).sort((a, b) => a.n - b.n)
  const cps = await s.list('counterparties')
  const marks = new Map((await s.list('rowMarks')).map((m) => [`${m.accountId}|${m.rowKey}`, m]))
  const now = ctx.now().toISOString()
  const all = await s.listTransactions({})
  const linked = new Set(all.filter((t) => t.statementRowId && !t.deletedAt).map((t) => t.statementRowId as string))
  const rows = allRows.filter((r) => !r.duplicateOf && !linked.has(r.id))
  const duplicates = allRows.length - rows.length
  const put: Transaction[] = []
  const touched = new Map<string, { acc: Account; at: string }>()
  let created = 0

  const touch = (a: Account, at: string) => { const e = touched.get(a.id); if (!e || at < e.at) touched.set(a.id, { acc: a, at }) }
  const mk = (a: Account, r: StatementDocRow, type: Transaction['type'], amountMinor: number, counterpartyId: string | null, transferId: string | null, linked: boolean, desc: string): Transaction => {
    const m = marks.get(`${r.accountId}|${r.rowKey}`)
    const t: Transaction = {
      id: ctx.newId(), accountId: a.id, counterpartyId, importId: null, source: 'import', bookedAt: r.bookedAt, type, amountMinor, currencyKey: a.currencyKey,
      originalAmountMinor: null, originalCurrencyKey: null, tagId: linked ? (m?.tagId ?? null) : null, planType: linked ? (m?.planType ?? null) : null,
      comment: linked ? (m?.comment ?? null) : null, transferId, dedupeHash: null, deletedAt: null, isOpening: false, raw: { n: r.n, description: desc },
      createdBy: ctx.actor.userId, createdAt: now, updatedAt: now, statementRowId: linked ? r.id : null,
    }
    checkTransactionShape(t, a)
    touch(a, r.bookedAt)
    return t
  }

  for (const r of rows) {
    const cp = r.counterpartyId ? (cps.find((c) => c.id === r.counterpartyId) ?? null) : null
    if (r.amountMinor !== 0) {   // строка только с комиссией банка: основной операции нет
      put.push(mk(acc, r, r.amountMinor > 0 ? 'income' : 'expense', r.amountMinor, cp?.id ?? null, null, true, r.description))
      created++
    }
    if (r.feeMinor !== 0) {
      put.push(mk(acc, r, r.feeMinor < 0 ? 'fee' : 'income', r.feeMinor, null, null, true, `Комиссия за операцию №${r.n}`))
      created++
    }
  }
  for (const { acc: a, at } of touched.values()) await assertUnlocked(ctx, a, at)

  // точки отсчёта: период остатков этого счёта выписки (если остатков нет, как у ручного ввода, период не создаётся)
  const periods: BalancePeriod[] = []
  const existing = (await s.list('balancePeriods')).find((p) => p.accountId === acc.id && p.status === 'active' && p.periodStart === sa.periodStart && p.periodEnd === sa.periodEnd)
  if (sa.periodStart && sa.periodEnd && sa.openingMinor !== null && sa.closingMinor !== null && !existing) {
    periods.push({ id: ctx.newId(), accountId: acc.id, periodStart: sa.periodStart, periodEnd: sa.periodEnd, openingMinor: sa.openingMinor, closingMinor: sa.closingMinor,
      source: 'statement', ref: sa.id, status: 'active', note: 'выписка', createdBy: ctx.actor.userId, createdAt: now })
  }
  const nextSa: StatementDocAccount = { ...sa, builtInAt: now }
  await s.applyBatch({
    put: { transactions: put, statementAccounts: [nextSa], ...(periods.length ? { balancePeriods: periods } : {}) },
    audit: [auditEntry(ctx, 'statement_built_in', { tableName: 'statement_accounts', recordId: sa.id, details: { created, duplicates, rows: rows.length } })],
  })
  const notes = await reconcileAdjustments(ctx, acc.id)
  return { created, duplicates, rows: rows.length, notes }
}

/** Убрать часть выписки из учёта: удаляются её операции и авто-пары (не присвоенные строкам других выписок), период остатков помечается ошибочным. */
export async function removeStatementAccountFromLedger(ctx: CoreContext, statementAccountId: string): Promise<{ removed: number; notes: string[] }> {
  if (!ctx.actor.isOwner) fail('FORBIDDEN', 'убирать выписки из учёта может только владелец')
  const s = ctx.storage
  const sa = (await s.list('statementAccounts')).find((a) => a.id === statementAccountId) ?? fail('NOT_FOUND', 'счёт выписки не найден')
  if (!sa.builtInAt) fail('INVALID_FIELD', 'эта часть выписки не встроена в учёт')
  const rowIds = new Set((await s.list('statementRows')).filter((r) => r.statementAccountId === sa.id).map((r) => r.id))
  const all = await s.listTransactions({})
  const own = all.filter((t) => t.statementRowId && rowIds.has(t.statementRowId))
  const transferIds = new Set(own.map((t) => t.transferId).filter((x): x is string => !!x))
  const partners = all.filter((t) => !t.statementRowId && t.transferId && transferIds.has(t.transferId))
  const drop = [...own, ...partners]
  const accounts = await s.list('accounts')
  const byAcc = new Map<string, string>()
  for (const t of drop) { const e = byAcc.get(t.accountId); if (!e || t.bookedAt < e) byAcc.set(t.accountId, t.bookedAt) }
  for (const [id, at] of byAcc) await assertUnlocked(ctx, accounts.find((a) => a.id === id)!, at)
  const periods = (await s.list('balancePeriods')).filter((p) => p.ref === sa.id && p.status === 'active').map((p) => ({ ...p, status: 'invalid' as const }))
  await s.applyBatch({
    deleteTransactionIds: drop.map((t) => t.id),
    put: { statementAccounts: [{ ...sa, builtInAt: null }], ...(periods.length ? { balancePeriods: periods } : {}) },
    audit: [auditEntry(ctx, 'statement_removed_from_ledger', { tableName: 'statement_accounts', recordId: sa.id, details: { removed: drop.length } })],
  })
  const notes = await reconcileAdjustments(ctx, sa.accountId)
  return { removed: drop.length, notes }
}
