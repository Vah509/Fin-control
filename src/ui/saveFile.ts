import { logEvent } from './eventLog'

/** Готовый к выдаче файл. Выдача (share/скачивание) делается по новому нажатию кнопки: после долгой сборки жест пользователя уже недействителен, и браузер молча блокирует автоскачивание. */
export interface ReadyFile { name: string; file: File; url: string }

export function prepareFile(name: string, bytes: Uint8Array, type: string): ReadyFile {
  const file = new File([bytes as BlobPart], name, { type })
  logEvent('info', `файл подготовлен: ${name.replace(/\d{4,}/g, '#')}, ${bytes.length} байт`)
  return { name, file, url: URL.createObjectURL(file) }
}

export function releaseFile(f: ReadyFile | null) { if (f) URL.revokeObjectURL(f.url) }

/** Только меню «Поделиться», по нажатию кнопки. Программного скачивания нет: Chrome после первой такой загрузки блокирует остальные молча (в PWA без запроса). Скачивание делает настоящая ссылка <a> (FileActions). */
export async function shareFile(f: ReadyFile): Promise<string | null> {
  try {
    if (!navigator.canShare?.({ files: [f.file] })) { logEvent('error', 'share для файлов недоступен'); return 'Меню «Поделиться» для файлов недоступно. Используйте «Скачать».' }
    await navigator.share({ files: [f.file] })
    logEvent('info', 'share: выполнено'); return null
  } catch (e) {
    if ((e as Error).name === 'AbortError') { logEvent('info', 'share: отменено'); return null }
    logEvent('error', `share: ${(e as Error).name}: ${(e as Error).message}`)
    return `Меню «Поделиться» не открылось (${(e as Error).name}). Используйте «Скачать».`
  }
}
