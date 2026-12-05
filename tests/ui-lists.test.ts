import { describe, expect, it } from 'vitest'
import { monthTitle } from '../src/ui/screens/AccountOperations'
import { groupPartsByBank, unbuiltParts } from '../src/ui/screens/Statements'
import type { StatementDocAccount, StatementDocument } from '../src/data/types'

const doc = (id: string, bank: string, periodEnd: string | null) => ({ id, bank, periodEnd, createdAt: '2026-12-01T00:00:00Z' }) as unknown as StatementDocument
const part = (id: string, documentId: string, accountId: string, periodEnd: string | null) => ({ id, documentId, accountId, periodEnd }) as unknown as StatementDocAccount

describe('списки интерфейса', () => {
  it('месяц операции', () => { expect(monthTitle('2026-11-27T10:00:00Z')).toBe('ноябрь 2026') })
  it('выписки: банк → счёт → части; алфавит, свежие сверху; групповой файл раскладывается по счетам', () => {
    const docs = [doc('d1', 'slsp', '2026-04-30'), doc('d2', 'slsp', '2026-10-31'), doc('d3', 'privat', '2026-10-31'), doc('d4', 'monobank', '2026-01-31')]
    const parts = [part('p1', 'd1', 'A', '2026-04-30'), part('p2', 'd2', 'A', '2026-10-31'), part('p3', 'd3', 'B', '2026-10-31'), part('p4', 'd3', 'C', '2026-10-31'), part('p5', 'd4', 'D', null)]
    const g = groupPartsByBank(docs, parts, new Map([['A', 'SPACE'], ['B', 'Приват 1'], ['C', 'Приват 0'], ['D', 'mono']]))
    expect(g.map((x) => x.title)).toEqual(['ПриватБанк', 'monobank', 'Slovenská sporiteľňa'])
    expect(g[0]!.accounts.map((a) => a.name)).toEqual(['Приват 0', 'Приват 1'])
    expect(g[2]!.accounts[0]!.parts.map((x) => x.part.id)).toEqual(['p2', 'p1'])
  })
  it('не встроенные части: плоский список, новые загрузки сверху', () => {
    const docs = [{ ...doc('d1', 'slsp', null), createdAt: '2026-12-01T00:00:00Z' }, { ...doc('d2', 'privat', null), createdAt: '2026-12-03T00:00:00Z' }] as StatementDocument[]
    const parts = [{ ...part('p1', 'd1', 'A', null), builtInAt: null }, { ...part('p2', 'd2', 'B', null), builtInAt: null }, { ...part('p3', 'd2', 'C', null), builtInAt: '2026-12-04' }] as StatementDocAccount[]
    expect(unbuiltParts(docs, parts).map((x) => x.part.id)).toEqual(['p2', 'p1'])
  })
})
