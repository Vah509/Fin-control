// Процент услуги фирмы (0.2.55). Минус: удержание (запись fee со знаком минус), плюс: добавление (дополнительный приход).
// Сумма услуги считается от суммы прихода, округление обычное (5 и больше вверх) на целых минорных единицах, без float.

/** Нормализует процент: «−5», «5,5», «+3» → строка вида «-5», «5.5», «3»; null = услуги нет (пусто или 0). */
export function normalizePercent(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null
  const t = text.trim().replace(/[\s\u00a0]/g, '').replace(',', '.').replace('−', '-').replace(/^\+/, '')
  if (t === '') return null
  if (!/^-?\d+(\.\d{1,4})?$/.test(t)) throw new Error('процент: число от -100 до 100, не более 4 знаков после запятой')
  const n = Number(t)
  if (n < -100 || n > 100) throw new Error('процент услуги от -100 до 100')
  if (n === 0) return null
  return t.replace(/^(-?)0+(?=\d)/, '$1').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
}

/** Сумма услуги в минорных единицах со знаком процента: положительная = добавление, отрицательная = удержание. 0 = нечего писать. */
export function serviceAmountMinor(incomeMinor: number, percent: string): number {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(percent)
  if (!m) throw new Error('некорректный процент')
  const frac = m[3] ?? ''
  const scaled = BigInt(m[2]! + frac)            // процент * 10^len
  const den = 10n ** BigInt(frac.length) * 100n
  const num = BigInt(incomeMinor) * scaled
  const q = (num * 2n + den) / (den * 2n)         // округление половины вверх (сумма положительная)
  const v = Number(q)
  return v === 0 ? 0 : m[1] === '-' ? -v : v
}

export function percentLabel(percent: string): string {
  return `${percent.startsWith('-') ? '−' : '+'}${percent.replace('-', '').replace('.', ',')}%`
}
