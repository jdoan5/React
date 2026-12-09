import { useState } from 'react'
import { DEFAULT_SYMBOL } from './constants'
import type { RangeKey } from './types'
import { useQuote } from './hooks/useQuote'
import { useBars } from './hooks/useBars'
import { useWatchlist } from './hooks/useWatchlist'
import { SearchBar } from './components/SearchBar'
import { QuoteHeader } from './components/QuoteHeader'
import { RangeTabs } from './components/RangeTabs'
import { PriceChart } from './components/PriceChart'
import { StatGrid } from './components/StatGrid'
import { Watchlist } from './components/Watchlist'
import { DemoBadge } from './components/DemoBadge'

/** A real failure, said plainly — this used to be silently replaced with demo prices. */
function Unavailable({ what, failure, onRetry }: { what: string; failure?: string; onRetry: () => void }) {
  return (
    <div className="chart chart--empty panel-error" role="status">
      <p>
        {failure === 'rate-limited'
          ? `Couldn't load ${what}: the data provider allows only a few calls a minute.`
          : `No data came back for ${what}.`}
      </p>
      <button className="panel-error__retry" onClick={onRetry} type="button">
        Try again
      </button>
    </div>
  )
}

export default function App() {
  const [symbol, setSymbol] = useState(DEFAULT_SYMBOL)
  const [range, setRange] = useState<RangeKey>('1M')

  const { quote, status: quoteStatus, failure: quoteFailure, retry: retryQuote } = useQuote(symbol)
  const { bars, status: barsStatus, failure: barsFailure, retry: retryBars } = useBars(symbol, range)
  const { symbols, has, toggle, remove } = useWatchlist()
  // Demo data only when no API key is configured — and then the badge says so.
  const isMock = quoteStatus === 'demo' || barsStatus === 'demo'

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand__mark" aria-hidden>📈</span>
          <h1>Interactive Stocks</h1>
        </div>
        <SearchBar onSelect={setSymbol} />
        {isMock && <DemoBadge />}
      </header>

      <main className="layout">
        <section className="panel main-panel">
          {quote ? (
            <>
              {/* The star acts on the stock the header SHOWS: while the next one loads,
                  that is still the previous stock. */}
              <QuoteHeader quote={quote} starred={has(quote.symbol)} onToggleStar={() => toggle(quote.symbol)} />
              <div className="chart-head">
                <RangeTabs value={range} onChange={setRange} />
              </div>
              {bars.length > 0 ? (
                <PriceChart bars={[...bars]} />
              ) : barsStatus === 'unavailable' ? (
                <Unavailable failure={barsFailure} onRetry={retryBars} what={`the ${range} chart`} />
              ) : (
                <div className="chart chart--empty">Loading…</div>
              )}
              <StatGrid quote={quote} />
            </>
          ) : quoteStatus === 'unavailable' ? (
            <Unavailable failure={quoteFailure} onRetry={retryQuote} what={symbol} />
          ) : (
            <div className="chart chart--empty">Loading…</div>
          )}
        </section>

        <Watchlist symbols={symbols} active={symbol} onSelect={setSymbol} onRemove={remove} />
      </main>

      <footer className="foot">
        Data via{' '}
        <a href="https://massive.com" target="_blank" rel="noreferrer">
          massive.com
        </a>
        . {isMock ? 'Showing demo data — set MASSIVE_API_KEY for live prices.' : 'Live market data.'} For education,
        not investment advice.
      </footer>
    </div>
  )
}
