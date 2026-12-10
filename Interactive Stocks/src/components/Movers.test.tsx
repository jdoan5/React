import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { MarketState } from '../hooks/useMarket'
import type { MarketClose } from '../lib/market'
import { mockMarketClose } from '../lib/mock'
import { Movers } from './Movers'

// Wed 9 Dec 2026, evening in New York. The demo close is dated that day; a real
// one is the same sample with the demo flag off.
const T = Date.UTC(2026, 11, 9, 23)
const demo = mockMarketClose(T)
const real: MarketClose = { ...demo, demo: false }

function state(over: Partial<MarketState>): MarketState {
  return {
    status: 'ready',
    market: null,
    expected: null,
    checking: false,
    checkFailed: null,
    checked: false,
    retry: () => {},
    ...over,
  }
}
// Showing Wed 9 Dec while Thu 10 Dec is expected: the lag note shows.
const lagged = (over: Partial<MarketState> = {}) => state({ market: real, expected: '2026-12-10', ...over })

function html(market: MarketState): string {
  const out = renderToStaticMarkup(
    <Movers active="" isWatched={() => false} market={market} onSelect={() => {}} onToggleWatch={() => {}} />,
  )
  return out.replace(/&#x27;/g, "'").replace(/&amp;/g, '&')
}
function lagButton(out: string): string {
  return out.match(/<div class="movers__lag"[^>]*>.*?<\/div>/)?.[0].match(/<button[^>]*>[^<]*<\/button>/)?.[0] ?? ''
}

describe('Movers', () => {
  describe('the lag note', () => {
    it('offers "Check again" when the newest close is not in yet', () => {
      const button = lagButton(html(lagged()))
      expect(button).toContain('>Check again</button>')
      expect(button).not.toContain('aria-disabled')
    })

    it('keeps "Check again" mounted, and focusable, while the check runs', () => {
      const out = html(lagged({ checking: true }))
      const button = lagButton(out)
      expect(button).toContain('aria-disabled="true"')
      expect(button).toContain('>Checking…</button>')
      // The disabled attribute would drop focus to <body>.
      expect(button).not.toMatch(/\sdisabled(=|\s|>)/)
      // The market on screen stays, lists and all.
      expect(out).toContain('movers__list')
    })

    it('says inline when a check failed, and keeps the market', () => {
      const busy = html(lagged({ checkFailed: 'rate-limited' }))
      expect(busy).toContain("Couldn't check: the data provider is busy. Try again in a minute.")
      expect(busy).toContain('movers__list')
      expect(lagButton(busy)).toContain('>Check again</button>')
      expect(html(lagged({ checkFailed: 'unavailable' }))).toContain("Couldn't check right now.")
    })

    it('says on its own line when a check found the newest close still missing', () => {
      const still = "Checked: Thu, Dec 10 closes still aren't in. Showing Wed, Dec 9."
      const out = html(lagged({ checked: true }))
      expect(out).toContain(`<p class="movers__lag-checked">${still}</p>`)
      expect(lagButton(out)).toContain('>Check again</button>')
      // Not before a check, nor while the next one runs.
      expect(html(lagged())).not.toContain('still aren')
      expect(html(lagged({ checking: true }))).not.toContain('still aren')
    })
  })

  it('keeps a focusable heading through every status, for the retry buttons to hand focus to', () => {
    for (const market of [
      state({ status: 'loading' }),
      state({ status: 'unavailable', failure: 'rate-limited' }),
      lagged(),
      state({ status: 'demo', market: demo, expected: demo.date }),
    ]) {
      expect(html(market)).toMatch(/<h2 [^>]*id="movers-title"[^>]*tabindex="-1"|<h2 [^>]*tabindex="-1"[^>]*id="movers-title"/)
    }
  })

  it('leaves announcing market status to the one live region in App', () => {
    expect(html(state({ status: 'loading' }))).not.toContain('role="status"')
    const failed = html(state({ status: 'unavailable', failure: 'rate-limited' }))
    expect(failed).not.toContain('role="status"')
    // Still shown on screen.
    expect(failed).toContain('The data provider allows only a few calls a minute')
    expect(failed).toContain('>Try again</button>')
  })

  describe('list labels', () => {
    it('names no session for demo data', () => {
      const out = html(state({ status: 'demo', market: demo, expected: demo.date }))
      const label = out.match(/<ol aria-label="([^"]*)"/)?.[1]
      expect(label).toMatch(/^Top \d+ gainers, demo data$/)
    })

    it('names the session for real data', () => {
      const out = html(state({ market: real, expected: real.date }))
      expect(out.match(/<ol aria-label="([^"]*)"/)?.[1]).toMatch(/^Top \d+ gainers, close of Dec 9$/)
    })
  })
})
