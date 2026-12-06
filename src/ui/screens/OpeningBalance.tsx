import { useMemo, useState, type FormEvent } from 'react'
import { setOpeningBalance } from '../../core'
import { useApp } from '../app'
import { errorText, parseAmountInput, todayLocal } from '../format'
import { BackButton, Notice, Screen, useCurrencyFormat } from '../parts'

/** Начальный остаток счёта: единственная корректировка, которую создаёт владелец (для наличных, людей и счетов без выписок). Выписка приоритетнее. */
export function OpeningBalanceScreen({ accountId }: { accountId?: string }) {
  const { ctx, ref, bump, reloadRef } = useApp()
  const { code, dec } = useCurrencyFormat()
  const account = ref.accounts.find((a) => a.id === accountId)
  const [date, setDate] = useState(todayLocal())
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string[] | null>(null)
  const parsed = useMemo(() => parseAmountInput(text, account ? dec(account.currencyKey) : 2), [text, account, dec])
  if (!account) return <Screen title="Начальный остаток" back={<BackButton to="accounts" label="Счета" />}><Notice kind="info">Счёт не найден.</Notice></Screen>
  const valid = parsed !== null && 'minor' in parsed

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!valid) return
    setBusy(true); setError(null); setDone(null)
    try {
      const r = await setOpeningBalance(ctx, { accountId: account!.id, date, balanceMinor: parsed.minor })
      await reloadRef(); bump()
      setDone([r.transaction ? 'Начальный остаток сохранён.' : 'Дата внутри периода выписки: выписка приоритетнее, начальный остаток не нужен.', ...r.notes])
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }

  return (
    <Screen title="Начальный остаток" back={<BackButton to="account" label={account.name} />}>
      <p className="row-sub">{account.name} · {code(account.currencyKey)}. Остаток на начало выбранного дня; операции раньше этой даты не допускаются. Если есть выписки, она приоритетнее: корректировка пересчитается или удалится сама, об этом будет сообщение.</p>
      <form onSubmit={submit} className="form">
        <label>Дата<input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></label>
        <label>Сумма, {code(account.currencyKey)}
          <input inputMode="decimal" autoComplete="off" placeholder="0,00" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        {parsed && 'error' in parsed && <p className="warn-text">{parsed.error}</p>}
        {error && <div className="box error" role="alert">{error}</div>}
        {done && <div className="box ok" role="status">{done.map((x, i) => <div key={i}>{x}</div>)}</div>}
        <button className="btn primary" disabled={busy || !valid || !date}>{busy ? 'Сохраняем…' : 'Сохранить'}</button>
      </form>
    </Screen>
  )
}
