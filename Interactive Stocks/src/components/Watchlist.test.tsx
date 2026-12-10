import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Bar, Quote } from '../types'
import type { MarketState } from '../hooks/useMarket'
import type { SeriesStatus } from '../hooks/useSeries'
import type { RowHistory } from '../lib/watchRow'
import { mockMarketClose } from '../lib/mock'

// What useQuote hands the row, and whether the row is on screen: set per test.
// Nothing here reaches the network.
const row = vi.hoisted(() => ({
  status: 'loading' as SeriesStatus,
  /** A 200 with too little history, as opposed to a failure to get one. */
  empty: false,
  bars: [] as Bar[],
  quote: null as Quote | null,
  inView: true,
  asked: [] as string[],
  generations: [] as (string | undefined)[],
  histories: [] as RowHistory[],
}))

vi.mock('../hooks/useQuote', () => ({
  useQuote: (symbol: string, _priority?: string, generation?: string) => {
    row.asked.push(symbol)
    row.generations.push(generation)
    return {
      quote: row.quote,
      bars: row.bars,
      status: row.status,
      failure: undefined,
      empty: row.empty,
      retry: () => {},
    }
  },
}))
vi.mock('../hooks/useInView', () => ({ useInView: () => [() => {}, row.inView] }))
vi.mock('../lib/watchRow', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/watchRow')>()
  return {
    ...real,
    watchRowView: (...args: Parameters<typeof real.watchRowView>) => {
      row.histories.push(args[2])
      return real.watchRowView(...args)
    },
  }
})

const { Watchlist } = await import('./Watchlist')

const T = Date.UTC(2026, 11, 9, 23)
const market = mockMarketClose(T)
function state(over: Partial<MarketState>): MarketState {
  return {
    status: 'ready',
    market,
    expected: market.date,
    checking: false,
    checkFailed: null,
    checked: false,
    retry: () => {},
    ...over,
  }
}
function html(m: MarketState, symbols = ['AAPL']): string {
  return renderToStaticMarkup(
    <Watchlist active="" market={m} onRemove={() => {}} onSelect={() => {}} symbols={symbols} />,
  )
}
function bar(t: number, c: number): Bar {
  return { t, o: c, h: c, l: c, c, v: 1 }
}
const quote: Quote = {
  symbol: 'AAPL',
  price: 10,
  change: 0,
  changePct: 0,
  open: 10,
  high: 10,
  low: 10,
  prevClose: 10,
  volume: 1,
}

beforeEach(() => {
  row.status = 'loading'
  row.empty = false
  row.bars = []
  row.quote = null
  row.inView = true
  row.asked = []
  row.generations = []
  row.histories = []
})

describe('Watchlist', () => {
  it('keeps a focusable heading through every status, for "Try again" to hand focus to', () => {
    for (const m of [state({ status: 'loading', market: null }), state({ status: 'unavailable', market: null })]) {
      expect(html(m)).toMatch(/<h2 [^>]*tabindex="-1"/)
    }
  })

  it('leaves announcing market status to the one live region in App', () => {
    expect(html(state({ status: 'loading', market: null }))).not.toContain('role="status"')
    const failed = html(state({ status: 'unavailable', market: null, failure: 'rate-limited' }))
    expect(failed).not.toContain('role="status"')
    expect(failed).toContain('Prices busy')
    expect(failed).toContain('>Try again</button>')
  })

  describe('the row history it passes on', () => {
    it('has no previous close from a single bar', () => {
      row.status = 'ready'
      row.quote = quote
      row.bars = [bar(T, 10)]
      html(state({}))
      expect(row.histories.at(-1)).toMatchObject({ hasPrevious: false })
    })

    it('has a previous close from two bars', () => {
      row.status = 'ready'
      row.quote = quote
      row.bars = [bar(T - 86_400_000, 9), bar(T, 10)]
      html(state({}))
      expect(row.histories.at(-1)).toMatchObject({ hasPrevious: true })
    })

    it('was loaded with the pair on screen once it has arrived under it', () => {
      row.status = 'ready'
      row.quote = quote
      row.bars = [bar(T - 86_400_000, 9), bar(T, 10)]
      html(state({}))
      expect(row.histories.at(-1)).toMatchObject({ loadedWithPair: true })
    })

    it('was not, while the history shown is one asked for under an earlier pair', () => {
      // useSeries keeps the last history on screen while the next one loads.
      row.status = 'loading'
      row.quote = quote
      row.bars = [bar(T - 86_400_000, 9), bar(T, 10)]
      html(state({}))
      expect(row.histories.at(-1)).toMatchObject({ loadedWithPair: false })
    })
  })

  // SSR renders once, so a row "loaded on an earlier render" is played by
  // useQuote reporting 'ready' from the first call: the row then latches, and
  // React re-renders it before the markup is produced.
  describe('a row asks for its history once per market pair', () => {
    it('waits while the row is off screen and nothing has loaded', () => {
      row.inView = false
      html(state({}))
      expect(row.asked).toEqual([''])
    })

    it('keeps asking for a row that has loaded, even off screen, so its request does not re-run', () => {
      row.inView = false
      row.status = 'ready'
      html(state({}))
      expect(row.asked.at(-1)).toBe('AAPL')
    })

    it('keeps asking for a row that has loaded while the market reloads', () => {
      row.status = 'ready'
      html(state({ status: 'loading', market: null }))
      expect(row.asked.at(-1)).toBe('AAPL')
    })

    it('asks under the market pair it is compared with, so a new pair asks again', () => {
      html(state({}))
      expect(row.asked).toEqual(['AAPL'])
      expect(row.generations).toEqual([`${market.date}|${market.prevDate}`])
    })

    it('asks under no pair while there is none', () => {
      row.status = 'ready'
      html(state({ status: 'unavailable', market: null }))
      expect(row.generations.at(-1)).toBe('')
    })

    it('keeps asking for a row whose history came back too short, so scrolling does not ask again', () => {
      row.inView = false
      row.status = 'unavailable'
      row.empty = true
      const markup = html(state({}))
      expect(row.asked.at(-1)).toBe('AAPL')
      // Its own retry still asks again on demand.
      expect(markup).toContain('aria-label="Retry AAPL trend"')
    })

    it('does not latch a failure to get the history: off screen it waits', () => {
      row.inView = false
      row.status = 'unavailable'
      row.empty = false
      const markup = html(state({}))
      expect(row.asked).toEqual([''])
      expect(markup).not.toContain('Retry AAPL')
    })
  })
})
