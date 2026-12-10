// Market movers: the day's biggest gainers, losers and most traded stocks,
// ranked from the joined market close. Pure.

import type { DayMove } from './market'

export type MoverList = 'gainers' | 'losers' | 'active'

export interface MoverFilter {
  readonly minPrevClose: number
  readonly minTraded: number
}

/**
 * Who is worth ranking, chosen so the lists show real moves:
 *  - A previous close of $5 or more. Sub-$5 stocks routinely "gain" 400% on a
 *    few thousand dollars ($1 -> $6), so the floor is on the PREVIOUS close: it
 *    blocks those spikes yet keeps a real crash from $10 to $4 in the losers.
 *  - $10M or more traded (close × volume). By dollar volume, not share volume,
 *    so most-active is not dominated by penny stocks trading in the millions.
 * ETFs cannot be told apart from stocks in this feed (it has no names or
 * types), so they stay in, and the UI says so.
 */
export const MOVER_FILTER: MoverFilter = { minPrevClose: 5, minTraded: 10_000_000 }

export const MOVERS_SHOWN = 10

/** One to five letters, optionally a share class (BRK.B). */
const LISTING = /^[A-Z]{1,5}(\.[A-Z])?$/
/** Nasdaq's fifth letter W, R or U marks a warrant, right or unit, not the stock. */
const FIFTH_LETTER_DERIVATIVE = /^[A-Z]{4}[WRU]$/
/** The same, spelled as a suffix (ABC.U, ABC.W). */
const SUFFIX_DERIVATIVE = /\.[WRU]$/

/** Keeps AAPL, GOOGL, BRK.B and SNOW; drops preferreds (KIMpL), warrants, units, rights, XYZ.WS and ABC.U. */
export function isCommonListing(symbol: string): boolean {
  return LISTING.test(symbol) && !FIFTH_LETTER_DERIVATIVE.test(symbol) && !SUFFIX_DERIVATIVE.test(symbol)
}

/**
 * A price as a whole number of hundredths of a cent: exactly the price when it
 * is quoted to four decimals or fewer (one with more is ranked as rounded to
 * four), and an integer, which a double holds exactly.
 */
function ticks(price: number): number {
  return Math.round(price * 1e4)
}

/** A move that passed the filter: both closes are known. */
type Candidate = DayMove & { readonly prevClose: number; readonly changePct: number }

function isCandidate(move: DayMove, filter: MoverFilter): move is Candidate {
  return (
    isCommonListing(move.symbol) &&
    move.changePct !== null &&
    move.prevClose !== null &&
    move.prevClose >= filter.minPrevClose &&
    // pctKey divides by it. The default $5 floor already ensures this; a looser
    // filter could let through a previous close that rounds to zero.
    ticks(move.prevClose) > 0 &&
    move.traded >= filter.minTraded
  )
}

export function isMoverCandidate(move: DayMove, filter: MoverFilter = MOVER_FILTER): boolean {
  return isCandidate(move, filter)
}

export interface MoverLists {
  readonly gainers: readonly DayMove[] // changePct > 0, desc
  readonly losers: readonly DayMove[] // changePct < 0, asc
  readonly active: readonly DayMove[] // traded desc
  /** How many symbols passed the filter. */
  readonly ranked: number
}

/**
 * Dollars traded, in hundredths of a cent, for ranking. close × volume on
 * doubles splits equal amounts by their last bits (10.7 × 3,000,000 is
 * 32099999.999999996, 32.1 × 1,000,000 is 32100000), which would let that noise
 * decide a tie instead of the symbol. An integer price times a whole number of
 * shares is exact while the product stays below 2^53, that is, under about
 * $900 billion traded in a day. Rounding the product to a whole number also
 * absorbs the last-bit error a fractional volume leaves, for amounts that are
 * whole hundredths of a cent.
 */
function tradedKey(move: DayMove): number {
  return Math.round(ticks(move.close) * move.volume)
}

/** Ties break on dollars traded (more first), then symbol, so the order never
 *  depends on the input's order. */
function tieBreak(a: DayMove, b: DayMove): number {
  return tradedKey(b) - tradedKey(a) || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0)
}

/**
 * The percentage moves are ranked on, computed exactly from the two closes.
 * changePct itself comes out of floating point a few bits off for moves that
 * are exactly equal (6 -> 6.6 is 9.999999999999993, 10 -> 11 is 10, 8 -> 8.8 is
 * 10.000000000000009), and rounding it to a fixed step still splits two equal
 * moves that land on the step's halfway mark ($10.24 -> $11.26 and
 * $15.36 -> $16.89 are both exactly 9.9609375%). Here both closes are whole
 * numbers of hundredths of a cent, so the difference times 100 is an exact
 * integer and one division rounds it once: moves with the same exact ratio give
 * the same double. Comparing doubles keeps the sort transitive, which "closer
 * than some epsilon counts as equal" would not.
 */
function pctKey(move: Candidate): number {
  const c = ticks(move.close)
  const p = ticks(move.prevClose)
  return ((c - p) * 100) / p
}

export function rankMovers(
  moves: readonly DayMove[],
  limit: number = MOVERS_SHOWN,
  filter: MoverFilter = MOVER_FILTER,
): MoverLists {
  const candidates = moves.filter((move): move is Candidate => isCandidate(move, filter))
  const top = Math.max(0, limit)
  return {
    gainers: candidates
      .filter((move) => move.changePct > 0)
      .sort((a, b) => pctKey(b) - pctKey(a) || tieBreak(a, b))
      .slice(0, top),
    losers: candidates
      .filter((move) => move.changePct < 0)
      .sort((a, b) => pctKey(a) - pctKey(b) || tieBreak(a, b))
      .slice(0, top),
    active: [...candidates].sort(tieBreak).slice(0, top),
    ranked: candidates.length,
  }
}
