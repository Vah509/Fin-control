import { describe, expect, it } from 'vitest'
import { setCounterpartyTags } from '../src/core'
import type { Counterparty, Tag } from '../src/data/types'
import { code, setup } from './helpers'

const cp = (id: string, kind: Counterparty['kind'], tag: string | null): Counterparty => ({ id, key: id, name: id, kind, accountId: null, defaultTagId: tag, defaultPlanType: null })
const tag = (id: string, archivedAt: string | null = null): Tag => ({ id, key: id, groupId: 'g1', name: id, sortOrder: 0, archivedAt } as unknown as Tag)

describe('смена тегов контрагентов', () => {
  it('одна запись: меняет, пропускает неизменённые, пишет журнал', async () => {
    const t = await setup()
    await t.storage.applyBatch({ put: { tags: [tag('t1'), tag('t2')], counterparties: [cp('c1', 'shop', 't1'), cp('c2', 'shop', null), cp('c3', 'shop', 't1')] } } as never)
    const n = await setCounterpartyTags(t.ctx, [{ counterpartyId: 'c1', tagId: 't2' }, { counterpartyId: 'c2', tagId: 't1' }, { counterpartyId: 'c3', tagId: 't1' }])
    expect(n).toBe(2)
    const cps = await t.storage.list('counterparties')
    expect(cps.find((c) => c.id === 'c1')!.defaultTagId).toBe('t2')
    expect(cps.find((c) => c.id === 'c2')!.defaultTagId).toBe('t1')
    expect(cps.find((c) => c.id === 'c3')!.defaultTagId).toBe('t1')
    expect((await t.storage.listAudit({})).filter((a) => a.action === 'counterparty_tag_changed')).toHaveLength(2)
    expect(await setCounterpartyTags(t.ctx, [{ counterpartyId: 'c1', tagId: null }])).toBe(1)
    expect(await setCounterpartyTags(t.ctx, [])).toBe(0)
  })

  it('отказы: свой счёт, архивный тег, чужой тег, дубль, не владелец; при отказе ничего не записано', async () => {
    const t = await setup()
    await t.storage.applyBatch({ put: { tags: [tag('t1'), tag('t9', '2026-01-01T00:00:00Z')], counterparties: [cp('c1', 'shop', 't1'), cp('own', 'own_account', null)] } } as never)
    expect(await code(setCounterpartyTags(t.ctx, [{ counterpartyId: 'own', tagId: 't1' }]))).toBe('INVALID_FIELD')
    expect(await code(setCounterpartyTags(t.ctx, [{ counterpartyId: 'c1', tagId: 't9' }]))).toBe('INVALID_FIELD')
    expect(await code(setCounterpartyTags(t.ctx, [{ counterpartyId: 'c1', tagId: 'нет' }]))).toBe('NOT_FOUND')
    expect(await code(setCounterpartyTags(t.ctx, [{ counterpartyId: 'нет', tagId: 't1' }]))).toBe('NOT_FOUND')
    expect(await code(setCounterpartyTags(t.ctx, [{ counterpartyId: 'c1', tagId: null }, { counterpartyId: 'c1', tagId: 't1' }]))).toBe('INVALID_FIELD')
    expect(await code(setCounterpartyTags({ ...t.ctx, actor: { userId: 'u2', isOwner: false } }, [{ counterpartyId: 'c1', tagId: null }]))).toBe('FORBIDDEN')
    expect((await t.storage.list('counterparties')).find((c) => c.id === 'c1')!.defaultTagId).toBe('t1')
  })
})
