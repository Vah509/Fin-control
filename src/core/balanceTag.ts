// Служебный тег «Введение остатка»: ставится только корректировке, созданной формой «Ввести остаток».
import type { Tag } from '../data/types'
import type { CoreContext } from './context'
import { createTag, createTagGroup } from './tags'

export const BALANCE_TAG = 'Введение остатка'
const BALANCE_GROUP = 'Служебные'
const key = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

/** Находит (или создаёт в группе «Служебные») тег «Введение остатка». Архивный тег не используется. */
export async function ensureBalanceTag(ctx: CoreContext): Promise<Tag> {
  const [tags, groups] = await Promise.all([ctx.storage.list('tags'), ctx.storage.list('tagGroups')])
  const found = tags.find((t) => !t.archivedAt && key(t.name) === key(BALANCE_TAG))
  if (found) return found
  const group = groups.find((g) => key(g.name) === key(BALANCE_GROUP)) ?? await createTagGroup(ctx, { name: BALANCE_GROUP })
  return createTag(ctx, { groupId: group.id, name: BALANCE_TAG })
}
