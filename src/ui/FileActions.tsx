import { useState } from 'react'
import { logEvent } from './eventLog'
import { shareFile, type ReadyFile } from './saveFile'

/** Две кнопки для готового файла: «Скачать» (настоящая ссылка, нажатие пользователя) и «Поделиться». */
export function FileActions({ f }: { f: ReadyFile }) {
  const [err, setErr] = useState<string | null>(null)
  return (
    <div className="actions">
      <a className="btn primary" href={f.url} download={f.name} onClick={(e) => {
        // Каждое нажатие скачивает по новой ссылке blob: Chrome в PWA может молча игнорировать повторную загрузку по уже использованной ссылке
        const url = URL.createObjectURL(f.file)
        e.currentTarget.href = url
        setTimeout(() => URL.revokeObjectURL(url), 120_000)
        logEvent('info', 'скачать: ссылка нажата (новая blob-ссылка)')
      }}>Скачать {f.name}</a>
      <button className="btn" onClick={() => { setErr(null); void shareFile(f).then(setErr) }}>Поделиться</button>
      {err && <p className="muted">{err}</p>}
      <p className="muted">Если файл не скачался, нажмите «Поделиться» и выберите «Сохранить» или Google Диск.</p>
    </div>
  )
}
