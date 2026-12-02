import { describe, expect, it } from 'vitest'
import { pressKey } from '../src/ui/keypad'

const type = (keys: string, dec = 2) => [...keys].reduce((t, k) => pressKey(t, k, dec), '')

describe('клавиатура суммы', () => {
  it('цифры, точка, стирание', () => {
    expect(type('1250')).toBe('1250')
    expect(type('12.5')).toBe('12.5')
    expect(type('.5')).toBe('0.5')
    expect(type('0005')).toBe('5')
    expect(type('12.5⌫⌫')).toBe('12')
  })
  it('не больше знаков после точки, одна точка, без дроби для валют без копеек', () => {
    expect(type('1.999')).toBe('1.99')
    expect(type('1.2.3')).toBe('1.23')
    expect(type('1.5', 0)).toBe('15')
  })
  it('стирание пустого и лишние клавиши', () => {
    expect(type('⌫')).toBe('')
    expect(pressKey('5', 'x', 2)).toBe('5')
  })
})
