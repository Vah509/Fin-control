import { useState } from 'react'
import { buildCheckWorkbook, checkAccounts, checkFileName, monthRanges, reconcileAllAdjustments, type AccountCheck, type CheckIssue, type CheckReport } from '../../core'
import { useApp } from '../app'
import { errorText } from '../format'
import { useLoad } from '../hooks'
import { logEvent } from '../eventLog'
import { prepareFile, releaseFile, type ReadyFile } from '../saveFile'
import { FileActions } from '../FileActions'
import { BackButton, ErrorBox, Loading, Notice, Screen } from '../parts'

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MARK = { error: '❌', gap: '⚠️', info: 'ℹ️' } as const

function Lines({ a, kinds }: { a: AccountCheck; kinds: CheckIssue['severity'][] }) {
  const list = a.issues.filter((i) => kinds.includes(i.severity))
  const noSt = list.filter((i) => i.code === 'NO_STATEMENT').map((i) => i.month!)
  const rest = list.filter((i) => i.code !== 'NO_STATEMENT')
  if (!list.length) return <p className="muted">Нет.</p>
  return (
    <ul className="plain">
      {noSt.length > 0 && <li>{MARK.gap} Нет выписки за месяцы: {monthRanges(noSt)}</li>}
      {rest.map((i, k) => <li key={k}>{MARK[i.severity]} {i.month ? `${i.month}: ` : ''}{i.message}</li>)}
    </ul>
  )
}

function AccountBlock({ a }: { a: AccountCheck }) {
  const n = (s: CheckIssue['severity']) => a.issues.filter((i) => i.severity === s).reduce((t, i) => t + i.count, 0)
  const e = n('error'), g = n('gap')
  return (
    <div className="card">
      <p><b>{a.name}</b> <span className="muted">{a.currency}</span></p>
      <p>{e ? `❌ Ошибок: ${e}` : '✅ Ошибок нет'}{' · '}{g ? `⚠️ Дыр: ${g}` : '✅ Дыр нет'}</p>
      {!a.movements && <p className="muted">Счёт ведётся остатками: выписки не нужны, дыры по месяцам не проверяются.</p>}
      {a.movements && <p className="muted">{a.firstStatementMonth ? `Первая выписка: ${a.firstStatementMonth}. Месяцы до неё и текущий месяц не проверяются.` : 'Выписок нет: дыры по месяцам не проверяются.'}</p>}
      <Lines a={a} kinds={['error', 'gap']} />
      <details>
        <summary>Все проверки ({a.checks.length})</summary>
        <ul className="plain">
          {a.checks.map((c) => <li key={c.code}>{c.count === 0 ? '✅' : MARK[c.severity]} {c.title}{c.count ? `: ${c.count}` : ''}</li>)}
        </ul>
      </details>
      {a.issues.some((i) => i.severity === 'info') && <details><summary>Справочные замечания</summary><Lines a={a} kinds={['info']} /></details>}
      <p><b>Что сделать</b></p>
      {a.todo.length ? <ol>{a.todo.map((t, k) => <li key={k}>{t}</li>)}</ol> : <p>✅ Ничего делать не нужно.</p>}
    </div>
  )
}

export function AccountCheckScreen() {
  const { ctx, ref } = useApp()
  const thisYear = new Date().getFullYear()
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [chosen, setChosen] = useState<string[]>([])
  const [from, setFrom] = useState<number | null>(null)
  const [to, setTo] = useState(thisYear)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [report, setReport] = useState<CheckReport | null>(null)
  const [dl, setDl] = useState<ReadyFile | null>(null)
  const [what, setWhat] = useState('Загрузка…')
  const [fixNotes, setFixNotes] = useState<string[] | null>(null)
  const list = ref.accounts.filter((a) => !a.archivedAt)
  const periods = useLoad(() => ctx.storage.list('balancePeriods'), [])
  const firstYear = (() => {
    const ys = (periods.data ?? []).filter((p) => chosen.includes(p.accountId)).map((p) => +p.periodStart.slice(0, 4))
    return ys.length ? Math.min(...ys) : thisYear
  })()
  const fromYear = from ?? firstYear
  const years = Array.from({ length: thisYear - 2014 }, (_, i) => thisYear - i)
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))

  async function run() {
    setWhat('Проверяю счета…'); setBusy(true); setError(null); setReport(null); setDl(null)
    try { setReport(await checkAccounts(ctx, list.filter((a) => chosen.includes(a.id)).map((a) => a.id), fromYear, to)); setStep(3) }
    catch (e) { logEvent('error', `проверка счетов: ${errorText(e)}`); setError(errorText(e)) } finally { setBusy(false) }
  }
  async function fixAdjustments() {
    setWhat('Пересчитываю корректировки…'); setBusy(true); setError(null); setFixNotes(null)
    try {
      const r = await reconcileAllAdjustments(ctx, list.filter((a) => chosen.includes(a.id)).map((a) => a.id))
      setFixNotes(r.length ? r.flatMap((x) => x.notes.map((n) => `${x.name}: ${n}`)) : ['Корректировки уже в порядке.'])
      setReport(await checkAccounts(ctx, list.filter((a) => chosen.includes(a.id)).map((a) => a.id), fromYear, to))
    } catch (e) { logEvent('error', `корректировки: ${errorText(e)}`); setError(errorText(e)) } finally { setBusy(false) }
  }
  async function download() {
    if (!report) return
    setWhat('Готовлю Excel…'); setBusy(true); setError(null)
    try {
      releaseFile(dl)
      setDl(prepareFile(checkFileName(report), await buildCheckWorkbook(report), XLSX))
    } catch (e) { logEvent('error', `Excel проверки: ${errorText(e)}`); setError(errorText(e)) } finally { setBusy(false) }
  }

  return (
    <Screen title="Проверка счетов" back={<BackButton to="more" label="Прочее" />}>
      {periods.error && <ErrorBox text={periods.error} onRetry={periods.reload} />}
      {step === 1 && (
        <div className="card">
          <p><b>Шаг 1 из 3. Счета</b></p>
          <div className="actions">
            <button className="btn" onClick={() => setChosen(list.map((a) => a.id))}>Выбрать все</button>
            <button className="btn" onClick={() => setChosen([])}>Снять все</button>
          </div>
          <ul className="plain rows">
            {list.map((a) => (
              <li key={a.id} className="row">
                <label className="check"><input type="checkbox" checked={chosen.includes(a.id)} onChange={() => toggle(a.id)} /><span>{a.name} <span className="muted">{a.currencyKey.toUpperCase()}</span></span></label>
              </li>
            ))}
          </ul>
          <button className="btn primary" disabled={chosen.length === 0} onClick={() => setStep(2)}>Следующий шаг ({chosen.length})</button>
        </div>
      )}
      {step === 2 && (
        <div className="card">
          <p><b>Шаг 2 из 3. Период</b></p>
          {periods.loading && <Loading />}
          <label className="form">С года
            <select value={fromYear} onChange={(e) => setFrom(+e.target.value)}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
          </label>
          <label className="form">По год (до сегодняшней даты)
            <select value={to} onChange={(e) => setTo(+e.target.value)}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
          </label>
          {fromYear > to && <Notice>Начальный год позже конечного.</Notice>}
          {error && <ErrorBox text={error} />}
          <div className="actions">
            <button className="btn" onClick={() => setStep(1)}>Назад</button>
            <button className="btn primary" disabled={busy || fromYear > to} onClick={() => void run()}>{busy ? 'Проверяю…' : 'Проверить'}</button>
          </div>
          {busy && <Loading what={what} />}
        </div>
      )}
      {step === 3 && report && (
        <>
          <div className="card">
            <p><b>Шаг 3 из 3. Результат</b></p>
            <p className="muted">Счетов: {report.accounts.length}. Период: с 01.01.{report.fromYear} по {report.rangeEnd.slice(8, 10)}.{report.rangeEnd.slice(5, 7)}.{report.rangeEnd.slice(0, 4)}. Ничего не изменено.</p>
            {error && <ErrorBox text={error} />}
            <div className="actions">
              <button className="btn" onClick={() => setStep(2)}>Изменить период</button>
              <button className="btn primary" disabled={busy} onClick={() => void download()}>{busy ? 'Готовлю…' : 'Скачать Excel'}</button>
            </div>
            <button className="btn" disabled={busy} onClick={() => void fixAdjustments()}>Привести корректировки в порядок</button>
            {busy && <Loading what={what} />}
            {fixNotes && <div className="box ok" role="status">{fixNotes.map((n, i) => <div key={i}>{n}</div>)}</div>}
            {dl && <FileActions f={dl} />}
          </div>
          {report.accounts.map((a) => <AccountBlock key={a.accountId} a={a} />)}
        </>
      )}
      
    </Screen>
  )
}
