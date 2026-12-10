import type { Bar, Quote, RangeKey, Ticker } from '../types'
import { RANGES } from '../constants'
import { UNIVERSE } from '../data/universe'
import { sessionDateOf } from './format'
import { makeMove, type DayMove, type MarketClose } from './market'

// Deterministic demo data so the app is fully usable without an API key. Each
// symbol has ONE seeded daily random walk, and every range is cut from it, so
// the 1W, 1M, 3M and 1Y charts, the quote and the demo market all end on the
// same close.

function hashStr(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function basePrice(symbol: string): number {
  return 20 + (hashStr(symbol) % 480)
}

/** Bars drawn per range. */
const POINTS: Record<RangeKey, number> = { '1W': 7, '1M': 30, '3M': 45, '1Y': 52 }

/** Days rolled into one bar, so POINTS bars span the range (52 weeks for 1Y). */
const DAYS_PER_BAR: Record<RangeKey, number> = { '1W': 1, '1M': 1, '3M': 2, '1Y': 7 }

/** The walk covers the longest range, a year. */
const WALK_DAYS = Math.max(...RANGES.map((r) => r.days))

/**
 * For the New York date of `now`: the instant at noon UTC `back` calendar days
 * before it. Noon UTC is 07:00 or 08:00 in New York, so that instant falls on
 * the New York date `back` days earlier whether or not a clock change lies in
 * between. Stepping back 24 hours at a time would not: the day of a clock
 * change is 23 or 25 hours long, so near midnight the steps would date two bars
 * on one day, or skip a day. Date.UTC rolls a day count below 1 back into the
 * months before. The date is read once, as a walk needs a year of these.
 */
function noonsBefore(now: number): (back: number) => number {
  const [y, m, d] = sessionDateOf(now).split('-').map(Number)
  return (back) => Date.UTC(y, m - 1, d - back, 12)
}

/**
 * The symbol's one daily walk, oldest first, one bar per New York calendar day:
 * the last at `now` itself, each earlier one at noon UTC on its date, so none
 * lies in the future. Seeded by the symbol alone and walked forward from the
 * same start, so the prices never depend on `now`, only the dates do: the
 * chart, the header and the demo market each settle at their own instant and
 * still agree on every price.
 */
function dailyWalk(symbol: string, now: number): Bar[] {
  const rand = mulberry32(hashStr(symbol))
  const noonBefore = noonsBefore(now)
  let price = basePrice(symbol)
  const bars: Bar[] = []
  for (let i = 0; i < WALK_DAYS; i += 1) {
    const o = price
    // Never below $1, so every price stays positive.
    price = Math.max(1, price * (1 + (rand() - 0.48) * 0.03))
    const c = price
    const h = Math.max(o, c) * (1 + rand() * 0.012)
    const l = Math.min(o, c) * (1 - rand() * 0.012)
    const v = Math.floor(1_000_000 + rand() * 9_000_000)
    const back = WALK_DAYS - 1 - i
    bars.push({ t: back === 0 ? now : noonBefore(back), o, h, l, c, v })
  }
  return bars
}

/** Consecutive days as one bar, stamped with its last day, whose close it is. */
function rollUp(days: readonly Bar[]): Bar {
  const first = days[0]
  const last = days[days.length - 1]
  let h = first.h
  let l = first.l
  let v = 0
  for (const day of days) {
    h = Math.max(h, day.h)
    l = Math.min(l, day.l)
    v += day.v
  }
  return { t: last.t, o: first.o, h, l, c: last.c, v }
}

/**
 * The range's bars, cut from the end of the symbol's daily walk: the last 7 days
 * (1W) or 30 days (1M) as they are, 3M as 45 two-day bars, 1Y as 52 weeks. All
 * end on the same last day, at `now`.
 */
export function mockBars(symbol: string, range: RangeKey, now = Date.now()): Bar[] {
  const points = POINTS[range]
  const span = DAYS_PER_BAR[range]
  const days = dailyWalk(symbol, now).slice(-points * span)
  const bars: Bar[] = []
  for (let i = 0; i < points; i += 1) bars.push(rollUp(days.slice(i * span, (i + 1) * span)))
  return bars
}

export function mockQuote(symbol: string, now = Date.now()): Quote {
  const bars = mockBars(symbol, '1M', now)
  const last = bars[bars.length - 1]
  const prev = bars[bars.length - 2] ?? last
  const change = last.c - prev.c
  const name = UNIVERSE.find((u) => u.symbol === symbol)?.name ?? symbol
  return {
    symbol,
    name,
    price: last.c,
    change,
    changePct: prev.c ? (change / prev.c) * 100 : 0,
    open: last.o,
    high: last.h,
    low: last.l,
    prevClose: prev.c,
    volume: last.v,
  }
}

/**
 * The labelled no-key demo market. Each move is the last day of the symbol's
 * one demo walk against the day before, read from the same 1M bars the demo
 * header quotes, and every demo chart range ends on that same close. So a demo
 * row, demo mover or demo sector fund shows exactly the close and change the
 * panel shows when it is opened, whatever range its chart is on. Any symbol has
 * a move, as any symbol has demo bars; moves() lists the UNIVERSE, the demo's
 * own "whole market".
 */
export function mockMarketClose(asOf: number): MarketClose {
  // Deterministic, so a symbol's move is computed once and kept.
  const memo = new Map<string, DayMove>()
  const move = (symbol: string): DayMove => {
    const known = memo.get(symbol)
    if (known) return known
    const bars = mockBars(symbol, '1M', asOf)
    const last = bars[bars.length - 1]
    const prev = bars[bars.length - 2]
    const made = makeMove(symbol, last.c, last.v, prev.c)
    memo.set(symbol, made)
    return made
  }
  let all: readonly DayMove[] | undefined
  return {
    date: sessionDateOf(asOf),
    // The New York day before, the date of the bar its previous closes come from.
    prevDate: sessionDateOf(noonsBefore(asOf)(1)),
    demo: true,
    size: UNIVERSE.length,
    move,
    moves: () => {
      // Built on first use and then the same instance, as MarketClose requires.
      // A plain sort() is code-unit order, the order the real market uses.
      all ??= Object.freeze(
        UNIVERSE.map((u) => u.symbol)
          .sort()
          .map(move),
      )
      return all
    },
  }
}

export function mockSearch(query: string): Ticker[] {
  const q = query.trim().toUpperCase()
  if (!q) return []
  return UNIVERSE.filter((u) => u.symbol.includes(q) || u.name.toUpperCase().includes(q)).slice(0, 8)
}
