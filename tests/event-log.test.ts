import { beforeEach, describe, expect, it } from 'vitest'
import { clearLog, logEvent, readLog } from '../src/ui/eventLog'

const store = new Map<string, string>()
;(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) }, clear: () => store.clear(), key: () => null, length: 0,
} as Storage

describe('журнал событий', () => {
  beforeEach(() => clearLog())
  it('пишет и хранит последние 200', () => {
    for (let i = 0; i < 205; i++) logEvent('info', `e${i}`)
    const l = readLog()
    expect(l.length).toBe(200)
    expect(l[199]!.what).toBe('e204')
  })
  it('очистка', () => { logEvent('error', 'x'); clearLog(); expect(readLog()).toEqual([]) })
})
