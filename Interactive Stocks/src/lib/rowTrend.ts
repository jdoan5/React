// When a watchlist row asks for its own history (its sparkline), decided in
// pure functions so the rules are tested rather than read off JSX.

import type { MarketStatus } from './market'

/**
 * Whether a row passes its symbol to useQuote this render.
 *
 * Before it has loaded (under the pair on screen: see rowTrendRequest), a row
 * waits for the market to settle (prices win the queue) and for itself to be on
 * screen (a long list spends nothing on rows nobody can see); scrolling away
 * before its turn cancels the queued request.
 *
 * Once loaded, it keeps asking. Dropping the symbol and passing it back would
 * re-run useSeries' request, so scrolling out and back, or a market reload,
 * could pay again for a history already answered.
 */
export function rowWantsTrend(row: { readonly loaded: boolean; readonly inView: boolean; readonly market: MarketStatus }): boolean {
  return row.loaded || (row.inView && row.market !== 'loading')
}

/**
 * The row's history has been answered, for its latch. An answer with too
 * little history counts (`empty`: a renamed or delisted ticker, or a stock's
 * first day): it is the provider's answer, so the row makes no new request
 * for it until the pair changes or its own retry is pressed. A failure to get
 * an answer (rate limit, network, server error) does not count: its retry stays
 * gated by visibility.
 */
export function trendLoaded(status: 'loading' | 'ready' | 'demo' | 'unavailable', empty = false): boolean {
  return status === 'ready' || status === 'demo' || (status === 'unavailable' && empty)
}

/**
 * The market pair as the generation a row asks for its history under: both of
 * its days, so a pair with the same newest day and another day before it is a
 * new pair too. Null when there is no pair (the market is loading or unavailable).
 */
export function pairGeneration(close: { readonly date: string; readonly prevDate: string } | null): string | null {
  return close ? `${close.date}|${close.prevDate}` : null
}

export interface RowTrendRequest {
  /** For useQuote: part of the request's key, so a new one asks again. */
  readonly generation: string
  /** The row's history has been answered under this generation. */
  readonly loaded: boolean
  /** The row passes its symbol this render (rowWantsTrend). */
  readonly wants: boolean
}

/**
 * What a row asks for, from the generation its history was answered under
 * (`loadedUnder`, null before any answer) and the pair now on screen.
 *
 * A row's history is compared with the market pair (watchRowView), so it is
 * asked for under that pair. When the pair changes (a re-check that found the
 * newest day, or a retry that brought another pair) the row is no longer
 * loaded, and asks again with the same gating as its first load: an off-screen
 * row waits until it is on screen. While there is no pair (the market is
 * loading or unavailable) the row keeps the generation it was answered under,
 * so a market reload changes nothing; before any answer that is ''. A
 * re-check that brings the same pair, scrolling, and StrictMode's remount
 * (which keeps the row's state) all leave the generation as it was.
 */
export function rowTrendRequest(row: {
  readonly loadedUnder: string | null
  readonly pair: string | null
  readonly inView: boolean
  readonly market: MarketStatus
}): RowTrendRequest {
  const generation = row.pair ?? row.loadedUnder ?? ''
  const loaded = row.loadedUnder === generation
  return { generation, loaded, wants: rowWantsTrend({ loaded, inView: row.inView, market: row.market }) }
}

/** Something that takes focus: the row's main button. */
export interface FocusTarget {
  focus(): void
}

/**
 * The row's retry button shows only while its history has failed, so the retry
 * it starts unmounts it in that same commit and focus would fall to <body>.
 * Focus moves first to `main`, the row's main button, which stays mounted
 * through every status. Called from the click handler, never during render.
 */
export function retryTrendKeepingFocus(main: FocusTarget | null, retry: () => void): void {
  main?.focus()
  retry()
}
