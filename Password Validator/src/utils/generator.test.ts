import { describe, it, expect } from 'vitest'
import { buildCharset, generatePassword, rerollWithOption } from './generator'
import { AMBIGUOUS } from '../constants'
import type { GeneratorOptions } from '../types'

const base: GeneratorOptions = {
  length: 16,
  lowercase: true,
  uppercase: true,
  numbers: true,
  symbols: true,
  avoidAmbiguous: false,
}

describe('generatePassword', () => {
  it('produces the requested length', () => {
    expect(generatePassword(base)).toHaveLength(16)
    expect(generatePassword({ ...base, length: 24 })).toHaveLength(24)
  })

  it('includes at least one of every enabled class', () => {
    const pw = generatePassword(base)
    expect(/[a-z]/.test(pw)).toBe(true)
    expect(/[A-Z]/.test(pw)).toBe(true)
    expect(/[0-9]/.test(pw)).toBe(true)
    expect(/[^a-zA-Z0-9]/.test(pw)).toBe(true)
  })

  it('respects a single enabled class', () => {
    const pw = generatePassword({ ...base, uppercase: false, numbers: false, symbols: false })
    expect(/^[a-z]+$/.test(pw)).toBe(true)
  })

  it('avoids ambiguous characters when asked', () => {
    const pw = generatePassword({ ...base, avoidAmbiguous: true, length: 40 })
    for (const ch of AMBIGUOUS) expect(pw.includes(ch)).toBe(false)
  })

  it('returns empty when no classes are enabled', () => {
    const pw = generatePassword({ ...base, lowercase: false, uppercase: false, numbers: false, symbols: false })
    expect(pw).toBe('')
  })
})

describe('buildCharset', () => {
  it('excludes ambiguous characters when requested', () => {
    const set = buildCharset({ ...base, avoidAmbiguous: true })
    expect(set.includes('l')).toBe(false)
    expect(set.includes('0')).toBe(false)
    expect(set.includes('O')).toBe(false)
  })
})

describe('rerollWithOption', () => {
  it('changes only the given option and leaves the input untouched', () => {
    const { options } = rerollWithOption(base, 'symbols', false)
    expect(options).toEqual({ ...base, symbols: false })
    expect(base.symbols).toBe(true)
  })

  it('rolls the password from the new length', () => {
    expect(rerollWithOption(base, 'length', 24).password).toHaveLength(24)
    expect(rerollWithOption({ ...base, length: 24 }, 'length', 6).password).toHaveLength(6)
  })

  it('rolls the password from the new character classes', () => {
    const lowerOnly = { ...base, uppercase: false, numbers: false, symbols: false }
    const withDigits = rerollWithOption(lowerOnly, 'numbers', true).password
    expect(/^[a-z0-9]+$/.test(withDigits)).toBe(true)
    expect(/[0-9]/.test(withDigits)).toBe(true)

    expect(/^[a-zA-Z0-9]+$/.test(rerollWithOption(base, 'symbols', false).password)).toBe(true)
  })

  it('drops ambiguous characters as soon as that option is switched on', () => {
    const pw = rerollWithOption({ ...base, length: 40 }, 'avoidAmbiguous', true).password
    for (const ch of AMBIGUOUS) expect(pw.includes(ch)).toBe(false)
  })

  it('returns an empty password when the last class is switched off', () => {
    const lowerOnly = { ...base, uppercase: false, numbers: false, symbols: false }
    expect(rerollWithOption(lowerOnly, 'lowercase', false).password).toBe('')
  })
})
