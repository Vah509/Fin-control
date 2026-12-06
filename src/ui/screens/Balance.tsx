import { useMemo, useState, type FormEvent } from 'react'
import { lastEnteredBalances, saveEnteredBalance } from '../../core'
import { useApp } from '../app'
import { useLoad } from '../hooks'
import { errorText, parseAmountInput, todayLocal } from '../format'
import { BackButton, Notice, Screen, useCurrencyFormat } from '../parts'

/** Ввод остатка (учёт остатками): фиксирует остаток на дату. Корректировок и операций не создаёт, выписки не затрагивает. */
export function BalanceScreen({ initialAccountId }: { initialAccountId?: string }) {
  const { ctx, ref, bump } = useApp()
  const { fmt, dec, code } = useCurrencyFormat()
  const accounts = ref.accounts.filter((a) => !a.archivedAt)
  const [accountId, setAccountId] = useState(accounts.some((a) => a.id === initialAccountId) ? initialAccountId! : accounts[0]?.id ?? '')
  const [date, setDate] = useState(todayLocal())
  const [text, setText] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)
  const account = accounts.find((a) => a.id === accountId) ?? null
  const last = useLoad(async () => (accountId ? (await lastEnteredBalances(ctx, [accountId])).get(accountId) ?? null : null), [accountId, refresh])
  const parsed = useMemo(() => parseAmountInput(text, account ? dec(account.currencyKey) : 2), [text, account, dec])
  const valid = parsed !== null && 'minor' in parsed

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!account || !valid) return
    setBusy(true); setError(null); setResult(null)
    try {
      await saveEnteredBalance(ctx, { accountId: account.id, date, balanceMinor: parsed.minor, note: note.trim() || null })
      setResult(`Сохранено: остаток ${fmt(parsed.minor, account.currencyKey)} на ${date.split('-').reverse().join('.')}.`)
      setText(''); setNote(''); setRefresh((n) => n + 1); bump()
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }

  if (accounts.length === 0) return <Screen title="Ввод остатка" back={<BackButton to="home" />}><Notice kind="info">Нет открытых счетов.</Notice></Screen>
  return (
    <Screen title="Ввод остатка" back={<BackButton to="home" />}>
      <form onSubmit={submit} className="form">
        <label>Счёт
          <select value={accountId} onChange={(e) => { setAccountId(e.target.value); setResult(null); setError(null) }}>
            {ref.projects.map((p) => (
              <optgroup key={p.id} label={p.name}>
                {accounts.filter((a) => a.projectId === p.id).map((a) => <option key={a.id} value={a.id}>{a.name} · {code(a.currencyKey)}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        {account && last.data && <p className="row-sub">Прошлый остаток: {fmt(last.data.balanceMinor, account.currencyKey)} на {last.data.date.split('-').reverse().join('.')}</p>}
        <label>Дата<input type="date" value={date} onChange={(e) => { setDate(e.target.value); setResult(null) }} required /></label>
        <label>Остаток{account ? `, ${code(account.currencyKey)}` : ''}
          <input inputMode="decimal" autoComplete="off" placeholder="0,00" value={text} onChange={(e) => { setText(e.target.value); setResult(null) }} />
        </label>
        {parsed && 'error' in parsed && <p className="warn-text">{parsed.error}</p>}
        <Notice kind="info">Остаток только фиксируется, корректировки не создаются и учёт по выпискам не меняется.</Notice>
        <label>Примечание (необязательно)
          <textarea className="note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && <div className="box error" role="alert">{error}</div>}
        {result && <div className="box ok" role="status">{result}</div>}
        <button className="btn primary" disabled={busy || !valid || !account}>{busy ? 'Сохраняем…' : 'Сохранить остаток'}</button>
      </form>
    </Screen>
  )
}
