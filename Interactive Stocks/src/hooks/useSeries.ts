import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Bar, RangeKey } from '../types'
import { classifyFailure, isAbort, massiveGet, type Failure } from '../lib/massive'
import type { Priority } from '../lib/requestQueue'
import { parseBars, type AggResponse } from '../lib/transform'
import { historyPath, sliceRange } from '../lib/series'
import { mockBars } from '../lib/mock'
import { heldFor, hold, type Held } from '../lib/seriesHold'

/**
 * - loading      nothing settled yet for this request (symbol, generation and attempt)
 * - ready        real bars
 * - demo         no API key is configured, so the whole app runs on labelled demo data
 * - unavailable  a real failure (rate limit, no data, network): reported as such, never disguised
 *                as demo data. `empty` tells "no data" (the provider answered with too little)
 *                apart from the rest.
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
  /** Two years of real bars, or null for demo, failures and empty answers. */
  readonly history: readonly Bar[] | null
  /** When it arrived. Ranges are sliced back from here — the day the history ends. */
  readonly asOf: number
  readonly failure?: Exclude<Failure, 'demo'>
  /** The provider answered, with fewer than 2 bars: nothing to chart, yet not a failure to get an answer. */
  readonly empty?: boolean
}

/**
 * What an answer settles as. Two bars or more are a history. Fewer is
 * 'unavailable' too, as there is nothing to chart, but it is marked `empty`:
 * unlike a rate limit, a network error or a server error, it is the provider's
 * answer, so asking again straight away would most likely get the same one.
 */
export function settleAnswer(key: string, symbol: string, bars: readonly Bar[], asOf: number): Settled {
  return bars.length >= 2
    ? { key, symbol, status: 'ready', history: bars, asOf, empty: false }
    : { key, symbol, status: 'unavailable', history: null, asOf, failure: 'unavailable', empty: true }
}

/**
 * One stock's daily bars, sliced to a range — the single source behind quotes,
 * charts and sparklines. The request depends only on the symbol and the
 * caller's `generation`, so changing the range never fetches: it re-slices
 * history already in hand. A new generation asks again; a watchlist row passes
 * the market pair it is compared with, and the main panel none (''). Asking
 * again still goes through massiveGet, which answers from its own copy of the
 * same path while that is under 10 minutes old. The path names the UTC day
 * (historyPath), so a request made after 00:00 UTC is not answered by a copy
 * from before it.
 */
export function useSeries(symbol: string, range: RangeKey, priority: Priority = 'high', generation = '') {
  const [attempt, setAttempt] = useState(0)
  const [held, setHeld] = useState<Held<Settled> | null>(null)
  const key = JSON.stringify([symbol, generation, attempt])

  useEffect(() => {
    if (!symbol) return
    const controller = new AbortController()
    const settle = (next: Settled) => setHeld((prev) => hold(prev, next, generation))
    massiveGet<AggResponse>(historyPath(symbol, Date.now()), { signal: controller.signal, priority })
      .then((json) => settle(settleAnswer(key, symbol, parseBars(json), Date.now())))
      .catch((error: unknown) => {
        if (isAbort(error)) return
        const failure = classifyFailure(error)
        settle(
          failure === 'demo'
            ? { key, symbol, status: 'demo', history: null, asOf: Date.now() }
            : { key, symbol, status: 'unavailable', history: null, asOf: Date.now(), failure },
        )
      })
    return () => controller.abort()
  }, [key, symbol, generation, priority])

  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  // `current` answers this request; `shown` is what the series shows (see
  // hold). While the next stock loads, that is the last one — labelled with its
  // OWN symbol — rather than an empty flash. An 'unavailable' answer clears it,
  // except a failure to get one for the same stock under a generation other
  // than '' (a watchlist row asking again under a new market pair): that keeps
  // the stock's last answer on screen, while `status` and `failure` still
  // report the failure.
  const { current, shown } = heldFor(held, key)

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
    /** Only with 'unavailable': the provider answered with too little history (see settleAnswer). */
    empty: current?.empty ?? false,
    retry,
  }
}
