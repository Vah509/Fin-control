// Выписки: список задач, новая загрузка (шаг 1), страница задачи (шаги 2 и далее). Задачи хранятся в базе.
import { logEvent } from '../eventLog'
import { prepareFile, releaseFile, type ReadyFile } from '../saveFile'
import { FileActions } from '../FileActions'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createStatementTask, saveStatementFromTask, buildStatementAccountIntoLedger, removeStatementAccountFromLedger, deleteStatementDocument, buildDocumentWorkbook, documentFileName, deleteStatementTask, formatMinor, listStatementTasks, recordCounterpartyUpload, taskAccountsStatus, identifyStatementAccount, confirmAccountsRecognized, confirmCounterpartiesRecognized, taskStatement, updateTaskState } from '../../core'
import {
  acceptSimilar, applyCounterpartyFile, buildCounterpartyWorkbook, buildOwnTemplate, validateOwnStatement, findSimilar, counterpartyStatus, extractPdfPages, parseSlspStatement, parseXlsxStatement, readCounterpartyWorkbook, reconcileAccount,
} from '../../core/statements'
import type { StatementTaskState } from '../../core'
import type { StatementDocAccount, StatementDocRow, StatementDocument, StatementTask } from '../../data/types'
import { useApp } from '../app'
import { useLoad } from '../hooks'
import { dateRu, dateTimeRu, errorText } from '../format'
import { BackButton, ErrorBox, Loading, Notice, Screen } from '../parts'

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
type Msg = { kind: 'ok' | 'error'; text: string } | null
interface Picked { name: string; bytes: Uint8Array }

// Файл читается в память сразу при выборе (на Android иначе бывает «0 байт»); поле выбора не очищается.
async function readPicked(file: File | undefined): Promise<Picked | null> {
  if (!file) return null
  const bytes = new Uint8Array(await file.arrayBuffer())
  logEvent(bytes.length ? 'info' : 'error', `выбран файл: ${file.name.split('.').pop()}, ${bytes.length} байт`)
  return { name: file.name, bytes }
}

function stepLabel(t: StatementTask): string {
  const s = t.state as { accountsConfirmed?: boolean; counterpartiesLoaded?: boolean; operationsDone?: boolean; problemsCount?: number }
  if (t.status === 'done' || s.operationsDone) return 'завершена'
  if (s.problemsCount) return `шаг 4: проблем ${s.problemsCount}`
  return s.counterpartiesLoaded ? 'шаг 4: операции' : s.accountsConfirmed ? 'шаг 3: контрагенты' : 'шаг 2: счёт'
}

export function StatementsScreen() {
  const { ctx, go } = useApp()
  const tasks = useLoad(() => listStatementTasks(ctx), [])
  const [tplMsg, setTplMsg] = useState<Msg>(null)
  const [tplUrl, setTplUrl] = useState<ReadyFile | null>(null)
  async function template() {
    setTplMsg(null)
    try {
      releaseFile(tplUrl)
      setTplUrl(prepareFile('fin-control_шаблон.xlsx', await buildOwnTemplate(ctx), XLSX))
      setTplMsg({ kind: 'ok', text: 'Шаблон готов: заполните лист «Операции», затем «Новая загрузка».' })
    } catch (e) { setTplMsg({ kind: 'error', text: errorText(e) }) }
  }
  return (
    <Screen title="Выписки">
      <button className="btn primary" disabled={!ctx.actor.isOwner} onClick={() => go('statementNew')}>Новая загрузка</button>
      <button className="btn" onClick={() => void template()}>Скачать шаблон Excel</button>
      {tplMsg && <Notice kind={tplMsg.kind === 'ok' ? 'ok' : 'warn'}>{tplMsg.text}</Notice>}
      {tplUrl && <FileActions f={tplUrl} />}
      {tasks.loading && <Loading />}
      {tasks.error && <ErrorBox text={tasks.error} onRetry={tasks.reload} />}
      {tasks.data && tasks.data.length === 0 && <p className="muted">Загрузок пока нет.</p>}
      {tasks.data && tasks.data.length > 0 && <h3>Загрузки</h3>}
      {tasks.data && tasks.data.length > 0 && (
        <ul className="plain rows">
          {tasks.data.map((t) => (
            <li key={t.id} className="row tap" onClick={() => go('statementTask', { accountId: t.id })}>
              <div className="row-main grow">
                <span className="row-title">{t.title}</span>
                <span className="row-sub">{dateTimeRu(t.createdAt)} · {stepLabel(t)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <DocumentsList />
    </Screen>
  )
}

const BANK_RU: Record<string, string> = { slsp: 'Slovenská sporiteľňa', privat: 'ПриватБанк', monobank: 'monobank', own: 'Шаблон Excel' }

/** Сохранённые выписки (документы): аккордеон; раскрытие: раскладка по счетам, скачать XLSX, удалить. */
function DocumentsList() {
  const { ctx } = useApp()
  const [openBank, setOpenBank] = useState<string | null>(null)
  const [openAcc, setOpenAcc] = useState<string | null>(null)
  const [openPart, setOpenPart] = useState<string | null>(null)
  const data = useLoad(async () => {
    const s = ctx.storage
    const [documents, accounts, rows, dbAccs] = await Promise.all([s.list('statementDocuments'), s.list('statementAccounts'), s.list('statementRows'), s.list('accounts')])
    return { documents, accounts, rows, dbAccs }
  }, [])
  const d = data.data
  const names = new Map((d?.dbAccs ?? []).map((a) => [a.id, a.name]))
  const unbuilt = d ? unbuiltParts(d.documents, d.accounts) : []
  const banks = d ? groupPartsByBank(d.documents, d.accounts.filter((x) => x.builtInAt), names) : []
  const partCard = (part: StatementDocAccount, doc: StatementDocument, heading?: string) => (
    <PartCard key={part.id} part={part} doc={doc} heading={heading} docParts={d!.accounts.filter((x) => x.documentId === doc.id).length}
      rows={d!.rows.filter((r) => r.statementAccountId === part.id)} docRows={d!.rows.filter((r) => r.documentId === doc.id).length}
      cur={d!.dbAccs.find((x) => x.id === part.accountId)?.currencyKey.toUpperCase() ?? ''}
      onChanged={data.reload} open={openPart === part.id} onToggle={() => setOpenPart(openPart === part.id ? null : part.id)} />
  )
  return (
    <>
      {unbuilt.length > 0 && (
        <>
          <h3>Не встроены в учёт: {unbuilt.length}</h3>
          {unbuilt.map(({ part, doc }) => partCard(part, doc, `${BANK_RU[doc.bank] ?? doc.bank} · ${names.get(part.accountId) ?? 'Счёт'}`))}
        </>
      )}
      <h3>Сохранённые выписки</h3>
      {data.loading && <Loading />}
      {data.error && <ErrorBox text={data.error} onRetry={data.reload} />}
      {d && d.documents.length === 0 && <p className="muted">Сохранённых выписок пока нет.</p>}
      {d && banks.map((b) => {
        const bankOpen = openBank === b.bank
        return (
          <div key={b.bank} className="acc">
            <div className="acc-head">
              <button type="button" className="acc-main" onClick={() => { setOpenBank(bankOpen ? null : b.bank); setOpenAcc(null); setOpenPart(null) }} aria-expanded={bankOpen}>
                <span className="acc-text"><span className="acc-title">{b.title}</span><span className="acc-sum">счетов: {b.accounts.length}</span></span>
                <span className="acc-chev">{bankOpen ? '▾' : '▸'}</span>
              </button>
            </div>
            {bankOpen && (
              <div className="acc-body">
                {b.accounts.map((acc) => {
                  const key = `${b.bank}|${acc.accountId}`
                  const accOpen = openAcc === key
                  return (
                    <div key={key} className="acc">
                      <div className="acc-head">
                        <button type="button" className="acc-main" onClick={() => { setOpenAcc(accOpen ? null : key); setOpenPart(null) }} aria-expanded={accOpen}>
                          <span className="acc-text"><span className="acc-title">{acc.name}</span><span className="acc-sum">выписок: {acc.parts.length}</span></span>
                          <span className="acc-chev">{accOpen ? '▾' : '▸'}</span>
                        </button>
                      </div>
                      {accOpen && (
                        <div className="acc-body">
                          {acc.parts.map(({ part, doc }) => partCard(part, doc))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

/** Части выписок, не встроенные в учёт: плоский список, как раньше (новые загрузки сверху). */
export function unbuiltParts(docs: StatementDocument[], parts: StatementDocAccount[]): PartGroup[] {
  const docById = new Map(docs.map((d) => [d.id, d]))
  return parts.filter((p) => !p.builtInAt).flatMap((part) => { const doc = docById.get(part.documentId); return doc ? [{ part, doc }] : [] })
    .sort((a, b) => b.doc.createdAt.localeCompare(a.doc.createdAt))
}

export interface PartGroup { part: StatementDocAccount; doc: StatementDocument }
/** Выписки: банк → счёт → части выписок. Банки и счета по алфавиту, части свежие сверху (по концу периода). */
export function groupPartsByBank(docs: StatementDocument[], parts: StatementDocAccount[], accNames: Map<string, string>) {
  const docById = new Map(docs.map((d) => [d.id, d]))
  const date = (x: PartGroup) => x.part.periodEnd ?? x.doc.periodEnd ?? x.doc.createdAt.slice(0, 10)
  const banks = new Map<string, Map<string, PartGroup[]>>()
  for (const part of parts) {
    const doc = docById.get(part.documentId)
    if (!doc) continue
    const accs = banks.get(doc.bank) ?? new Map<string, PartGroup[]>()
    accs.set(part.accountId, [...(accs.get(part.accountId) ?? []), { part, doc }])
    banks.set(doc.bank, accs)
  }
  return [...banks.entries()]
    .map(([bank, accs]) => ({
      bank, title: BANK_RU[bank] ?? bank,
      accounts: [...accs.entries()]
        .map(([accountId, list]) => ({ accountId, name: accNames.get(accountId) ?? 'Счёт', parts: [...list].sort((a, b) => date(b).localeCompare(date(a)) || b.doc.createdAt.localeCompare(a.doc.createdAt)) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ru')),
    }))
    .sort((a, b) => a.title.localeCompare(b.title, 'ru'))
}

function PartCard({ part, doc, heading, docParts, rows, docRows, cur, onChanged, open, onToggle }: {
  heading?: string; part: StatementDocAccount; doc: StatementDocument; docParts: number; rows: StatementDocRow[]; docRows: number; cur: string
  onChanged: () => void; open: boolean; onToggle: () => void
}) {
  const { ctx, bump } = useApp()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const [dl, setDl] = useState<ReadyFile | null>(null)
  const short = (x: string) => `${x.slice(8, 10)}.${x.slice(5, 7)}.${x.slice(2, 4)}`
  const ps = part.periodStart ?? doc.periodStart, pe = part.periodEnd ?? doc.periodEnd
  const period = ps && pe ? `${short(ps)}–${short(pe)}` : short(doc.createdAt.slice(0, 10))
  const dups = rows.filter((r) => r.duplicateOf).length
  const sub = `строк ${rows.length}${dups ? ` · дублей ${dups}` : ''} · ${part.builtInAt ? 'встроена' : 'не встроена'}`
  async function download() {
    setBusy(true); setMsg(null)
    try {
      const name = documentFileName(doc)
      releaseFile(dl)
      setDl(prepareFile(name, await buildDocumentWorkbook(ctx, doc.id), XLSX))
    } catch (e) { logEvent('error', `выписка: ${errorText(e)}`); setMsg({ kind: 'error', text: errorText(e) }) } finally { setBusy(false) }
  }
  async function ledger() {
    setBusy(true); setMsg(null)
    try {
      if (part.builtInAt) {
        if (!window.confirm('Убрать эту часть выписки из учёта? Её операции будут удалены (парные записи переводов тоже, если они созданы только из неё).')) { setBusy(false); return }
        const r = await removeStatementAccountFromLedger(ctx, part.id)
        setMsg({ kind: 'ok', text: `Убрано из учёта операций: ${r.removed}.${r.notes.length ? ' Корректировки: ' + r.notes.join(' ') : ''}` })
      } else {
        const r = await buildStatementAccountIntoLedger(ctx, part.id)
        setMsg({ kind: 'ok', text: `Встроено в учёт: создано операций ${r.created}${r.duplicates ? `, пропущено дублей ${r.duplicates}` : ''}.${r.notes.length ? ' Корректировки: ' + r.notes.join(' ') : ''}` })
      }
      bump(); onChanged()
    } catch (e) { setMsg({ kind: 'error', text: errorText(e) }) } finally { setBusy(false) }
  }
  async function remove() {
    const warn = docParts > 1 ? `Удалить весь файл выписки (счетов в нём: ${docParts})? ` : 'Удалить выписку? '
    if (!window.confirm(`${warn}Контрагенты и теги останутся. Встроенную в учёт выписку сначала нужно убрать из учёта.`)) return
    setBusy(true); setMsg(null)
    try { await deleteStatementDocument(ctx, doc.id); bump(); onChanged() } catch (e) { setMsg({ kind: 'error', text: errorText(e) }); setBusy(false) }
  }
  return (
    <div className={`acc doc${part.builtInAt ? ' done' : ''}`}>
      <div className="acc-head">
        <button type="button" className="acc-main" onClick={onToggle} aria-expanded={open}>
          <span className="acc-text"><span className="acc-title">{heading ?? period}</span><span className="acc-sum">{heading ? `${period} · ${sub}` : sub}</span></span>
          <span className="acc-chev">{open ? '▾' : '▸'}</span>
        </button>
      </div>
      {open && (
        <div className="acc-body">
          {part.openingMinor !== null && part.closingMinor !== null && <p className="muted">Остаток: {formatMinor(part.openingMinor, 2)} → {formatMinor(part.closingMinor, 2)} {cur}</p>}
          {part.incomeMinor !== null && part.expenseMinor !== null && <p className="muted">Приход: {formatMinor(part.incomeMinor, 2)} · Расход: {formatMinor(part.expenseMinor, 2)} {cur}</p>}
          <p className="muted">Строк: {rows.length}{dups ? `, дублей: ${dups}` : ''} · {part.builtInAt ? 'встроена в учёт' : 'не встроена в учёт'}</p>
          <button className={part.builtInAt ? 'btn' : 'btn primary'} disabled={busy || !ctx.actor.isOwner} onClick={() => void ledger()}>{part.builtInAt ? 'Убрать из учёта' : 'Встроить в учёт'}</button>
          {docParts > 1 && <p className="muted">Файл содержит ещё {docParts - 1} {docParts - 1 === 1 ? 'счёт' : 'счетов'} (всего строк {docRows}). Excel и удаление относятся ко всему файлу.</p>}
          <button className="btn" disabled={busy} onClick={() => void download()}>{docParts > 1 ? `Скачать Excel (весь файл, ${docParts} счетов)` : 'Скачать Excel'}</button>
          {dl && <FileActions f={dl} />}
          <button className="btn" disabled={busy || !ctx.actor.isOwner} onClick={() => void remove()}>{docParts > 1 ? 'Удалить весь файл' : 'Удалить выписку'}</button>
          {msg && <Notice kind={msg.kind === 'ok' ? 'ok' : 'warn'}>{msg.text}</Notice>}
        </div>
      )}
    </div>
  )
}

/** Шаг 1: выбрать PDF, разобрать, создать задачу. */
export function StatementNewScreen() {
  const { ctx, go, bump } = useApp()
  const [pdf, setPdf] = useState<Picked | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)

  async function start() {
    if (!pdf) return
    setBusy(true); setMsg(null)
    try {
      if (!pdf.bytes.length) throw new Error('Файл пустой (0 байт). Выберите его ещё раз, лучше из «Загрузки».')
      const st = /\.xlsx?$/i.test(pdf.name) ? await parseXlsxStatement(pdf.bytes.slice()) : parseSlspStatement(await extractPdfPages(pdf.bytes.slice()))
      if (st.bank === 'own') await validateOwnStatement(ctx, st)
      const task = await createStatementTask(ctx, st, pdf.name)
      bump()
      go('statementTask', { accountId: task.id })
    } catch (e) { setMsg({ kind: 'error', text: errorText(e) }); setBusy(false) }
  }

  return (
    <Screen title="Новая загрузка" back={<BackButton to="statements" label="Выписки" />}>
      <div className="card">
        <p>Шаг 1. Выберите выписку: PDF Slovenská sporiteľňa, XLSX ПриватБанка / monobank или наш шаблон Excel (кнопка «Скачать шаблон Excel» на экране «Выписки»). Разбор идёт на телефоне; сам PDF нигде не хранится, в базу попадает только разобранное без полных номеров.</p>
        <input type="file" accept="application/pdf,.pdf,.xlsx,.xls" disabled={busy}
          onChange={(e) => { setMsg(null); void readPicked(e.target.files?.[0]).then(setPdf).catch((x) => setMsg({ kind: 'error', text: errorText(x) })) }} />
        {pdf && <p className="muted">Выбран: {pdf.name}</p>}
        <button className="btn primary" disabled={busy || !pdf} onClick={() => void start()}>Загрузить и разобрать</button>
      </div>
      {busy && <p className="muted">Подождите…</p>}
      {msg && <Notice kind={msg.kind === 'ok' ? 'ok' : 'warn'}>{msg.text}</Notice>}
    </Screen>
  )
}

export function StatementTaskScreen({ taskId }: { taskId: string }) {
  const { ctx } = useApp()
  const task = useLoad(async () => (await listStatementTasks(ctx)).find((t) => t.id === taskId) ?? null, [taskId])
  return (
    <Screen title="Загрузка выписки" back={<BackButton to="statements" label="Выписки" />}>
      {task.loading && <Loading />}
      {task.error && <ErrorBox text={task.error} onRetry={task.reload} />}
      {task.data === null && !task.loading && !task.error && <p className="muted">Задача не найдена (возможно, удалена).</p>}
      {task.data && <TaskView task={task.data} reload={task.reload} />}
    </Screen>
  )
}

export function StatementAccountScreen({ taskId }: { taskId: string }) {
  const { ctx, bump, go } = useApp()
  const list = useLoad(() => taskAccountsStatus(ctx, taskId), [taskId])
  const accounts = useLoad(() => ctx.storage.list('accounts'), [])
  const [pick, setPick] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const NEW = 'new'

  async function save(key: string) {
    setBusy(true); setMsg(null)
    try {
      const status = await identifyStatementAccount(ctx, taskId, key, pick[key]!)
      bump()
      if (status.every((x) => x.account)) go('statementTask', { accountId: taskId })
      else { list.reload(); setMsg({ kind: 'ok', text: 'Признак сохранён.' }) }
    } catch (e) { setMsg({ kind: 'error', text: errorText(e) }) } finally { setBusy(false) }
  }

  return (
    <Screen title="Опознать счёт" back={<BackButton to="statementTask" label="Загрузка" />}>
      {list.loading && <Loading />}
      {list.error && <ErrorBox text={list.error} onRetry={list.reload} />}
      {msg && <Notice kind={msg.kind === 'ok' ? 'ok' : 'warn'}>{msg.text}</Notice>}
      {list.data && list.data.filter((x) => !x.account).length === 0 && <p className="muted">Все счета опознаны. Вернитесь назад и нажмите «Следующий шаг».</p>}
      {list.data && list.data.filter((x) => !x.account).map((x) => {
        const cands = (accounts.data ?? []).filter((a) => !a.archivedAt && a.currencyKey.toUpperCase() === x.currency.toUpperCase())
        const v = pick[x.key] ?? ''
        return (
          <div key={x.key} className="card">
            <p><b>Счёт неопознан</b>: …{x.key} {x.title} · {x.currency}</p>
            <select value={v} disabled={busy} onChange={(e) => setPick({ ...pick, [x.key]: e.target.value })}>
              <option value="">Выберите счёт ({x.currency})</option>
              {cands.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              <option value={NEW}>Новый счёт</option>
            </select>
            {v === NEW && (
              <Notice kind="warn">Заведите новый счёт (Счета, новый счёт): валюта {x.currency}. Затем вернитесь сюда, выберите его в списке и сохраните признак «последние 4 цифры …{x.key}». После этого счёт будет опознаваться сам. Повторите шаг.</Notice>
            )}
            <button className="btn primary" disabled={busy || !v || v === NEW} onClick={() => void save(x.key)}>Сохранить признак …{x.key}</button>
          </div>
        )
      })}
    </Screen>
  )
}

type StepStatus = 'done' | 'current' | 'future'

/** Шаг-аккордеон: заголовок из двух строк (название, результат), ⓘ со справкой, тело раскрывается нажатием. Будущие шаги нейтральные и не раскрываются. */
function Step({ title, summary, status, open, onToggle, info, children }: {
  title: string; summary: string; status: StepStatus; open: boolean; onToggle: () => void; info?: string; children?: ReactNode
}) {
  const [help, setHelp] = useState(false)
  const expandable = status !== 'future'
  return (
    <div className={`acc ${status}`}>
      <div className="acc-head">
        <button type="button" className="acc-main" disabled={!expandable} onClick={onToggle} aria-expanded={open}>
          <span className="acc-mark">{status === 'done' ? '✓' : status === 'current' ? '→' : '○'}</span>
          <span className="acc-text"><span className="acc-title">{title}</span><span className="acc-sum">{summary}</span></span>
          {expandable && <span className="acc-chev">{open ? '▾' : '▸'}</span>}
        </button>
        {info && expandable && <button type="button" className="acc-info" aria-label="Справка" aria-expanded={help} onClick={() => setHelp(!help)}>ⓘ</button>}
      </div>
      {info && help && expandable && <div className="acc-help">{info}</div>}
      {open && expandable && <div className="acc-body">{children}</div>}
    </div>
  )
}

function TaskView({ task, reload }: { task: StatementTask; reload: () => void }) {
  const { ctx, go, bump } = useApp()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const [xlsx, setXlsx] = useState<Picked | null>(null)
  const [openMap, setOpenMap] = useState<Record<number, boolean>>({})
  const [dl, setDl] = useState<{ step: number; f: ReadyFile } | null>(null)
  const deliver = async (step: number, name: string, bytes: Uint8Array) => {
    if (dl) releaseFile(dl.f)
    setDl({ step, f: prepareFile(name, bytes, XLSX) })
  }
  const dlLink = (step: number) => (dl && dl.step === step
    ? <FileActions f={dl.f} /> : null)
  const auto = useRef<Set<string>>(new Set())
  const st = taskStatement(task)
  const state = task.state as StatementTaskState
  const accs = useLoad(() => taskAccountsStatus(ctx, task.id), [task.id, task.updatedAt])
  const allAccountsKnown = !!accs.data && accs.data.length > 0 && accs.data.every((x) => x.account)
  const accountsPassed = !!state.accountsConfirmed || !!state.counterpartiesLoaded
  const cps = useLoad(() => counterpartyStatus(ctx, st), [task.id, task.updatedAt])
  const allKnown = !!cps.data && cps.data.unrecognized.length === 0
  const similar = useLoad(() => findSimilar(ctx, st), [task.id, task.updatedAt])
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const closed = !!state.operationsDone

  async function run(fn: () => Promise<string>) {
    setBusy(true); setMsg(null)
    try { setMsg({ kind: 'ok', text: await fn() }); reload() } catch (e) { logEvent('error', `шаг задачи: ${errorText(e)}`); setMsg({ kind: 'error', text: errorText(e) }) } finally { setBusy(false) }
  }

  // Автопереходы: счета опознаны → шаг 3; контрагенты опознаны → шаг 4 («Сохранить выписку»).
  useEffect(() => {
    if (busy || closed || task.status === 'done') return
    const once = (k: string, fn: () => Promise<void>) => {
      if (auto.current.has(k)) return
      auto.current.add(k)
      setBusy(true)
      void fn().then(() => { bump(); reload() }).catch((e) => setMsg({ kind: 'error', text: errorText(e) })).finally(() => setBusy(false))
    }
    if (!accountsPassed) { if (allAccountsKnown) once('acc', async () => { await confirmAccountsRecognized(ctx, task.id) }) }
    else if (!state.counterpartiesLoaded) { if (allKnown) once('cp', async () => { await confirmCounterpartiesRecognized(ctx, task.id) }) }
    else if (st.accounts.every((x) => reconcileAccount(x).ok)) {
      // Всё в порядке (сверка сошлась, контрагенты опознаны/загружены): выписка сохраняется сама.
      if (auto.current.has('save')) return
      auto.current.add('save'); setBusy(true)
      void saveStatementFromTask(ctx, task.id)
        .then((r) => { bump(); reload(); setMsg({ kind: 'ok', text: r.duplicates > 0 ? `Выписка сохранена автоматически: строк ${r.rows}, из них дублей ${r.duplicates} (помечены).` : `Выписка сохранена автоматически: строк ${r.rows}.` }) })
        .catch((e) => { logEvent('error', `автосохранение: ${errorText(e)}`); setMsg({ kind: 'error', text: errorText(e) }) })
        .finally(() => setBusy(false))
    }
  }, [busy, closed, task.status, accountsPassed, allAccountsKnown, allKnown, state.counterpartiesLoaded, st, ctx, task.id, bump, reload])

  const download = (onlyUnknown = false) => run(async () => {
    const a = st.accounts[0]!
    const name = `kontragenty_${a.periodEnd.slice(0, 7)}${onlyUnknown ? '_neopoznannye' : ''}.xlsx`
    await deliver(3, name, await buildCounterpartyWorkbook(ctx, st, { onlyUnknown }))
    await updateTaskState(ctx, task.id, { counterpartyFileDownloaded: true })
    return `Файл создан: ${name}${onlyUnknown ? ' (только неопознанные)' : ''}. Впишите имена во 2-ю колонку и загрузите обратно.`
  })
  const upload = () => run(async () => {
    if (!xlsx) return ''
    if (!xlsx.bytes.length) throw new Error('Файл пустой (0 байт): телефон отдал его без содержимого. Если правили файл в другом приложении, сохраните его заново (лучше «Сохранить как» в «Загрузки») и выберите ещё раз.')
    const r = await applyCounterpartyFile(ctx, await readCounterpartyWorkbook(xlsx.bytes.slice()))
    await recordCounterpartyUpload(ctx, task.id, xlsx.name, { ...r, rows: r.rowsLinked })
    bump()
    return `Принято. Строк: ${r.rowsLinked}, новых контрагентов: ${r.created}, признаков добавлено: ${r.identifiersAdded}${r.tagsSet ? `, тегов проставлено: ${r.tagsSet}` : ''}${r.reassigned ? `, переназначено: ${r.reassigned}` : ''}.`
  })
  const acceptPicked = () => run(async () => {
    const pairs = (similar.data ?? []).filter((p) => picked[p.text])
    if (!pairs.length) return ''
    const r = await acceptSimilar(ctx, pairs)
    setPicked({}); bump()
    return `Записано названий: ${r.rowsLinked}. Они опознаются как существующие контрагенты.`
  })
  const save = () => run(async () => {
    const r = await saveStatementFromTask(ctx, task.id); bump()
    return r.duplicates > 0 ? `Выписка сохранена: строк ${r.rows}, из них дублей ${r.duplicates} (помечены).` : `Выписка сохранена: строк ${r.rows}.`
  })
  async function remove() {
    if (!window.confirm('Удалить задачу? Разобранные данные будут стёрты. Сохранённые выписки и контрагенты останутся.')) return
    setBusy(true)
    try { await deleteStatementTask(ctx, task.id); bump(); go('statements') } catch (e) { setMsg({ kind: 'error', text: errorText(e) }); setBusy(false) }
  }

  const s2: StepStatus = accountsPassed ? 'done' : 'current'
  const s3: StepStatus = state.counterpartiesLoaded ? 'done' : accountsPassed ? 'current' : 'future'
  const s4: StepStatus = closed ? 'done' : state.counterpartiesLoaded ? 'current' : 'future'
  const isOpen = (n: number, s: StepStatus) => openMap[n] ?? s === 'current'
  const toggle = (n: number, s: StepStatus) => setOpenMap({ ...openMap, [n]: !isOpen(n, s) })

  const recs = st.accounts.map((a) => reconcileAccount(a))
  const opsTotal = st.accounts.reduce((n, a) => n + a.rows.length, 0)
  const s1sum = `${opsTotal} операций · ${recs.every((r) => r.ok) ? 'сверка сошлась' : 'НЕ СОШЛОСЬ'}`
  const s2sum = s2 === 'done' || allAccountsKnown
    ? (accs.data ?? []).map((x) => `…${x.key} ${x.account ? x.account.name : 'неопознан'}`).join('; ') || 'Счета опознаны'
    : 'Нужно опознать счёт'
  const s3sum = s3 === 'future' ? 'Ожидает шага 2'
    : cps.data ? `Контрагентов ${cps.data.total} · опознано ${cps.data.recognized}${state.counterpartiesTotals?.created ? ` · новых ${state.counterpartiesTotals.created}` : ''}${cps.data.unrecognized.length ? ` · не опознано ${cps.data.unrecognized.length}` : ''}` : 'Проверяю…'
  const s4sum = s4 === 'future' ? 'Ожидает шага 3'
    : closed
      ? (state.documentId ? `Сохранена: строк ${state.savedRows ?? 0}${state.savedDuplicates ? `, дублей ${state.savedDuplicates}` : ''}` : `Задача закрыта, записано операций: ${state.writtenCount ?? 0}`)
      : 'Готово к сохранению'

  return (
    <>
      <p><b>{task.title}</b></p>
      <Step title="Шаг 1. Файл разобран" summary={s1sum} status="done" open={isOpen(1, 'done')} onToggle={() => toggle(1, 'done')}>
        <p className="muted">Файл: {task.fileName} · {dateTimeRu(task.createdAt)}</p>
        {st.accounts.map((a, i) => (
          <div key={a.key}>
            <p>{a.title} …{a.key} · {a.currency} · {dateRu(a.periodStart)} — {dateRu(a.periodEnd)}, операций: {a.rows.length}</p>
            <p className="muted">Остаток: {formatMinor(a.openingMinor, 2)} → {formatMinor(a.closingMinor, 2)}</p>
            {recs[i]!.ok ? <Notice kind="ok">Сверка сошлась до копейки.</Notice>
              : <Notice kind="warn">НЕ СОШЛОСЬ{recs[i]!.firstBadRow ? `: первая строка ${recs[i]!.firstBadRow}` : ''}. Строк с расхождением: {recs[i]!.badRows.length}.</Notice>}
          </div>
        ))}
      </Step>
      <Step title="Шаг 2. Опознание счёта" summary={s2sum} status={s2} open={isOpen(2, s2)} onToggle={() => toggle(2, s2)}>
        {accs.loading && <p className="muted">Проверяю…</p>}
        {accs.error && <ErrorBox text={accs.error} onRetry={accs.reload} />}
        {accs.data && accs.data.map((x) => (
          <p key={x.key}>…{x.key} {x.title}: {x.account ? <>счёт «{x.account.name}»</> : <b>счёт неопознан</b>}</p>
        ))}
        {!accountsPassed && accs.data && !allAccountsKnown && (
          <button className="btn primary" disabled={busy} onClick={() => go('statementAccount', { accountId: task.id })}>Опознать счёт</button>
        )}
      </Step>
      <Step title="Шаг 3. Контрагенты" summary={s3sum} status={s3} open={isOpen(3, s3)} onToggle={() => toggle(3, s3)}
        info="Сначала можно принять похожие названия из списка. Затем скачайте файл (на первом листе инструкция для ИИ), впишите во 2-ю колонку имена из справочника (пусто = новый контрагент), загрузите обратно. Если в файле ошибка, ничего не записывается. Если все опознаны, файл не обязателен: шаг пройдёт сам, файл можно скачать для проверки, пока задача не удалена.">
        {state.counterpartiesLoaded && state.counterpartiesTotals && state.counterpartiesFile && (
          <Notice kind="ok">
            Загружен файл {state.counterpartiesFile}{state.counterpartiesAt ? ` (${dateTimeRu(state.counterpartiesAt)})` : ''}. Новых контрагентов {state.counterpartiesTotals.created}, признаков добавлено {state.counterpartiesTotals.identifiersAdded}{state.counterpartiesTotals.reassigned ? `, переназначено ${state.counterpartiesTotals.reassigned}` : ''}.
          </Notice>
        )}
        {cps.data && <p>Контрагентов в выписке: {cps.data.total} · опознано: {cps.data.recognized} · не опознано: {cps.data.unrecognized.length}</p>}
        {cps.data && cps.data.unrecognized.length > 0 && (
          <p className="muted">Не опознаны: {cps.data.unrecognized.slice(0, 5).map((g) => g.text).join('; ')}{cps.data.unrecognized.length > 5 ? ` и ещё ${cps.data.unrecognized.length - 5}` : ''}</p>
        )}
        {!state.counterpartiesLoaded && state.counterpartyFileDownloaded && !allKnown && <p className="muted">Файл уже скачан. Правьте его и загрузите ниже.</p>}
        {!state.counterpartiesLoaded && similar.data && similar.data.length > 0 && (
          <div>
            <p><b>Похожие в справочнике.</b> Отметьте, с чем согласны: название из выписки станет названием этого контрагента, дальше он опознаётся сам.</p>
            {similar.data.map((p) => (
              <label key={p.text} style={{ display: 'block', padding: '8px 0' }}>
                <input type="checkbox" checked={!!picked[p.text]} disabled={busy} onChange={(e) => setPicked({ ...picked, [p.text]: e.target.checked })} />{' '}
                {p.text} <span className="muted">→</span> <b>{p.candidate}</b>
              </label>
            ))}
            <button className="btn primary" disabled={busy || !similar.data.some((p) => picked[p.text])} onClick={() => void acceptPicked()}>Записать отмеченные</button>
          </div>
        )}
        {!allKnown && <button className="btn primary" disabled={busy} onClick={() => void download(true)}>Скачать неопознанных{cps.data ? ` (${cps.data.unrecognized.length})` : ''}</button>}
        <button className={allKnown ? 'btn' : 'btn'} disabled={busy} onClick={() => void download(false)}>Скачать всех контрагентов</button>
        {dlLink(3)}
        <input type="file" accept=".xlsx" disabled={busy}
          onChange={(e) => { setMsg(null); void readPicked(e.target.files?.[0]).then(setXlsx).catch((x) => setMsg({ kind: 'error', text: errorText(x) })) }} />
        {xlsx && <p className="muted">Выбран: {xlsx.name}</p>}
        <button className="btn primary" disabled={busy || !xlsx} onClick={() => void upload()}>Загрузить правленый файл</button>
      </Step>
      <Step title="Шаг 4. Сохранить выписку" summary={s4sum} status={s4} open={isOpen(4, s4)} onToggle={() => toggle(4, s4)}
        info="Выписка сохраняется документом: период, остаток на начало и конец по каждому счёту и строки. Операции в учёт не записываются: это делает отдельная процедура встраивания. Если какие-то строки уже есть в ранее сохранённых выписках, они помечаются как дубли. Если все строки уже есть, выписка не сохраняется. Сохранённые выписки смотрите на экране «Выписки».">
        {closed
          ? <Notice kind="ok">{state.documentId ? 'Выписка сохранена. Смотрите её в списке «Выписки».' : 'Задача закрыта.'}</Notice>
          : <button className="btn primary" disabled={busy || !recs.every((r) => r.ok)} onClick={() => void save()}>Сохранить выписку</button>}
        {closed && <button className="btn" disabled={busy} onClick={() => go('statements')}>К списку выписок</button>}
      </Step>
      {busy && <p className="muted">Подождите…</p>}
      {msg && <Notice kind={msg.kind === 'ok' ? 'ok' : 'warn'}>{msg.text}</Notice>}
      <button className="btn" disabled={busy} onClick={() => void remove()}>Удалить задачу</button>
    </>
  )
}
