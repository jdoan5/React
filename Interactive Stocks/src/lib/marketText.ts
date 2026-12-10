// Words for the market's state, shared by what the lag note shows and what the
// app's one market live region says, so the two cannot disagree.

import type { SessionDate } from '../types'
import { formatSessionDate } from './format'
import type { MarketStatus } from './market'
import type { MarketFailure } from './marketMachine'

/** Why a re-check of the newest close failed. The market on screen is still good. */
export function checkFailedText(failure: MarketFailure): string {
  return failure === 'rate-limited'
    ? "Couldn't check: the data provider is busy. Try again in a minute."
    : "Couldn't check right now."
}

/** A re-check finished, and the newest session's closes are still not in the market-wide data. */
export function stillMissingText(expected: SessionDate, shown: SessionDate): string {
  const [newest, day] = [formatSessionDate(expected, 'long'), formatSessionDate(shown, 'long')]
  return `Checked: ${newest} closes still aren't in. Showing ${day}.`
}

/** A re-check finished, and found the newest session's closes. */
export function caughtUpText(shown: SessionDate): string {
  return `${formatSessionDate(shown, 'long')} closes are in.`
}

/**
 * What the market live region says: a failure, or the outcome of a re-check
 * that finished; never "Loading…". It is empty while loading and while a check
 * runs, so a retry or a check that ends the same way as the last one goes from
 * empty back to the message and is announced again.
 *
 * App passes the whole MarketState; only these fields are read.
 */
export function marketAnnouncement(market: {
  readonly status: MarketStatus
  readonly market: { readonly date: SessionDate } | null
  readonly expected: SessionDate | null
  readonly failure?: MarketFailure
  readonly checkFailed: MarketFailure | null
  readonly checked: boolean
}): string {
  if (market.status === 'unavailable') {
    return market.failure === 'rate-limited'
      ? "Couldn't load market prices: the data provider allows only a few calls a minute, shared by everyone using this site. Try again in a minute."
      : "Couldn't load market prices."
  }
  if (market.status === 'ready' && market.checked && market.market && market.expected) {
    return market.expected !== market.market.date
      ? stillMissingText(market.expected, market.market.date)
      : caughtUpText(market.market.date)
  }
  return market.checkFailed ? checkFailedText(market.checkFailed) : ''
}
