import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { buildCheckWorkbook, checkAccounts, CHECKS } from '../src/core'
import type { BalancePeriod, StatementDocAccount, StatementDocRow, Transaction } from '../src/data/types'
import { ID, code, setup } from './helpers'

const per = (id: string, accountId: string, s: string, e: string, o: number, c: number, source: BalancePeriod['source'] = 'statement', status: BalancePeriod['status'] = 'active'): BalancePeriod =>
  ({ id, accountId, periodStart: s, periodEnd: e, openingMinor: o, closingMinor: c, source, ref: null, status, note: null, createdBy: null, createdAt: '2026-11-01T00:00:00Z' })
const tx = (id: string, accountId: string, at: string, amount: number, over: Partial<Transaction> = {}): Transaction => ({
  id, accountId, counterpartyId: null, importId: null, source: 'import', bookedAt: at, type: amount < 0 ? 'expense' : 'income', amountMinor: amount, currencyKey: 'eur',
  originalAmountMinor: null, originalCurrencyKey: null, tagId: 't1', planType: null, comment: null, transferId: null, dedupeHash: null, deletedAt: null,
  isOpening: false, raw: null, statementRowId: null, createdBy: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', ...over,
})
const put = (t: Awaited<ReturnType<typeof setup>>, p: Record<string, unknown[]>) => t.storage.applyBatch({ put: p } as never)
const issue = (r: Awaited<ReturnType<typeof checkAccounts>>, c: string) => r.accounts[0]!.issues.filter((i) => i.code === c)

describe('проверка счетов', () => {
  it('разрыв цепочки между выписками и месяцы без выписок', async () => {
    const t = await setup()
    await put(t, {
      balancePeriods: [per('p1', ID.space, '2026-07-01', '2026-07-31', 100000, 90000), per('p2', ID.space, '2026-10-01', '2026-10-31', 95000, 95000)],
      transactions: [tx('x1', ID.space, '2026-07-10T10:00:00Z', -10000)],
    })
    const r = await checkAccounts(t.ctx, [ID.space], 2026, 2026)
    expect(r.rangeEnd).toBe('2026-11-09')
    const chain = issue(r, 'CHAIN_BREAK')
    expect(chain).toHaveLength(1); expect(chain[0]!.amountMinor).toBe(5000)
    expect(issue(r, 'STATEMENT_MISMATCH')).toHaveLength(0)
    const none = r.accounts[0]!.months.filter((m) => m.state === 'none').map((m) => m.month)
    expect(none).toEqual(['2026-08', '2026-09'])
    expect(r.accounts[0]!.months.filter((m) => m.state === 'before').map((m) => m.month)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'])
    expect(r.accounts[0]!.months.find((m) => m.month === '2026-11')).toMatchObject({ state: 'current', status: 'ok' })
    expect(r.accounts[0]!.firstStatementMonth).toBe('2026-07')
    expect(r.accounts[0]!.months.find((m) => m.month === '2026-07')).toMatchObject({ state: 'full', status: 'ok' })
    expect(r.accounts[0]!.checks.find((c) => c.code === 'NO_STATEMENT')!.count).toBe(2)
    expect(r.accounts[0]!.checks.find((c) => c.code === 'DUPLICATE_HASH')!.count).toBe(0)
    expect(r.accounts[0]!.checks).toHaveLength(CHECKS.length)
    const todo = r.accounts[0]!.todo
    expect(todo[0]).toContain('2026-08 – 2026-09')
    expect(todo.some((x) => x.includes('расхождение') && x.includes('корректировку'))).toBe(true)
  })

  it('выписка не сходится с учётом; частичное покрытие месяца', async () => {
    const t = await setup()
    await put(t, {
      balancePeriods: [per('p1', ID.space, '2026-07-01', '2026-07-20', 100000, 80000)],
      transactions: [tx('x1', ID.space, '2026-07-10T10:00:00Z', -10000)],
    })
    const r = await checkAccounts(t.ctx, [ID.space], 2026, 2026)
    const m = issue(r, 'STATEMENT_MISMATCH'); expect(m).toHaveLength(1); expect(m[0]!.amountMinor).toBe(-10000)
    expect(r.accounts[0]!.months.find((c) => c.month === '2026-07')).toMatchObject({ state: 'partial', uncovered: ['21.07.2026 – 31.07.2026'], status: 'error' })
  })

  it('первая выписка поздно, текущий месяц не проверяется, дыра только между выписками', async () => {
    const t = await setup()
    await put(t, { balancePeriods: [per('p1', ID.space, '2026-02-19', '2026-04-30', 0, 0), per('p2', ID.space, '2026-07-01', '2026-10-31', 0, 0)] })
    const r = await checkAccounts(t.ctx, [ID.space], 2023, 2026)
    const a = r.accounts[0]!
    expect(a.firstStatementMonth).toBe('2026-02')
    expect(a.months.filter((m) => m.state === 'none').map((m) => m.month)).toEqual(['2026-05', '2026-06'])
    expect(a.months.find((m) => m.month === '2023-05')!.state).toBe('before')
    expect(a.months.find((m) => m.month === '2026-02')!.state).toBe('full')
    expect(a.months.find((m) => m.month === '2026-11')!.state).toBe('current')
    expect(issue(r, 'NO_STATEMENT').map((i) => i.month)).toEqual(['2026-05', '2026-06'])
  })

  it('выписка снята в середине дня: операции этого дня из следующей выписки не дают ошибки', async () => {
    const t = await setup()
    const sa = (id: string, s: string, e: string): StatementDocAccount => ({ id, documentId: 'd' + id, accountId: ID.space, periodStart: s, periodEnd: e, openingMinor: 0, closingMinor: 0, incomeMinor: 0, expenseMinor: 0, rowCount: 1, builtInAt: '2026-11-02T00:00:00Z' })
    const row = (id: string, said: string): StatementDocRow => ({ id, documentId: 'd' + said, statementAccountId: said, accountId: ID.space, n: 1, bookedAt: '2026-10-10', valueDate: null, amountMinor: -1, feeMinor: 0, balanceAfterMinor: null, counterpartyId: null, title: null, description: 'x', cardMask: null, rowKey: id, duplicateOf: null })
    await put(t, {
      balancePeriods: [{ ...per('p1', ID.space, '2026-10-01', '2026-10-28', 0, -1000), ref: 'sa1' }, { ...per('p2', ID.space, '2026-10-20', '2026-10-31', -1000, -1500), ref: 'sa2' }],
      statementAccounts: [sa('sa1', '2026-10-01', '2026-10-28'), sa('sa2', '2026-10-20', '2026-10-31')],
      statementRows: [row('r1', 'sa1'), row('r2', 'sa2'), row('r3', 'sa2')],
      transactions: [
        tx('x1', ID.space, '2026-10-10T10:00:00Z', -1000, { statementRowId: 'r1' }),
        tx('x2', ID.space, '2026-10-28T10:00:00Z', -300, { statementRowId: 'r2' }),
        tx('x3', ID.space, '2026-10-29T10:00:00Z', -200, { statementRowId: 'r3' }),
      ],
    })
    const r = await checkAccounts(t.ctx, [ID.space], 2026, 2026)
    expect(issue(r, 'CHAIN_BREAK')).toHaveLength(0)
    expect(issue(r, 'STATEMENT_MISMATCH')).toHaveLength(0)
  })

  it('ручная корректировка внутри выписки: ошибка с подсказкой «лишняя»', async () => {
    const t = await setup()
    await put(t, {
      balancePeriods: [per('p1', ID.space, '2026-07-01', '2026-07-31', 10000, 9000)],
      transactions: [tx('x1', ID.space, '2026-07-10T10:00:00Z', -1000), tx('x2', ID.space, '2026-07-15T10:00:00Z', 500, { type: 'adjustment', source: 'manual' })],
    })
    const r = await checkAccounts(t.ctx, [ID.space], 2026, 2026)
    const m = issue(r, 'STATEMENT_MISMATCH')
    expect(m).toHaveLength(1); expect(m[0]!.redundantAdj).toBe(true); expect(m[0]!.message).toContain('ручные корректировки')
    expect(r.accounts[0]!.todo.some((x) => x.startsWith('Удалить ручную корректировку'))).toBe(true)
  })

  it('ручные операции вне выписок это нормально (справка, не дыра); нулевая строка выписки не ошибка', async () => {
    const t = await setup()
    const sa: StatementDocAccount = { id: 'sa1', documentId: 'd1', accountId: ID.space, periodStart: '2026-07-01', periodEnd: '2026-07-31', openingMinor: 0, closingMinor: 0, incomeMinor: 0, expenseMinor: 0, rowCount: 1, builtInAt: '2026-11-02T00:00:00Z' }
    const row: StatementDocRow = { id: 'r1', documentId: 'd1', statementAccountId: 'sa1', accountId: ID.space, n: 1, bookedAt: '2026-07-31', valueDate: null, amountMinor: 0, feeMinor: 0, balanceAfterMinor: null, counterpartyId: null, title: null, description: 'Poplatok 0', cardMask: null, rowKey: 'r1', duplicateOf: null }
    await put(t, { balancePeriods: [per('p1', ID.space, '2026-07-01', '2026-07-31', 0, 0)], statementAccounts: [sa], statementRows: [row], transactions: [tx('m1', ID.space, '2026-09-10T10:00:00Z', -500, { source: 'manual' })] })
    const r = await checkAccounts(t.ctx, [ID.space], 2026, 2026)
    expect(issue(r, 'ROWS_NOT_BUILT')).toHaveLength(0)
    expect(issue(r, 'MANUAL_OUTSIDE')[0]!.severity).toBe('info')
    expect(r.accounts[0]!.issues.filter((i) => i.severity !== 'info' && !['NO_STATEMENT', 'STALE'].includes(i.code))).toHaveLength(0)
  })

  it('счёт «только остатки» дыр не имеет; чужие годы и пустой выбор отклоняются', async () => {
    const t = await setup()
    const r = await checkAccounts(t.ctx, [ID.parents], 2025, 2026)
    expect(r.accounts[0]!.months.every((m) => m.state === 'n/a')).toBe(true)
    expect(r.accounts[0]!.issues).toHaveLength(0)
    expect(r.accounts[0]!.todo).toEqual([])
    expect(await code(checkAccounts(t.ctx, [ID.space], 2027, 2026))).toBe('INVALID_FIELD')
    expect(await code(checkAccounts(t.ctx, [], 2026, 2026))).toBe('INVALID_FIELD')
    expect(await code(checkAccounts(t.ctx, ['нет'], 2026, 2026))).toBe('NOT_FOUND')
  })

  it('строки встроенной выписки без операции, дубли, неверная валюта, висячая ссылка', async () => {
    const t = await setup()
    const sa: StatementDocAccount = { id: 'sa1', documentId: 'd1', accountId: ID.space, periodStart: '2026-07-01', periodEnd: '2026-07-31', openingMinor: 0, closingMinor: -1000, incomeMinor: 0, expenseMinor: 1000, rowCount: 2, builtInAt: '2026-11-02T00:00:00Z' }
    const row = (id: string, n: number): StatementDocRow => ({ id, documentId: 'd1', statementAccountId: 'sa1', accountId: ID.space, n, bookedAt: '2026-07-05', valueDate: null, amountMinor: -500, feeMinor: 0, balanceAfterMinor: null, counterpartyId: null, title: null, description: 'x', cardMask: null, rowKey: id, duplicateOf: null })
    await put(t, {
      balancePeriods: [per('p1', ID.space, '2026-07-01', '2026-07-31', 0, -1500)],
      statementAccounts: [sa], statementRows: [row('r1', 1), row('r2', 2)],
      transactions: [
        tx('x1', ID.space, '2026-07-05T10:00:00Z', -500, { statementRowId: 'r1', dedupeHash: 'h' }),
        tx('x2', ID.space, '2026-07-06T10:00:00Z', -500, { statementRowId: 'r1', dedupeHash: 'h' }),
        tx('x3', ID.space, '2026-07-07T10:00:00Z', -500, { currencyKey: 'usd', statementRowId: 'zzz' }),
      ],
    })
    const r = await checkAccounts(t.ctx, [ID.space], 2026, 2026)
    expect(issue(r, 'ROWS_NOT_BUILT')[0]!.count).toBe(1)
    expect(issue(r, 'DUPLICATE_HASH')[0]!.count).toBe(2)
    expect(issue(r, 'BAD_OPERATION')[0]!.count).toBe(1)
    expect(issue(r, 'ORPHAN_ROW')[0]!.count).toBe(1)
  })

  it('ручные операции вне выписок, без тега, помеченные на удаление, нет точки отсчёта', async () => {
    const t = await setup()
    await put(t, {
      transactions: [
        tx('x1', ID.space, '2026-03-05T10:00:00Z', -500, { tagId: null }),
        tx('x2', ID.space, '2026-03-06T10:00:00Z', -500, { deletedAt: '2026-11-02T00:00:00Z' }),
      ],
    })
    const r = await checkAccounts(t.ctx, [ID.space], 2026, 2026)
    expect(issue(r, 'MANUAL_OUTSIDE')[0]).toMatchObject({ month: '2026-03', count: 1 })
    expect(issue(r, 'UNTAGGED')).toHaveLength(1); expect(issue(r, 'DELETED')).toHaveLength(1)
    expect(issue(r, 'NO_ANCHOR')).toHaveLength(1)
  })

  it('Excel: четыре листа, цвет и текст месяцев', async () => {
    const t = await setup()
    await put(t, { balancePeriods: [per('p1', ID.space, '2026-07-01', '2026-07-31', 0, 0)] })
    const bytes = await buildCheckWorkbook(await checkAccounts(t.ctx, [ID.space, ID.mono], 2026, 2026))
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(bytes as never)
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Сводка', 'Проверки', 'Что сделать', 'Проблемы', 'Дыры'])
    expect(wb.getWorksheet('Сводка')!.getRow(3).getCell(1).value).toBe('slsp_space')
    expect(wb.getWorksheet('Проверки')!.rowCount).toBe(1 + 2 * CHECKS.length)
  })
})
