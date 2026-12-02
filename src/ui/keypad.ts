/** Нажатие клавиши цифровой клавиатуры суммы: возвращает новый текст. Клавиши: 0-9, '.', '⌫'. */
export function pressKey(text: string, key: string, decimals: number): string {
  if (key === '⌫') return text.slice(0, -1)
  if (key === '.') {
    if (decimals === 0 || text.includes('.')) return text
    return text === '' ? '0.' : `${text}.`
  }
  if (!/^[0-9]$/.test(key)) return text
  const [int, frac] = text.split('.')
  if (frac !== undefined && frac.length >= decimals) return text
  if (frac === undefined && (int ?? '').length >= 12) return text
  if (text === '0' ) return key
  return text + key
}
