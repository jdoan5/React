// The market-wide close: every US stock's close on two consecutive sessions,
// fetched as one pair and read into one day's moves.
//
// Pure and DOM-free (no window, storage or document): the proxy's contract
// tests import this module to prove that what the proxy sends is what the
// client accepts.

import type { Bar, SessionDate } from '../types'
import { sessionDateOf } from './format'

export type MarketStatus = 'loading' | 'ready' | 'demo' | 'unavailable'

/**
 * The ONE spelling of the market request: every US stock's close on `day`, the
 * pair's newest session, with each one's close on `prev`, the session before it.
 *
 * adjusted=true matches the histories the main panel loads, so a row and the
 * panel quote the same split-adjusted price. With adjusted data a split
 * rewrites past closes, so a pair's two days must share one adjustment basis:
 * a previous close from before a 10:1 split joined to a close from after it
 * would show a -90% day. That is why a pair is ONE request. The proxy fetches
 * both days in one invocation, seconds apart, newest first, and the edge
 * caches the answer as one entry, so the halves cannot be cached, expire, be
 * evicted or be planted apart (api/_handler.ts).
 *
 * What remains: a pair cached before a split is re-adjusted stays on the old
 * basis, consistent with itself, until the edge drops it at its refresh
 * moment: the next time New York's clock reads 08:00 plus that copy's random
 * jitter of up to an hour (pairCache in api/_handler.ts). Until then a mover,
 * a sector fund or a watchlist row (see watchRowView for when a row shows its
 * own history instead) can quote a different price from the panel, which reads
 * the stock's history, for the same session.
 */
export function pairPath(day: SessionDate, prev: SessionDate): string {
  return `/v2/aggs/grouped/locale/us/market/stocks/${day}?adjusted=true&include_otc=false&prev=${prev}`
}

/** The pair the proxy returns. Deliberately duplicated in api/_handler.ts
 *  (api/ must not import src at runtime); a contract test keeps them equal. */
export interface MarketPairWire {
  readonly v: 2
  /** The newest session, D. */
  readonly date: SessionDate
  /** The session before it, P. */
  readonly prevDate: SessionDate
  /** D's symbols, sorted by code unit. */
  readonly tickers: readonly string[]
  /** D's closes; index-aligned with tickers. */
  readonly close: readonly number[]
  /** D's volumes; index-aligned with tickers. */
  readonly volume: readonly number[]
  /** P's close for tickers[i], or null when that symbol had no row on P. */
  readonly prevClose: readonly (number | null)[]
}

export class MarketDataError extends Error {
  // Declared, not a parameter property: erasableSyntaxOnly forbids those.
  readonly reason: 'malformed' | 'no-sessions'
  constructor(reason: 'malformed' | 'no-sessions', detail?: string) {
    super(detail ? `market data ${reason}: ${detail}` : `market data ${reason}`)
    this.name = 'MarketDataError'
    this.reason = reason
  }
}

function malformed(detail: string): never {
  throw new MarketDataError('malformed', detail)
}

/** A price: a finite number above zero. */
function isPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** Ascending, de-duplicated New York session dates of a bar series. */
export function sessionsOf(bars: readonly Bar[]): SessionDate[] {
  // YYYY-MM-DD sorts chronologically as a string.
  return [...new Set(bars.map((bar) => sessionDateOf(bar.t)))].sort()
}

export interface DayMove {
  readonly symbol: string
  readonly close: number
  readonly volume: number
  /** null when the stock has no row on the previous session (new listing, or halted that day). */
  readonly prevClose: number | null
  /** close - prevClose; null when prevClose is null. */
  readonly change: number | null
  /** Percent (5.2 means +5.2%); null when prevClose is null. */
  readonly changePct: number | null
  /** close × volume: approximate dollars traded. */
  readonly traded: number
}

export function makeMove(symbol: string, close: number, volume: number, prevClose: number | null): DayMove {
  // A previous close that is not a positive price cannot anchor a change, and
  // reporting it as one would show an invented move. It reads as "no previous
  // close", so `change === null` always means exactly that.
  const traded = close * volume
  if (prevClose === null || !(prevClose > 0)) {
    return { symbol, close, volume, prevClose: null, change: null, changePct: null, traded }
  }
  const change = close - prevClose
  return { symbol, close, volume, prevClose, change, changePct: (change / prevClose) * 100, traded }
}

/** Two consecutive sessions joined. Built once per load; lookups are O(1). */
export interface MarketClose {
  readonly date: SessionDate
  readonly prevDate: SessionDate
  /** True only for the labelled no-API-key demo. */
  readonly demo: boolean
  /** Symbols with a close on `date`. */
  readonly size: number
  /** Exact-symbol lookup on `date`; undefined when the symbol has no row that day. */
  move(symbol: string): DayMove | undefined
  /** Every symbol on `date`, sorted by symbol. Returns the same array instance on every call. */
  moves(): readonly DayMove[]
}

/** Code-unit order, the order the proxy sorts in, independent of the viewer's locale. */
function bySymbol(a: DayMove, b: DayMove): number {
  return a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0
}

/**
 * Reads the proxy's pair for (`date`, `prevDate`) into a MarketClose.
 *
 * The WHOLE wire is checked before anything is shown from it. The proxy already
 * filters rows, but this is the client's own guarantee: a cached body from an
 * older deploy, or a pair answered for other sessions, must fail loudly as
 * "unavailable" rather than surface as a wrong price.
 *
 * Runs once per load (~12.7k rows, a few ms), never in render, so every later
 * lookup and every re-render that ranks movers is cheap.
 */
export function parseMarketPair(json: unknown, date: SessionDate, prevDate: SessionDate): MarketClose {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) malformed('not an object')
  const wire = json as Record<string, unknown>
  if (wire.v !== 2) malformed(`version ${String(wire.v)}`)
  if (wire.date !== date) malformed(`date ${String(wire.date)}, expected ${date}`)
  if (wire.prevDate !== prevDate) malformed(`previous date ${String(wire.prevDate)}, expected ${prevDate}`)
  const { tickers, close, volume, prevClose } = wire
  if (!Array.isArray(tickers) || !Array.isArray(close) || !Array.isArray(volume) || !Array.isArray(prevClose)) {
    malformed('missing columns')
  }
  const rows = tickers.length
  if (close.length !== rows || volume.length !== rows || prevClose.length !== rows) malformed('columns differ in length')

  const bySymbolMap = new Map<string, DayMove>()
  for (let i = 0; i < rows; i += 1) {
    const ticker: unknown = tickers[i]
    const c: unknown = close[i]
    const v: unknown = volume[i]
    const p: unknown = prevClose[i]
    if (typeof ticker !== 'string' || ticker === '') malformed(`ticker at ${i}`)
    if (!isPrice(c)) malformed(`close of ${ticker}`)
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) malformed(`volume of ${ticker}`)
    if (p !== null && !isPrice(p)) malformed(`previous close of ${ticker}`)
    // The proxy sends each symbol once; should a body repeat one, its first row
    // wins, as it does at the proxy.
    if (!bySymbolMap.has(ticker)) bySymbolMap.set(ticker, makeMove(ticker, c, v, p))
  }
  // Frozen and returned as-is on every call: consumers can key memos on it.
  const sorted: readonly DayMove[] = Object.freeze([...bySymbolMap.values()].sort(bySymbol))

  return {
    date,
    prevDate,
    demo: false,
    size: sorted.length,
    move: (symbol) => bySymbolMap.get(symbol),
    moves: () => sorted,
  }
}
