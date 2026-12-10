import { useMemo, useRef, useState } from 'react'
import type { MarketState } from '../hooks/useMarket'
import { useInView } from '../hooks/useInView'
import { useQuote } from '../hooks/useQuote'
import { changeOf, closes } from '../lib/transform'
import { formatPct, formatPrice, formatSessionDate } from '../lib/format'
import { pairGeneration, retryTrendKeepingFocus, rowTrendRequest, trendLoaded } from '../lib/rowTrend'
import { watchRowView, type RowView } from '../lib/watchRow'
import { DOWN, UP } from '../constants'
import { Sparkline } from './Sparkline'

interface RowProps {
  symbol: string
  active: boolean
  market: MarketState
  onSelect: (s: string) => void
  onRemove: (s: string) => void
}

/** The price column for each row state. Every number it shows comes with the session it belongs to. */
function RowFigures({ view }: { view: RowView }) {
  switch (view.kind) {
    case 'price':
      return (
        <span className="wl-row__price">
          <span>{formatPrice(view.price)}</span>
          {view.changePct === null ? (
            // A first day of trading (or a halt the day before) has no change to
            // show; a "+0.00%" would invent one.
            <span className="wl-row__change">
              <span aria-hidden>—</span>
              <span className="sr-only">no previous close</span>
            </span>
          ) : (
            <span className={`wl-row__change ${view.changePct >= 0 ? 'up' : 'down'}`}>
              <span className="sr-only">day change </span>
              <span aria-hidden>{view.changePct >= 0 ? '▲' : '▼'}</span> {formatPct(view.changePct)}
            </span>
          )}
        </span>
      )
    case 'loading':
      return (
        <span className="wl-row__price">
          <span className="wl-row__status">Loading…</span>
        </span>
      )
    case 'missing': {
      const why = `Not in the market-wide data for ${formatSessionDate(view.date, 'long')}: it may not have traded that day, trades over the counter, or changed ticker.`
      // No retry here on purpose: asking again returns the same day without it.
      return (
        <span className="wl-row__price">
          <span className="wl-row__status" title={why}>
            No {formatSessionDate(view.date)} close
            <span className="sr-only">. {why}</span>
          </span>
        </span>
      )
    }
    case 'failed':
      // The header carries the one retry: every row failed for the same reason.
      return (
        <span className="wl-row__price">
          <span className="wl-row__status">{view.failure === 'rate-limited' ? 'Busy' : 'No data'}</span>
        </span>
      )
  }
}

/**
 * One stock. Its price and day change come from the market-wide close the whole
 * list shares (no call per row); only its 1-month sparkline needs the stock's
 * own history, the same request the main panel makes for it.
 */
function WatchlistRow({ symbol, active, market, onSelect, onRemove }: RowProps) {
  const [ref, inView] = useInView<HTMLLIElement>()
  // The row's main button, mounted through every status: the retry button,
  // which unmounts as its retry starts, hands focus to it.
  const mainRef = useRef<HTMLButtonElement>(null)
  // Prices win the queue: a sparkline is first asked for only once the market
  // has settled, and only while its row is on screen, so a long list never
  // spends calls on rows nobody can see. Once answered, the row keeps its
  // symbol, so scrolling away and back, or a market reload, does not ask again.
  // A new market pair does, once the row is on screen (rowTrendRequest).
  const [loadedUnder, setLoadedUnder] = useState<string | null>(null)
  const { generation, loaded, wants: wantsTrend } = rowTrendRequest({
    loadedUnder,
    pair: pairGeneration(market.market),
    inView,
    market: market.status,
  })
  // '' fetches nothing, yet keeps showing a trend already loaded.
  const { quote, bars, status, failure, empty, retry } = useQuote(wantsTrend ? symbol : '', 'low', generation)
  // Adjusting state while rendering: guarded so it runs once per generation, and
  // React re-renders this row straight away, before anything is committed. No
  // effect, no request.
  if (!loaded && trendLoaded(status, empty)) setLoadedUnder(generation)
  const values = useMemo(() => closes([...bars]), [bars])
  const trend = useMemo(() => changeOf(values), [values])

  const view = watchRowView(market, symbol, {
    quote: quote?.symbol === symbol ? quote : null,
    lastBarAt: bars.length ? bars[bars.length - 1].t : null,
    // One bar has no previous close to measure a change against.
    hasPrevious: bars.length >= 2,
    pending: wantsTrend && status === 'loading',
    // The status is that of the request under this generation; while it is
    // loading, any bars shown are still the answer to an earlier one.
    loadedWithPair: status === 'ready' || status === 'demo',
  })

  // A close from another session than the header's says so beside the symbol.
  const dateChip =
    view.kind === 'price' && view.offDate ? (
      <span className="wl-row__date">
        <span className="sr-only">close of </span>
        {formatSessionDate(view.date)}
      </span>
    ) : null

  const trendUp = trend.change >= 0

  return (
    <li className={`wl-row${active ? ' is-active' : ''}`} ref={ref}>
      <button
        aria-current={active ? 'true' : undefined}
        className="wl-row__main"
        onClick={() => onSelect(symbol)}
        ref={mainRef}
        type="button"
      >
        <span className="wl-row__id">
          <span className="wl-row__sym">{symbol}</span>
          {dateChip}
        </span>
        {bars.length >= 2 ? (
          <Sparkline
            color={trendUp ? UP : DOWN}
            label={`1-month trend: ${trendUp ? 'up' : 'down'} ${Math.abs(trend.pct).toFixed(1)}%`}
            values={values}
          />
        ) : (
          <span aria-hidden className="spark spark--empty" />
        )}
        <RowFigures view={view} />
      </button>
      {wantsTrend && status === 'unavailable' ? (
        <button
          aria-label={view.kind === 'price' ? `Retry ${symbol} trend` : `Retry ${symbol}`}
          className="wl-row__retry"
          onClick={() => retryTrendKeepingFocus(mainRef.current, retry)}
          title={
            failure === 'rate-limited'
              ? 'The data provider allows a few calls a minute. Try again shortly.'
              : 'No history came back for this stock. Try again.'
          }
          type="button"
        >
          ↻
        </button>
      ) : null}
      <button aria-label={`Remove ${symbol}`} className="wl-row__remove" onClick={() => onRemove(symbol)}>
        ✕
      </button>
    </li>
  )
}

/** What the prices in the list are, and when they are from — or why there are none. */
function WatchlistNote({ market, onRetry }: { market: MarketState; onRetry: () => void }) {
  switch (market.status) {
    case 'ready': {
      if (!market.market) return null
      const { date } = market.market
      return (
        <span className="watchlist__note">
          Close {formatSessionDate(date, 'long')} · 1-month trend
          {market.expected && market.expected !== date
            ? ` · ${formatSessionDate(market.expected)} not in yet`
            : null}
        </span>
      )
    }
    case 'demo':
      return <span className="watchlist__note">Demo data · 1-month trend</span>
    // Visible only: App's one market live region does the announcing.
    case 'loading':
      return <span className="watchlist__note">Loading closes…</span>
    case 'unavailable':
      // One retry for the whole list: every row's price comes from the same two days.
      return (
        <span className="watchlist__note watchlist__note--error">
          <span>
            {market.failure === 'rate-limited'
              ? 'Prices busy: the data provider allows a few calls a minute'
              : 'Prices unavailable'}
          </span>
          <button className="watchlist__retry" onClick={onRetry} type="button">
            Try again
          </button>
        </span>
      )
  }
}

export interface WatchlistProps {
  symbols: string[]
  active: string
  market: MarketState
  onSelect: (symbol: string) => void
  onRemove: (symbol: string) => void
}

export function Watchlist({ symbols, active, market, onSelect, onRemove }: WatchlistProps) {
  // The heading stays mounted through every status. "Try again" unmounts as soon
  // as the load restarts, so it hands focus here rather than let it fall to <body>.
  const titleRef = useRef<HTMLHeadingElement>(null)
  return (
    <aside aria-labelledby="watchlist-title" className="watchlist">
      <div className="watchlist__head">
        <h2 className="watchlist__title" id="watchlist-title" ref={titleRef} tabIndex={-1}>
          Watchlist
        </h2>
        <WatchlistNote
          market={market}
          onRetry={() => {
            titleRef.current?.focus()
            market.retry()
          }}
        />
      </div>
      {symbols.length === 0 && <p className="watchlist__empty">Star a stock to track it here.</p>}
      <ul className="watchlist__list">
        {symbols.map((s) => (
          <WatchlistRow
            active={s === active}
            key={s}
            market={market}
            onRemove={onRemove}
            onSelect={onSelect}
            symbol={s}
          />
        ))}
      </ul>
    </aside>
  )
}
