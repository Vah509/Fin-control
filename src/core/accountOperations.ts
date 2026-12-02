// Список операций счёта: бесконечная прокрутка курсором (0.2.54). Без периода и без номера страницы.
import type { Transaction } from '../data/types'
import type { CoreContext } from './context'

export const OPERATIONS_PAGE_SIZE = 50

/** Курсор: позиция последней показанной операции. */
export interface OperationsCursor { bookedAt: string; id: string }
export interface OperationsPage { items: Transaction[]; next: OperationsCursor | null }

/** Следующая страница операций счёта: строго старше курсора, от новых к старым. Помеченные на удаление не показываются. */
export async function listAccountOperations(ctx: CoreContext, accountId: string, cursor: OperationsCursor | null = null, size = OPERATIONS_PAGE_SIZE): Promise<OperationsPage> {
  const got = await ctx.storage.listTransactions({ accountId, limit: size + 1, ...(cursor ? { before: cursor } : {}) })
  const items = got.slice(0, size)
  const last = items[items.length - 1]
  return { items, next: got.length > size && last ? { bookedAt: last.bookedAt, id: last.id } : null }
}
