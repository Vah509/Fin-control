import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import { buildOwnTemplate, parseOwnStatement, parseXlsxStatement, reconcileAccount, resolveOwnMarks } from '../../src/core/statements'
import { createStatementTask, saveStatementFromTask, updateTaskState, addAccountLast4 } from '../../src/core'
import { ID, setup } from '../helpers'

async function prepared() {
  const t = await setup({ withCrypto: true })
  await t.storage.applyBatch({ put: {
    tagGroups: [{ id: 'g1', key: 'food', name: 'Еда', sortOrder: 1, isService: false }],
    tags: [{ id: 'tg1', key: 'food_shop', groupId: 'g1', name: 'Продукты', sortOrder: 1, archivedAt: null }],
  } } as never)
  return t
}
/** Заполняет шаблон: rows = массивы колонок листа «Операции» (без №), recon = строки листа «Сверка» после названия счёта. */
async function filled(bytes: Uint8Array, rows: unknown[][], recon: unknown[][] = []) {
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(bytes as never)
  const ops = wb.getWorksheet('Операции')!
  rows.forEach((r, i) => r.forEach((v, j) => { ops.getCell(i + 2, j + 2).value = v as never }))
  const rec = wb.getWorksheet('Сверка')!
  recon.forEach((r) => { for (let i = 2; i <= rec.rowCount; i++) if (rec.getCell(i, 1).value === r[0]) r.slice(1).forEach((v, j) => { rec.getCell(i, j + 2).value = v as never }) })
  return new Uint8Array(await wb.xlsx.writeBuffer())
}
const D = (s: string) => new Date(`${s}T00:00:00Z`)
// колонки: Дата, Время, Счёт, Контрагент, Сумма, Валюта, Остаток после, Описание, Тег, Плановость, Комментарий
const OK = [
  [D('2026-11-03'), '09:15', 'cash_uah', 'Сільпо', -23.4, 'UAH', 176.6, 'Покупки', 'Еда › Продукты', 'Плановая', 'к ужину'],
  [D('2026-11-05'), null, 'cash_uah', 'Зарплата', 500, 'UAH', 676.6, 'Приход', null, null, null],
]

describe('стандартный XLSX', () => {
  it('шаблон: листы, справочники из базы, коды счетов', async () => {
    const t = await prepared()
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await buildOwnTemplate(t.ctx)) as never)
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Инструкция', 'Операции', 'Справочники', 'Сверка'])
    const d = wb.getWorksheet('Справочники')!
    const names = Array.from({ length: 5 }, (_, i) => d.getCell(i + 2, 1).value)
    expect(names).toContain('cash_uah')
    expect(d.getCell(2, 5).value).toBe('Еда › Продукты')
    expect(d.getCell(2, 7).value).toBe('Плановая')
    expect(String(d.getCell(2, 2).value)).toMatch(/^[a-z0-9]{4}$/)
    expect(wb.getWorksheet('Операции')!.getRow(1).getCell(6).value).toBe('Сумма')
  })

  it('порядок за день = порядок строк файла, а не время (время покупки не равно порядку проводок)', async () => {
    const t = await prepared()
    const rows = [
      [D('2026-11-03'), '12:00', 'cash_uah', 'Сільпо', -10, 'UAH', 190, 'a', null, null, null],
      [D('2026-11-03'), '09:00', 'cash_uah', 'Сільпо', -5, 'UAH', 185, 'b', null, null, null],
    ]
    const a = (await parseXlsxStatement(await filled(await buildOwnTemplate(t.ctx), rows, [['cash_uah', 200, 185]]))).accounts[0]!
    expect(a.rows.map((r) => r.n)).toEqual([1, 2])
    expect(a.rows[0]!.balanceAfterMinor).toBe(19000)
    expect(reconcileAccount(a).ok).toBe(true)
  })

  it('пустой шаблон не принимается как выписка (нет операций)', async () => {
    const t = await prepared()
    await expect(parseOwnStatement(await buildOwnTemplate(t.ctx))).rejects.toMatchObject({ code: 'STATEMENT_PARSE' })
  })

  it('разбор: сверка сходится, остаток из шапки «Сверка», поля строки, диспетчер', async () => {
    const t = await prepared()
    const bytes = await filled(await buildOwnTemplate(t.ctx), OK, [['cash_uah', 200, 676.6]])
    const st = await parseXlsxStatement(bytes)
    expect(st.bank).toBe('own')
    const a = st.accounts[0]!
    expect(a).toMatchObject({ currency: 'UAH', openingMinor: 20000, closingMinor: 67660, periodStart: '2026-11-03', periodEnd: '2026-11-05' })
    expect(reconcileAccount(a).ok).toBe(true)
    expect(a.rows[0]).toMatchObject({ time: '09:15:00', amountMinor: -2340, tag: 'Еда › Продукты', planType: 'Плановая', comment: 'к ужину', counterparty: { kind: 'xlsx', name: 'Сільпо' } })
    expect(a.rows[1]!.time).toBeNull()
  })

  it('без «Остаток после» остаток считается от начального; без начального отказ', async () => {
    const t = await prepared()
    const tpl = await buildOwnTemplate(t.ctx)
    const rows = OK.map((r) => [...r]); rows.forEach((r) => { r[6] = null })
    const a = (await parseOwnStatement(await filled(tpl, rows, [['cash_uah', 200]]))).accounts[0]!
    expect(a.closingMinor).toBe(67660); expect(reconcileAccount(a).ok).toBe(true)
    await expect(parseOwnStatement(await filled(tpl, rows))).rejects.toThrow(/нет начального остатка/)
  })

  it('расхождение конечного остатка: сверка красная', async () => {
    const t = await prepared()
    const a = (await parseOwnStatement(await filled(await buildOwnTemplate(t.ctx), OK, [['cash_uah', 200, 700]]))).accounts[0]!
    expect(reconcileAccount(a).ok).toBe(false)
  })

  it('ошибки с номерами строк Excel: всё или ничего', async () => {
    const t = await prepared()
    const tpl = await buildOwnTemplate(t.ctx)
    const bad = [
      [D('2026-11-03'), null, 'cash_uah', 'X', 0, 'UAH', null, '', null, null, null],       // строка 2: ноль
      [D('2026-11-03'), null, 'нет такого', 'X', 5, 'UAH', null, '', null, null, null],     // строка 3: счёт
      [D('2026-11-03'), null, 'cash_uah', 'X', 5, 'EUR', null, '', null, null, null],       // строка 4: валюта
      [D('2026-11-03'), null, 'cash_uah', 'X', 5, 'UAH', null, '', 'Нет › Тега', null, null], // строка 5: тег
      ['не дата', null, 'cash_uah', 'X', 5, 'UAH', null, '', null, null, null],             // строка 6: дата
    ]
    const err = await parseOwnStatement(await filled(tpl, bad, [['cash_uah', 0]])).catch((e: Error) => e.message)
    for (const m of ['строка 2: сумма равна нулю', 'строка 3: счёт', 'строка 4: валюта', 'строка 5: тег', 'строка 6: не дата']) expect(err).toContain(m)
  })

  it('чужой xlsx: STATEMENT_UNRECOGNIZED у парсера и дальше по диспетчеру', async () => {
    const wb = new ExcelJS.Workbook(); wb.addWorksheet('x').getCell('A1').value = 'a'
    await expect(parseOwnStatement(new Uint8Array(await wb.xlsx.writeBuffer()))).rejects.toMatchObject({ code: 'STATEMENT_UNRECOGNIZED' })
  })

  it('теги и плановость: id из базы; неизвестный тег в базе отказ', async () => {
    const t = await prepared()
    const st = await parseOwnStatement(await filled(await buildOwnTemplate(t.ctx), OK, [['cash_uah', 200, 676.6]]))
    const m = await resolveOwnMarks(t.ctx, st)
    expect(m.get(`${st.accounts[0]!.key}|1`)).toEqual({ tagId: 'tg1', planType: 'planned', comment: 'к ужину' })
    expect(m.has(`${st.accounts[0]!.key}|2`)).toBe(false)
    await t.storage.applyBatch({ put: { tags: [{ id: 'tg1', key: 'food_shop', groupId: 'g1', name: 'Продукты', sortOrder: 1, archivedAt: '2026-11-01T00:00:00Z' }] } } as never)
    await expect(resolveOwnMarks(t.ctx, st)).rejects.toThrow(/тега/)
  })

  it('сквозной: задача, признак счёта, сохранение выписки, метки строк и опознание контрагента по имени', async () => {
    const t = await prepared()
    await t.storage.applyBatch({ put: { counterparties: [{ id: 'cp1', key: 'silpo', name: 'Сільпо', kind: 'shop', accountId: null, defaultTagId: null, defaultPlanType: null }] } } as never)
    const st = await parseOwnStatement(await filled(await buildOwnTemplate(t.ctx), OK, [['cash_uah', 200, 676.6]]))
    await addAccountLast4(t.ctx, ID.cashUah, st.accounts[0]!.key)
    const task = await createStatementTask(t.ctx, st, 'own.xlsx')
    await updateTaskState(t.ctx, task.id, { counterpartiesLoaded: true })
    const r = await saveStatementFromTask(t.ctx, task.id)
    expect(r.rows).toBe(2)
    const rows = (await t.storage.list('statementRows')).sort((a, b) => a.n - b.n)
    expect(rows[0]!.counterpartyId).toBe('cp1')
    const marks = await t.storage.list('rowMarks')
    expect(marks).toHaveLength(1)
    expect(marks[0]).toMatchObject({ accountId: ID.cashUah, rowKey: rows[0]!.rowKey, tagId: 'tg1', planType: 'planned', comment: 'к ужину' })
    expect(r.document.bank).toBe('own')
  })
})
