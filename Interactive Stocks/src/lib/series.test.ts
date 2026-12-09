import { describe, expect, it } from 'vitest'
import type { Bar } from '../types'
import { daysOf, HISTORY_DAYS, historyPath, QUOTE_RANGE, sliceRange } from './series'

const NOW = Date.parse('2026-12-09T15:00:00Z')
const DAY = 86_400_000
const bar = (daysAgo: number): Bar => ({ t: NOW - daysAgo * DAY, o: 1, h: 1, l: 1, c: daysAgo, v: 1 })

describe('historyPath', () => {
  it('is the same request for every view of a stock — it never depends on the range', () => {
    // The contract behind "one stock, one call": the watchlist row, the quote
    // and every chart range share one path, so cache and in-flight sharing
    // treat them as one request.
    expect(historyPath('AAPL', NOW)).toBe(historyPath('AAPL', NOW + 60_000))
  })

  it('asks for the free plan’s two years of history', () => {
    expect(historyPath('MSFT', NOW)).toBe(
      '/v2/aggs/ticker/MSFT/range/1/day/2024-12-09/2026-12-09?adjusted=true&sort=asc&limit=5000',
    )
    expect(HISTORY_DAYS).toBeLessThanOrEqual(730)
  })
})

describe('sliceRange', () => {
  const history = [800, 400, 100, 40, 20, 5, 1].map(bar)

  it.each([
    ['1W', [5, 1]],
    ['1M', [20, 5, 1]],
    ['3M', [40, 20, 5, 1]],
    ['1Y', [100, 40, 20, 5, 1]],
  ] as const)('%s keeps only bars inside the window', (range, daysAgo) => {
    expect(sliceRange(history, range, NOW).map((b) => b.c)).toEqual(daysAgo)
  })

  it('the quote and sparkline window is the 1M range', () => {
    expect(QUOTE_RANGE).toBe('1M')
    expect(daysOf(QUOTE_RANGE)).toBe(30)
  })

  it('every range fits inside the history fetched', () => {
    for (const range of ['1W', '1M', '3M', '1Y'] as const) expect(daysOf(range)).toBeLessThanOrEqual(HISTORY_DAYS)
  })
})
