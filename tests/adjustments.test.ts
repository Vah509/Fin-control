import { describe, expect, it } from 'vitest'
import { GAP_COMMENT, reconcileAdjustments, saveEnteredBalance, setOpeningBalance } from '../src/core'
import type { BalancePeriod } from '../src/data/types'
import { ID, setup } from './helpers'

const per = (id: string, s: string, e: string, o: number, c: number): BalancePeriod =>
  ({ id, accountId: ID.space, periodStart: s, periodEnd: e, openingMinor: o, closingMinor: c, source: 'statement', ref: null, status: 'active', note: null, createdBy: null, createdAt: '2026-11-01T00:00:00Z' })
const put = (t: Awaited<ReturnType<typeof setup>>, p: Record<string, unknown[]>) => t.storage.applyBatch({ put: p } as never)
const adjs = async (t: Awaited<ReturnType<typeof setup>>) => (await t.storage.listTransactions({ accountId: ID.space })).filter((x) => x.type === 'adjustment')

describe('корректировки', () => {
  it('разрыв между выписками закрывается корректировкой и убирается, когда выписка за него загружена', async () => {
    const t = await setup()
    await put(t, { balancePeriods: [per('p1', '2026-07-01', '2026-07-31', 100000, 90000), per('p2', '2026-10-01', '2026-10-31', 95000, 95000)] })
    const n = await reconcileAdjustments(t.ctx, ID.space)
    expect(n).toHaveLength(1); expect(n[0]).toContain('Создана корректировка')
    const a = await adjs(t)
    expect(a).toHaveLength(1); expect(a[0]).toMatchObject({ amountMinor: 5000, comment: GAP_COMMENT, isOpening: false })
    expect(a[0]!.tagId).not.toBeNull()
    expect(await reconcileAdjustments(t.ctx, ID.space)).toEqual([])
    await put(t, { balancePeriods: [per('p3', '2026-08-01', '2026-09-30', 90000, 95000)] })
    const n2 = await reconcileAdjustments(t.ctx, ID.space)
    expect(n2).toHaveLength(1); expect(n2[0]).toContain('удалена')
    expect(await adjs(t)).toHaveLength(0)
  })

  it('начальный остаток пересчитывается под первую выписку и удаляется внутри её периода', async () => {
    const t = await setup()
    await setOpeningBalance(t.ctx, { accountId: ID.space, date: '2026-06-01', balanceMinor: 50000 })
    await put(t, { balancePeriods: [per('p1', '2026-07-01', '2026-07-31', 60000, 60000)] })
    const n = await reconcileAdjustments(t.ctx, ID.space)
    expect(n[0]).toContain('пересчитан')
    expect((await adjs(t))[0]!.amountMinor).toBe(60000)
    expect((await adjs(t))[0]!.tagId).not.toBeNull()
    const r = await setOpeningBalance(t.ctx, { accountId: ID.space, date: '2026-07-10', balanceMinor: 1000 })
    expect(r.transaction).toBeNull(); expect(r.notes[0]).toContain('удалена')
    expect(await adjs(t)).toHaveLength(0)
  })

  it('без выписок корректировки не трогаются; ввод остатка корректировок не создаёт', async () => {
    const t = await setup()
    await setOpeningBalance(t.ctx, { accountId: ID.space, date: '2026-06-01', balanceMinor: 50000 })
    expect(await reconcileAdjustments(t.ctx, ID.space)).toEqual([])
    await saveEnteredBalance(t.ctx, { accountId: ID.space, date: '2026-12-01', balanceMinor: 123 })
    expect(await adjs(t)).toHaveLength(1)
    await expect(setOpeningBalance(t.ctx, { accountId: ID.space, date: '2026-06-01', balanceMinor: 0 })).rejects.toThrow()
  })
})
