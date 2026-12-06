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

describe('процент услуги фирмы', () => {
  it('нормализация и округление', async () => {
    const { normalizePercent, serviceAmountMinor } = await import('../src/core')
    expect(normalizePercent(' −5,50 ')).toBe('-5.5')
    expect(normalizePercent('+3')).toBe('3')
    expect(normalizePercent('0')).toBeNull()
    expect(normalizePercent('')).toBeNull()
    expect(() => normalizePercent('101')).toThrow()
    expect(() => normalizePercent('abc')).toThrow()
    expect(serviceAmountMinor(10000, '-5')).toBe(-500)
    expect(serviceAmountMinor(10000, '3')).toBe(300)
    expect(serviceAmountMinor(1010, '-5')).toBe(-51)   // 50,5 → 51 (половина вверх)
    expect(serviceAmountMinor(1, '-5')).toBe(0)
    expect(serviceAmountMinor(100_000_000_000_000, '-12.3456')).toBe(-12_345_600_000_000)
  })

  it('минус: приход + fee; плюс: доп. приход; свой процент операции; не фирма и расход без услуги', async () => {
    const t = await setup()
    await t.storage.applyBatch({ put: { accounts: [{ ...(await t.storage.list('accounts')).find((a) => a.id === ID.space)!, id: 'firm1', key: 'firm1', type: 'firm', servicePercent: '-5' }] } } as never)
    const a = await createManualOperation(t.ctx, { accountId: 'firm1', direction: 'income', amountMinor: 10000 })
    expect(a.transaction.amountMinor).toBe(10000)
    expect(a.service).toMatchObject({ type: 'fee', amountMinor: -500, comment: 'Услуга −5%', accountId: 'firm1', bookedAt: a.transaction.bookedAt })
    expect(a.service!.tagId).not.toBeNull()
    const b = await createManualOperation(t.ctx, { accountId: 'firm1', direction: 'income', amountMinor: 10000, servicePercent: '3' })
    expect(b.service).toMatchObject({ type: 'income', amountMinor: 300 })
    const c = await createManualOperation(t.ctx, { accountId: 'firm1', direction: 'income', amountMinor: 10000, servicePercent: '0' })
    expect(c.service).toBeNull()
    const d = await createManualOperation(t.ctx, { accountId: 'firm1', direction: 'expense', amountMinor: 10000 })
    expect(d.service).toBeNull()
    const e = await createManualOperation(t.ctx, { accountId: ID.space, direction: 'income', amountMinor: 10000, servicePercent: '-5' })
    expect(e.service).toBeNull()
    expect(await t.storage.listTransactions({ accountId: 'firm1' })).toHaveLength(2 + 2 + 1 + 1)
    expect(await code(createManualOperation(t.ctx, { accountId: 'firm1', direction: 'income', amountMinor: 100, servicePercent: '500' }))).toBe('INVALID_FIELD')
  })
})
