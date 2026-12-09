import { useEffect, useState } from 'react'
import type { Ticker } from '../types'
import { isAbort, massiveGet } from '../lib/massive'
import { parseTickers, type TickersResponse } from '../lib/transform'
import { mockSearch } from '../lib/mock'

/** Debounced ticker search. Falls back to the demo universe on any API error. */
export function useTickerSearch(query: string, delay = 200) {
  const q = query.trim()
  const [settled, setSettled] = useState<{ query: string; results: Ticker[] } | null>(null)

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
        .then((json) => {
          const parsed = parseTickers(json)
          setSettled({ query: q, results: parsed.length ? parsed : mockSearch(q) })
        })
        .catch((error: unknown) => {
          if (!isAbort(error)) setSettled({ query: q, results: mockSearch(q) })
        })
    }, delay)

    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [q, delay])

  return {
    // Keep the previous results on screen while the next query loads.
    results: q ? (settled?.results ?? []) : [],
    loading: Boolean(q) && settled?.query !== q,
  }
}
