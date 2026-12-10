import { describe, expect, it } from 'vitest'
import { formatDate, formatSessionDate, sessionDateOf } from './format'

describe('formatDate', () => {
  it('labels a daily bar with its trading day, wherever the viewer is', () => {
    // massive.com / Polygon stamp each daily bar at midnight New York time:
    // Friday 5 Dec 2025 is 05:00Z in winter, and 11 Jul 2025 is 04:00Z in summer.
    // Formatted in a viewer's own zone, everyone west of New York saw the day before.
    expect(formatDate(Date.UTC(2025, 11, 5, 5))).toBe('Dec 5, 2025')
    expect(formatDate(Date.UTC(2025, 6, 11, 4))).toBe('Jul 11, 2025')
  })

  it("reads time in New York — not the viewer's zone, and not UTC", () => {
    // 02:00Z on 6 Dec is still the evening of 5 Dec in New York. This case
    // fails on a UTC machine too, so the test catches a regression anywhere.
    expect(formatDate(Date.UTC(2025, 11, 6, 2))).toBe('Dec 5, 2025')
  })
})

describe('sessionDateOf', () => {
  it("gives a daily bar's session as YYYY-MM-DD, in winter and in summer", () => {
    expect(sessionDateOf(Date.UTC(2025, 11, 5, 5))).toBe('2025-12-05')
    expect(sessionDateOf(Date.UTC(2025, 6, 11, 4))).toBe('2025-07-11')
  })

  it('reads the date in New York, not UTC', () => {
    // 02:00Z on 6 Dec is 9 PM on 5 Dec in New York.
    expect(sessionDateOf(Date.UTC(2025, 11, 6, 2))).toBe('2025-12-05')
  })
})

describe('formatSessionDate', () => {
  it('is short by default', () => {
    expect(formatSessionDate('2026-12-08')).toBe('Dec 8')
  })

  it('adds the weekday in the long style', () => {
    expect(formatSessionDate('2026-12-08', 'long')).toBe('Tue, Dec 8')
    expect(formatSessionDate('2028-02-29', 'long')).toBe('Tue, Feb 29')
  })
})
