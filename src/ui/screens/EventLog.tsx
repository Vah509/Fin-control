import { useState } from 'react'
import { BackButton, Notice, Screen } from '../parts'
import { clearLog, logText, readLog } from '../eventLog'

/** Прочее → Журнал событий: технический журнал этого телефона (без сумм и номеров). */
export function EventLogScreen() {
  const [n, setN] = useState(0)
  const [msg, setMsg] = useState<string | null>(null)
  const text = logText(); void n
  async function copy() {
    try { await navigator.clipboard.writeText(text); setMsg('Скопировано. Вставьте в чат.') } catch { setMsg('Не удалось скопировать: выделите текст ниже вручную.') }
  }
  return (
    <Screen title="Журнал событий" back={<BackButton to="more" label="Прочее" />}>
      <p className="muted">Записей: {readLog().length}. Хранится только на этом телефоне; сумм, номеров счетов и имён здесь нет.</p>
      <div className="actions">
        <button className="btn primary" onClick={() => void copy()}>Скопировать</button>
        <button className="btn" onClick={() => { clearLog(); setN((x) => x + 1); setMsg(null) }}>Очистить</button>
      </div>
      {msg && <Notice kind="ok">{msg}</Notice>}
      <pre className="muted" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12 }}>{text}</pre>
    </Screen>
  )
}
