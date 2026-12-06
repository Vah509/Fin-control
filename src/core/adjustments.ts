// Корректировки (adjustment): порядок и пересчёт (решение владельца 05.12.2026, docs/ADJUSTMENTS.md).
// Нужны только для начального остатка счёта и для разрыва между выписками, загруженными не по порядку. Выписка всегда приоритетнее:
// корректировка внутри периода выписки удаляется, начальная перед первой выпиской и корректировка разрыва пересчитываются.
// Ввод остатка (контрольная точка) корректировок не создаёт.
import type { Account, Transaction } from '../data/types'
import { auditEntry } from './audit'
import { ensureBalanceTag } from './balanceTag'
import type { CoreContext } from './context'
import { fail } from './errors'
import { accountTimeZone, assertUnlocked } from './locks'
import { formatMinor } from './money'
import { addDays, assertDate, iso, localDateOf, startOfLocalDayMs } from './time'
import { buildTransaction, transactionAudit } from './transactions'

export const OPENING_COMMENT = 'Начальный остаток'
export const GAP_COMMENT = 'Неучтённая разница между выписками'

const isAdj = (t: Transaction) => t.type === 'adjustment' && !t.deletedAt && !t.statementRowId
const ru = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`

async function loadAccount(ctx: CoreContext, id: string): Promise<Account> {
  return (await ctx.storage.list('accounts')).find((a) => a.id === id) ?? fail('NOT_FOUND', 'счёт не найден')
}

export interface OpeningInput { accountId: string; date: string; balanceMinor: number }

/** Создаёт или меняет начальный остаток счёта (корректировка на начало дня). Если дата внутри периода выписки, выписка приоритетнее. */
export async function setOpeningBalance(ctx: CoreContext, input: OpeningInput): Promise<{ transaction: Transaction | null; notes: string[] }> {
  assertDate(input.date)
  if (!Number.isInteger(input.balanceMinor) || input.balanceMinor === 0) fail('INVALID_FIELD', 'начальный остаток не может быть нулём')
  const account = await loadAccount(ctx, input.accountId)
  const tz = await accountTimeZone(ctx, account)
  const atMs = startOfLocalDayMs(input.date, tz)
  const ops = await ctx.storage.listTransactions({ accountId: account.id })
  if (ops.some((t) => !t.isOpening && Date.parse(t.bookedAt) < atMs)) fail('INVALID_FIELD', 'у счёта есть операции раньше этой даты: начальный остаток должен быть самым ранним')
  const old = ops.find((t) => t.isOpening)
  let tx: Transaction
  if (old) {
    await assertUnlocked(ctx, account, old.bookedAt)
    tx = { ...old, bookedAt: iso(atMs), amountMinor: input.balanceMinor, updatedAt: ctx.now().toISOString() }
    await assertUnlocked(ctx, account, tx.bookedAt)
    await ctx.storage.applyBatch({ put: { transactions: [tx] }, audit: [transactionAudit(ctx, 'opening_updated', tx, old)] })
  } else {
    const tag = await ensureBalanceTag(ctx)
    tx = await buildTransaction(ctx, { accountId: account.id, bookedAt: iso(atMs), type: 'adjustment', amountMinor: input.balanceMinor, isOpening: true, comment: OPENING_COMMENT, tagId: tag.id }, account)
    await ctx.storage.applyBatch({ put: { transactions: [tx] }, audit: [transactionAudit(ctx, 'opening_created', tx)] })
  }
  const notes = await reconcileAdjustments(ctx, account.id)
  const alive = (await ctx.storage.getTransaction(tx.id))
  return { transaction: alive && !alive.deletedAt ? alive : null, notes }
}

interface Iv { start: string; end: string; first: { opening: number }; last: { closing: number } }

/** Приводит корректировки счёта в соответствие с выписками. Возвращает сообщения о сделанных изменениях. Без выписок ничего не меняет. */
export async function reconcileAdjustments(ctx: CoreContext, accountId: string): Promise<string[]> {
  const s = ctx.storage
  const acc = await loadAccount(ctx, accountId)
  const tz = await accountTimeZone(ctx, acc)
  const cur = (await s.list('currencies')).find((c) => c.key === acc.currencyKey)
  const fm = (n: number) => `${n > 0 ? '+' : ''}${formatMinor(n, cur?.decimals ?? 2)} ${cur?.code ?? acc.currencyKey.toUpperCase()}`
  const periods = (await s.list('balancePeriods')).filter((p) => p.accountId === acc.id && p.status === 'active' && p.source === 'statement')
    .sort((a, b) => a.periodStart.localeCompare(b.periodStart) || a.createdAt.localeCompare(b.createdAt))
  if (!periods.length) return []

  // непрерывные отрезки покрытия выписками; открытие берётся у выписки с самым ранним началом, закрытие у выписки с самым поздним концом
  const merged: Iv[] = []
  for (const p of periods) {
    const l = merged[merged.length - 1]
    if (l && p.periodStart <= addDays(l.end, 1)) {
      if (p.periodEnd > l.end) { l.end = p.periodEnd; l.last = { closing: p.closingMinor } }
    } else merged.push({ start: p.periodStart, end: p.periodEnd, first: { opening: p.openingMinor }, last: { closing: p.closingMinor } })
  }
  const txs = await s.listTransactions({ accountId: acc.id })
  const day = (t: Transaction) => localDateOf(Date.parse(t.bookedAt), tz)
  const now = ctx.now().toISOString()
  const notes: string[] = []
  const put: Transaction[] = []
  const audit: ReturnType<typeof auditEntry>[] = []
  const gone = new Set<string>()

  const change = async (old: Transaction, next: Transaction, action: string, note: string) => {
    try { await assertUnlocked(ctx, acc, old.bookedAt); await assertUnlocked(ctx, acc, next.bookedAt) } catch { notes.push(`Не изменена (период закрыт): ${note}`); return false }
    put.push(next); audit.push(transactionAudit(ctx, action, next, old)); notes.push(note); return true
  }
  const drop = async (t: Transaction, note: string) => {
    if (await change(t, { ...t, deletedAt: now, updatedAt: now }, 'adjustment_deleted_by_statement', note)) gone.add(t.id)
  }

  // 1. корректировки внутри выписок удаляются
  for (const t of txs.filter(isAdj)) {
    const d = day(t)
    if (merged.some((i) => d >= i.start && d <= i.end)) await drop(t, `Корректировка ${fm(t.amountMinor)} от ${ru(d)} удалена: период покрыт выпиской.`)
  }
  const left = () => txs.filter((t) => !gone.has(t.id) && !put.some((p) => p.id === t.id && p.deletedAt))

  // 2. начальный остаток перед первой выпиской подгоняется под её остаток начала
  const first = merged[0]!
  const opening = left().find((t) => isAdj(t) && t.isOpening)
  if (opening && day(opening) < first.start) {
    const others = left().filter((t) => t.id !== opening.id && day(t) < first.start).reduce((x, t) => x + t.amountMinor, 0)
    const target = first.first.opening - others
    if (target === 0) await drop(opening, `Начальный остаток ${fm(opening.amountMinor)} удалён: выписка с ${ru(first.start)} начинается с него.`)
    else if (target !== opening.amountMinor) {
      await change(opening, { ...opening, amountMinor: target, updatedAt: now }, 'opening_recalculated_by_statement',
        `Начальный остаток пересчитан: было ${fm(opening.amountMinor)}, стало ${fm(target)} (по выписке с ${ru(first.start)}).`)
    }
  }

  // 3. разрывы между выписками закрываются корректировкой «Неучтённая разница между выписками»
  for (let i = 0; i + 1 < merged.length; i++) {
    const A = merged[i]!, B = merged[i + 1]!
    const g0 = addDays(A.end, 1), g1 = addDays(B.start, -1)
    const inGap = (t: Transaction) => day(t) >= g0 && day(t) <= g1
    const mine = left().filter((t) => isAdj(t) && !t.isOpening && t.comment === GAP_COMMENT && inGap(t))
    const opsSum = left().filter((t) => inGap(t) && !mine.includes(t)).reduce((x, t) => x + t.amountMinor, 0)
    const need = B.first.opening - (A.last.closing + opsSum)
    const what = `разрыв между выписками ${ru(A.end)} и ${ru(B.start)}`
    const [keep, ...extra] = mine
    for (const t of extra) await drop(t, `Лишняя корректировка ${fm(t.amountMinor)} от ${ru(day(t))} удалена.`)
    if (need === 0) { if (keep) await drop(keep, `Корректировка ${fm(keep.amountMinor)} от ${ru(day(keep))} удалена: ${what} закрыт.`); continue }
    if (keep) { if (keep.amountMinor !== need) await change(keep, { ...keep, amountMinor: need, updatedAt: now }, 'adjustment_recalculated_by_statement', `Корректировка разрыва пересчитана: было ${fm(keep.amountMinor)}, стало ${fm(need)} (${what}).`); continue }
    try {
      const tag = await ensureBalanceTag(ctx)
      const t = await buildTransaction(ctx, { accountId: acc.id, bookedAt: iso(startOfLocalDayMs(g0, tz)), type: 'adjustment', amountMinor: need, comment: GAP_COMMENT, tagId: tag.id }, acc)
      put.push(t); audit.push(transactionAudit(ctx, 'adjustment_created', t)); notes.push(`Создана корректировка ${fm(need)} от ${ru(g0)}: ${what}. Загрузите выписку за пропущенные даты, корректировка пересчитается.`)
    } catch { notes.push(`Не создана (период закрыт): корректировка ${fm(need)} за ${what}.`) }
  }
  if (put.length) await s.applyBatch({ put: { transactions: put }, audit })
  return notes
}

/** Пересчитывает корректировки у всех счетов (или указанных): [{ счёт, сообщения }]. */
export async function reconcileAllAdjustments(ctx: CoreContext, accountIds?: string[]): Promise<{ accountId: string; name: string; notes: string[] }[]> {
  if (!ctx.actor.isOwner) fail('FORBIDDEN', 'пересчитывать корректировки может только владелец')
  const out: { accountId: string; name: string; notes: string[] }[] = []
  for (const a of await ctx.storage.list('accounts')) {
    if (accountIds && !accountIds.includes(a.id)) continue
    const notes = await reconcileAdjustments(ctx, a.id)
    if (notes.length) out.push({ accountId: a.id, name: a.name, notes })
  }
  return out
}
