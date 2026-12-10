import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Bar, Quote } from './types'
import type { MarketState } from './hooks/useMarket'
import { quoteFromBars } from './lib/transform'

// Every hook that would load data is replaced, and the three panels below the
// main one only record the props App gives them. Nothing reaches the network.
const app = vi.hoisted(() => ({
  quote: null as Quote | null,
  // The bars the quote was built from, as useQuote returns them.
  quoteBars: [] as Bar[],
  quoteStatus: 'loading' as 'loading' | 'ready' | 'demo' | 'unavailable',
  quoteFailure: undefined as 'rate-limited' | 'unavailable' | undefined,
  // The chart's bars, as useBars returns them.
  bars: [] as Bar[],
  barsStatus: 'loading' as 'loading' | 'ready' | 'demo' | 'unavailable',
  barsFailure: undefined as 'rate-limited' | 'unavailable' | undefined,
  market: null as unknown as MarketState,
  props: {} as Record<string, { onSelect?: (s: string) => void }>,
  /** Which hooks' retries ran: 'quote' (useQuote) and 'bars' (useBars). */
  retried: [] as string[],
  /** The click handler of each "Try again" the panel rendered, in order. */
  tryAgain: [] as (() => void)[],
}))

vi.mock('./hooks/useQuote', () => ({
  useQuote: () => ({
    quote: app.quote,
    bars: app.quoteBars,
    status: app.quoteStatus,
    failure: app.quoteFailure,
    retry: () => app.retried.push('quote'),
  }),
}))
vi.mock('./hooks/useBars', () => ({
  useBars: () => ({
    bars: app.bars,
    status: app.barsStatus,
    failure: app.barsFailure,
    retry: () => app.retried.push('bars'),
  }),
}))
// Static markup drops event handlers, and there is no DOM to click in. The JSX
// runtime is wrapped instead, to keep the onClick of each panel "Try again" as
// the element is created; the element itself is created unchanged.
vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const runtime = await importOriginal<typeof import('react/jsx-dev-runtime')>()
  const jsxDEV = runtime.jsxDEV as (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => unknown
  return {
    ...runtime,
    jsxDEV: (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => {
      if (type === 'button' && props.className === 'panel-error__retry') app.tryAgain.push(props.onClick as () => void)
      return jsxDEV(type, props, ...rest)
    },
  }
})
vi.mock('./hooks/useMarket', () => ({ useMarket: () => app.market }))
vi.mock('./hooks/useWatchlist', () => ({
  useWatchlist: () => ({ symbols: [], has: () => false, add: () => {}, toggle: () => {}, remove: () => {} }),
}))
for (const [path, name] of [
  ['./components/SearchBar', 'SearchBar'],
  ['./components/Watchlist', 'Watchlist'],
  ['./components/Movers', 'Movers'],
] as const) {
  vi.doMock(path, () => ({
    [name]: (props: { onSelect?: (s: string) => void }) => {
      app.props[name] = props
      return null
    },
  }))
}

const { default: App } = await import('./App')

function quote(symbol: string): Quote {
  return { symbol, price: 100, change: 1, changePct: 1, open: 99, high: 101, low: 98, prevClose: 99, volume: 1 }
}
/** A daily bar closing at `c` on the given New York session (stamped at 4 pm). */
function bar(day: number, c: number): Bar {
  return { t: Date.UTC(2026, 11, day, 21), o: c, h: c, l: c, c, v: 1000 }
}
function market(over: Partial<MarketState> = {}): MarketState {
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
function html(): string {
  return renderToStaticMarkup(<App />)
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
}
function mainPanel(out: string): string {
  return out.match(/<section[^>]*class="panel main-panel[^"]*"[^>]*>/)?.[0] ?? ''
}
function liveRegions(out: string): string[] {
  return [...out.matchAll(/<p aria-live="polite" class="sr-only">([^<]*)<\/p>/g)].map((m) => m[1])
}
/** The region that says which stock the panel shows: the first one. */
function pickRegion(out: string): string | undefined {
  return liveRegions(out)[0]
}

beforeEach(() => {
  // App opens on AAPL. Its quote and its 1M chart come from the same bars.
  app.quote = quote('AAPL')
  app.quoteBars = [bar(8, 99), bar(9, 100)]
  app.quoteStatus = 'ready'
  app.quoteFailure = undefined
  app.bars = app.quoteBars
  app.barsStatus = 'ready'
  app.barsFailure = undefined
  app.market = market()
  app.props = {}
  app.retried = []
  app.tryAgain = []
})

describe('App', () => {
  describe('main panel', () => {
    it('is a named focus target, so a pick on a narrow screen can move focus to it', () => {
      const section = mainPanel(html())
      expect(section).toContain('tabindex="-1"')
      expect(section).toMatch(/aria-label="[^"]+"/)
    })

    it('says which stock it shows', () => {
      const out = html()
      expect(liveRegions(out)).toContain('Showing AAPL')
      expect(mainPanel(out)).not.toContain('aria-busy="true"')
      expect(out).not.toContain('main-panel__pending')
    })

    it('marks the previous stock as stale while the picked one loads', () => {
      // useSeries keeps the last stock settled on screen while the next loads.
      app.quote = quote('MSFT')
      app.quoteStatus = 'loading'
      const out = html()
      const section = mainPanel(out)
      expect(section).toContain('aria-busy="true"')
      expect(section).toContain('main-panel--stale')
      expect(out).toMatch(/<p class="main-panel__pending">Loading AAPL…<\/p>/)
      expect(liveRegions(out)).toContain('Loading AAPL…')
      expect(liveRegions(out)).not.toContain('Showing MSFT')
    })

    it('names the stock its star acts on: while the next one loads, that is still the one shown', () => {
      expect(html()).toMatch(/<button class="star" aria-label="Add AAPL to watchlist" title="Add AAPL to watchlist">/)
      app.quote = quote('MSFT')
      app.quoteStatus = 'loading'
      expect(html()).toMatch(/aria-label="Add MSFT to watchlist" title="Add MSFT to watchlist"/)
    })

    describe('a pick that failed', () => {
      it.each([
        ['rate-limited', "Couldn't load AAPL: the data provider allows only a few calls a minute."],
        [undefined, 'No data came back for AAPL.'],
      ] as const)('is announced, with the reason (%s), in the words the panel shows', (failure, said) => {
        app.quote = null
        app.quoteBars = []
        app.quoteStatus = 'unavailable'
        app.quoteFailure = failure
        const out = html()
        expect(pickRegion(out)).toBe(said)
        expect(out).toContain(`<p>${said}</p>`)
      })

      it('is shown in the panel without a status region of its own, which may mount unannounced', () => {
        app.quote = null
        app.quoteBars = []
        app.quoteStatus = 'unavailable'
        app.quoteFailure = 'rate-limited'
        const out = html()
        expect(out).toContain('panel-error')
        expect(out).not.toContain('role="status"')
      })

      it('says nothing while it is tried again, so a second failure is announced again', () => {
        app.quote = null
        app.quoteBars = []
        app.quoteStatus = 'loading'
        app.bars = []
        app.barsStatus = 'loading'
        expect(pickRegion(html())).toBe('')
      })

      it('is tried again with its chart, so the chart is not left on a failure of its own', () => {
        // Quote and chart share one request, so both failed.
        app.quote = null
        app.quoteBars = []
        app.quoteStatus = 'unavailable'
        app.bars = []
        app.barsStatus = 'unavailable'
        html()
        expect(app.tryAgain).toHaveLength(1)
        app.tryAgain[0]()
        expect(app.retried.toSorted()).toEqual(['bars', 'quote'])
      })
    })

    describe('a chart that failed for the stock shown', () => {
      beforeEach(() => {
        app.bars = []
        app.barsStatus = 'unavailable'
      })

      it.each([
        ['rate-limited', "Couldn't load the 1M chart: the data provider allows only a few calls a minute."],
        [undefined, 'No data came back for the 1M chart.'],
      ] as const)('is announced, with the reason (%s), in the words the panel shows', (failure, said) => {
        app.barsFailure = failure
        const out = html()
        expect(pickRegion(out)).toBe(`Showing AAPL. ${said}`)
        expect(out).toContain(`<p>${said}</p>`)
      })

      it('says nothing while it is tried again, so a second failure is announced again', () => {
        app.barsStatus = 'loading'
        expect(pickRegion(html())).toBe('')
      })

      it('is tried again on its own: the quote shown is fine', () => {
        html()
        expect(app.tryAgain).toHaveLength(1)
        app.tryAgain[0]()
        expect(app.retried).toEqual(['bars'])
      })

      it('is not announced while the panel still shows the previous stock', () => {
        app.quote = quote('MSFT')
        app.quoteStatus = 'loading'
        expect(pickRegion(html())).toBe('Loading AAPL…')
      })
    })

    it('says which stock it shows once its chart has loaded too', () => {
      expect(pickRegion(html())).toBe('Showing AAPL')
      app.barsStatus = 'demo'
      app.quoteStatus = 'demo'
      expect(pickRegion(html())).toBe('Showing AAPL')
    })

    describe('a quote with no previous close in its bars', () => {
      // A month slice holding one bar: quoteFromBars then uses that bar as its own
      // previous close, a change of exactly zero that was never measured.
      it('shows no change and no previous close, not +0.00', () => {
        app.quoteBars = [bar(4, 12.4)]
        app.quote = quoteFromBars('AAPL', app.quoteBars)
        const out = html()
        expect(out).not.toContain('+0.00')
        expect(out).not.toMatch(/[▲▼]/)
        expect(out).toContain('<span class="quote__change"><span aria-hidden="true">—</span><span class="sr-only">no previous close</span></span>')
        expect(out).toMatch(/<span class="stat__label">Prev close<\/span><span class="stat__value"><span aria-hidden="true">—<\/span>/)
      })

      it('shows the change once there are two bars', () => {
        app.quoteBars = [bar(3, 12), bar(4, 12.4)]
        app.quote = quoteFromBars('AAPL', app.quoteBars)
        const out = html()
        expect(out).toContain('▲ +0.40 (+3.33%)')
        expect(out).toContain('<span class="stat__value">$12.00</span>')
        expect(out).not.toContain('no previous close')
      })
    })

    it('keeps its live regions outside the busy panel, where a screen reader may hold them back', () => {
      app.quote = quote('MSFT')
      const out = html()
      const inside = out.slice(out.indexOf(mainPanel(out)))
      expect(liveRegions(inside.slice(0, inside.indexOf('</section>')))).toEqual([])
    })
  })

  it('gives search the same pick as every list, so it also scrolls to and focuses the panel', () => {
    html()
    expect(app.props.SearchBar?.onSelect).toBeTypeOf('function')
    expect(app.props.SearchBar?.onSelect).toBe(app.props.Watchlist?.onSelect)
    expect(app.props.SearchBar?.onSelect).toBe(app.props.Movers?.onSelect)
  })

  describe('market status, announced once', () => {
    it('is mounted and empty while loading or ready', () => {
      app.market = market({ status: 'loading' })
      expect(liveRegions(html())).toContain('')
      app.market = market({ checking: true })
      expect(liveRegions(html()).filter((t) => t.includes("Couldn't"))).toEqual([])
    })

    it('says when the market could not load', () => {
      app.market = market({ status: 'unavailable', failure: 'rate-limited' })
      expect(liveRegions(html()).some((t) => t.startsWith("Couldn't load market prices: the data provider"))).toBe(true)
    })

    it('says when a re-check failed', () => {
      app.market = market({ checkFailed: 'rate-limited' })
      expect(liveRegions(html())).toContain("Couldn't check: the data provider is busy. Try again in a minute.")
    })
  })
})
