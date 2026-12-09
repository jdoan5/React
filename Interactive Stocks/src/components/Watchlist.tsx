import { useMemo } from 'react'
import { useQuote } from '../hooks/useQuote'
import { changeOf, closes } from '../lib/transform'
import { formatPct, formatPrice } from '../lib/format'
import { DOWN, UP } from '../constants'
import { Sparkline } from './Sparkline'

interface RowProps {
  symbol: string
  active: boolean
  onSelect: (s: string) => void
  onRemove: (s: string) => void
}

/**
 * One stock: its last close, the day's change and a sparkline of its past
 * month — all from ONE request, the same one the main panel makes for that
 * stock. Rows ask at low priority, so the stock you are looking at loads first;
 * past the rate limit they wait their turn instead of inventing numbers.
 */
function WatchlistRow({ symbol, active, onSelect, onRemove }: RowProps) {
  const { quote, bars, status, failure, retry } = useQuote(symbol, 'low')
  const values = useMemo(() => closes([...bars]), [bars])
  const trend = useMemo(() => changeOf(values), [values])
  const shown = quote && values.length >= 2 ? quote : null

  let body
  if (shown) {
    const trendUp = trend.change >= 0
    const dayUp = shown.change >= 0
    body = (
      <>
        <Sparkline
          color={trendUp ? UP : DOWN}
          label={`1-month trend: ${trendUp ? 'up' : 'down'} ${Math.abs(trend.pct).toFixed(1)}%`}
          values={values}
        />
        <span className="wl-row__price">
          <span>{formatPrice(shown.price)}</span>
          <span className={dayUp ? 'up' : 'down'}>
            <span className="sr-only">last day </span>
            {formatPct(shown.changePct)}
          </span>
        </span>
      </>
    )
  } else {
    body = (
      <>
        <span aria-hidden className="spark spark--empty" />
        <span className="wl-row__price">
          <span className="wl-row__status">
            {status !== 'unavailable' ? 'Loading…' : failure === 'rate-limited' ? 'Busy' : 'No data'}
          </span>
        </span>
      </>
    )
  }

  return (
    <li className={`wl-row${active ? ' is-active' : ''}`}>
      <button aria-current={active ? 'true' : undefined} className="wl-row__main" onClick={() => onSelect(symbol)}>
        <span className="wl-row__sym">{symbol}</span>
        {body}
      </button>
      {status === 'unavailable' ? (
        <button
          aria-label={`Retry ${symbol}`}
          className="wl-row__retry"
          onClick={retry}
          title={
            failure === 'rate-limited'
              ? 'The data provider allows a few calls a minute. Try again shortly.'
              : 'No data came back for this stock. Try again.'
          }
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

interface Props {
  symbols: string[]
  active: string
  onSelect: (s: string) => void
  onRemove: (s: string) => void
}

export function Watchlist({ symbols, active, onSelect, onRemove }: Props) {
  return (
    <aside className="watchlist">
      <div className="watchlist__head">
        <h2 className="watchlist__title">Watchlist</h2>
        <span className="watchlist__note">Daily close · 1-month trend</span>
      </div>
      {symbols.length === 0 && <p className="watchlist__empty">Star a stock to track it here.</p>}
      <ul className="watchlist__list">
        {symbols.map((s) => (
          <WatchlistRow active={s === active} key={s} onRemove={onRemove} onSelect={onSelect} symbol={s} />
        ))}
      </ul>
    </aside>
  )
}
