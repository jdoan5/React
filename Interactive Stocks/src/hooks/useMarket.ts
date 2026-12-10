import { useCallback, useEffect, useMemo, useReducer } from 'react'
import type { SessionDate } from '../types'
import type { MarketClose, MarketStatus } from '../lib/market'
import { loadMarket } from '../lib/marketLoad'
import {
  INITIAL_MARKET,
  loadOptionsOf,
  marketReducer,
  marketShown,
  type MarketFailure,
  type MarketOutcome,
} from '../lib/marketMachine'
import { classifyFailure, isAbort } from '../lib/massive'
import { mockMarketClose } from '../lib/mock'

export interface MarketState {
  readonly status: MarketStatus
  /**
   * ready: real joined days, including while a re-check runs and after one
   * fails; demo: mockMarketClose(asOf); loading/unavailable: null.
   */
  readonly market: MarketClose | null
  /** ready: MarketLoad.expected; demo: market.date; else null. */
  readonly expected: SessionDate | null
  /** Only when status is 'unavailable'. */
  readonly failure?: MarketFailure
  /** A re-check of a 'ready' market is running; the market shown is the one it may replace. Only with 'ready'. */
  readonly checking: boolean
  /**
   * The last re-check of a 'ready' market failed (not for want of a key), so the
   * market shown is still the earlier one. Null otherwise, and while checking.
   */
  readonly checkFailed: MarketFailure | null
  /**
   * The last re-check of a 'ready' market succeeded, so the market shown is what
   * it found, newest close or not. False while checking, and with any other status.
   */
  readonly checked: boolean
  /**
   * Loads the market again (a new attempt). From 'ready' it is a re-check: the
   * market stays shown, and is replaced only by a load that succeeds. Ignored
   * while checking. Stable identity.
   */
  readonly retry: () => void
}

/**
 * The latest close of every US stock, joined to the session before it.
 *
 * Call it ONCE, in App, and pass the result down by props: the watchlist and the
 * movers then read the very same pair of days, so they can never disagree, and a
 * failure offers one retry rather than one per panel. It loads once per mount,
 * and again only on a retry or a re-check, with no periodic refresh, like every
 * other request in the app: the data changes once a day, so a periodic refresh
 * would only spend the plan's few calls per minute.
 *
 * The transitions live in marketReducer (lib/marketMachine), where they are tested.
 */
export function useMarket(): MarketState {
  const [state, dispatch] = useReducer(marketReducer, INITIAL_MARKET)
  const { attempt, recheck } = state

  useEffect(() => {
    const controller = new AbortController()
    // State changes only once the load settles, and the clock is read only here,
    // so render stays pure.
    const settle = (outcome: MarketOutcome) => dispatch({ type: 'settle', attempt, outcome, asOf: Date.now() })
    loadMarket(Date.now(), controller.signal, loadOptionsOf({ recheck }))
      .then((load) => settle({ ok: true, load }))
      .catch((error: unknown) => {
        if (isAbort(error)) return
        settle({ ok: false, failure: classifyFailure(error) })
      })
    // Under StrictMode the first mount's load is aborted here; massiveGet lets the
    // second mount join any request still in flight, so it is not paid for twice.
    return () => controller.abort()
  }, [attempt, recheck])

  const retry = useCallback(() => dispatch({ type: 'retry' }), [])
  const { settled, checking, checkFailed, checked } = marketShown(state)

  // Time comes from when the result settled, not the render's clock.
  const demo = useMemo(() => (settled?.status === 'demo' ? mockMarketClose(settled.asOf) : null), [settled])

  return useMemo<MarketState>(() => {
    if (settled?.status === 'ready') {
      const { market, expected } = settled.load
      return { status: 'ready', market, expected, checking, checkFailed, checked, retry }
    }
    if (settled?.status === 'demo' && demo) {
      const { date } = demo
      return { status: 'demo', market: demo, expected: date, checking: false, checkFailed: null, checked: false, retry }
    }
    if (settled?.status === 'unavailable') {
      return {
        status: 'unavailable',
        market: null,
        expected: null,
        failure: settled.failure,
        checking: false,
        checkFailed: null,
        checked: false,
        retry,
      }
    }
    return {
      status: 'loading',
      market: null,
      expected: null,
      checking: false,
      checkFailed: null,
      checked: false,
      retry,
    }
  }, [settled, demo, checking, checkFailed, checked, retry])
}
