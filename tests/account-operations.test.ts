import { describe, expect, it } from 'vitest'
import { createManualOperation, listAccountOperations, OPERATIONS_PAGE_SIZE } from '../src/core'
import { ID, setup } from './helpers'

async function fill(t: Awaited<ReturnType<typeof setup>>, n: number, accountId = ID.space) {
  for (let i = 0; i < n; i++) {
    t.clock.t += 60_000
    await createManualOperation(t.ctx, { accountId, direction: i % 2 ? 'income' : 'expense', amountMinor: 100 + i })
  }
}

describe('операции счёта: подгрузка курсором', () => {
  it('страницы от новых к старым, без пропусков и повторов, курсор null в конце', async () => {
    const t = await setup()
    await fill(t, 7)
    const ids: string[] = []
    let cur = null as Awaited<ReturnType<typeof listAccountOperations>>['next']
    let pages = 0
    do {
      const p = await listAccountOperations(t.ctx, ID.space, cur, 3)
      ids.push(...p.items.map((x) => x.id))
      cur = p.next; pages++
    } while (cur)
    expect(pages).toBe(3)
    expect(new Set(ids).size).toBe(7)
    const all = (await t.storage.listTransactions({ accountId: ID.space })).map((x) => x.id).reverse()
    expect(ids).toEqual(all)
  })

  it('ровно размер страницы: следующей страницы нет; пустой счёт', async () => {
    const t = await setup()
    await fill(t, 3)
    expect((await listAccountOperations(t.ctx, ID.space, null, 3)).next).toBeNull()
    const e = await listAccountOperations(t.ctx, ID.cashUah, null, 3)
    expect(e.items).toEqual([]); expect(e.next).toBeNull()
  })

  it('одинаковое время: порядок по id, ничего не теряется на границе страниц; чужой счёт не мешает', async () => {
    const t = await setup()
    for (let i = 0; i < 5; i++) await createManualOperation(t.ctx, { accountId: ID.space, direction: 'expense', amountMinor: 100 + i, bookedAt: '2026-11-01T10:00:00.000Z' } as never)
    await fill(t, 2, ID.cashUah)
    const a = await listAccountOperations(t.ctx, ID.space, null, 2)
    const b = await listAccountOperations(t.ctx, ID.space, a.next, 2)
    const c = await listAccountOperations(t.ctx, ID.space, b.next, 2)
    const ids = [...a.items, ...b.items, ...c.items].map((x) => x.id)
    expect(new Set(ids).size).toBe(5)
    expect(c.next).toBeNull()
  })

  it('помеченные на удаление не показываются; размер по умолчанию 50', async () => {
    const t = await setup()
    await fill(t, 2)
    const [x] = await t.storage.listTransactions({ accountId: ID.space })
    await t.storage.applyBatch({ put: { transactions: [{ ...x!, deletedAt: '2026-11-09T10:00:00.000Z' }] } } as never)
    expect((await listAccountOperations(t.ctx, ID.space)).items).toHaveLength(1)
    expect(OPERATIONS_PAGE_SIZE).toBe(50)
  })
})
