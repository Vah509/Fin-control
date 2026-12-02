import { useCallback, useEffect, useRef, useState } from 'react'
import type { Transaction } from '../../data/types'
import { listAccountOperations, type OperationsCursor } from '../../core'
import { useApp } from '../app'
import { useLoad } from '../hooks'
import { dateRu, errorText } from '../format'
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
function rawDescription(t: Transaction): string | null {
  const r = t.raw
  if (r && typeof r === 'object' && !Array.isArray(r) && typeof r.description === 'string' && r.description.trim()) return r.description.trim()
  return null
}

/** Операции счёта: бесконечная прокрутка (по 50, курсор по дате и id), без периода. Строка раскрывается: тег, описание. */
export function AccountOperationsScreen({ accountId }: { accountId: string }) {
  const { ctx, ref, version } = useApp()
  const { fmt } = useCurrencyFormat()
  const account = ref.accounts.find((a) => a.id === accountId)
  const dict = useLoad(async () => {
    const [cps, tags, groups] = await Promise.all([ctx.storage.list('counterparties'), ctx.storage.list('tags'), ctx.storage.list('tagGroups')])
    return { cps: new Map(cps.map((c) => [c.id, c])), tags: new Map(tags.map((t) => [t.id, t])), groups: new Map(groups.map((g) => [g.id, g.name])) }
  }, [])

  const [items, setItems] = useState<Transaction[]>([])
  const [next, setNext] = useState<OperationsCursor | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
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

  const back = <BackButton to="account" label="Счёт" />
  if (!account) return <Screen title="Операции" back={back}><Notice kind="info">Счёт не найден.</Notice></Screen>

  return (
    <Screen title="Операции" back={back}>
      <div className="row-sub pad">{account.name}</div>
      {error && <div className="box error" role="alert">{error} <button className="link" onClick={() => void loadPage(next, gen.current)}>Повторить</button></div>}
      {!loading && !error && items.length === 0 && <p className="muted pad">Операций нет.</p>}
      {items.length > 0 && (
        <ul className="plain rows">
          {items.map((t) => {
            const cp = t.counterpartyId ? dict.data?.cps.get(t.counterpartyId) : undefined
            const tag = dict.data?.tags.get(t.tagId ?? cp?.defaultTagId ?? '')
            const group = tag ? dict.data?.groups.get(tag.groupId) : undefined
            const desc = rawDescription(t)
            const isOpen = open === t.id
            const title = cp?.name ?? (t.isOpening ? 'Стартовый остаток' : TYPE_TEXT[t.type])
            return (
              <li key={t.id} className="op">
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
                  </div>
                )}
              </li>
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
