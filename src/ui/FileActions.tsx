import { useState } from 'react'
import { logEvent } from './eventLog'
import { shareFile, type ReadyFile } from './saveFile'

/** Две кнопки для готового файла: «Скачать» (настоящая ссылка, нажатие пользователя) и «Поделиться». */
export function FileActions({ f }: { f: ReadyFile }) {
  const [err, setErr] = useState<string | null>(null)
  return (
    <div className="actions">
      <a className="btn primary" href={f.url} download={f.name} onClick={() => logEvent('info', 'скачать: ссылка нажата')}>Скачать {f.name}</a>
      <button className="btn" onClick={() => { setErr(null); void shareFile(f).then(setErr) }}>Поделиться</button>
      {err && <p className="muted">{err}</p>}
    </div>
  )
}
