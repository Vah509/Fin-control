import { useState } from 'react'
import { listUntaggedOperations, setOperationTags, tagTree } from '../../core'
import { useApp } from '../app'
import { dateTimeRu, errorText, money } from '../format'
import { useLoad } from '../hooks'
import { BackButton, ErrorBox, Loading, Notice, Screen } from '../parts'

/** Прочее → Проверка тегов: контрагенты без тега (правятся в «Теги») и операции без тега (тег ставится здесь). */
export function TagCheckScreen() {
  const { ctx, go, bump } = useApp()
  const data = useLoad(async () => {
    const [res, accounts, groups, tags, currencies, cps] = await Promise.all([
      listUntaggedOperations(ctx), ctx.storage.list('accounts'), ctx.storage.list('tagGroups'), ctx.storage.list('tags'),
      ctx.storage.list('currencies'), ctx.storage.list('counterparties'),
    ])
    return { ...res, accounts, tree: tagTree(groups, tags), currencies, cps }
  }, [])
  const [picks, setPicks] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const n = Object.values(picks).filter(Boolean).length
  async function save() {
    setBusy(true); setError(null); setDone(null)
    try {
      const k = await setOperationTags(ctx, Object.entries(picks).filter(([, v]) => v).map(([id, tagId]) => ({ id, tagId })))
      setPicks({}); setDone(`Проставлено тегов: ${k}`); bump(); data.reload()
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  const d = data.data
  return (
    <Screen title="Проверка тегов" back={<BackButton to="more" label="Прочее" />}>
      {data.loading && <Loading />}
      {data.error && <ErrorBox text={data.error} onRetry={data.reload} />}
      {d && (
        <>
          <div className="card">
            <p><b>Контрагенты без тега: {d.counterparties.length}</b></p>
            {d.counterparties.length > 0 && <button className="btn" onClick={() => go('tags')}>Открыть «Теги»</button>}
          </div>
          <p><b>Операции без тега: {d.operations.length}</b></p>
          {d.operations.length === 0 && <p className="muted">Все операции с тегами.</p>}
          <ul className="plain">
            {d.operations.map((t) => {
              const acc = d.accounts.find((a) => a.id === t.accountId)
              const dec = d.currencies.find((c) => c.key === t.currencyKey)?.decimals ?? 2
              const cp = d.cps.find((c) => c.id === t.counterpartyId)
              return (
                <li key={t.id} className={`cp-row${picks[t.id] ? ' changed' : ''}`}>
                  <span>{cp?.name ?? 'Без контрагента'}<span className="row-sub">{dateTimeRu(t.bookedAt)} · {acc?.name ?? '—'} · {money(t.amountMinor, dec)} {t.currencyKey.toUpperCase()}</span></span>
                  <select value={picks[t.id] ?? ''} disabled={!ctx.actor.isOwner || busy} onChange={(e) => setPicks((p) => ({ ...p, [t.id]: e.target.value }))}>
                    <option value="">— выберите тег —</option>
                    {d.tree.map((x) => <optgroup key={x.group.id} label={x.group.name}>{x.tags.filter((g) => !g.archivedAt).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</optgroup>)}
                  </select>
                </li>
              )
            })}
          </ul>
        </>
      )}
      {error && <ErrorBox text={error} />}
      {done && <Notice kind="ok">{done}</Notice>}
      {d && d.operations.length > 0 && <div className="save-bar"><button className="btn primary" disabled={!ctx.actor.isOwner || busy || n === 0} onClick={() => void save()}>{busy ? 'Сохраняю…' : n ? `Сохранить (${n})` : 'Сохранить'}</button></div>}
    </Screen>
  )
}
