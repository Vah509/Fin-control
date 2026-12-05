import { useState } from 'react'
import { createManualOperation, normalizePercent, percentLabel, serviceAmountMinor, tagTree } from '../../core'
import type { Counterparty } from '../../data/types'
import { useApp } from '../app'
import { errorText, localInputToIso, parseAmountInput, toLocalInput } from '../format'
import { useLoad } from '../hooks'
import { pressKey } from '../keypad'
import { BackButton, ErrorBox, Loading, Notice, Screen, useCurrencyFormat } from '../parts'

type Pick = { kind: 'existing'; cp: Counterparty } | { kind: 'new'; name: string }
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫']

/** Ручной приход или расход: крупная клавиатура суммы, контрагент (найти или создать), комментарий, дата (по умолчанию сейчас). */
export function ManualOperationScreen({ accountId, direction }: { accountId: string; direction: 'income' | 'expense' }) {
  const { ctx, ref, bump, back } = useApp()
  const { code, dec, fmt } = useCurrencyFormat()
  const account = ref.accounts.find((a) => a.id === accountId)
  const data = useLoad(async () => {
    const [cps, groups, tags] = await Promise.all([ctx.storage.list('counterparties'), ctx.storage.list('tagGroups'), ctx.storage.list('tags')])
    return { cps: cps.filter((c) => c.kind !== 'own_account'), tree: tagTree(groups, tags), tags }
  }, [])
  const [text, setText] = useState('')
  const [pick, setPick] = useState<Pick | null>(null)
  const [newTag, setNewTag] = useState('')
  const [q, setQ] = useState('')
  const [comment, setComment] = useState('')
  const [dateOpen, setDateOpen] = useState(false)
  const [dt, setDt] = useState(toLocalInput())
  const [pctText, setPctText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!account) return <Screen title="Операция" back={<BackButton to="accounts" label="Счета" />}><Notice kind="info">Счёт не найден.</Notice></Screen>
  const d = dec(account.currencyKey), cur = code(account.currencyKey)
  const isIncome = direction === 'income'
  const parsed = parseAmountInput(text, d)
  const minor = parsed && 'minor' in parsed ? parsed.minor : 0
  const query = q.trim()
  const matches = query && data.data ? data.data.cps.filter((c) => c.name.toLowerCase().includes(query.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 6) : []
  const exact = !!data.data?.cps.some((c) => c.name.toLowerCase() === query.toLowerCase())
  const showService = isIncome && account.type === 'firm'
  const pctValue = pctText ?? account.servicePercent ?? ''
  let pct: string | null = null, pctErr: string | null = null
  if (showService) { try { pct = normalizePercent(pctValue) } catch (e) { pctErr = errorText(e) } }
  const fee = pct && minor > 0 ? serviceAmountMinor(minor, pct) : 0
  const tagName = (id: string | null) => (id ? data.data?.tags.find((t) => t.id === id)?.name ?? '' : '')

  async function save() {
    setBusy(true); setError(null)
    try {
      const iso = dateOpen ? localInputToIso(dt) : null
      if (dateOpen && !iso) throw new Error('Дата указана неверно')
      await createManualOperation(ctx, {
        accountId, direction, amountMinor: minor, bookedAt: iso ?? undefined,
        ...(pick?.kind === 'existing' ? { counterpartyId: pick.cp.id } : pick?.kind === 'new' ? { newCounterparty: { name: pick.name, tagId: newTag || null } } : {}),
        comment: comment.trim() || null,
        ...(showService ? { servicePercent: pctValue } : {}),
      })
      bump(); back('account')
    } catch (e) { setError(errorText(e)); setBusy(false) }
  }

  return (
    <Screen title={isIncome ? 'Приход' : 'Расход'} back={<BackButton to="account" label="Счёт" />}>
      <p className="muted">{account.name}</p>
      {data.loading && <Loading />}
      <div className={`amount-display ${isIncome ? 'plus' : 'minus'}`} aria-live="polite">{isIncome ? '+' : '−'}{text || '0'} <span className="muted">{cur}</span></div>
      <div className="keypad">
        {KEYS.map((k) => (
          <button key={k} className="btn key" disabled={busy || (k === '.' && d === 0)} aria-label={k === '⌫' ? 'Стереть' : k} onClick={() => setText((t) => pressKey(t, k, d))}>{k === '.' ? ',' : k}</button>
        ))}
      </div>
      {parsed && 'error' in parsed && <Notice kind="info">{parsed.error}</Notice>}

      {showService && (
        <div className="card">
          <label className="form">Процент услуги
            <input inputMode="decimal" value={pctValue} placeholder="0 = без услуги" onChange={(e) => setPctText(e.target.value)} />
          </label>
          {pctErr && <p className="warn-text">{pctErr}</p>}
          {pct && fee !== 0 && <p className="muted">Услуга {percentLabel(pct)}: {fee > 0 ? '+' : '−'}{fmt(Math.abs(fee), account.currencyKey)} ({fee < 0 ? 'запись «комиссия»' : 'дополнительный приход'}). Итого на счёт: {fmt(minor + fee, account.currencyKey)}.</p>}
        </div>
      )}

      <div className="card">
        <p><b>Контрагент</b> <span className="muted">(необязательно)</span></p>
        {pick?.kind === 'existing' && (
          <p>{pick.cp.name}{pick.cp.defaultTagId ? <span className="muted"> · тег: {tagName(pick.cp.defaultTagId)}</span> : <span className="muted"> · без тега</span>} <button className="link" onClick={() => setPick(null)}>Сменить</button></p>
        )}
        {pick?.kind === 'new' && (
          <>
            <p>Новый: <b>{pick.name}</b> <button className="link" onClick={() => setPick(null)}>Сменить</button></p>
            <label className="form">Тег нового контрагента
              <select value={newTag} onChange={(e) => setNewTag(e.target.value)}>
                <option value="">— без тега —</option>
                {data.data?.tree.map((x) => <optgroup key={x.group.id} label={x.group.name}>{x.tags.filter((t) => !t.archivedAt).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>)}
              </select>
            </label>
          </>
        )}
        {!pick && (
          <>
            <input type="search" placeholder="Найти или создать контрагента" value={q} onChange={(e) => setQ(e.target.value)} />
            <ul className="plain">
              {matches.map((c) => (
                <li key={c.id}><button className="tag-open cp-pick" onClick={() => { setPick({ kind: 'existing', cp: c }); setQ('') }}>{c.name}<span className="muted">{c.defaultTagId ? ` · ${tagName(c.defaultTagId)}` : ''}</span></button></li>
              ))}
              {query && !exact && <li><button className="tag-open cp-pick" onClick={() => { setPick({ kind: 'new', name: query }); setNewTag(''); setQ('') }}>＋ Создать «{query}»</button></li>}
            </ul>
          </>
        )}
      </div>

      <label className="form">Комментарий <span className="muted">(необязательно)</span>
        <textarea className="note" rows={3} value={comment} maxLength={500} placeholder="Например: покупка телефона" onChange={(e) => setComment(e.target.value)} />
      </label>
      <p className="muted">
        Дата: {dateOpen ? '' : 'сейчас '}
        {dateOpen ? <input type="datetime-local" value={dt} onChange={(e) => setDt(e.target.value)} /> : <button className="link" onClick={() => setDateOpen(true)}>Изменить</button>}
      </p>
      {account.trackingMode === 'balance_and_movements' && <p className="muted">Операция будет помечена как ручная. Если позже загрузите выписку за этот период, удалите её, иначе она задвоится.</p>}
      {error && <ErrorBox text={error} />}
      <div className="save-bar">
        <button className={`btn primary`} disabled={busy || minor <= 0 || !!pctErr} onClick={() => void save()}>{busy ? 'Сохраняю…' : `Сохранить ${isIncome ? 'приход' : 'расход'}`}</button>
      </div>
    </Screen>
  )
}
