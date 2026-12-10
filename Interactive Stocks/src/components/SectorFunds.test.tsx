import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { MarketClose } from '../lib/market'
import { mockMarketClose } from '../lib/mock'
import { SectorFunds } from './SectorFunds'

const T = Date.UTC(2026, 11, 9, 23)
const demo = mockMarketClose(T)
const real: MarketClose = { ...demo, demo: false }

function tileLabel(market: MarketClose, symbol: string): string | undefined {
  const out = renderToStaticMarkup(<SectorFunds active="" market={market} onSelect={() => {}} />)
  return [...out.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]).find((l) => l.includes(` ${symbol},`))
}

describe('SectorFunds', () => {
  it('names no session for demo data, so an invented close cannot pass for a real one', () => {
    expect(tileLabel(demo, 'XLK')).toMatch(/^Technology sector fund XLK, (up|down) \d+\.\d{2}%, demo data$/)
  })

  it('names the session for real data', () => {
    expect(tileLabel(real, 'XLK')).toMatch(/^Technology sector fund XLK, (up|down) \d+\.\d{2}%, close Wed, Dec 9$/)
  })
})
