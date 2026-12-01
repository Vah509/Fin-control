import { useState } from 'react'
import { buildCheckWorkbook, checkAccounts, checkFileName, type AccountCheck, type CheckIssue, type CheckReport } from '../../core'
import { useApp } from '../app'
import { errorText } from '../format'
import { useLoad } from '../hooks'
import { saveFile } from '../saveFile'
import { BackButton, ErrorBox, Loading, Notice, Screen } from '../parts'

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MARK = { error: '❌', gap: '⚠️', info: 'ℹ️' } as const

/** «2026-01, 2026-02, 2026-04» -> «2026-01 – 2026-02; 2026-04» */
function monthRanges(months: string[]): string {
  const idx = (m: string) => +m.slice(0, 4) * 12 + +m.slice(5, 7)
  const out: string[] = []
  let s = 0
  for (let i = 1; i <= months.length; i++) {
    if (i === months.length || idx(months[i]!) !== idx(months[i - 1]!) + 1) { out.push(i - 1 === s ? months[s]! : `${months[s]} – ${months[i - 1]}`); s = i }
  }
  return out.join('; ')
}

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
      <Lines a={a} kinds={['error', 'gap']} />
      <details>
        <summary>Все проверки ({a.checks.length})</summary>
        <ul className="plain">
          {a.checks.map((c) => <li key={c.code}>{c.count === 0 ? '✅' : MARK[c.severity]} {c.title}{c.count ? `: ${c.count}` : ''}</li>)}
        </ul>
      </details>
      {a.issues.some((i) => i.severity === 'info') && <details><summary>Справочные замечания</summary><Lines a={a} kinds={['info']} /></details>}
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
  const [dl, setDl] = useState<{ name: string; url: string } | null>(null)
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
    setBusy(true); setError(null); setReport(null); setDl(null)
    try { setReport(await checkAccounts(ctx, list.filter((a) => chosen.includes(a.id)).map((a) => a.id), fromYear, to)); setStep(3) }
    catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  async function download() {
    if (!report) return
    setBusy(true); setError(null)
    try {
      if (dl) URL.revokeObjectURL(dl.url)
      const name = checkFileName(report)
      const url = await saveFile(name, await buildCheckWorkbook(report), XLSX)
      setDl(url ? { name, url } : null)
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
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
          <button className="btn" disabled={chosen.length === 0} onClick={() => setStep(2)}>Далее ({chosen.length})</button>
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
            <button className="btn" disabled={busy || fromYear > to} onClick={() => void run()}>{busy ? 'Проверяю…' : 'Проверить'}</button>
          </div>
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
              <button className="btn" disabled={busy} onClick={() => void download()}>{busy ? 'Готовлю…' : 'Скачать Excel'}</button>
            </div>
            {dl && <a className="btn" href={dl.url} download={dl.name}>Файл не скачался? Нажмите, чтобы сохранить: {dl.name}</a>}
          </div>
          {report.accounts.map((a) => <AccountBlock key={a.accountId} a={a} />)}
        </>
      )}
      {busy && step !== 2 && <Loading />}
    </Screen>
  )
}
