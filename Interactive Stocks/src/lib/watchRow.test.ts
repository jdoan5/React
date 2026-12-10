import { describe, expect, it } from 'vitest'
import type { Quote } from '../types'
import { parseMarketPair } from './market'
import { mockMarketClose } from './mock'
import { watchRowView, type MarketView, type RowHistory } from './watchRow'

// Tue 8 Dec 2026 against Mon 7 Dec. MSFT traded both days; NEWCO listed on the 8th.
const market = parseMarketPair(
  {
    v: 2,
    date: '2026-12-08',
    prevDate: '2026-12-07',
    tickers: ['MSFT', 'NEWCO'],
    close: [420, 12],
    volume: [1_000, 10],
    prevClose: [400, null],
  },
  '2026-12-08',
  '2026-12-07',
)
const ready: MarketView = { status: 'ready', market }

const DEC5 = Date.UTC(2026, 11, 5, 5) // a Friday bar, stamped midnight New York
const DEC8 = Date.UTC(2026, 11, 8, 5)

function quote(symbol: string, price: number): Quote {
  return {
    symbol,
    price,
    change: 1.5,
    changePct: 2.5,
    open: price,
    high: price,
    low: price,
    prevClose: price - 1.5,
    volume: 100,
  }
}

const nothing: RowHistory = { quote: null, lastBarAt: null, pending: false, hasPrevious: false, loadedWithPair: false }
const pending: RowHistory = { quote: null, lastBarAt: null, pending: true, hasPrevious: false, loadedWithPair: false }
const halted: RowHistory = {
  quote: quote('HALT', 33),
  lastBarAt: DEC5,
  pending: false,
  hasPrevious: true,
  loadedWithPair: true,
}
/** The same, but its 1-month slice holds that one bar alone: no previous close to measure against. */
const lone: RowHistory = { ...halted, hasPrevious: false }

// NVDA split 10:1 and was re-adjusted after the pair was cached: the pair still
// holds the old basis for Tue 8 Dec, while the row's own history, requested
// under this very pair, came back on the new one.
const split: MarketView = {
  status: 'ready',
  market: parseMarketPair(
    { v: 2, date: '2026-12-08', prevDate: '2026-12-07', tickers: ['NVDA'], close: [1208.88], volume: [1_000], prevClose: [1190] },
    '2026-12-08',
    '2026-12-07',
  ),
}

describe('watchRowView', () => {
  describe('ready', () => {
    it('prices a symbol in the market close from the market, without a chip', () => {
      expect(watchRowView(ready, 'MSFT', nothing)).toEqual({
        kind: 'price',
        price: 420,
        change: 20,
        changePct: 5,
        date: '2026-12-08',
        source: 'market',
        offDate: false,
      })
    })

    it('prefers the market close to the row history, never mixing the two', () => {
      const history: RowHistory = { ...halted, quote: quote('MSFT', 999) }
      expect(watchRowView(ready, 'MSFT', history)).toMatchObject({ source: 'market', price: 420 })
    })

    it('passes through a new listing with no previous close', () => {
      expect(watchRowView(ready, 'NEWCO', nothing)).toMatchObject({
        kind: 'price',
        price: 12,
        change: null,
        changePct: null,
        source: 'market',
      })
    })

    it('falls back to the row history, with a date chip when it is another day', () => {
      expect(watchRowView(ready, 'HALT', halted)).toEqual({
        kind: 'price',
        price: 33,
        change: 1.5,
        changePct: 2.5,
        date: '2026-12-05',
        source: 'history',
        offDate: true,
      })
    })

    it('shows no chip when the row history ends on the market date', () => {
      const history: RowHistory = { ...halted, lastBarAt: DEC8 }
      expect(watchRowView(ready, 'HALT', history)).toMatchObject({
        source: 'history',
        date: '2026-12-08',
        offDate: false,
      })
    })

    it('shows no change, rather than +0.00%, when the history has no previous close', () => {
      expect(watchRowView(ready, 'HALT', lone)).toEqual({
        kind: 'price',
        price: 33,
        change: null,
        changePct: null,
        date: '2026-12-05',
        source: 'history',
        offDate: true,
      })
    })

    describe('when the row history has a close on the market date too', () => {
      const nvda = (price: number, lastBarAt: number, loadedWithPair = true): RowHistory => ({
        quote: quote('NVDA', price),
        lastBarAt,
        pending: false,
        hasPrevious: true,
        loadedWithPair,
      })

      it.each([
        ['a split re-adjusted it: history, whole and unchipped', 120.89, DEC8, 'history', 120.89],
        ['it agrees to within half a cent: market', 1208.884, DEC8, 'market', 1208.88],
        ['it agrees to within half a cent, below: market', 1208.876, DEC8, 'market', 1208.88],
        ['it ends on an older session: market', 120.89, DEC5, 'market', 1208.88],
      ] as const)('%s', (_, price, lastBarAt, source, shown) => {
        expect(watchRowView(split, 'NVDA', nvda(price, lastBarAt))).toMatchObject({
          kind: 'price',
          price: shown,
          date: '2026-12-08',
          source,
          offDate: false,
        })
      })

      it('trusts only a history requested under this pair: an older one shows the market close', () => {
        // Loaded under the pair before, and not yet asked for again (off screen,
        // or on its way): it may be older than this pair, so it does not override it.
        expect(watchRowView(split, 'NVDA', nvda(120.89, DEC8, false))).toEqual({
          kind: 'price',
          price: 1208.88,
          change: 1208.88 - 1190,
          changePct: ((1208.88 - 1190) / 1190) * 100,
          date: '2026-12-08',
          source: 'market',
          offDate: false,
        })
      })

      it('shows the history whole, its own change included', () => {
        expect(watchRowView(split, 'NVDA', nvda(120.89, DEC8))).toEqual({
          kind: 'price',
          price: 120.89,
          change: 1.5,
          changePct: 2.5,
          date: '2026-12-08',
          source: 'history',
          offDate: false,
        })
      })
    })

    it('is loading while the row history is on its way', () => {
      expect(watchRowView(ready, 'HALT', pending)).toEqual({ kind: 'loading' })
    })

    it('falls back to a history loaded under an older pair, dated, when the market has no close for it', () => {
      expect(watchRowView(ready, 'HALT', { ...halted, loadedWithPair: false })).toMatchObject({
        kind: 'price',
        price: 33,
        date: '2026-12-05',
        source: 'history',
        offDate: true,
      })
    })

    it('says the symbol has no close on the market date when there is nothing else', () => {
      expect(watchRowView(ready, 'HALT', nothing)).toEqual({ kind: 'missing', date: '2026-12-08' })
    })

    it("never shows another symbol's history under this one", () => {
      const other: RowHistory = { ...halted, quote: quote('AAPL', 210), lastBarAt: DEC8 }
      expect(watchRowView(ready, 'HALT', other)).toEqual({ kind: 'missing', date: '2026-12-08' })
    })

    it('needs the newest bar to date a history price', () => {
      const undated: RowHistory = { ...halted, lastBarAt: null }
      expect(watchRowView(ready, 'HALT', undated)).toEqual({ kind: 'missing', date: '2026-12-08' })
    })
  })

  describe('demo', () => {
    it('prices any symbol from the demo market', () => {
      const NOW = Date.UTC(2026, 11, 9, 21)
      const demo = mockMarketClose(NOW)
      const view = watchRowView({ status: 'demo', market: demo }, 'PLTR', nothing)
      expect(view).toMatchObject({ kind: 'price', source: 'market', date: demo.date, offDate: false })
      expect(view).toMatchObject({ price: demo.move('PLTR')?.close })
    })
  })

  describe('loading', () => {
    it('is loading, even with a history quote at hand', () => {
      expect(watchRowView({ status: 'loading', market: null }, 'HALT', halted)).toEqual({ kind: 'loading' })
    })
  })

  describe('unavailable', () => {
    const unavailable: MarketView = { status: 'unavailable', market: null }

    it('shows the row history with its date, since there is no header date', () => {
      expect(watchRowView(unavailable, 'HALT', halted)).toEqual({
        kind: 'price',
        price: 33,
        change: 1.5,
        changePct: 2.5,
        date: '2026-12-05',
        source: 'history',
        offDate: true,
      })
    })

    it('shows no change when the history has no previous close', () => {
      expect(watchRowView(unavailable, 'HALT', lone)).toMatchObject({
        kind: 'price',
        price: 33,
        change: null,
        changePct: null,
        source: 'history',
      })
    })

    it('is loading while the row history is on its way', () => {
      expect(watchRowView(unavailable, 'HALT', pending)).toEqual({ kind: 'loading' })
    })

    it('reports a rate limit as a rate limit', () => {
      expect(watchRowView({ ...unavailable, failure: 'rate-limited' }, 'HALT', nothing)).toEqual({
        kind: 'failed',
        failure: 'rate-limited',
      })
    })

    it('reports any other failure as unavailable', () => {
      expect(watchRowView(unavailable, 'HALT', nothing)).toEqual({ kind: 'failed', failure: 'unavailable' })
    })
  })
})
