// Проверка пустых тегов: контрагенты без тега и операции без тега (свой тег операции или тег контрагента по умолчанию).
import type { Counterparty, Transaction } from '../data/types'
import { auditEntry } from './audit'
import type { CoreContext } from './context'
import { fail } from './errors'
import { assertUnlocked } from './locks'

export async function listUntaggedOperations(ctx: CoreContext): Promise<{ operations: Transaction[]; counterparties: Counterparty[] }> {
  const [txs, cps] = await Promise.all([ctx.storage.listTransactions({}), ctx.storage.list('counterparties')])
  const cpById = new Map(cps.map((c) => [c.id, c]))
  const operations = txs
    .filter((t) => !t.deletedAt && !t.isOpening && t.type !== 'transfer' && t.type !== 'adjustment')
    .filter((t) => !t.tagId && !(t.counterpartyId && cpById.get(t.counterpartyId)?.defaultTagId))
    .sort((a, b) => (a.bookedAt < b.bookedAt ? 1 : -1))
  return { operations, counterparties: cps.filter((c) => c.kind !== 'own_account' && !c.defaultTagId) }
}

/** Проставляет теги операциям (только владелец; закрытый период нельзя). Возвращает число изменённых. */
export async function setOperationTags(ctx: CoreContext, changes: { id: string; tagId: string }[]): Promise<number> {
  if (!ctx.actor.isOwner) fail('FORBIDDEN', 'менять теги может только владелец')
  if (changes.length === 0) return 0
  const [txs, accounts, tags] = await Promise.all([ctx.storage.listTransactions({}), ctx.storage.list('accounts'), ctx.storage.list('tags')])
  const byId = new Map(txs.map((t) => [t.id, t])), accById = new Map(accounts.map((a) => [a.id, a]))
  const put: Transaction[] = [], audit = []
  for (const ch of changes) {
    const old = byId.get(ch.id) ?? fail('NOT_FOUND', 'операция не найдена')
    if (!tags.some((t) => t.id === ch.tagId && !t.archivedAt)) fail('NOT_FOUND', 'тег не найден или в архиве')
    await assertUnlocked(ctx, accById.get(old.accountId) ?? fail('NOT_FOUND', 'счёт не найден'), old.bookedAt)
    const n: Transaction = { ...old, tagId: ch.tagId }
    put.push(n)
    audit.push(auditEntry(ctx, 'transaction_tag_changed', { tableName: 'transactions', recordId: old.id, oldData: { tagId: old.tagId } as never, newData: { tagId: n.tagId } as never }))
  }
  await ctx.storage.applyBatch({ put: { transactions: put }, audit })
  return put.length
}
