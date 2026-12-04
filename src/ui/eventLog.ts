// Журнал событий на телефоне (localStorage, последние 200). Только технические сведения: без сумм, номеров счетов, имён и содержимого файлов.
const KEY = 'fc-event-log'
const MAX = 200
export interface LogEntry { t: string; kind: 'info' | 'error'; what: string }

export function readLog(): LogEntry[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as LogEntry[] } catch { return [] }
}
export function logEvent(kind: LogEntry['kind'], what: string) {
  try {
    const list = readLog()
    list.push({ t: new Date().toISOString(), kind, what: what.slice(0, 300) })
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)))
  } catch { /* журнал не должен ломать работу */ }
}
export function clearLog() { try { localStorage.removeItem(KEY) } catch { /* ничего */ } }

export function envInfo(): string {
  const pwa = window.matchMedia?.('(display-mode: standalone)').matches ? 'PWA' : 'вкладка'
  return `режим: ${pwa}; share: ${typeof navigator.share === 'function' ? 'есть' : 'нет'}; ${navigator.userAgent}`
}
export function logText(): string {
  return [`Fin-control ${__APP_VERSION__}`, envInfo(), ...readLog().map((e) => `${e.t.slice(0, 19).replace('T', ' ')} ${e.kind === 'error' ? 'ОШИБКА' : 'ok'} ${e.what}`)].join('\n')
}

export function installGlobalLog() {
  window.addEventListener('error', (e) => logEvent('error', `window.error: ${e.message}`))
  window.addEventListener('unhandledrejection', (e) => logEvent('error', `unhandled: ${(e.reason as Error)?.message ?? String(e.reason)}`))
}
