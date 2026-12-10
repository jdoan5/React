import type { Quote, SessionDate } from '../types'
import { formatPct, formatPrice, formatSessionDate, formatSigned } from '../lib/format'

export interface QuoteHeaderProps {
  quote: Quote
  starred: boolean
  onToggleStar: () => void
  /** Session of the quote's close (sessionDateOf of its newest bar), or null. */
  asOf: SessionDate | null
  /** Show 'Demo data' instead of the date. */
  demo: boolean
  /**
   * The bars the quote was built from hold a previous close. With one bar the
   * quote's change is that bar against itself, a zero that was never measured.
   */
  hasPrevious: boolean
}

export function QuoteHeader({ quote, starred, onToggleStar, asOf, demo, hasPrevious }: QuoteHeaderProps) {
  const up = quote.change >= 0
  // Names the stock: while a pick loads, the header (and so this star) is still
  // the previous one, and the label must not read as the pick's.
  const starLabel = starred ? `Remove ${quote.symbol} from watchlist` : `Add ${quote.symbol} to watchlist`
  return (
    <div className="quote">
      <div className="quote__id">
        <div className="quote__symbol-row">
          <h2 className="quote__symbol">{quote.symbol}</h2>
          <button
            className={`star${starred ? ' is-on' : ''}`}
            onClick={onToggleStar}
            aria-label={starLabel}
            title={starLabel}
          >
            {starred ? '★' : '☆'}
          </button>
        </div>
        {quote.name && <p className="quote__name">{quote.name}</p>}
      </div>

      <div className="quote__price">
        <span className="quote__value">{formatPrice(quote.price)}</span>
        {hasPrevious ? (
          <span className={`quote__change ${up ? 'up' : 'down'}`}>
            {up ? '▲' : '▼'} {formatSigned(quote.change)} ({formatPct(quote.changePct)})
          </span>
        ) : (
          <span className="quote__change">
            <span aria-hidden>—</span>
            <span className="sr-only">no previous close</span>
          </span>
        )}
        {/* The data is end-of-day: without its date a price reads as "now", which it
            never is. Demo prices get no date at all, so they cannot pass for a real close. */}
        {demo ? (
          <span className="quote__asof">Demo data · not real prices</span>
        ) : asOf ? (
          <span className="quote__asof">Close of {formatSessionDate(asOf, 'long')} · end-of-day</span>
        ) : null}
      </div>
    </div>
  )
}
