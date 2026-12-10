import { useEffect, useState } from 'react'
import type { Ticker } from '../types'
import { classifyFailure, isAbort, massiveGet, type Failure } from '../lib/massive'
import { parseTickers, type TickersResponse } from '../lib/transform'
import { mockSearch } from '../lib/mock'

interface Settled {
  readonly query: string
  readonly results: Ticker[]
  /** Why this search failed; results are then empty. */
  readonly failure?: Exclude<Failure, 'demo'>
}

/**
 * Debounced ticker search. A real search that finds nothing stays empty, and a
 * failed one reports why ('rate-limited' or 'unavailable') with no results, so
 * the list never passes demo tickers off as real matches. Demo results
 * (mockSearch) appear only when no API key is configured, which is when the
 * whole app runs on labelled demo data.
 */
export function useTickerSearch(
  query: string,
  delay = 200,
): {
  readonly results: Ticker[]
  readonly loading: boolean
  readonly failure?: 'rate-limited' | 'unavailable'
} {
  const q = query.trim()
  const [settled, setSettled] = useState<Settled | null>(null)

  useEffect(() => {
    if (!q) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      // rateLimitRetries 0: someone is typing and waiting — fail fast rather than
      // queue for a minute. A keystroke that is superseded before it is sent is
      // cancelled by the queue and costs nothing.
      massiveGet<TickersResponse>(
        `/v3/reference/tickers?search=${encodeURIComponent(q)}&active=true&market=stocks&limit=8`,
        { signal: controller.signal, rateLimitRetries: 0 },
      )
        .then((json) => setSettled({ query: q, results: parseTickers(json) }))
        .catch((error: unknown) => {
          if (isAbort(error)) return
          const failure = classifyFailure(error)
          setSettled(failure === 'demo' ? { query: q, results: mockSearch(q) } : { query: q, results: [], failure })
        })
    }, delay)

    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [q, delay])

  // A failure belongs to the query that failed: it is never shown for another
  // query, and never while the box is empty.
  const current = q && settled?.query === q ? settled : null

  return {
    // Keep the previous results on screen while the next query loads.
    results: q ? (settled?.results ?? []) : [],
    loading: Boolean(q) && settled?.query !== q,
    failure: current?.failure,
  }
}
