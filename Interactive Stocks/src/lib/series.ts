import type { Bar, RangeKey } from '../types'
import { RANGES } from '../constants'
import { isoDay } from './format'

const DAY_MS = 86_400_000

/**
 * How much daily history one request fetches: the free plan's full two years.
 *
 * Calls are the scarce resource (5 a minute, shared by every visitor), not
 * bytes — two years of daily bars is ~500 rows, a few tens of KB. So each stock
 * is fetched ONCE, and every view of it is a slice: the 1W, 1M, 3M and 1Y
 * charts, the quote and the watchlist sparkline. Switching ranges, or clicking
 * a watchlist row, costs no calls at all.
 */
export const HISTORY_DAYS = 730

/** The window behind the quote and the watchlist sparkline. */
export const QUOTE_RANGE: RangeKey = '1M'

export function daysOf(range: RangeKey): number {
  return RANGES.find((r) => r.key === range)?.days ?? 30
}

/**
 * The one way a stock's history request is spelled. It depends only on the
 * symbol and the day — never on the range — so the cache and the in-flight map
 * see every view of a stock as the same request.
 */
export function historyPath(symbol: string, now: number): string {
  const to = isoDay(now)
  const from = isoDay(now - HISTORY_DAYS * DAY_MS)
  return `/v2/aggs/ticker/${symbol}/range/1/day/${from}/${to}?adjusted=true&sort=asc&limit=5000`
}

/** The bars that fall inside `range`, counted back from `now`. */
export function sliceRange(bars: readonly Bar[], range: RangeKey, now: number): Bar[] {
  const since = now - daysOf(range) * DAY_MS
  return bars.filter((bar) => bar.t >= since)
}
