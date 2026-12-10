import { useMemo } from 'react'
import type { Priority } from '../lib/requestQueue'
import { QUOTE_RANGE } from '../lib/series'
import { quoteFromBars } from '../lib/transform'
import { UNIVERSE } from '../data/universe'
import { useSeries } from './useSeries'

/**
 * Latest end-of-day quote for a symbol, derived from its last month of daily
 * bars. The same bars feed the watchlist sparkline, and they are the same
 * request as the chart's default 1M range — so one stock costs one call.
 * `generation` is useSeries': a new one asks again. A request under a
 * generation other than '' that fails to get an answer keeps the last quote
 * for the same stock, with `status` 'unavailable' (see lib/seriesHold).
 */
export function useQuote(symbol: string, priority: Priority = 'high', generation = '') {
  const { status, series, failure, empty, retry } = useSeries(symbol, QUOTE_RANGE, priority, generation)

  const quote = useMemo(() => {
    if (!series) return null
    const name = UNIVERSE.find((u) => u.symbol === series.symbol)?.name
    return quoteFromBars(series.symbol, [...series.bars], name)
  }, [series])

  return { quote, bars: series?.bars ?? [], status, failure, empty, retry }
}
