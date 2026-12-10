import { useRef, useState } from 'react'
import { DEFAULT_SYMBOL } from './constants'
import type { RangeKey } from './types'
import type { Failure } from './lib/massive'
import { useQuote } from './hooks/useQuote'
import { useBars } from './hooks/useBars'
import { useWatchlist } from './hooks/useWatchlist'
import { useMarket } from './hooks/useMarket'
import { sessionDateOf } from './lib/format'
import { revealPanel } from './lib/focus'
import { marketAnnouncement } from './lib/marketText'
import { unavailableText } from './lib/panelText'
import { chartWhat, panelAnnouncement } from './lib/panelAnnouncement'
import { SearchBar } from './components/SearchBar'
import { QuoteHeader } from './components/QuoteHeader'
import { RangeTabs } from './components/RangeTabs'
import { PriceChart } from './components/PriceChart'
import { StatGrid } from './components/StatGrid'
import { Watchlist } from './components/Watchlist'
import { Movers } from './components/Movers'
import { DemoBadge } from './components/DemoBadge'

/**
 * A real failure, said plainly — this used to be silently replaced with demo
 * prices. Visible only: a status region mounted already holding its text may
 * not be announced, so App's always-mounted pick region says it instead, for a
 * failed pick and for a failed chart of the stock shown (panelAnnouncement).
 */
function Unavailable(props: { what: string; failure?: Exclude<Failure, 'demo'>; onRetry: () => void }) {
  const { what, failure, onRetry } = props
  return (
    <div className="chart chart--empty panel-error">
      <p>{unavailableText(what, failure)}</p>
      <button className="panel-error__retry" onClick={onRetry} type="button">
        Try again
      </button>
    </div>
  )
}

export default function App() {
  const [symbol, setSymbol] = useState(DEFAULT_SYMBOL)
  const [range, setRange] = useState<RangeKey>('1M')

  const mainRef = useRef<HTMLElement>(null)

  // Once, here: the watchlist and the movers read the very same two days, and a
  // failure offers one retry instead of one per panel.
  const market = useMarket()
  const {
    quote,
    bars: quoteBars,
    status: quoteStatus,
    failure: quoteFailure,
    retry: retryQuote,
  } = useQuote(symbol)
  const { bars, status: barsStatus, failure: barsFailure, retry: retryBars } = useBars(symbol, range)
  const { symbols, has, toggle, remove } = useWatchlist()
  // Demo data only when no API key is configured — and then the badge says so.
  const isMock = quoteStatus === 'demo' || barsStatus === 'demo' || market.status === 'demo'
  // The session the header's close belongs to, read from the same bars as the
  // quote, so the two can never come from different days. Pure: no clock.
  const asOf = quoteBars.length ? sessionDateOf(quoteBars[quoteBars.length - 1].t) : null
  // While the next stock loads, the header still shows the last one settled. With
  // no key that one was demo data too, so it must not gain a real-looking date.
  const quoteIsDemo = quoteStatus === 'demo' || (quoteStatus === 'loading' && isMock)
  // The picked stock has not settled yet, so the panel still shows the previous
  // one: it is marked stale until the new one arrives. Pure: state and props only.
  const pending = quote !== null && quote.symbol !== symbol
  // From the same bars as the quote: one bar has no previous close, and the
  // quote's change would be that bar against itself.
  const hasPrevious = quoteBars.length >= 2

  /** Show a picked stock: from search, the watchlist, the movers or the funds. */
  function select(sym: string) {
    setSymbol(sym)
    // In one column the main panel sits above the watchlist and the movers, and
    // the sticky search bar is reachable from anywhere, so a pick would change a
    // panel scrolled out of sight. Bring it into view (without animation for
    // anyone who has asked for reduced motion) and move focus with it.
    const panel = mainRef.current
    if (panel && window.matchMedia('(max-width: 880px)').matches) {
      revealPanel(panel, window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    }
  }

  /** A "Try again" in the panel unmounts as its retry starts: focus moves to the panel first, not to <body>. */
  function retryInPanel(retry: () => void) {
    mainRef.current?.focus({ preventScroll: true })
    retry()
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand__mark" aria-hidden>📈</span>
          <h1>Interactive Stocks</h1>
        </div>
        <SearchBar onSelect={select} />
        {isMock && <DemoBadge />}
      </header>

      <main className="layout">
        {/* Says which stock the panel shows, is loading, or could not load, and
            why its chart could not load, for anyone who picked it from a list
            further down and cannot see the panel change. Both live regions sit
            outside the panel: a screen reader may hold back changes inside an
            aria-busy element until it is done. */}
        <p aria-live="polite" className="sr-only">
          {panelAnnouncement({
            symbol,
            shown: quote?.symbol ?? null,
            status: quoteStatus,
            failure: quoteFailure,
            chart: { range, status: barsStatus, failure: barsFailure },
          })}
        </p>
        {/* The one place market status is announced; the panels only show it. */}
        <p aria-live="polite" className="sr-only">
          {marketAnnouncement(market)}
        </p>
        {/* A focus target for select(), not a control. */}
        <section
          aria-busy={pending}
          aria-label="Selected stock"
          className={`panel main-panel${pending ? ' main-panel--stale' : ''}`}
          ref={mainRef}
          tabIndex={-1}
        >
          {quote ? (
            <>
              {pending ? <p className="main-panel__pending">Loading {symbol}…</p> : null}
              {/* The star acts on the stock the header SHOWS: while the next one loads,
                  that is still the previous stock. */}
              <QuoteHeader
                asOf={asOf}
                demo={quoteIsDemo}
                hasPrevious={hasPrevious}
                quote={quote}
                starred={has(quote.symbol)}
                onToggleStar={() => toggle(quote.symbol)}
              />
              <div className="chart-head">
                <RangeTabs value={range} onChange={setRange} />
              </div>
              {bars.length > 0 ? (
                <PriceChart bars={[...bars]} />
              ) : barsStatus === 'unavailable' ? (
                <Unavailable failure={barsFailure} onRetry={() => retryInPanel(retryBars)} what={chartWhat(range)} />
              ) : (
                <div className="chart chart--empty">Loading…</div>
              )}
              <StatGrid hasPrevious={hasPrevious} quote={quote} />
            </>
          ) : quoteStatus === 'unavailable' ? (
            // The quote and the chart ask for the same history, so the chart is
            // tried again too: a chart that failed with the quote would otherwise
            // keep its failure once the quote loads.
            <Unavailable
              failure={quoteFailure}
              onRetry={() =>
                retryInPanel(() => {
                  retryQuote()
                  retryBars()
                })
              }
              what={symbol}
            />
          ) : (
            <div className="chart chart--empty">Loading…</div>
          )}
        </section>

        <Watchlist active={symbol} market={market} onRemove={remove} onSelect={select} symbols={symbols} />

        <Movers active={symbol} isWatched={has} market={market} onSelect={select} onToggleWatch={toggle} />
      </main>

      <footer className="foot">
        Data via{' '}
        <a href="https://massive.com" target="_blank" rel="noreferrer">
          massive.com
        </a>
        . {isMock ? 'Showing demo data — set MASSIVE_API_KEY for real prices.' : 'End-of-day closing prices, not live quotes.'}{' '}
        For education, not investment advice.
      </footer>
    </div>
  )
}
