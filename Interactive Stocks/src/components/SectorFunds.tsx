import { useMemo } from 'react'
import type { MarketClose } from '../lib/market'
import { SECTOR_FUNDS } from '../data/sectorFunds'
import { formatPct, formatSessionDate } from '../lib/format'

export interface SectorFundsProps {
  market: MarketClose
  active: string
  onSelect: (symbol: string) => void
}

/**
 * Beyond ±3% every tile is equally strong, so one outlier fund cannot wash out
 * the rest. The tint is only a secondary cue: the arrow and signed percent carry
 * the meaning for anyone who cannot tell the colours apart.
 */
const TINT_CAP_PCT = 3
/** The strongest tint, as a share of the up/down colour mixed into the tile. */
const TINT_MAX_MIX = 30

function tint(pct: number): string {
  const share = Math.round((Math.min(Math.abs(pct), TINT_CAP_PCT) / TINT_CAP_PCT) * TINT_MAX_MIX)
  return `color-mix(in srgb, var(${pct >= 0 ? '--up' : '--down'}) ${share}%, var(--surface-2))`
}

/**
 * The 11 SPDR sector ETFs, each priced from the same market-wide close as the
 * movers (no extra call). Each tile is that one fund's own move: we have no
 * sector for individual stocks on this plan, so this is not, and is never
 * called, a map of every stock in a sector.
 */
export function SectorFunds({ market, active, onSelect }: SectorFundsProps) {
  const funds = useMemo(() => SECTOR_FUNDS.map((fund) => ({ ...fund, move: market.move(fund.symbol) })), [market])

  // Whether this feed carries the funds at all is unverified; a strip of eleven
  // "No data" tiles would be noise, so it shows only when at least one is there.
  if (!funds.some((f) => f.move)) return null

  // Demo data names no session in its labels: an invented close must not pass
  // for a real one.
  const day = formatSessionDate(market.date, 'long')
  const when = market.demo ? 'demo data' : `close ${day}`

  return (
    <section aria-labelledby="funds-title" className="funds">
      <div className="funds__head">
        <h3 className="funds__title" id="funds-title">
          Sector funds
        </h3>
        <p className="funds__note">
          {market.demo ? 'Demo data · ' : ''}SPDR sector ETFs: each fund's own move, not every stock in the sector
        </p>
      </div>
      <ul className="funds__grid">
        {funds.map(({ symbol, sector, move }) => {
          if (!move) {
            return (
              <li key={symbol}>
                <button
                  aria-label={`${sector} sector fund ${symbol}: no data${market.demo ? '' : ` for ${day}`}`}
                  className="fund fund--none"
                  disabled
                  type="button"
                >
                  <span className="fund__sector">{sector}</span>
                  <span className="fund__sym">{symbol}</span>
                  <span className="fund__chg">No data</span>
                </button>
              </li>
            )
          }
          const pct = move.changePct
          const up = pct !== null && pct >= 0
          const spoken =
            pct === null ? 'no previous close' : `${up ? 'up' : 'down'} ${Math.abs(pct).toFixed(2)}%`
          return (
            <li key={symbol}>
              <button
                aria-current={symbol === active ? 'true' : undefined}
                aria-label={`${sector} sector fund ${symbol}, ${spoken}, ${when}`}
                className="fund"
                onClick={() => onSelect(symbol)}
                style={pct === null ? undefined : { background: tint(pct) }}
                type="button"
              >
                <span className="fund__sector">{sector}</span>
                <span className="fund__sym">{symbol}</span>
                {pct === null ? (
                  <span className="fund__chg">—</span>
                ) : (
                  // Plain text colour, not green/red: on a tinted tile coloured text loses
                  // contrast, and the arrow and sign already say which way it went.
                  <span className="fund__chg">
                    {up ? '▲' : '▼'} {formatPct(pct)}
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
