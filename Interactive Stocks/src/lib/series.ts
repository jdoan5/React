import type { Bar, RangeKey } from '../types'
import { RANGES } from '../constants'
import { isoDay } from './format'

const DAY_MS = 86_400_000

/**
 * How much daily history one request fetches: the free plan's full two years.
 *
 * Calls are the scarce resource (5 a minute, shared by every visitor), not
 * bytes — two years of daily bars is ~500 rows, a few tens of KB. So ONE
 * request fetches a stock's history, and every view of it is a slice: the 1W,
 * 1M, 3M and 1Y charts, the quote and the watchlist sparkline. Switching
 * ranges costs no call. Opening a stock costs none either while this tab holds
 * a copy of its history (massiveGet's, such as one a watchlist row fetched)
 * that is under ten minutes old and was asked for on the same UTC day:
 * massiveGet's copy answers only the same path, and historyPath names the UTC
 * date, which changes at 00:00 UTC.
 */
export const HISTORY_DAYS = 730

/** The window behind the quote and the watchlist sparkline. */
export const QUOTE_RANGE: RangeKey = '1M'

export function daysOf(range: RangeKey): number {
  return RANGES.find((r) => r.key === range)?.days ?? 30
}

/**
 * The one way a stock's history request is spelled. It depends only on the
 * symbol and the UTC date of `now` (isoDay) — never on the range — so the cache
 * and the in-flight map see every view of a stock as the same request, until
 * 00:00 UTC, when the path names a new day.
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
