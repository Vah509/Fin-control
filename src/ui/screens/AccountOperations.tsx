import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { Transaction } from '../../data/types'
import { listAccountOperations, softDeleteTransaction, tagTree, updateTransaction, type OperationsCursor } from '../../core'
import { useApp } from '../app'
import { useLoad } from '../hooks'
import { dateRu, errorText, localInputToIso, parseAmountInput, toLocalInput } from '../format'
import { BackButton, Loading, Notice, Screen, useCurrencyFormat } from '../parts'

const TYPE_TEXT = { income: 'Приход', expense: 'Расход', transfer: 'Перевод', fee: 'Комиссия', adjustment: 'Корректировка' } as const

function timeRu(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
function dayOf(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : dateRu(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)
}
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
/** Заголовок месяца для списка операций: «ноябрь 2026». */
export function monthTitle(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getMonth()]} ${d.getFullYear()}`
}
function rawDescription(t: Transaction): string | null {
  const r = t.raw
  if (r && typeof r === 'object' && !Array.isArray(r) && typeof r.description === 'string' && r.description.trim()) return r.description.trim()
  return null
}

/** Операции счёта: бесконечная прокрутка (по 50, курсор по дате и id), без периода. Строка раскрывается: тег, описание. */
export function AccountOperationsScreen({ accountId }: { accountId: string }) {
  const { ctx, ref, version, bump } = useApp()
  const { fmt, dec } = useCurrencyFormat()
  const account = ref.accounts.find((a) => a.id === accountId)
  const dict = useLoad(async () => {
    const [cps, tags, groups] = await Promise.all([ctx.storage.list('counterparties'), ctx.storage.list('tags'), ctx.storage.list('tagGroups')])
    return { cps: new Map(cps.map((c) => [c.id, c])), tags: new Map(tags.map((t) => [t.id, t])), groups: new Map(groups.map((g) => [g.id, g.name])), tree: tagTree(groups, tags) }
  }, [])

  const [items, setItems] = useState<Transaction[]>([])
  const [next, setNext] = useState<OperationsCursor | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [edit, setEdit] = useState<{ id: string; amount: string; dt: string; comment: string; tag: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [actErr, setActErr] = useState<string | null>(null)
  const busy = useRef(false)
  const gen = useRef(0)
  const sentinel = useRef<HTMLDivElement | null>(null)

  const loadPage = useCallback(async (cursor: OperationsCursor | null, myGen: number) => {
    if (busy.current) return
    busy.current = true; setLoading(true); setError(null)
    try {
      const page = await listAccountOperations(ctx, accountId, cursor)
      if (myGen !== gen.current) return
      setItems((prev) => (cursor ? [...prev, ...page.items] : page.items))
      setNext(page.next)
    } catch (e) {
      if (myGen === gen.current) setError(errorText(e))
    } finally {
      busy.current = false
      if (myGen === gen.current) setLoading(false)
    }
  }, [ctx, accountId])

  // Первая страница: при входе и после изменений данных (version).
  useEffect(() => {
    gen.current += 1; busy.current = false
    setItems([]); setNext(null); setOpen(null)
    void loadPage(null, gen.current)
  }, [loadPage, version])

  // Подгрузка, когда низ списка попал в экран.
  useEffect(() => {
    const el = sentinel.current
    if (!el || !next || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((e) => { if (e[0]?.isIntersecting && !busy.current) void loadPage(next, gen.current) }, { rootMargin: '400px' })
    io.observe(el)
    return () => io.disconnect()
  }, [next, loadPage, items.length])

  async function act(fn: () => Promise<unknown>) {
    setSaving(true); setActErr(null)
    try { await fn(); setEdit(null); setOpen(null); bump() } catch (e) { setActErr(errorText(e)) } finally { setSaving(false) }
  }
  function startEdit(t: Transaction) {
    const d = dec(t.currencyKey)
    setActErr(null)
    setEdit({ id: t.id, amount: (Math.abs(t.amountMinor) / 10 ** d).toFixed(d).replace('.', ','), dt: toLocalInput(new Date(t.bookedAt)), comment: t.comment ?? '', tag: t.tagId ?? '' })
  }
  function saveEdit(t: Transaction) {
    const e = edit!
    const p = parseAmountInput(e.amount, dec(t.currencyKey))
    if (!p || 'error' in p || p.minor <= 0) { setActErr(p && 'error' in p ? p.error : 'Введите сумму больше нуля'); return }
    const iso = localInputToIso(e.dt)
    if (!iso) { setActErr('Дата указана неверно'); return }
    const sign = t.amountMinor < 0 ? -1 : 1
    void act(() => updateTransaction(ctx, t.id, { amountMinor: sign * p.minor, bookedAt: iso, comment: e.comment.trim() || null, tagId: e.tag || null }))
  }

  const back = <BackButton to="account" label="Счёт" />
  if (!account) return <Screen title="Операции" back={back}><Notice kind="info">Счёт не найден.</Notice></Screen>

  return (
    <Screen title="Операции" back={back}>
      <div className="row-sub pad">{account.name}</div>
      {error && <div className="box error" role="alert">{error} <button className="link" onClick={() => void loadPage(next, gen.current)}>Повторить</button></div>}
      {!loading && !error && items.length === 0 && <p className="muted pad">Операций нет.</p>}
      {items.length > 0 && (
        <ul className="plain rows">
          {items.map((t, i) => {
            const month = monthTitle(t.bookedAt)
            const newMonth = i === 0 || month !== monthTitle(items[i - 1]!.bookedAt)
            const cp = t.counterpartyId ? dict.data?.cps.get(t.counterpartyId) : undefined
            const tag = dict.data?.tags.get(t.tagId ?? cp?.defaultTagId ?? '')
            const group = tag ? dict.data?.groups.get(tag.groupId) : undefined
            const desc = rawDescription(t)
            const isOpen = open === t.id
            const title = cp?.name ?? (t.isOpening ? 'Стартовый остаток' : TYPE_TEXT[t.type])
            return (
              <Fragment key={t.id}>
              {newMonth && <li className="month-head">{month}</li>}
              <li className="op">
                <button className="op-head" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : t.id)}>
                  <span className="op-main">
                    <span className="row-title">{title}</span>
                    <span className="row-sub">{dayOf(t.bookedAt)}{t.type === 'transfer' || t.type === 'fee' || t.type === 'adjustment' ? ` · ${TYPE_TEXT[t.type]}` : ''}</span>
                  </span>
                  <b className={t.amountMinor > 0 ? 'op-plus' : undefined}>{t.amountMinor > 0 ? '+' : ''}{fmt(t.amountMinor, t.currencyKey)}</b>
                  <span className="op-chev" aria-hidden>{isOpen ? '▴' : '▾'}</span>
                </button>
                {isOpen && (
                  <div className="op-body">
                    <div><span className="row-sub">Время:</span> {timeRu(t.bookedAt)}</div>
                    <div><span className="row-sub">Тег:</span> {tag ? `${tag.name}${group ? ` (${group})` : ''}${t.tagId ? '' : ' · от контрагента'}` : 'нет'}</div>
                    {t.comment && <div><span className="row-sub">Комментарий:</span> {t.comment}</div>}
                    {desc && <div><span className="row-sub">Из выписки:</span> {desc}</div>}
                    {t.originalCurrencyKey && t.originalAmountMinor !== null && t.originalCurrencyKey !== t.currencyKey && (
                      <div><span className="row-sub">В валюте операции:</span> {fmt(t.originalAmountMinor, t.originalCurrencyKey)}</div>
                    )}
                    {t.isOpening && <div className="row-sub">Начальная корректировка</div>}
                    {t.source === 'manual' && <div className="row-sub">Введено вручную</div>}
                    {actErr && isOpen && <div className="box error" role="alert">{actErr}</div>}
                    {edit?.id === t.id ? (
                      <div className="form">
                        <label>Сумма<input inputMode="decimal" value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} /></label>
                        <label>Дата и время<input type="datetime-local" value={edit.dt} onChange={(e) => setEdit({ ...edit, dt: e.target.value })} /></label>
                        <label>Тег (пусто = от контрагента)
                          <select value={edit.tag} onChange={(e) => setEdit({ ...edit, tag: e.target.value })}>
                            <option value="">— от контрагента —</option>
                            {dict.data?.tree.map((x) => <optgroup key={x.group.id} label={x.group.name}>{x.tags.filter((g) => !g.archivedAt || g.id === edit.tag).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</optgroup>)}
                          </select>
                        </label>
                        <label>Комментарий<textarea className="note" rows={3} value={edit.comment} maxLength={500} onChange={(e) => setEdit({ ...edit, comment: e.target.value })} /></label>
                        <button className="btn primary" disabled={saving} onClick={() => saveEdit(t)}>{saving ? 'Сохраняю…' : 'Сохранить'}</button>
                        <button className="btn" disabled={saving} onClick={() => setEdit(null)}>Отмена</button>
                      </div>
                    ) : t.source === 'manual' && !t.isOpening ? (
                      <div className="actions">
                        <button className="btn" disabled={saving} onClick={() => startEdit(t)}>Изменить</button>
                        <button className="btn" disabled={saving} onClick={() => { if (window.confirm('Удалить операцию? Остаток пересчитается.')) void act(() => softDeleteTransaction(ctx, t.id)) }}>Удалить</button>
                      </div>
                    ) : <div className="row-sub">Операции из выписок меняются через выписку.</div>}
                  </div>
                )}
              </li>
              </Fragment>
            )
          })}
        </ul>
      )}
      {loading && <Loading />}
      {next && !loading && <div ref={sentinel}><button className="btn" onClick={() => void loadPage(next, gen.current)}>Показать ещё</button></div>}
      {!next && !loading && items.length > 0 && <p className="muted pad">Это все операции.</p>}
    </Screen>
  )
}
