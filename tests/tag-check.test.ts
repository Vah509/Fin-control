import { describe, expect, it } from 'vitest'
import { createManualOperation, listUntaggedOperations, setOperationTags } from '../src/core'
import { ID, setup } from './helpers'

describe('проверка тегов', () => {
  it('операция без тега находится, после проставления пропадает', async () => {
    const t = await setup()
    t.clock.t += 60_000
    const { transaction } = await createManualOperation(t.ctx, { accountId: ID.space, direction: 'expense', amountMinor: 500 })
    const before = await listUntaggedOperations(t.ctx)
    expect(before.operations.map((x) => x.id)).toContain(transaction.id)
    const tag = (await t.storage.list('tags')).find((x) => !x.archivedAt)
    if (!tag) return
    expect(await setOperationTags(t.ctx, [{ id: transaction.id, tagId: tag.id }])).toBe(1)
    const after = await listUntaggedOperations(t.ctx)
    expect(after.operations.map((x) => x.id)).not.toContain(transaction.id)
  })
})
