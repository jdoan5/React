// The market's load state as a reducer, so every transition is a pure function
// covered by table tests instead of being spread across useMarket.
//
// The rule that matters: a failed re-check does not take away a good market.
// Asking again whether the newest close is in yet keeps the market on screen
// while it runs, and keeps it if the check fails. Only a load that succeeds
// replaces it, or the demo, if the check finds that no key is configured.

import type { LoadOptions, MarketLoad } from './marketLoad'
import type { Failure } from './massive'

/** A real failure, as opposed to the no-key demo. */
export type MarketFailure = Exclude<Failure, 'demo'>

export type Settled =
  | {
      readonly attempt: number
      readonly status: 'ready'
      readonly load: MarketLoad
      /** A later re-check of this load failed. The load itself is still good, and still shown. */
      readonly checkFailed: MarketFailure | null
      /** This load came from a re-check that succeeded, so its outcome can be announced. */
      readonly checked: boolean
    }
  /** `asOf` is when the demo settled: the demo market is built from it, never from the render's clock. */
  | { readonly attempt: number; readonly status: 'demo'; readonly asOf: number }
  | { readonly attempt: number; readonly status: 'unavailable'; readonly failure: MarketFailure }

export interface MarketMachine {
  /** The attempt in flight, or the one that settled last. */
  readonly attempt: number
  /** That attempt re-checks a 'ready' market rather than loading one. Set when it starts. */
  readonly recheck: boolean
  /** The newest result: of `attempt` itself, or, while `attempt` is in flight, of the one before it. */
  readonly settled: Settled | null
}

export type MarketOutcome =
  | { readonly ok: true; readonly load: MarketLoad }
  | { readonly ok: false; readonly failure: Failure }

export type MarketAction =
  | { readonly type: 'retry' }
  | { readonly type: 'settle'; readonly attempt: number; readonly outcome: MarketOutcome; readonly asOf: number }

export const INITIAL_MARKET: MarketMachine = { attempt: 0, recheck: false, settled: null }

/** A re-check of a 'ready' market is running. */
function isChecking({ settled, attempt }: MarketMachine): boolean {
  return settled?.status === 'ready' && settled.attempt !== attempt
}

export function marketReducer(state: MarketMachine, action: MarketAction): MarketMachine {
  if (action.type === 'retry') {
    // One check at a time: a second click would abort the first and pay for another.
    if (isChecking(state)) return state
    return { attempt: state.attempt + 1, recheck: state.settled?.status === 'ready', settled: state.settled }
  }

  // A result for an attempt already superseded is never shown.
  if (action.attempt !== state.attempt) return state
  const { attempt, outcome, asOf } = action
  const prev = state.settled
  let settled: Settled
  if (outcome.ok) {
    // A re-check that succeeded is marked, so its outcome can be announced.
    settled = { attempt, status: 'ready', load: outcome.load, checkFailed: null, checked: state.recheck }
  } else if (outcome.failure === 'demo') {
    settled = { attempt, status: 'demo', asOf }
  } else if (state.recheck && prev?.status === 'ready') {
    // A failed re-check keeps the market it was checking, and says so.
    settled = { ...prev, attempt, checkFailed: outcome.failure, checked: false }
  } else {
    settled = { attempt, status: 'unavailable', failure: outcome.failure }
  }
  return { ...state, settled }
}

export interface MarketShown {
  /** What to show; null while loading. */
  readonly settled: Settled | null
  /** A re-check is running: `settled` is the ready market it may replace. */
  readonly checking: boolean
  /** The last re-check failed: `settled` is still the earlier ready market. Null while checking. */
  readonly checkFailed: MarketFailure | null
  /**
   * The last re-check succeeded: `settled` is what it found, whether or not the
   * newest close was in. False while checking or loading, so the outcome of each
   * check, even two alike in a row, is new text for the live region.
   */
  readonly checked: boolean
}

const LOADING: MarketShown = { settled: null, checking: false, checkFailed: null, checked: false }

export function marketShown(state: MarketMachine): MarketShown {
  const { settled } = state
  if (!settled) return LOADING
  if (settled.attempt === state.attempt) {
    return settled.status === 'ready'
      ? { settled, checking: false, checkFailed: settled.checkFailed, checked: settled.checked }
      : { settled, checking: false, checkFailed: null, checked: false }
  }
  if (isChecking(state)) return { settled, checking: true, checkFailed: null, checked: false }
  // Any other retry must never show the previous attempt's failure as if it were the new one.
  return LOADING
}

/**
 * loadMarket's options for the attempt. A re-check does not retry its own
 * requests (the calendar and the pair, or both pairs when it steps back) after
 * a 429: it is optional, the market on screen is still good, and the queue's
 * full rate-limit backoff would hold a high-priority slot for about 165 s.
 * That 429 fails the check only when this tab holds no copy of the request's
 * path; with an expired copy, massiveGet answers with it (stale-if-error) and
 * the check goes on. So a 429 on the calendar ends the check only when this
 * tab has no copy of that UTC day's AAPL history. Like every request, none of
 * its requests is sent while a 429 pause runs: the queue sends nothing until
 * that pause ends. And a calendar request it joins while that request is in
 * flight keeps that request's retries (see LoadOptions in
 * src/lib/marketLoad.ts).
 */
export function loadOptionsOf(state: Pick<MarketMachine, 'recheck'>): LoadOptions | undefined {
  return state.recheck ? { rateLimitRetries: 0 } : undefined
}
