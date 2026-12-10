import { useCallback, useMemo, useRef, useState } from 'react'
import type { MarketState } from '../hooks/useMarket'
import type { DayMove } from '../lib/market'
import { MOVER_FILTER, rankMovers, type MoverList } from '../lib/movers'
import { formatCompact, formatPct, formatPrice, formatSessionDate } from '../lib/format'
import { checkFailedText, stillMissingText } from '../lib/marketText'
import { SectorFunds } from './SectorFunds'

export interface MoversProps {
  market: MarketState
  /** Symbol shown in the main panel (gets aria-current). */
  active: string
  isWatched: (symbol: string) => boolean
  onToggleWatch: (symbol: string) => void
  onSelect: (symbol: string) => void
}

const LISTS: readonly { key: MoverList; label: string; spoken: string }[] = [
  { key: 'gainers', label: 'Gainers', spoken: 'gainers' },
  { key: 'losers', label: 'Losers', spoken: 'losers' },
  { key: 'active', label: 'Most active', spoken: 'most active' },
]

// Derived from the filter itself, so the footnote can never describe rules the ranking no longer uses.
const FILTER_NOTE = `previous close ≥ $${MOVER_FILTER.minPrevClose} · ≥ $${formatCompact(MOVER_FILTER.minTraded)} traded`

interface RowProps {
  move: DayMove
  list: MoverList
  active: boolean
  watched: boolean
  onSelect: (symbol: string) => void
  onToggleWatch: (symbol: string) => void
}

function MoverRow({ move, list, active, watched, onSelect, onToggleWatch }: RowProps) {
  const { symbol, close, changePct, traded } = move
  // Ranked moves always have a previous close; the guard only keeps the type honest.
  const up = (changePct ?? 0) >= 0
  return (
    <li className="mover">
      <button
        aria-current={active ? 'true' : undefined}
        className="mover__main"
        onClick={() => onSelect(symbol)}
        type="button"
      >
        <span className="mover__sym">{symbol}</span>
        <span className="mover__price">{formatPrice(close)}</span>
        {changePct === null ? (
          <span className="mover__chg">
            <span aria-hidden>—</span>
            <span className="sr-only">no previous close</span>
          </span>
        ) : (
          <span className={`mover__chg ${up ? 'up' : 'down'}`}>
            <span aria-hidden>{up ? '▲' : '▼'}</span> <span className="sr-only">{up ? 'up' : 'down'} </span>
            {formatPct(changePct)}
          </span>
        )}
        {list === 'active' ? (
          <span className="mover__traded">
            ${formatCompact(traded)}
            <span className="sr-only"> traded</span>
          </span>
        ) : null}
      </button>
      {/* A separate control, so starring never also opens the stock (which can cost a call). */}
      <button
        aria-label={`Watch ${symbol}`}
        aria-pressed={watched}
        className={`mover__star${watched ? ' is-on' : ''}`}
        onClick={() => onToggleWatch(symbol)}
        title={watched ? `Remove ${symbol} from watchlist` : `Add ${symbol} to watchlist`}
        type="button"
      >
        <span aria-hidden>{watched ? '★' : '☆'}</span>
      </button>
    </li>
  )
}

/**
 * The day's biggest moves across the whole US market, from the same two
 * market-wide closes that price the watchlist: switching lists and starring
 * cost no calls here (a starred stock's new watchlist row then asks for its
 * sparkline). Selecting a row opens it in the main panel, which costs that
 * stock's one history call unless this tab's copy answers it (under ten
 * minutes old and asked for on the same UTC day: historyPath names the date)
 * or the edge answers from a fresh copy (under fifteen minutes old). A stale
 * edge copy is served at once but still costs the edge's background refresh.
 */
export function Movers({ market, active, isWatched, onToggleWatch, onSelect }: MoversProps) {
  const [list, setList] = useState<MoverList>('gainers')
  const close = market.market
  // Ranking ~12k symbols is a few milliseconds: done once per market, never per render.
  const lists = useMemo(() => (close ? rankMovers(close.moves()) : null), [close])
  // The heading stays mounted through every status, so a button about to unmount
  // can hand focus to it rather than let it fall to <body>.
  const titleRef = useRef<HTMLHeadingElement>(null)
  // A check that brings the newest close removes the lag note, and the focused
  // "Check again" with it: focus moves to the heading instead.
  const lagRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    return () => {
      if (node.contains(document.activeElement)) titleRef.current?.focus()
    }
  }, [])

  let body
  if (market.status === 'loading') {
    // Visible only: App's one market live region does the announcing.
    body = <p className="movers__status">Loading the market close…</p>
  } else if (market.status === 'unavailable' || !close || !lists) {
    body = (
      <div className="movers__status movers__status--error">
        <p>
          {market.failure === 'rate-limited'
            ? 'The data provider allows only a few calls a minute, shared by everyone using this site. Try again in a minute.'
            : "Couldn't load the market close."}
        </p>
        {/* "Try again" unmounts as soon as the load restarts: focus goes to the heading first. */}
        <button
          className="movers__retry"
          onClick={() => {
            titleRef.current?.focus()
            market.retry()
          }}
          type="button"
        >
          Try again
        </button>
      </div>
    )
  } else {
    const shown = LISTS.find((l) => l.key === list) ?? LISTS[0]
    const rows = lists[list]
    const day = formatSessionDate(close.date)
    body = (
      <>
        <SectorFunds active={active} market={close} onSelect={onSelect} />
        <div aria-label="Show" className="ranges movers__switch" role="group">
          {LISTS.map((l) => (
            <button
              aria-pressed={list === l.key}
              className="range"
              key={l.key}
              onClick={() => setList(l.key)}
              type="button"
            >
              {l.label}
            </button>
          ))}
        </div>
        {rows.length === 0 ? (
          <p className="movers__status">
            {close.demo ? 'No stocks passed the filters.' : `No stocks passed the filters on ${day}.`}
          </p>
        ) : (
          // role="list" restores list semantics that Safari drops once list-style is removed.
          // Demo data names no session: an invented close must not pass for a real one.
          <ol
            aria-label={`Top ${rows.length} ${shown.spoken}${close.demo ? ', demo data' : `, close of ${day}`}`}
            className={`movers__list movers__list--${list}`}
            role="list"
          >
            {rows.map((m) => (
              <MoverRow
                active={m.symbol === active}
                key={m.symbol}
                list={list}
                move={m}
                onSelect={onSelect}
                onToggleWatch={onToggleWatch}
                watched={isWatched(m.symbol)}
              />
            ))}
          </ol>
        )}
        <p className="movers__foot">
          {`Ranked ${lists.ranked.toLocaleString('en-US')} of ${close.size.toLocaleString('en-US')} symbols · ${FILTER_NOTE} · tickers only (this feed has no company names; ETFs included)`}
        </p>
      </>
    )
  }

  return (
    <section aria-labelledby="movers-title" className="panel movers">
      <div className="movers__head">
        <h2 className="movers__title" id="movers-title" ref={titleRef} tabIndex={-1}>
          Market movers
        </h2>
        {market.status === 'ready' && close ? (
          <p className="movers__note">
            Close {formatSessionDate(close.date, 'long')} vs {formatSessionDate(close.prevDate, 'long')} · US-listed
            stocks &amp; ETFs
          </p>
        ) : market.status === 'demo' && close ? (
          <p className="movers__note">Demo data · {close.size} sample stocks</p>
        ) : null}
      </div>
      {market.status === 'ready' && close && market.expected && market.expected !== close.date ? (
        // The newest session is in the calendar but not yet in the market-wide data:
        // say which day is shown instead, rather than passing it off as the latest.
        <div className="movers__lag" ref={lagRef} role="note">
          <p>
            {formatSessionDate(market.expected, 'long')} closes aren't in the market-wide data yet. Showing{' '}
            {formatSessionDate(close.date, 'long')}.
          </p>
          {/* Stays mounted while the check runs, so it keeps focus: aria-disabled, not
              disabled, which would drop focus to <body>. The market stays on screen
              throughout, and a failed check leaves it there (see useMarket). */}
          <button
            aria-disabled={market.checking || undefined}
            className="movers__retry"
            onClick={market.checking ? undefined : market.retry}
            type="button"
          >
            {market.checking ? 'Checking…' : 'Check again'}
          </button>
          {market.checkFailed ? <p className="movers__lag-failed">{checkFailedText(market.checkFailed)}</p> : null}
          {/* What a finished check found, in the words App's live region says, so a
              check that changes nothing else on screen still visibly ran. */}
          {market.checked ? (
            <p className="movers__lag-checked">{stillMissingText(market.expected, close.date)}</p>
          ) : null}
        </div>
      ) : null}
      {body}
    </section>
  )
}
