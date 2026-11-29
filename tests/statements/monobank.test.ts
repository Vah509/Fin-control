import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { parseMonobankStatement, parseXlsxStatement, reconcileAccount } from '../../src/core/statements'

const HEAD = ['Дата i час операції', 'Деталі операції', 'MCC', 'Сума в валюті картки (UAH)', 'Сума в валюті операції', 'Валюта', 'Курс', 'Сума комісій (UAH)', 'Сума кешбеку (UAH)', 'Залишок після операції']
// Выдуманные данные в раскладке monobank: новые сверху, баланс начала 1000,00
const ROWS: unknown[][] = [
  ['28.09.2026 18:39:45', 'На 9', '4829', -0.5, -0.5, 'UAH', '—', '—', '—', 396.5],
  ['28.09.2026 18:39:45', 'TEST SHOP', '5814', -400, -8, 'EUR', 50, '—', 8, 397],
  ['27.09.2026 10:00:00', 'Від: Тест Тестов', '4829', 100, 100, 'UAH', '—', '—', '—', 797],
  ['26.09.2026 09:00:00', 'Снятие', '6011', -300, -300, 'UAH', '—', 3, '—', 697],
]
async function book(rows = ROWS, head = HEAD, extra = true, open = '1000.00'): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Рух коштів по картці')
  ws.addRow(['Клієнт: Тест Т.']); ws.addRow(['Інформація по картці: 1111 **** **** 3925']); ws.addRow(['Рахунок: UA000000000000000000000000000'])
  ws.addRow(['Період: 01.09.2026 – 30.09.2026']); ws.addRow([]); ws.addRow([`Баланс на початок періоду:  ${open} UAH`]); ws.addRow(['Баланс на кінець періоду: 396.50 UAH']); ws.addRow([])
  ws.addRow(head); if (extra) rows.forEach((r) => ws.addRow(r))
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer)
}

describe('monobank XLSX', () => {
  it('разбирает шапку, хронологию, комиссию и сверяется', async () => {
    const st = await parseMonobankStatement(await book())
    expect(st.bank).toBe('monobank'); expect(st.accounts).toHaveLength(1)
    const a = st.accounts[0]!
    expect(a.key).toBe('3925'); expect(a.number).toBe('1111 **** **** 3925'); expect(a.currency).toBe('UAH')
    expect(a.periodStart).toBe('2026-09-01'); expect(a.periodEnd).toBe('2026-09-30')
    expect(a.openingMinor).toBe(100000); expect(a.closingMinor).toBe(39650)
    expect(a.rows.map((r) => r.amountMinor)).toEqual([-30000, 10000, -40000, -50])
    expect(a.rows[0]!.feeMinor).toBe(-300); expect(a.rows[1]!.feeMinor).toBe(0)
    expect(a.rows[2]!.description).toBe('TEST SHOP (8.00 EUR)'); expect(a.rows[2]!.counterparty.kind).toBe('card')
    expect(a.rows[1]!.counterparty).toMatchObject({ kind: 'other', name: 'Тест Тестов' })
    expect(a.rows[0]!.time).toBe('09:00:00'); expect(a.holderName).toBe('')
    expect(reconcileAccount(a).ok).toBe(true)
  })
  it('шапка с разложенной «ї» (NFD) и латинской «i» тоже опознаётся', async () => {
    const st = await parseMonobankStatement(await book(ROWS, HEAD.map((h) => h.normalize('NFD'))))
    expect(st.accounts[0]!.rows).toHaveLength(4)
  })
  it('одна секунда в нестрогом порядке: порядок по цепочке остатков', async () => {
    const rows = [
      ['28.09.2026 18:39:45', 'На 9', '4829', -0.5, -0.5, 'UAH', '—', '—', '—', 396.5],
      ['28.09.2026 18:39:45', 'На 8', '4829', -3, -3, 'UAH', '—', '—', '—', 397],
      ['27.09.2026 10:00:00', 'Від: Тест Тестов', '4829', 100, 100, 'UAH', '—', '—', '—', 400],
    ]
    const a = (await parseMonobankStatement(await book(rows))).accounts[0]!
    expect(a.rows.map((r) => r.amountMinor)).toEqual([10000, -300, -50]) // ошибочная шапка 1000 здесь не важна
  })
  it('шапка с неверным остатком начала: берётся остаток первой строки (цепочка идёт до остатка конца)', async () => {
    const rows = [['28.09.2026 18:39:45', 'TEST SHOP', '5814', -400, -400, 'UAH', '—', '—', '—', 396.5], ['27.09.2026 10:00:00', 'Магазин', '5411', -3.5, -3.5, 'UAH', '—', '—', '—', 796.5]]
    const a = (await parseMonobankStatement(await book(rows, HEAD, true, '819.75'))).accounts[0]!
    expect(a.openingMinor).toBe(80000); expect(reconcileAccount(a).ok).toBe(true)
  })
  it('остаток не сходится: сверка красная', async () => {
    const bad = ROWS.map((r) => [...r]); bad[2]![9] = 810
    expect(reconcileAccount((await parseMonobankStatement(await book(bad))).accounts[0]!).ok).toBe(false)
  })
  it('диспетчер: monobank по шапке, чужой файл отказ', async () => {
    expect((await parseXlsxStatement(await book())).bank).toBe('monobank')
    await expect(parseMonobankStatement(await book(ROWS, ['a', 'b']))).rejects.toMatchObject({ code: 'STATEMENT_UNRECOGNIZED' })
    await expect(parseXlsxStatement(await book(ROWS, ['a', 'b']))).rejects.toMatchObject({ code: 'STATEMENT_UNRECOGNIZED' })
  })
})
