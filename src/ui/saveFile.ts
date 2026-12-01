/** Отдаёт файл: через «Поделиться» (если разрешено), иначе обычным скачиванием. Возвращает ссылку для ручного сохранения (null, если файл отдан). */
export async function saveFile(name: string, bytes: Uint8Array, type: string): Promise<string | null> {
  const file = new File([bytes as BlobPart], name, { type })
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return null } catch (e) { if ((e as Error).name === 'AbortError') return null }
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url; a.download = name
  document.body.appendChild(a); a.click(); a.remove()
  return url
}
