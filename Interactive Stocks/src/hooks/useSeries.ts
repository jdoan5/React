import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Bar, RangeKey } from '../types'
import { classifyFailure, isAbort, massiveGet, type Failure } from '../lib/massive'
import type { Priority } from '../lib/requestQueue'
import { parseBars, type AggResponse } from '../lib/transform'
import { historyPath, sliceRange } from '../lib/series'
import { mockBars } from '../lib/mock'

/**
 * - loading      nothing settled yet for this symbol
 * - ready        real bars
 * - demo         no API key is configured, so the whole app runs on labelled demo data
 * - unavailable  a real failure (rate limit, no data, network): shown as such, never disguised
 */
export type SeriesStatus = 'loading' | 'ready' | 'demo' | 'unavailable'

/** Bars together with the symbol and range they are FOR, so stale data can never be mislabelled. */
export interface Series {
  readonly symbol: string
  readonly range: RangeKey
  readonly bars: readonly Bar[]
}

interface Settled {
  readonly key: string
  readonly symbol: string
  readonly status: 'ready' | 'demo' | 'unavailable'
  /** Two years of real bars, or null for demo and failures. */
  readonly history: readonly Bar[] | null
  /** When it arrived. Ranges are sliced back from here — the day the history ends. */
  readonly asOf: number
  readonly failure?: Exclude<Failure, 'demo'>
}

/**
 * One stock's daily bars, sliced to a range — the single source behind quotes,
 * charts and sparklines. The request depends only on the symbol, so changing
 * the range never fetches: it re-slices history already in hand.
 */
export function useSeries(symbol: string, range: RangeKey, priority: Priority = 'high') {
  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState<Settled | null>(null)
  const key = `${symbol}|${attempt}`

  useEffect(() => {
    if (!symbol) return
    const controller = new AbortController()
    massiveGet<AggResponse>(historyPath(symbol, Date.now()), { signal: controller.signal, priority })
      .then((json) => {
        const bars = parseBars(json)
        setSettled(
          bars.length >= 2
            ? { key, symbol, status: 'ready', history: bars, asOf: Date.now() }
            : { key, symbol, status: 'unavailable', history: null, asOf: Date.now(), failure: 'unavailable' },
        )
      })
      .catch((error: unknown) => {
        if (isAbort(error)) return
        const failure = classifyFailure(error)
        setSettled(
          failure === 'demo'
            ? { key, symbol, status: 'demo', history: null, asOf: Date.now() }
            : { key, symbol, status: 'unavailable', history: null, asOf: Date.now(), failure },
        )
      })
    return () => controller.abort()
  }, [key, symbol, priority])

  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  const current = settled?.key === key ? settled : null
  // While the next stock loads, keep showing the last one — labelled with its
  // OWN symbol — rather than flashing empty. A failure clears it.
  const shown = current ?? (settled?.status === 'unavailable' ? null : settled)

  const series = useMemo<Series | null>(() => {
    if (!shown) return null
    // Render stays pure: time comes from when the data settled, not the clock.
    if (shown.status === 'demo') return { symbol: shown.symbol, range, bars: mockBars(shown.symbol, range, shown.asOf) }
    if (!shown.history) return null
    return { symbol: shown.symbol, range, bars: sliceRange(shown.history, range, shown.asOf) }
  }, [shown, range])

  return {
    status: (current?.status ?? 'loading') as SeriesStatus,
    series,
    failure: current?.failure,
    retry,
  }
}
