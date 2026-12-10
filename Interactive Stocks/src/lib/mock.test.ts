import { describe, it, expect } from 'vitest'
import type { Bar, RangeKey } from '../types'
import { UNIVERSE } from '../data/universe'
import { sessionDateOf } from './format'
import { mockBars, mockMarketClose, mockQuote, mockSearch } from './mock'
import { rankMovers } from './movers'
import { quoteFromBars } from './transform'

const NOW = 1_700_000_000_000
const DAY = 86_400_000
const ALL: readonly RangeKey[] = ['1W', '1M', '3M', '1Y']
// In and out of UNIVERSE: any symbol the demo can open has demo bars.
const SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'PLTR', 'BRK.B', 'ZZZZ']

/** Noon UTC, `back` calendar days before the New York date `day`: within that date in New York all year. */
function noonUtc(day: string, back: number): number {
  const [y, m, d] = day.split('-').map(Number)
  return Date.UTC(y, m - 1, d - back, 12)
}

/** The UTC calendar date of an instant: for a noon-UTC stamp, its New York date too. */
function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

/** What one bar of a coarser range must be: its days rolled up. */
function rollUp(days: readonly Bar[]): Bar {
  return {
    t: days[days.length - 1].t,
    o: days[0].o,
    h: Math.max(...days.map((b) => b.h)),
    l: Math.min(...days.map((b) => b.l)),
    c: days[days.length - 1].c,
    v: days.reduce((sum, b) => sum + b.v, 0),
  }
}

describe('mockBars', () => {
  it.each(ALL)('is deterministic for the same symbol + range (%s)', (range) => {
    expect(mockBars('AAPL', range, NOW)).toEqual(mockBars('AAPL', range, NOW))
  })
  it('differs between symbols', () => {
    const a = mockBars('AAPL', '1M', NOW).map((b) => b.c)
    const b = mockBars('TSLA', '1M', NOW).map((b) => b.c)
    expect(a).not.toEqual(b)
  })
  it('has the expected length and sane values', () => {
    const bars = mockBars('NVDA', '1Y', NOW)
    expect(bars).toHaveLength(52)
    expect(bars.every((b) => b.c > 0 && b.h >= b.l)).toBe(true)
  })

  it.each([
    ['1W', 7, 1],
    ['1M', 30, 1],
    ['3M', 45, 2],
    ['1Y', 52, 7],
  ] as const)('%s draws %i bars, %i New York day(s) apart, the last at now', (range, points, days) => {
    const bars = mockBars('AAPL', range, NOW)
    expect(bars).toHaveLength(points)
    // Each earlier bar at noon UTC on its New York date, the last day's instant being now.
    expect(bars.map((b) => b.t)).toEqual(
      bars.map((_, i) => (i === points - 1 ? NOW : noonUtc(sessionDateOf(NOW), (points - 1 - i) * days))),
    )
  })

  describe.each([
    // 23:30 on Fri 20 Nov, after the clocks went back on Sun 1 Nov.
    ['autumn', Date.parse('2026-11-21T04:30Z')],
    // 00:30 on Fri 20 Mar, after the clocks went forward on Sun 8 Mar.
    ['spring', Date.parse('2026-03-20T04:30Z')],
    // Midday, and the same two hours late in the evening.
    ['autumn midday', Date.parse('2026-11-20T17:00Z')],
    ['spring late evening', Date.parse('2026-03-20T03:30Z')],
  ])('across a clock change (%s)', (_, asOf) => {
    it('dates the 1M bars on 30 consecutive New York days ending today, none repeated or missing', () => {
      const dates = mockBars('AAPL', '1M', asOf).map((b) => sessionDateOf(b.t))
      expect(dates).toEqual(Array.from({ length: 30 }, (_, i) => isoDay(noonUtc(sessionDateOf(asOf), 29 - i))))
    })

    it.each(ALL)('stamps no %s bar in the future, and the last at as-of', (range) => {
      const bars = mockBars('AAPL', range, asOf)
      expect(bars.at(-1)?.t).toBe(asOf)
      expect(bars.every((b) => b.t <= asOf)).toBe(true)
      expect(new Set(bars.map((b) => sessionDateOf(b.t))).size).toBe(bars.length)
    })
  })

  it.each(SYMBOLS)('ends every range of %s on the one close the demo quotes', (symbol) => {
    const close = mockMarketClose(NOW).move(symbol)?.close
    expect(close).toBeDefined()
    expect(mockQuote(symbol, NOW).price).toBe(close)
    for (const range of ALL) expect(mockBars(symbol, range, NOW).at(-1)?.c).toBe(close)
  })

  it.each(SYMBOLS)('cuts every range of %s from one daily walk', (symbol) => {
    const daily = mockBars(symbol, '1M', NOW)
    expect(mockBars(symbol, '1W', NOW)).toEqual(daily.slice(-7))
    // The newest 15 two-day bars of 3M and 4 weeks of 1Y fall inside the month.
    const pairs = Array.from({ length: 15 }, (_, i) => rollUp(daily.slice(i * 2, i * 2 + 2)))
    expect(mockBars(symbol, '3M', NOW).slice(-15)).toEqual(pairs)
    const weeks = Array.from({ length: 4 }, (_, i) => rollUp(daily.slice(2 + i * 7, 2 + i * 7 + 7)))
    expect(mockBars(symbol, '1Y', NOW).slice(-4)).toEqual(weeks)
  })

  it.each(SYMBOLS)('keeps every bar of %s a real price', (symbol) => {
    for (const range of ALL) {
      for (const b of mockBars(symbol, range, NOW)) {
        expect(b.l).toBeGreaterThan(0)
        expect(b.h).toBeGreaterThanOrEqual(Math.max(b.o, b.c))
        expect(b.l).toBeLessThanOrEqual(Math.min(b.o, b.c))
        expect(b.v).toBeGreaterThan(0)
      }
    }
  })

  it('prices do not depend on now, only the dates do', () => {
    // The chart, the header and the demo market each settle at their own
    // instant; they must still agree on every price.
    const later = NOW + 3 * DAY + 12_345
    for (const range of ALL) {
      const at = (now: number) => mockBars('AAPL', range, now).map((b) => [b.o, b.h, b.l, b.c, b.v])
      expect(at(later)).toEqual(at(NOW))
    }
  })
})

describe('mockQuote', () => {
  it('is deterministic and resolves a company name', () => {
    const q = mockQuote('AAPL', NOW)
    expect(q).toEqual(mockQuote('AAPL', NOW))
    expect(q.name).toBe('Apple Inc.')
    expect(q.price).toBeGreaterThan(0)
  })
})

describe('mockSearch', () => {
  it('returns nothing for an empty query', () => {
    expect(mockSearch('   ')).toEqual([])
  })
  it('matches by symbol', () => {
    expect(mockSearch('AAPL')[0].symbol).toBe('AAPL')
  })
  it('matches by name, case-insensitively', () => {
    expect(mockSearch('tesla').some((t) => t.symbol === 'TSLA')).toBe(true)
  })
})

describe('mockMarketClose', () => {
  it.each(['AAPL', 'PLTR'])('prices %s exactly as the demo main panel does', (symbol) => {
    // PLTR is outside UNIVERSE: any symbol the demo can open has a demo close.
    const panel = quoteFromBars(symbol, mockBars(symbol, '1M', NOW))
    const move = mockMarketClose(NOW).move(symbol)
    expect(move).toBeDefined()
    expect(move?.close).toBe(panel?.price)
    expect(move?.prevClose).toBe(panel?.prevClose)
    expect(move?.volume).toBe(panel?.volume)
    expect(move?.change).toBe(panel?.change)
    expect(move?.changePct).toBe(panel?.changePct)
  })

  it('lists the 30 UNIVERSE stocks, sorted by symbol, as one stable array', () => {
    const market = mockMarketClose(NOW)
    const symbols = market.moves().map((m) => m.symbol)
    expect(symbols).toHaveLength(30)
    expect(market.size).toBe(UNIVERSE.length)
    expect(symbols).toEqual(UNIVERSE.map((u) => u.symbol).sort())
    expect(market.moves()).toBe(market.moves())
  })

  it('is labelled demo and dated by its as-of time', () => {
    const market = mockMarketClose(NOW)
    expect(market.demo).toBe(true)
    expect(market.date).toBe(sessionDateOf(NOW))
    expect(market.prevDate).toBe(sessionDateOf(NOW - 86_400_000))
  })

  it.each([
    // 23:30 on Sun 1 Nov, the day the clocks went back: 24 hours earlier is still 1 Nov.
    ['2026-11-02T04:30Z', '2026-11-01', '2026-10-31'],
    // 00:30 on Mon 9 Mar, the day after they went forward: 24 hours earlier is already 7 Mar.
    ['2026-03-09T04:30Z', '2026-03-09', '2026-03-08'],
  ])('dates the previous close the New York day before, across a clock change (%s)', (iso, date, prevDate) => {
    const asOf = Date.parse(iso)
    const market = mockMarketClose(asOf)
    expect(market.date).toBe(date)
    expect(market.prevDate).toBe(prevDate)
    // The day of the bar its previous closes come from.
    expect(sessionDateOf(mockBars('AAPL', '1M', asOf).at(-2)?.t ?? 0)).toBe(prevDate)
  })

  it('is deterministic', () => {
    expect(mockMarketClose(NOW).moves()).toEqual(mockMarketClose(NOW).moves())
    const market = mockMarketClose(NOW)
    expect(market.move('TSLA')).toBe(market.move('TSLA'))
  })

  it('gives the demo movers something to show', () => {
    const lists = rankMovers(mockMarketClose(NOW).moves())
    expect(lists.gainers.length + lists.losers.length + lists.active.length).toBeGreaterThan(0)
  })
})
