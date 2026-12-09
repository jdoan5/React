import type { RangeKey } from '../types'
import { useSeries } from './useSeries'

/** Daily OHLC bars for the chart's selected range. */
export function useBars(symbol: string, range: RangeKey) {
  const { status, series, failure, retry } = useSeries(symbol, range, 'high')
  return { bars: series?.bars ?? [], status, failure, retry }
}
