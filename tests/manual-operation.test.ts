import { describe, expect, it } from 'vitest'
import { createManualOperation } from '../src/core'
import type { Counterparty, Tag } from '../src/data/types'
import { ID, code, setup } from './helpers'

const cp = (id: string, name: string, kind: Counterparty['kind'] = 'shop', tag: string | null = null): Counterparty => ({ id, key: id, name, kind, accountId: null, defaultTagId: tag, defaultPlanType: null })
const tag = (id: string, archivedAt: string | null = null) => ({ id, key: id, groupId: 'g1', name: id, sortOrder: 0, archivedAt }) as unknown as Tag

describe('ручной приход и расход', () => {
  it('знак по направлению, ручной источник, комментарий очищается', async () => {
    const t = await setup()
    const e = await createManualOperation(t.ctx, { accountId: ID.space, direction: 'expense', amountMinor: 1250, comment: '  кофе   с собой ' })
    expect(e.transaction).toMatchObject({ type: 'expense', amountMinor: -1250, source: 'manual', comment: 'кофе с собой', counterpartyId: null, currencyKey: 'eur' })
    const i = await createManualOperation(t.ctx, { accountId: ID.space, direction: 'income', amountMinor: 500 })
    expect(i.transaction).toMatchObject({ type: 'income', amountMinor: 500 })
    expect(await t.storage.listTransactions({ accountId: ID.space })).toHaveLength(2)
  })

  it('новый контрагент создаётся с тегом; тот же по названию не дублируется', async () => {
    const t = await setup()
    await t.storage.applyBatch({ put: { tags: [tag('t1'), tag('t9', '2026-01-01T00:00:00Z')] } } as never)
    const a = await createManualOperation(t.ctx, { accountId: ID.space, direction: 'expense', amountMinor: 100, newCounterparty: { name: ' Lidl  Dakuje ', tagId: 't1' } })
    expect(a.counterpartyCreated).toBe(true)
    expect(a.counterparty).toMatchObject({ name: 'Lidl Dakuje', defaultTagId: 't1', kind: 'shop' })
    expect(a.transaction.tagId).toBeNull()
    const b = await createManualOperation(t.ctx, { accountId: ID.space, direction: 'expense', amountMinor: 100, newCounterparty: { name: 'lidl dakuje', tagId: null } })
    expect(b.counterpartyCreated).toBe(false)
    expect(b.transaction.counterpartyId).toBe(a.counterparty!.id)
    expect((await t.storage.list('counterparties')).filter((c) => c.name === 'Lidl Dakuje')).toHaveLength(1)
    expect(await code(createManualOperation(t.ctx, { accountId: ID.space, direction: 'expense', amountMinor: 100, newCounterparty: { name: 'Новый', tagId: 't9' } }))).toBe('INVALID_FIELD')
  })

  it('существующий контрагент подтягивается; свой счёт нельзя', async () => {
    const t = await setup()
    await t.storage.applyBatch({ put: { counterparties: [cp('c1', 'Магазин', 'shop', null), cp('own', 'Мой счёт', 'own_account')] } } as never)
    expect((await createManualOperation(t.ctx, { accountId: ID.space, direction: 'expense', amountMinor: 100, counterpartyId: 'c1' })).transaction.counterpartyId).toBe('c1')
    expect(await code(createManualOperation(t.ctx, { accountId: ID.space, direction: 'expense', amountMinor: 100, counterpartyId: 'own' }))).toBe('INVALID_FIELD')
    expect(await code(createManualOperation(t.ctx, { accountId: ID.space, direction: 'expense', amountMinor: 100, counterpartyId: 'нет' }))).toBe('NOT_FOUND')
    expect(await code(createManualOperation(t.ctx, { accountId: ID.space, direction: 'expense', amountMinor: 100, counterpartyId: 'c1', newCounterparty: { name: 'x', tagId: null } }))).toBe('INVALID_FIELD')
  })

  it('отказы: сумма, длинный комментарий, нет счёта; при отказе ничего не записано', async () => {
    const t = await setup()
    for (const amountMinor of [0, -5, 1.5]) expect(await code(createManualOperation(t.ctx, { accountId: ID.space, direction: 'income', amountMinor }))).toBe('INVALID_AMOUNT')
    expect(await code(createManualOperation(t.ctx, { accountId: ID.space, direction: 'income', amountMinor: 1, comment: 'я'.repeat(501) }))).toBe('INVALID_FIELD')
    expect(await code(createManualOperation(t.ctx, { accountId: 'нет', direction: 'income', amountMinor: 1, newCounterparty: { name: 'Не должен создаться', tagId: null } }))).toBe('NOT_FOUND')
    expect((await t.storage.list('counterparties')).some((c) => c.name === 'Не должен создаться')).toBe(false)
    expect(await t.storage.listTransactions({})).toHaveLength(0)
  })
})
