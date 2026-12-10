// Loads the market close: which two sessions to compare, then every US stock's
// close on both, as ONE request for the pair (see pairPath).
//
// Trading dates come from a stock's own history, not from a local calendar.
// The provider's bars already account for holidays, early closes, unscheduled
// closures and when a day's data is released, so the calendar is right by
// construction, and on a page load it costs no call of its own (see
// CALENDAR_SYMBOL).

import { DEFAULT_SYMBOL } from '../constants'
import type { SessionDate } from '../types'
import { MarketDataError, pairPath, parseMarketPair, sessionsOf, type MarketClose } from './market'
import { MassiveError, massiveGet } from './massive'
import { historyPath } from './series'
import { parseBars, type AggResponse } from './transform'

/**
 * The stock whose history doubles as the trading calendar. It MUST remain the
 * stock the app opens on: the main panel requests this exact history on every
 * visit, so the calendar shares that one call (in flight and in the cache)
 * instead of spending one of its own. A re-check later on asks again, and that
 * costs a call when neither this tab's copy (under ten minutes old, and asked
 * for on the same UTC day, which historyPath names) nor a fresh edge copy
 * answers it.
 */
export const CALENDAR_SYMBOL: string = DEFAULT_SYMBOL

export interface MarketLoad {
  readonly market: MarketClose
  /** Newest session in CALENDAR_SYMBOL's history. When market.date is older, that day was not yet in the
   *  market-wide data (fallback). */
  readonly expected: SessionDate
}

export interface LoadOptions {
  /**
   * Rate-limit retries for every request of the load: the calendar and the
   * pair(s). Unset, each keeps the queue's default. 0 for an optional re-check
   * the user can repeat, so a 429 ends that request at once instead of waiting
   * out the queue's escalating pauses. Still, none of its requests is sent
   * while a 429 pause runs, one that an earlier 429 of this load started
   * included: the queue sends nothing during a pause.
   *
   * A request that ends in a 429 fails the load only when this tab holds no
   * copy of its path. With an expired copy, massiveGet answers with that copy
   * instead (stale-if-error) and the load goes on. So a 429 on the calendar
   * ends a re-check only when this tab has no copy of that UTC day's AAPL
   * history (historyPath names the day); with one, the re-check goes on to the
   * pair, which can cost up to 3 more upstream calls (the newest pair's 404,
   * then the step-back pair).
   *
   * The calendar is AAPL's history, which the main panel (and AAPL's watchlist
   * row) also ask for. massiveGet shares one request while it is in flight,
   * and whoever asked first sets its retries. So a re-check that joins a
   * request already in flight keeps that request's retries, and a request for
   * AAPL that joins a re-check's gets the re-check's outcome after one 429:
   * the expired copy if this tab holds one, else the failure. Either takes a
   * request for AAPL and a re-check at the same moment, which is rare.
   */
  readonly rateLimitRetries?: number
}

/**
 * The newest day is in the calendar but not yet in the market-wide data: the
 * proxy's 404 not_published. The proxy also sends that when the provider
 * refuses the newest day with a 403, before it asks for the older day. So a
 * bare 403 on a pair means the older day was refused, or the proxy refused the
 * request itself (cross_site). Neither is about timing: it is reported as it
 * is, as is every other failure, because stepping back would only spend more
 * calls on it.
 */
function notInYet(error: unknown): boolean {
  return error instanceof MassiveError && error.status === 404 && error.code === 'not_published'
}

export async function loadMarket(now: number, signal?: AbortSignal, options: LoadOptions = {}): Promise<MarketLoad> {
  const history = await massiveGet<AggResponse>(historyPath(CALENDAR_SYMBOL, now), {
    signal,
    priority: 'high',
    rateLimitRetries: options.rateLimitRetries,
  })
  const sessions = sessionsOf(parseBars(history))
  if (sessions.length < 2) {
    throw new MarketDataError('no-sessions', `${sessions.length} session(s) in ${CALENDAR_SYMBOL}'s history`)
  }
  /** The session `back` sessions before the newest. */
  const session = (back: number) => sessions[sessions.length - 1 - back]
  const expected = session(0)

  // Both days of a pair come in one request. The proxy fetches them seconds
  // apart, newest first, and the edge caches them as one entry, so they share
  // one split-adjustment basis. The exception is a rewrite landing in the
  // seconds between the two fetches (see api/_handler.ts). If this tab already
  // holds the pair and a refresh fails, massiveGet serves its expired copy:
  // that is one whole answer too, for the same two sessions, so it is never
  // pieced together from two answers. It can be on an older split-adjustment
  // basis than the stock's history, if a split was re-adjusted since it was fetched.
  // One request, but two upstream calls on a miss: the background budget counts
  // both, so the sparklines that follow still leave one of the five a minute.
  const pair = (day: SessionDate, prev: SessionDate) =>
    massiveGet<unknown>(pairPath(day, prev), {
      signal,
      priority: 'high',
      rateLimitRetries: options.rateLimitRetries,
      cost: 2,
    }).then((json) => parseMarketPair(json, day, prev))

  try {
    return { market: await pair(session(0), session(1)), expected }
  } catch (error) {
    // Only the NEWEST day being not in yet is a reason to step back: the proxy
    // answers that before it fetches the older day, for one call. Any other
    // failure, the older day refused (403) included, is reported as it is.
    if (!notInYet(error) || sessions.length < 3) throw error
    // Step back one session, to the pair before: (P, P-1).
    return { market: await pair(session(1), session(2)), expected }
  }
}
