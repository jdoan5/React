// Words for the main panel's state, shared by what the panel shows and what
// App's pick live region says, so the two cannot disagree.

import type { Failure } from './massive'

/** Why a stock, or one of its charts, did not load. `what` is "NVDA", or "the 1M chart". */
export function unavailableText(what: string, failure?: Exclude<Failure, 'demo'>): string {
  return failure === 'rate-limited'
    ? `Couldn't load ${what}: the data provider allows only a few calls a minute.`
    : `No data came back for ${what}.`
}

/**
 * The pick's part of what the pick live region says: which stock is loading,
 * which one the panel shows, or why the pick failed. App's region says it
 * through panelAnnouncement, which adds the chart: it holds "Showing NVDA" back
 * until that stock's chart has settled, and adds why the chart failed. This is
 * empty while nothing is shown and nothing has failed, as while a failed pick
 * is tried again, so a second failure goes from empty back to the message and
 * is announced again.
 */
export function pickAnnouncement(pick: {
  /** The stock picked. */
  readonly symbol: string
  /** The stock the panel shows: the picked one, the previous one while it loads, or null. */
  readonly shown: string | null
  /** The picked stock's load, as useQuote reports it. */
  readonly status: 'loading' | 'ready' | 'demo' | 'unavailable'
  readonly failure?: Exclude<Failure, 'demo'>
}): string {
  if (pick.shown !== null) return pick.shown === pick.symbol ? `Showing ${pick.shown}` : `Loading ${pick.symbol}…`
  return pick.status === 'unavailable' ? unavailableText(pick.symbol, pick.failure) : ''
}
