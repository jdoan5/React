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
 */
export function useQuote(symbol: string, priority: Priority = 'high') {
  const { status, series, failure, retry } = useSeries(symbol, QUOTE_RANGE, priority)

  const quote = useMemo(() => {
    if (!series) return null
    const name = UNIVERSE.find((u) => u.symbol === series.symbol)?.name
    return quoteFromBars(series.symbol, [...series.bars], name)
  }, [series])

  return { quote, bars: series?.bars ?? [], status, failure, retry }
}
