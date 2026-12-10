import { describe, expect, it } from 'vitest'
import { parseMarketPair } from '../src/lib/market'
import { compactGrouped, joinPair, MIN_ROWS_FOR_FINAL, pairCache, type CompactDay } from './_handler'

const DAY = '2026-12-08'

/** Valid rows enough for a published day, so each test is about its own rows only. */
function filler(count = MIN_ROWS_FOR_FINAL) {
  return Array.from({ length: count }, (_, i) => ({
    T: `Z${String(i).padStart(5, '0')}`,
    o: 30,
    h: 31,
    l: 29,
    c: 30,
    v: 50_000,
    vw: 30.2,
    n: 400,
    t: Date.UTC(2026, 11, 8, 21),
  }))
}

function body(results: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ status: 'OK', adjusted: true, queryCount: 0, resultsCount: 0, results, ...extra })
}

function published(raw: string, day = DAY): CompactDay {
  const result = compactGrouped(raw, day)
  if (result.kind !== 'ok') throw new Error(`expected a published day, got ${result.kind}`)
  return result.day
}

/** The compacted day for `rows` plus a published day's worth of filler. */
const compact = (rows: unknown[], extra: Record<string, unknown> = {}) => published(body([...rows, ...filler()], extra))

const closeOf = (day: CompactDay, symbol: string) => day.close[day.tickers.indexOf(symbol)]
const volumeOf = (day: CompactDay, symbol: string) => day.volume[day.tickers.indexOf(symbol)]

describe('compactGrouped keeps', () => {
  it('a row without vw or n: neither is used', () => {
    const wire = compact([{ T: 'NOVW', o: 12, h: 13, l: 11, c: 12.5, v: 40_000, t: 0 }])
    expect(closeOf(wire, 'NOVW')).toBe(12.5)
    expect(volumeOf(wire, 'NOVW')).toBe(40_000)
  })

  it('a preferred share such as KIMpL, which the history route can open', () => {
    expect(compact([{ T: 'KIMpL', c: 21.3, v: 9_000 }]).tickers).toContain('KIMpL')
  })

  it('a day whose status is DELAYED, as the free plan sends it', () => {
    expect(compact([{ T: 'AAPL', c: 201.5, v: 1e6 }], { status: 'DELAYED' }).tickers).toContain('AAPL')
  })
})

describe('compactGrouped drops', () => {
  it('an OTC row', () => {
    expect(compact([{ T: 'OTCX', c: 5, v: 1e6, otc: true }]).tickers).not.toContain('OTCX')
  })

  it('a symbol the history route would refuse', () => {
    expect(compact([{ T: 'BAD T', c: 5, v: 1e6 }]).tickers).not.toContain('BAD T')
  })

  it.each([
    ['a null close', { T: 'CNULL', c: null, v: 100 }],
    ['a zero close', { T: 'CZERO', c: 0, v: 100 }],
    ['a negative close', { T: 'CNEG', c: -1, v: 100 }],
    ['a close that is text', { T: 'CTEXT', c: 'x', v: 100 }],
    ['a missing close', { T: 'CNONE', v: 100 }],
    ['negative volume', { T: 'VNEG', c: 10, v: -1 }],
    ['missing volume', { T: 'VNONE', c: 10 }],
    ['volume that is text', { T: 'VTEXT', c: 10, v: '100' }],
    ['a missing symbol', { c: 10, v: 100 }],
    ['a symbol that is not text', { T: 42, c: 10, v: 100 }],
  ])('a row with %s', (_why, row: Record<string, unknown>) => {
    const wire = compact([row])
    expect(wire.tickers).toHaveLength(MIN_ROWS_FOR_FINAL)
    if (typeof row.T === 'string') expect(wire.tickers).not.toContain(row.T)
  })

  it('a close that overflows to Infinity', () => {
    const raw = body([{ T: 'CINF', c: 'OVERFLOW', v: 100 }, ...filler()]).replace('"OVERFLOW"', '1e999')
    expect(published(raw).tickers).not.toContain('CINF')
  })

  it('rows that are not objects, without failing the day', () => {
    expect(compact([null, 'AAPL', 42, ['AAPL', 1, 2]]).tickers).toHaveLength(MIN_ROWS_FOR_FINAL)
  })
})

describe('compactGrouped shapes the day', () => {
  it('rounds fractional volume to whole shares', () => {
    expect(volumeOf(compact([{ T: 'FRAC', c: 9.5, v: 25933.6 }]), 'FRAC')).toBe(25934)
  })

  it('keeps the first of two rows for one symbol', () => {
    const wire = compact([
      { T: 'DUP', c: 11, v: 100 },
      { T: 'DUP', c: 99, v: 900 },
    ])
    expect(wire.tickers.filter((t) => t === 'DUP')).toHaveLength(1)
    expect(closeOf(wire, 'DUP')).toBe(11)
    expect(volumeOf(wire, 'DUP')).toBe(100)
  })

  it('sorts by code unit, not by locale', () => {
    // Given before the Z… filler and out of order among themselves.
    const wire = compact([
      { T: 'KIMpL', c: 21, v: 1 },
      { T: 'KIMPZ', c: 21, v: 1 },
      { T: 'BRK.B', c: 480, v: 1 },
      { T: '1X', c: 2, v: 1 },
    ])
    expect(wire.tickers).toEqual([...wire.tickers].sort())
    // localeCompare would put KIMpL first; in code units 'P' comes before 'p'.
    expect(wire.tickers.indexOf('KIMPZ')).toBeLessThan(wire.tickers.indexOf('KIMpL'))
  })

  it('keeps each close and volume with its own symbol', () => {
    const wire = compact([
      { T: 'MMM', c: 101, v: 3 },
      { T: 'AAA', c: 7, v: 5 },
    ])
    expect([closeOf(wire, 'AAA'), volumeOf(wire, 'AAA')]).toEqual([7, 5])
    expect([closeOf(wire, 'MMM'), volumeOf(wire, 'MMM')]).toEqual([101, 3])
  })

  it('answers exactly date, tickers, close and volume, index-aligned', () => {
    const wire = compact([{ T: 'NOVW', c: 12.5, v: 40_000 }])
    expect(Object.keys(wire)).toEqual(['date', 'tickers', 'close', 'volume'])
    expect(wire.date).toBe(DAY)
    expect(wire.close).toHaveLength(wire.tickers.length)
    expect(wire.volume).toHaveLength(wire.tickers.length)
  })
})

describe('compactGrouped tells a day not yet published from a broken one', () => {
  it(`counts ${MIN_ROWS_FOR_FINAL} valid rows as published, and one fewer as not`, () => {
    expect(compactGrouped(body(filler(MIN_ROWS_FOR_FINAL)), DAY).kind).toBe('ok')
    expect(compactGrouped(body(filler(MIN_ROWS_FOR_FINAL - 1)), DAY).kind).toBe('not_published')
  })

  it('counts only valid rows towards the floor', () => {
    const invalid = filler(300).map((r) => ({ ...r, T: `${r.T}Q`, c: null }))
    expect(compactGrouped(body([...filler(999), ...invalid]), DAY).kind).toBe('not_published')
  })

  it.each([
    ['no results key at all, as massive.com sends an empty day', JSON.stringify({ status: 'OK', adjusted: true, resultsCount: 0 })],
    ['an empty results list', body([])],
    // The empty-day shape is unverified live. If it comes as null, a step back to
    // the previous session (404) is the honest outcome; "invalid" would show the
    // whole feature as unavailable instead.
    ['results: null', body(null)],
  ])('not published: %s', (_what, raw) => {
    expect(compactGrouped(raw, DAY)).toEqual({ kind: 'not_published' })
  })

  it.each([
    ['unadjusted closes', body(filler(), { adjusted: false })],
    ['results that are not a list', body({})],
    ['results that are text', body('x')],
    ['null', 'null'],
    ['a list instead of an object', '[]'],
    ['text instead of an object', '"OK"'],
    ['not JSON', 'not json'],
    ['nothing', ''],
  ])('invalid: %s', (_what, raw) => {
    expect(compactGrouped(raw, DAY)).toEqual({ kind: 'invalid' })
  })
})


// ── The pair ──────────────────────────────────────────────────────────────────

const PREV = '2026-12-07' // the Monday before DAY

/** A compacted day from symbol -> close (volume 100 each), in the proxy's order. */
function day(date: string, closes: Record<string, number>): CompactDay {
  const tickers = Object.keys(closes).sort()
  return { date, tickers, close: tickers.map((t) => closes[t]), volume: tickers.map(() => 100) }
}

describe('joinPair', () => {
  const latest = day(DAY, { AAPL: 210, BOTH: 105, NEWCO: 20 })
  const previous = day(PREV, { AAPL: 200, BOTH: 100, GONE: 30 })
  const pair = joinPair(latest, previous)

  it('answers v 2 with both dates and exactly these fields, in this order', () => {
    expect(Object.keys(pair)).toEqual(['v', 'date', 'prevDate', 'tickers', 'close', 'volume', 'prevClose'])
    expect(pair).toMatchObject({ v: 2, date: DAY, prevDate: PREV })
  })

  it("keeps the newest day's rows exactly as compacted", () => {
    expect(pair.tickers).toEqual(latest.tickers)
    expect(pair.close).toEqual(latest.close)
    expect(pair.volume).toEqual(latest.volume)
  })

  it("gives each row its close on the previous session, or null when it has none there", () => {
    expect(pair.tickers).toEqual(['AAPL', 'BOTH', 'NEWCO'])
    expect(pair.prevClose).toEqual([200, 100, null])
  })

  it('drops a symbol that has a row on the previous session only', () => {
    expect(pair.tickers).not.toContain('GONE')
    expect(pair.prevClose).toHaveLength(pair.tickers.length)
  })

  it('keeps the first row of a symbol repeated on the previous session, as compactGrouped does', () => {
    const repeated: CompactDay = { date: PREV, tickers: ['AAPL', 'AAPL'], close: [200, 999], volume: [1, 1] }
    expect(joinPair(latest, repeated).prevClose).toEqual([200, null, null])
  })

  it('is pure: its inputs are left as they were', () => {
    const frozen = (d: CompactDay): CompactDay =>
      Object.freeze({
        date: d.date,
        tickers: Object.freeze([...d.tickers]),
        close: Object.freeze([...d.close]),
        volume: Object.freeze([...d.volume]),
      })
    expect(joinPair(frozen(latest), frozen(previous))).toEqual(pair)
  })
})

describe('the pair the proxy builds is the pair the client reads', () => {
  // The two wire types are compared by tsc in src/lib/market.test.ts; this
  // checks the values: a compacted, joined pair passes the client's parser whole.
  it('parses with parseMarketPair, every row intact', () => {
    const latest = published(body([{ T: 'AAPL', c: 210, v: 3_000 }, { T: 'NEWCO', c: 12, v: 50 }, ...filler()]))
    const previous = published(body([{ T: 'AAPL', c: 200, v: 2_000 }, { T: 'GONE', c: 30, v: 10 }, ...filler()]), PREV)
    const market = parseMarketPair(JSON.parse(JSON.stringify(joinPair(latest, previous))), DAY, PREV)
    expect(market.size).toBe(MIN_ROWS_FOR_FINAL + 2)
    expect(market.move('AAPL')).toMatchObject({ close: 210, prevClose: 200, change: 10, changePct: 5 })
    expect(market.move('NEWCO')).toMatchObject({ close: 12, prevClose: null, change: null })
    expect(market.move('GONE')).toBeUndefined()
    expect(market.move('Z00000')).toMatchObject({ close: 30, prevClose: 30, change: 0 })
  })
})

// ── How long the edge keeps a pair ───────────────────────────────────────────

/** The s-maxage of the header pairCache answers at `now` with `jitter`. */
const maxAge = (now: number, jitter: number) => Number(/^public, s-maxage=(\d+)$/.exec(pairCache(now, jitter))?.[1])

const NEW_YORK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

/** New York's wall clock at `ms`, to the second: its date and its time, apart. */
function newYork(ms: number): { date: string; time: string } {
  const part: Record<string, string> = {}
  for (const { type, value } of NEW_YORK.formatToParts(ms)) part[type] = value
  return { date: `${part.year}-${part.month}-${part.day}`, time: `${part.hour}:${part.minute}:${part.second}` }
}

/** 08:00:00 plus `jitter` seconds, as a New York clock reads it. */
const refreshTime = (jitter: number) =>
  `08:${String(Math.floor(jitter / 60)).padStart(2, '0')}:${String(jitter % 60).padStart(2, '0')}`

/**
 * The first instant after `now` at which New York's clock reads 08:00:00 plus
 * `jitter`, found without pairCache's arithmetic: for each of the next few
 * calendar days, try both of New York's UTC offsets and keep the one the clock
 * agrees with.
 */
function nextRefresh(now: number, jitter: number): number {
  const [year, month, day] = newYork(now).date.split('-').map(Number)
  for (let ahead = 0; ahead <= 2; ahead += 1) {
    for (const offsetHours of [4, 5]) {
      const instant = Date.UTC(year, month - 1, day + ahead, 8 + offsetHours, 0, jitter)
      const wall = newYork(instant)
      const sameDay = wall.date === newYork(Date.UTC(year, month - 1, day + ahead, 12)).date
      if (sameDay && wall.time === refreshTime(jitter) && instant > now) return instant
    }
  }
  throw new Error(`no refresh moment found after ${new Date(now).toISOString()}`)
}

describe('pairCache: until the next 08:00 in New York, plus the jitter', () => {
  it.each([
    // December is EST, UTC-5.
    ['20:00, jitter 0: until 08:00:00', Date.UTC(2026, 11, 10, 1), 0, 43_200],
    ['20:00, jitter 1800: until 08:30:00', Date.UTC(2026, 11, 10, 1), 1800, 45_000],
    ['20:00, jitter 3599, the largest: until 08:59:59', Date.UTC(2026, 11, 10, 1), 3599, 46_799],
    ['20:00 and a quarter second, rounded up', Date.UTC(2026, 11, 10, 1) + 250, 0, 43_200],
    ['midnight', Date.UTC(2026, 11, 10, 5), 0, 28_800],
    ['07:58:00, jitter 0', Date.UTC(2026, 11, 9, 12, 58), 0, 120],
    ['07:59:30, jitter 0, half a minute before: at least a minute', Date.UTC(2026, 11, 9, 12, 59, 30), 0, 60],
    ['08:29:30, jitter 1800, half a minute before: at least a minute', Date.UTC(2026, 11, 9, 13, 29, 30), 1800, 60],
    ['08:00:00 exactly, jitter 0: the next morning', Date.UTC(2026, 11, 9, 13), 0, 86_400],
    // A fill inside the hour, before its own moment: that same morning.
    ['08:10:00, jitter 1800: 08:30:00 the same morning', Date.UTC(2026, 11, 9, 13, 10), 1800, 1200],
    // A fill inside the hour, after its own moment: the next morning.
    ['08:40:00, jitter 1200: 08:20:00 the next morning', Date.UTC(2026, 11, 9, 13, 40), 1200, 85_200],
    // July is EDT, UTC-4.
    ['20:00 in summer, jitter 900', Date.UTC(2026, 6, 16, 0), 900, 44_100],
    // Real elapsed seconds across the clock change, not wall-clock hours.
    ['20:00 on Sat 7 Mar 2026, before the clocks go forward: 11 hours', Date.UTC(2026, 2, 8, 1), 0, 39_600],
    ['the same, jitter 3599', Date.UTC(2026, 2, 8, 1), 3599, 43_199],
    ['20:00 on Sat 31 Oct 2026, before the clocks go back: 13 hours', Date.UTC(2026, 10, 1, 0), 0, 46_800],
    ['the same, jitter 3599', Date.UTC(2026, 10, 1, 0), 3599, 50_399],
    ['08:00 on Sat 7 Mar 2026: a 23-hour day', Date.UTC(2026, 2, 7, 13), 0, 82_800],
    ['08:00 on Sat 31 Oct 2026: a 25-hour day, capped at one', Date.UTC(2026, 9, 31, 12), 0, 86_400],
  ])('%s', (_when, now, jitter, seconds) => {
    expect(pairCache(now, jitter)).toBe(`public, s-maxage=${seconds}`)
  })

  it.each([
    ['3600 is read as 3599', 3600, 46_799],
    ['a negative jitter is read as 0', -5, 43_200],
    ['a fraction is rounded down', 1800.7, 45_000],
    ['NaN is read as 0', Number.NaN, 43_200],
  ])('keeps a jitter outside whole seconds in [0, 3600) inside the hour: %s', (_what, jitter, seconds) => {
    expect(pairCache(Date.UTC(2026, 11, 10, 1), jitter)).toBe(`public, s-maxage=${seconds}`)
  })

  it('never lets a stale copy be served while it revalidates', () => {
    // A pair served past its refresh moment would lag the stocks' re-adjusted
    // histories beyond the bound this rule exists for.
    expect(pairCache(Date.UTC(2026, 11, 10, 1), 1800)).not.toContain('stale')
  })

  it('through 2026, for many jitters: the next 08:00:00 plus the jitter, New York time, clamped to a minute and a day', () => {
    const start = Date.UTC(2026, 0, 1)
    const end = Date.UTC(2027, 0, 1)
    let i = 0
    for (let now = start; now < end; now += 7_919_000, i += 1) {
      for (const jitter of [0, 3599, (i * 1031) % 3600]) {
        const seconds = maxAge(now, jitter)
        const wanted = Math.ceil((nextRefresh(now, jitter) - now) / 1000)
        expect(seconds).toBe(Math.min(86_400, Math.max(60, wanted)))
        // Unclamped, the edge drops the pair at exactly that New York time.
        if (seconds === wanted) expect(newYork(now + seconds * 1000).time).toBe(refreshTime(jitter))
      }
    }
  })
})
