// What one watchlist row shows, decided in one pure function so every state
// is covered by a table test instead of being spread across JSX.

import type { Quote, SessionDate } from '../types'
import { sessionDateOf } from './format'
import type { MarketClose, MarketStatus } from './market'

/** Structurally satisfied by the MarketState returned by useMarket. */
export interface MarketView {
  readonly status: MarketStatus
  readonly market: MarketClose | null
  readonly failure?: 'rate-limited' | 'unavailable'
}

export interface RowHistory {
  /** The row's own history quote (useQuote), when loaded. */
  readonly quote: Quote | null
  /** `t` of its newest bar, or null. */
  readonly lastBarAt: number | null
  /** The row wants its history and it has not settled yet. */
  readonly pending: boolean
  /**
   * The history slice behind `quote` has 2 or more bars. With one bar alone the
   * quote measures it against itself and reports a change of 0, which is not a
   * change at all.
   */
  readonly hasPrevious: boolean
  /**
   * `quote` answers the row's current request, which, while the market shows a
   * pair, was made under that pair (rowTrendRequest asks again when the pair
   * changes). False while the history on screen is still the answer to an
   * earlier request.
   */
  readonly loadedWithPair: boolean
}

export type RowView =
  | {
      readonly kind: 'price'
      readonly price: number
      readonly change: number | null
      readonly changePct: number | null
      /** Session of `price`. */
      readonly date: SessionDate
      readonly source: 'market' | 'history'
      /** Show the date as a chip: it differs from the watchlist header's date, or there is no header date. */
      readonly offDate: boolean
    }
  | { readonly kind: 'loading' }
  | { readonly kind: 'missing'; readonly date: SessionDate }
  | { readonly kind: 'failed'; readonly failure: 'rate-limited' | 'unavailable' }

type PriceView = Extract<RowView, { kind: 'price' }>

const LOADING: RowView = { kind: 'loading' }

/** Closes from two sources that differ by no more than this are the same close, rounded. */
const HALF_CENT = 0.005

/**
 * The row's own history, priced with the session it belongs to. A pair close is
 * never mixed with a history close: a row shows one source or the other whole.
 * A quote for some other symbol is ignored rather than shown under this one.
 * Without a previous bar there is no change to report, so it reads "no previous
 * close" (null), as a market row does, instead of an invented +0.00%.
 */
function fromHistory(symbol: string, history: RowHistory, headerDate: SessionDate | null): PriceView | null {
  const { quote, lastBarAt, hasPrevious } = history
  if (!quote || quote.symbol !== symbol || lastBarAt === null) return null
  const date = sessionDateOf(lastBarAt)
  return {
    kind: 'price',
    price: quote.price,
    change: hasPrevious ? quote.change : null,
    changePct: hasPrevious ? quote.changePct : null,
    date,
    source: 'history',
    offDate: date !== headerDate,
  }
}

/**
 * Rules:
 *   ready|demo with market:
 *     move(symbol) found:
 *       own history, answered under this pair, ends on market.date at a close
 *       more than half a cent away
 *         -> price from history, whole, without a chip (same date as the header)
 *       else -> price from the market, dated market.date
 *     else its own history, whatever pair it was answered under and whatever
 *       session it ends on -> price from history, chip when its date differs
 *     else pending -> loading; else -> missing(market.date)
 *   loading -> loading
 *   unavailable: own history, likewise unchecked -> price with a chip (there
 *     is no header date); else pending -> loading;
 *     else failed(market.failure ?? 'unavailable')
 */
export function watchRowView(market: MarketView, symbol: string, history: RowHistory): RowView {
  if (market.status === 'loading') return LOADING

  const close = market.market
  if ((market.status === 'ready' || market.status === 'demo') && close) {
    const move = close.move(symbol)
    const own = fromHistory(symbol, history, close.date)
    if (move) {
      // Same session, another basis. The provider re-adjusts past closes for a
      // split, and the pair and the stock's history are cached apart: the pair
      // at the edge until its daily refresh; the history at the edge fresh for
      // 15 minutes, after which it may be served stale for up to a day while it
      // refreshes. Either can be on the old basis while the other is on the
      // new, so the two can quote prices 10x apart under the very same session
      // date. The row then agrees with its own history and shows it, whole: it
      // draws the row's sparkline, and it is what the main panel shows for this
      // stock when both were fetched together. Which of the two is on the newer
      // basis is not known here, so this does not promise the newest price,
      // only that the row agrees with its own chart.
      // A history answered under an older pair is not used for this: the row
      // asks again under the new pair once it is on screen, and shows the
      // pair's close until that answer is in. Within half a cent it is the
      // same close.
      if (
        own &&
        history.loadedWithPair &&
        own.date === close.date &&
        Math.abs(own.price - move.close) > HALF_CENT
      ) {
        return own
      }
      return {
        kind: 'price',
        price: move.close,
        change: move.change,
        changePct: move.changePct,
        date: close.date,
        source: 'market',
        offDate: false,
      }
    }
    if (own) return own
    if (history.pending) return LOADING
    return { kind: 'missing', date: close.date }
  }

  // Unavailable. (A 'ready' or 'demo' state always carries a market; were one
  // ever to arrive without, there is still no header date to claim, so it is
  // treated the same way rather than inventing one.)
  const own = fromHistory(symbol, history, null)
  if (own) return own
  if (history.pending) return LOADING
  return { kind: 'failed', failure: market.failure ?? 'unavailable' }
}
