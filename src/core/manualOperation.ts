// Ручной приход или расход по счёту: сумма, контрагент (существующий или новый), комментарий. Одна атомарная запись.
import type { Counterparty, Transaction } from '../data/types'
import type { CoreContext } from './context'
import { fail } from './errors'
import { makeKey } from './keys'
import { buildTransaction } from './transactions'

export interface ManualOperationInput {
  accountId: string
  direction: 'income' | 'expense'
  /** сумма в минимальных единицах, всегда больше нуля; знак ставится по direction */
  amountMinor: number
  /** ISO; по умолчанию сейчас */
  bookedAt?: string
  counterpartyId?: string | null
  /** создать нового контрагента (если с таким названием уже есть, берётся он); tagId = его тег по умолчанию */
  newCounterparty?: { name: string; tagId: string | null }
  comment?: string | null
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ')

export async function createManualOperation(ctx: CoreContext, input: ManualOperationInput): Promise<{ transaction: Transaction; counterparty: Counterparty | null; counterpartyCreated: boolean }> {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) fail('INVALID_AMOUNT', 'сумма должна быть больше нуля')
  if (input.counterpartyId && input.newCounterparty) fail('INVALID_FIELD', 'укажите либо существующего, либо нового контрагента')
  const comment = input.comment ? norm(input.comment) : ''
  if (comment.length > 500) fail('INVALID_FIELD', 'комментарий длиннее 500 символов')

  let counterparty: Counterparty | null = null
  let created = false
  const cps = await ctx.storage.list('counterparties')
  if (input.counterpartyId) {
    counterparty = cps.find((c) => c.id === input.counterpartyId) ?? fail('NOT_FOUND', 'контрагент не найден')
    if (counterparty.kind === 'own_account') fail('INVALID_FIELD', 'свой счёт выбирать нельзя: для переводов между своими счетами нужен другой ввод')
  } else if (input.newCounterparty) {
    const name = norm(input.newCounterparty.name)
    if (!name || name.length > 120) fail('INVALID_FIELD', 'название контрагента от 1 до 120 символов')
    const same = cps.find((c) => c.kind !== 'own_account' && norm(c.name).toLowerCase() === name.toLowerCase())
    if (same) counterparty = same
    else {
      const tagId = input.newCounterparty.tagId
      if (tagId) {
        const tag = (await ctx.storage.list('tags')).find((t) => t.id === tagId) ?? fail('NOT_FOUND', 'тег не найден')
        if (tag.archivedAt) fail('INVALID_FIELD', `тег «${tag.name}» в архиве`)
      }
      counterparty = { id: ctx.newId(), key: makeKey(name, cps.map((c) => c.key), 'cp'), name, kind: 'shop', accountId: null, defaultTagId: tagId, defaultPlanType: null }
      created = true
    }
  }

  const sign = input.direction === 'income' ? 1 : -1
  const transaction = await buildTransaction(ctx, {
    accountId: input.accountId, counterpartyId: counterparty?.id ?? null, source: 'manual', bookedAt: input.bookedAt ?? ctx.now().toISOString(),
    type: input.direction, amountMinor: sign * input.amountMinor, comment: comment || null,
  })
  await ctx.storage.applyBatch({ put: created && counterparty ? { counterparties: [counterparty], transactions: [transaction] } : { transactions: [transaction] } })
  return { transaction, counterparty, counterpartyCreated: created }
}
