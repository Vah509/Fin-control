import { logEvent } from './eventLog'

/** Готовый к выдаче файл. Выдача (share/скачивание) делается по новому нажатию кнопки: после долгой сборки жест пользователя уже недействителен, и браузер молча блокирует автоскачивание. */
export interface ReadyFile { name: string; file: File; url: string }

export function prepareFile(name: string, bytes: Uint8Array, type: string): ReadyFile {
  const file = new File([bytes as BlobPart], name, { type })
  logEvent('info', `файл подготовлен: ${name.replace(/\d{4,}/g, '#')}, ${bytes.length} байт`)
  return { name, file, url: URL.createObjectURL(file) }
}

export function releaseFile(f: ReadyFile | null) { if (f) URL.revokeObjectURL(f.url) }

/** Вызывать прямо из onClick. Возвращает текст ошибки или null. */
export async function deliverFile(f: ReadyFile): Promise<string | null> {
  try {
    if (navigator.canShare?.({ files: [f.file] })) {
      try { await navigator.share({ files: [f.file], title: f.name }); logEvent('info', 'share: выполнено'); return null } catch (e) {
        if ((e as Error).name === 'AbortError') { logEvent('info', 'share: отменено'); return null }
        logEvent('error', `share: ${(e as Error).name}: ${(e as Error).message}`)
        window.alert(`Меню «Поделиться» не открылось: ${(e as Error).name}: ${(e as Error).message}. Пробую обычное скачивание.`)
      }
    } else {
      logEvent('error', 'share для файлов недоступен')
      window.alert('Меню «Поделиться» для файлов недоступно в этом режиме. Пробую обычное скачивание.')
    }
    const a = document.createElement('a')
    a.href = f.url; a.download = f.name; a.rel = 'noopener'
    document.body.appendChild(a); a.click(); a.remove()
    logEvent('info', 'скачивание по ссылке: нажато (результат браузера неизвестен)')
    return null
  } catch (e) { logEvent('error', `deliver: ${(e as Error).message}`); return (e as Error).message }
}
