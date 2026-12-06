// Служебные теги группы «Служебные»: «Введение остатка» (корректировки) и «Комиссия фирмы» (удержание услуги фирмы). Назначаются автоматически.
import type { Tag } from '../data/types'
import type { CoreContext } from './context'
import { createTag, createTagGroup } from './tags'

export const BALANCE_TAG = 'Введение остатка'
export const FIRM_FEE_TAG = 'Комиссия фирмы'
export const TRANSFER_TAG = 'Перевод между своими'
const BALANCE_GROUP = 'Служебные'
const key = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

/** Находит (или создаёт в группе «Служебные») служебный тег по имени. Архивный тег не используется. */
export async function ensureServiceTag(ctx: CoreContext, name: string): Promise<Tag> {
  const [tags, groups] = await Promise.all([ctx.storage.list('tags'), ctx.storage.list('tagGroups')])
  const found = tags.find((t) => !t.archivedAt && key(t.name) === key(name))
  if (found) return found
  const group = groups.find((g) => key(g.name) === key(BALANCE_GROUP)) ?? await createTagGroup(ctx, { name: BALANCE_GROUP })
  return createTag(ctx, { groupId: group.id, name })
}
export const ensureBalanceTag = (ctx: CoreContext) => ensureServiceTag(ctx, BALANCE_TAG)
export const ensureFirmFeeTag = (ctx: CoreContext) => ensureServiceTag(ctx, FIRM_FEE_TAG)
export const ensureTransferTag = (ctx: CoreContext) => ensureServiceTag(ctx, TRANSFER_TAG)
