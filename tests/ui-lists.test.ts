import { describe, expect, it } from 'vitest'
import { monthTitle } from '../src/ui/screens/AccountOperations'
import { groupDocumentsByBank } from '../src/ui/screens/Statements'
import type { StatementDocument } from '../src/data/types'

const doc = (id: string, bank: string, periodEnd: string | null, createdAt = '2026-12-01T00:00:00Z') => ({ id, bank, periodEnd, createdAt }) as unknown as StatementDocument

describe('списки интерфейса', () => {
  it('месяц операции', () => { expect(monthTitle('2026-11-27T10:00:00Z')).toBe('ноябрь 2026') })
  it('выписки: банки по алфавиту, внутри свежие сверху', () => {
    const g = groupDocumentsByBank([doc('a', 'slsp', '2026-04-30'), doc('b', 'monobank', '2026-01-31'), doc('c', 'slsp', '2026-10-31'), doc('d', 'privat', '2026-02-28')])
    expect(g.map((x) => x.title)).toEqual(['ПриватБанк', 'monobank', 'Slovenská sporiteľňa'])
    expect(g[2]!.docs.map((d) => d.id)).toEqual(['c', 'a'])
  })
})
