/** Готовый к выдаче файл. Выдача (share/скачивание) делается по новому нажатию кнопки: после долгой сборки жест пользователя уже недействителен, и браузер молча блокирует автоскачивание. */
export interface ReadyFile { name: string; file: File; url: string }

export function prepareFile(name: string, bytes: Uint8Array, type: string): ReadyFile {
  const file = new File([bytes as BlobPart], name, { type })
  return { name, file, url: URL.createObjectURL(file) }
}

export function releaseFile(f: ReadyFile | null) { if (f) URL.revokeObjectURL(f.url) }

/** Вызывать прямо из onClick. Возвращает текст ошибки или null. */
export async function deliverFile(f: ReadyFile): Promise<string | null> {
  try {
    if (navigator.canShare?.({ files: [f.file] })) {
      try { await navigator.share({ files: [f.file], title: f.name }); return null } catch (e) {
        if ((e as Error).name === 'AbortError') return null
      }
    }
    const a = document.createElement('a')
    a.href = f.url; a.download = f.name; a.rel = 'noopener'
    document.body.appendChild(a); a.click(); a.remove()
    return null
  } catch (e) { return (e as Error).message }
}
