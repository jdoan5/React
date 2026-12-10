import { describe, expect, it } from 'vitest'
import type { MarketPairWire as ProxyWire } from '../../api/_handler'
import type { Bar } from '../types'
import { makeMove, MarketDataError, pairPath, parseMarketPair, sessionsOf, type MarketPairWire } from './market'

const D = '2026-12-08' // a Tuesday
const P = '2026-12-07' // the Monday before it

const bar = (t: number): Bar => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 })

/** A pair as the proxy sends it: D's rows, each with its close on P or null. */
function wire(rows: Record<string, [close: number, volume: number, prevClose: number | null]>): MarketPairWire {
  const tickers = Object.keys(rows).sort()
  return {
    v: 2,
    date: D,
    prevDate: P,
    tickers,
    close: tickers.map((t) => rows[t][0]),
    volume: tickers.map((t) => rows[t][1]),
    prevClose: tickers.map((t) => rows[t][2]),
  }
}

// The wire is written out twice, in api/_handler.ts and in market.ts, because
// api/ must not import src at runtime. tsc checks this file (it is under src/),
// so the build fails the moment the two copies differ in any field or modifier.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const wiresAgree: Equal<ProxyWire, MarketPairWire> = true

describe('the wire contract', () => {
  it("the proxy's MarketPairWire and the client's are the same type (checked by tsc)", () => {
    expect(wiresAgree).toBe(true)
  })
})

describe('pairPath', () => {
  it('is the one spelling the proxy accepts: the newest session, and the one before it', () => {
    expect(pairPath(D, P)).toBe(
      '/v2/aggs/grouped/locale/us/market/stocks/2026-12-08?adjusted=true&include_otc=false&prev=2026-12-07',
    )
  })

  it('never carries asof, which the proxy now refuses', () => {
    expect(pairPath(D, P)).not.toContain('asof')
  })
})

describe('parseMarketPair', () => {
  const valid = wire({ AAPL: [210, 3_000, 200], MSFT: [410, 0, 400], NEWCO: [12, 50, null] })
  const market = parseMarketPair(valid, D, P)

  it('dates the close by both sessions and is not demo data', () => {
    expect(market.date).toBe(D)
    expect(market.prevDate).toBe(P)
    expect(market.demo).toBe(false)
  })

  it('builds each move with makeMove', () => {
    expect(market.move('AAPL')).toEqual(makeMove('AAPL', 210, 3_000, 200))
    expect(market.move('AAPL')).toMatchObject({ change: 10, changePct: 5, traded: 630_000 })
    expect(market.move('MSFT')).toEqual(makeMove('MSFT', 410, 0, 400))
  })

  it('gives a stock with no row on the previous session no change', () => {
    expect(market.move('NEWCO')).toMatchObject({ close: 12, prevClose: null, change: null, changePct: null })
  })

  it('looks symbols up exactly', () => {
    expect(market.move('NOPE')).toBeUndefined()
    expect(market.move('aapl')).toBeUndefined()
    expect(market.move('AAPL')?.close).toBe(210)
  })

  it('counts the newest day and lists it sorted, as one frozen array', () => {
    expect(market.size).toBe(3)
    expect(market.moves().map((m) => m.symbol)).toEqual(['AAPL', 'MSFT', 'NEWCO'])
    expect(market.moves()).toBe(market.moves())
    expect(Object.isFrozen(market.moves())).toBe(true)
  })

  it('sorts by code unit, whatever order the wire came in', () => {
    const unsorted: MarketPairWire = {
      ...wire({}),
      tickers: ['b', 'BRK.B', 'A', 'BRK.A'],
      close: [1, 2, 3, 4],
      volume: [1, 1, 1, 1],
      prevClose: [null, null, null, null],
    }
    expect(parseMarketPair(unsorted, D, P).moves().map((m) => m.symbol)).toEqual(['A', 'BRK.A', 'BRK.B', 'b'])
  })

  it('keeps the first row of a repeated ticker, as the proxy does', () => {
    const repeated: MarketPairWire = {
      ...wire({}),
      tickers: ['DUP', 'DUP'],
      close: [11, 99],
      volume: [100, 900],
      prevClose: [10, 90],
    }
    const pair = parseMarketPair(repeated, D, P)
    expect(pair.size).toBe(1)
    expect(pair.moves()).toHaveLength(1)
    expect(pair.move('DUP')).toEqual(makeMove('DUP', 11, 100, 10))
  })

  it('accepts a pair with no rows', () => {
    const empty = parseMarketPair(wire({}), D, P)
    expect(empty.size).toBe(0)
    expect(empty.moves()).toEqual([])
  })

  it('accepts the body exactly as it arrives over JSON', () => {
    expect(parseMarketPair(JSON.parse(JSON.stringify(valid)), D, P).move('NEWCO')?.prevClose).toBeNull()
  })

  const { tickers, close, volume, prevClose } = valid
  it.each<[string, unknown]>([
    ['the one-day wire of the old design', { v: 1, date: D, tickers, close, volume }],
    ['another version', { ...valid, v: 3 }],
    ['a version as text', { ...valid, v: '2' }],
    ['another date', { ...valid, date: '2026-12-09' }],
    ['another previous date', { ...valid, prevDate: '2026-12-04' }],
    ['no previous date', { ...valid, prevDate: undefined }],
    ['the two dates swapped', { ...valid, date: P, prevDate: D }],
    ['a missing prevClose column', { v: 2, date: D, prevDate: P, tickers, close, volume }],
    ['a missing volume column', { v: 2, date: D, prevDate: P, tickers, close, prevClose }],
    ['a column that is not a list', { ...valid, prevClose: {} }],
    ['closes of unequal length', { ...valid, close: [210, 410] }],
    ['volumes of unequal length', { ...valid, volume: [3_000, 0, 50, 7] }],
    ['previous closes of unequal length', { ...valid, prevClose: [200, 400] }],
    ['a non-string ticker', { ...valid, tickers: ['AAPL', 7, 'NEWCO'] }],
    ['an empty ticker', { ...valid, tickers: ['AAPL', '', 'NEWCO'] }],
    ['a NaN close', { ...valid, close: [210, Number.NaN, 12] }],
    ['an infinite close', { ...valid, close: [210, Number.POSITIVE_INFINITY, 12] }],
    ['a zero close', { ...valid, close: [210, 0, 12] }],
    ['a negative close', { ...valid, close: [-1, 410, 12] }],
    ['a close as text', { ...valid, close: ['210', 410, 12] }],
    ['a null close', { ...valid, close: [210, null, 12] }],
    ['a negative volume', { ...valid, volume: [3_000, -1, 50] }],
    ['a NaN volume', { ...valid, volume: [3_000, Number.NaN, 50] }],
    ['an infinite volume', { ...valid, volume: [Number.POSITIVE_INFINITY, 0, 50] }],
    ['a volume as text', { ...valid, volume: [3_000, '0', 50] }],
    ['a zero previous close', { ...valid, prevClose: [200, 0, null] }],
    ['a negative previous close', { ...valid, prevClose: [-200, 400, null] }],
    ['a NaN previous close', { ...valid, prevClose: [200, Number.NaN, null] }],
    ['an infinite previous close', { ...valid, prevClose: [200, Number.POSITIVE_INFINITY, null] }],
    ['a previous close as text', { ...valid, prevClose: [200, '400', null] }],
    ['a missing previous close (not null)', { ...valid, prevClose: [200, undefined, null] }],
    ['null', null],
    ['an array', [valid]],
    ['a string', JSON.stringify(valid)],
  ])('rejects %s as malformed, before anything is shown', (_label, json) => {
    let caught: unknown
    try {
      parseMarketPair(json, D, P)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(MarketDataError)
    expect(caught).toMatchObject({ name: 'MarketDataError', reason: 'malformed' })
  })

  it('rejects a whole pair for one bad row, however far down it is', () => {
    const rows = Object.fromEntries(
      Array.from({ length: 500 }, (_, i): [string, [number, number, number | null]] => [`S${i}`, [10, 1, 9]]),
    )
    const bad = wire(rows)
    const last = bad.tickers.length - 1
    const broken = { ...bad, prevClose: bad.prevClose.map((value, i) => (i === last ? -9 : value)) }
    expect(() => parseMarketPair(broken, D, P)).toThrow(MarketDataError)
  })
})

describe('sessionsOf', () => {
  it("maps each daily bar to its New York session, in winter and summer", () => {
    // Bars are stamped at midnight New York time: 05:00Z in winter, 04:00Z in summer.
    expect(sessionsOf([bar(Date.UTC(2025, 6, 11, 4)), bar(Date.UTC(2025, 11, 5, 5))])).toEqual([
      '2025-07-11',
      '2025-12-05',
    ])
  })

  it('collapses duplicates and sorts ascending', () => {
    const dec8 = Date.UTC(2026, 11, 8, 5)
    const dec7 = Date.UTC(2026, 11, 7, 5)
    const dec4 = Date.UTC(2026, 11, 4, 5)
    expect(sessionsOf([bar(dec8), bar(dec4), bar(dec8 + 3_600_000), bar(dec7)])).toEqual([
      '2026-12-04',
      '2026-12-07',
      '2026-12-08',
    ])
  })

  it('is empty for no bars', () => {
    expect(sessionsOf([])).toEqual([])
  })
})

describe('makeMove', () => {
  it('computes the change and dollars traded against the previous close', () => {
    expect(makeMove('X', 105, 2_000, 100)).toEqual({
      symbol: 'X',
      close: 105,
      volume: 2_000,
      prevClose: 100,
      change: 5,
      changePct: 5,
      traded: 210_000,
    })
  })

  it('has no change without a previous close', () => {
    expect(makeMove('NEWCO', 12, 100, null)).toEqual({
      symbol: 'NEWCO',
      close: 12,
      volume: 100,
      prevClose: null,
      change: null,
      changePct: null,
      traded: 1_200,
    })
  })

  it('treats a previous close that is not a positive price as none', () => {
    expect(makeMove('X', 12, 100, 0)).toMatchObject({ prevClose: null, change: null, changePct: null })
  })
})
