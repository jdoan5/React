import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MIN_ROWS_FOR_FINAL, proxyMassive } from '../../api/_handler'
import { pairPath } from './market'
import type { MarketLoad } from './marketLoad'
import { historyPath } from './series'

type Modules = typeof import('./marketLoad') &
  typeof import('./massive') &
  typeof import('./market') &
  typeof import('./requestQueue')

/** Fresh modules per test: massiveGet's cache, in-flight map and queue are module state. */
async function load(): Promise<Modules> {
  vi.resetModules()
  return {
    ...(await import('./marketLoad')),
    ...(await import('./massive')),
    ...(await import('./market')),
    ...(await import('./requestQueue')),
  }
}

const NOW = Date.UTC(2026, 11, 9, 21) // Wed 9 Dec 2026, 4 PM in New York
const HISTORY = historyPath('AAPL', NOW)
/** Daily bars are stamped at midnight New York time: 05:00Z in December. */
const stamp = (day: string) => Date.parse(`${day}T05:00:00Z`)
const SESSIONS = ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08']
const D = '2026-12-08' // the newest session in the calendar
const P = '2026-12-07' // the one before it
const P1 = '2026-12-04' // and the one before that
/** AAPL's close on each session, so a pair shows which two days it used. */
const AAPL_CLOSE: Record<string, number> = { '2026-12-03': 190, '2026-12-04': 195, '2026-12-07': 200, '2026-12-08': 210 }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const historyOf = (days: readonly string[]) => () =>
  json({
    ticker: 'AAPL',
    resultsCount: days.length,
    results: days.map((day) => ({ t: stamp(day), o: 1, h: 1, l: 1, c: AAPL_CLOSE[day] ?? 1, v: 1 })),
  })

/** The proxy's answer for the pair (date, prevDate). */
const pairOf = (date: string, prevDate: string) => () =>
  json({
    v: 2,
    date,
    prevDate,
    tickers: ['AAPL', 'MSFT'],
    close: [AAPL_CLOSE[date], 400],
    volume: [50_000_000, 20_000_000],
    prevClose: [AAPL_CLOSE[prevDate], 390],
  })

const notPublished = (date: string) => () => json({ error: 'not_published', date }, 404)

/** Answers by the decoded `path` param, as the proxy sees it; anything unplanned is a 500. */
let routes: Map<string, () => Response | Promise<Response>>
let fetchMock: ReturnType<typeof vi.fn>

const pathOf = (url: unknown) => {
  const raw = String(url)
  return decodeURIComponent(raw.slice(raw.indexOf('path=') + 'path='.length))
}
const requested = () => fetchMock.mock.calls.map((call) => pathOf(call[0]))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** The rejection of `promise`, or a failure if it resolves. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

/** Lets fake time run (rate-limit pauses, a slow provider) until `promise` settles. */
async function settle<T>(promise: Promise<T>): Promise<PromiseSettledResult<T>> {
  let outcome: PromiseSettledResult<T> | undefined
  promise.then(
    (value) => (outcome = { status: 'fulfilled', value }),
    (reason: unknown) => (outcome = { status: 'rejected', reason }),
  )
  for (let waited = 0; !outcome && waited < 10 * 60_000; waited += 250) await vi.advanceTimersByTimeAsync(250)
  if (!outcome) throw new Error('never settled')
  return outcome
}

describe('loadMarket', () => {
  beforeEach(() => {
    routes = new Map([
      [HISTORY, historyOf(SESSIONS)],
      [pairPath(D, P), pairOf(D, P)],
      [pairPath(P, P1), pairOf(P, P1)],
    ])
    fetchMock = vi.fn(async (url: unknown) => (await routes.get(pathOf(url))?.()) ?? json({ error: 'unexpected' }, 500))
    vi.stubGlobal('fetch', fetchMock)
  })

  it('uses the calendar stock the app opens on', async () => {
    const { CALENDAR_SYMBOL } = await load()
    const { DEFAULT_SYMBOL } = await import('../constants')
    expect(CALENDAR_SYMBOL).toBe(DEFAULT_SYMBOL)
  })

  it('a cold load costs the calendar and ONE pair request, nothing else', async () => {
    const { loadMarket } = await load()
    const { market, expected } = await loadMarket(NOW)
    expect(requested()).toEqual([HISTORY, pairPath(D, P)])
    expect(market.date).toBe(D)
    expect(market.prevDate).toBe(P)
    expect(expected).toBe(D)
    expect(market.demo).toBe(false)
    expect(market.move('AAPL')).toMatchObject({ close: 210, prevClose: 200, change: 10, changePct: 5 })
  })

  it('counts the pair as the two upstream calls it is, so the sparklines after it still leave one of the five', async () => {
    // The proxy fetches both days of the pair: a cold load spends three of the
    // provider's five calls a minute (history, D, P), not two.
    const sparkline = (symbol: string) => historyPath(symbol, NOW)
    for (const symbol of ['MSFT', 'NVDA']) routes.set(sparkline(symbol), historyOf(SESSIONS))
    const { loadMarket, massiveGet } = await load()
    await loadMarket(NOW)
    const rows = Promise.all(['MSFT', 'NVDA'].map((symbol) => massiveGet(sparkline(symbol), { priority: 'low' })))
    await vi.advanceTimersByTimeAsync(0)
    expect(requested()).toEqual([HISTORY, pairPath(D, P), sparkline('MSFT')])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(requested()).toEqual([HISTORY, pairPath(D, P), sparkline('MSFT'), sparkline('NVDA')])
    await rows
  })

  it("shares the main panel's history request instead of making its own", async () => {
    const { loadMarket, massiveGet } = await load()
    const panel = massiveGet(HISTORY) // the main panel opens on AAPL first
    const [, { market }] = await Promise.all([panel, loadMarket(NOW)])
    expect(market.date).toBe(D)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a second load within 10 minutes is served from the cache', async () => {
    const { loadMarket } = await load()
    const first = await loadMarket(NOW)
    vi.advanceTimersByTime(9 * 60_000)
    const second = await loadMarket(NOW)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(second.market.moves()).toEqual(first.market.moves())
    expect(second.expected).toBe(first.expected)
  })

  it("serves a tab's expired copy when the refresh fails: a whole pair, labelled with its own dates", async () => {
    const { loadMarket } = await load()
    await loadMarket(NOW)
    vi.advanceTimersByTime(11 * 60_000)
    routes.set(pairPath(D, P), () => json({ error: 'upstream_invalid' }, 502))
    const { market } = await loadMarket(NOW)
    expect(requested()).toEqual([HISTORY, pairPath(D, P), HISTORY, pairPath(D, P)])
    expect(market).toMatchObject({ date: D, prevDate: P })
    expect(market.move('AAPL')).toMatchObject({ close: 210, prevClose: 200 })
  })

  it('steps back to the pair before when the newest day is not published yet (404)', async () => {
    // The proxy also answers this when the provider refuses the newest day with
    // a 403, so that case arrives here as this same 404 (see the end-to-end test).
    routes.set(pairPath(D, P), notPublished(D))
    const { loadMarket } = await load()
    const { market, expected } = await loadMarket(NOW)
    expect(requested()).toEqual([HISTORY, pairPath(D, P), pairPath(P, P1)])
    expect(market.date).toBe(P)
    expect(market.prevDate).toBe(P1)
    expect(expected).toBe(D)
    expect(market.move('AAPL')).toMatchObject({ close: 200, prevClose: 195, change: 5 })
  })

  it('cannot step back with only two sessions, and says why', async () => {
    routes.set(HISTORY, historyOf([P, D]))
    routes.set(pairPath(D, P), notPublished(D))
    const { loadMarket, MassiveError } = await load()
    const error = await rejectionOf(loadMarket(NOW))
    expect(error).toBeInstanceOf(MassiveError)
    expect(error).toMatchObject({ status: 404, code: 'not_published' })
    expect(requested()).toEqual([HISTORY, pairPath(D, P)])
  })

  it.each([
    ['any other 404', () => json({ error: 'request_failed' }, 404), { status: 404, code: 'request_failed' }],
    // The proxy turns a 403 on the newest day into the 404 above, so a bare 403
    // means the older day was refused, or the proxy refused the request itself:
    // neither is a day "not in yet".
    [
      'the older day refused by the provider (403, passed through)',
      () => json({ status: 'NOT_AUTHORIZED', message: "Your plan doesn't include this data timeframe" }, 403),
      { status: 403, code: 'request_failed' },
    ],
    ["the proxy's own cross_site (403)", () => json({ error: 'cross_site' }, 403), { status: 403, code: 'cross_site' }],
    ['an incomplete previous session (502)', () => json({ error: 'upstream_invalid' }, 502), { status: 502 }],
    ['a server error (500)', () => json({ error: 'boom' }, 500), { status: 500 }],
    ['a pair answered for other sessions', pairOf(P, P1), { name: 'MarketDataError', reason: 'malformed' }],
    [
      'the one-day wire of the old design',
      () => json({ v: 1, date: D, tickers: ['AAPL'], close: [210], volume: [1] }),
      { name: 'MarketDataError', reason: 'malformed' },
    ],
  ])('does not step back for %s, and reports it as it is', async (_label, answer, expected) => {
    routes.set(pairPath(D, P), answer)
    const { loadMarket, classifyFailure } = await load()
    const error = await rejectionOf(loadMarket(NOW))
    expect(error).toMatchObject(expected)
    expect(classifyFailure(error)).toBe('unavailable')
    expect(requested()).toEqual([HISTORY, pairPath(D, P)])
  })

  it('reports a rate limit as one, without stepping back to spend more calls', async () => {
    routes.set(pairPath(D, P), () => json({ error: 'limit' }, 429))
    const { loadMarket, RateLimitedError, classifyFailure } = await load()
    const outcome = await settle(loadMarket(NOW))
    expect(outcome.status).toBe('rejected')
    const error = outcome.status === 'rejected' ? outcome.reason : null
    expect(error).toBeInstanceOf(RateLimitedError)
    expect(classifyFailure(error)).toBe('rate-limited')
    // The queue's default: one attempt and four retries, every one of them the whole pair.
    expect(requested()).toEqual([HISTORY, ...Array(5).fill(pairPath(D, P))])
  })

  it('without options, a 429 on the calendar is retried with the queue default', async () => {
    let historyCalls = 0
    routes.set(HISTORY, () => (++historyCalls === 1 ? json({ error: 'limit' }, 429) : historyOf(SESSIONS)()))
    const { loadMarket } = await load()
    const outcome = await settle(loadMarket(NOW))
    expect(outcome.status === 'fulfilled' && outcome.value.market.date).toBe(D)
    expect(requested()).toEqual([HISTORY, HISTORY, pairPath(D, P)])
  })

  it('options.rateLimitRetries reaches the calendar request: a re-check fails at its first 429', async () => {
    routes.set(HISTORY, () => json({ error: 'limit' }, 429))
    const { loadMarket, RateLimitedError } = await load()
    const started = Date.now()
    const outcome = await settle(loadMarket(NOW, undefined, { rateLimitRetries: 0 }))
    expect(outcome.status === 'rejected' && outcome.reason).toBeInstanceOf(RateLimitedError)
    expect(requested()).toEqual([HISTORY])
    // At once: no pause waited out (settle advances fake time in 250 ms steps).
    expect(Date.now() - started).toBeLessThanOrEqual(250)
  })

  it('options.rateLimitRetries reaches the pair request', async () => {
    routes.set(pairPath(D, P), () => json({ error: 'limit' }, 429))
    const { loadMarket, RateLimitedError } = await load()
    const outcome = await settle(loadMarket(NOW, undefined, { rateLimitRetries: 0 }))
    expect(outcome.status === 'rejected' && outcome.reason).toBeInstanceOf(RateLimitedError)
    expect(requested()).toEqual([HISTORY, pairPath(D, P)])
  })

  it('a re-check still waits out a 429 pause that is already running', async () => {
    const OTHER = historyPath('MSFT', NOW)
    routes.set(OTHER, () => json({ error: 'limit' }, 429))
    const { loadMarket, massiveGet, RateLimitedError } = await load()
    // Something else in the tab was just rate-limited: the queue pauses 15 s.
    await expect(massiveGet(OTHER, { rateLimitRetries: 0 })).rejects.toBeInstanceOf(RateLimitedError)
    const recheck = loadMarket(NOW, undefined, { rateLimitRetries: 0 })
    await vi.advanceTimersByTimeAsync(14_900)
    expect(requested()).toEqual([OTHER])
    const outcome = await settle(recheck)
    expect(outcome.status === 'fulfilled' && outcome.value.market.date).toBe(D)
    expect(requested()).toEqual([OTHER, HISTORY, pairPath(D, P)])
  })

  it("the trade-off: the main panel's AAPL request, joining a re-check's calendar request in flight, fails fast too", async () => {
    routes.set(HISTORY, () => json({ error: 'limit' }, 429))
    const { loadMarket, massiveGet, RateLimitedError } = await load()
    const recheck = loadMarket(NOW, undefined, { rateLimitRetries: 0 })
    const panel = massiveGet(HISTORY) // asks for the queue's default retries, but joins the request in flight
    const outcome = await settle(Promise.allSettled([recheck, panel]))
    const [checked, shown] = outcome.status === 'fulfilled' ? outcome.value : []
    expect(checked?.status === 'rejected' && checked.reason).toBeInstanceOf(RateLimitedError)
    expect(shown?.status === 'rejected' && shown.reason).toBeInstanceOf(RateLimitedError)
    expect(requested()).toEqual([HISTORY])
  })

  it('options.rateLimitRetries reaches the step-back pair too', async () => {
    routes.set(pairPath(D, P), notPublished(D))
    routes.set(pairPath(P, P1), () => json({ error: 'limit' }, 429))
    const { loadMarket, RateLimitedError } = await load()
    const outcome = await settle(loadMarket(NOW, undefined, { rateLimitRetries: 0 }))
    expect(outcome.status === 'rejected' && outcome.reason).toBeInstanceOf(RateLimitedError)
    expect(requested()).toEqual([HISTORY, pairPath(D, P), pairPath(P, P1)])
  })

  it('with no API key, rejects as demo before asking for the market', async () => {
    routes.set(HISTORY, () => json({ error: 'no_api_key' }, 503))
    const { loadMarket, classifyFailure } = await load()
    const error = await rejectionOf(loadMarket(NOW))
    expect(classifyFailure(error)).toBe('demo')
    expect(requested()).toEqual([HISTORY])
  })

  it('needs two sessions in the calendar', async () => {
    routes.set(HISTORY, historyOf([D]))
    const { loadMarket, MarketDataError, classifyFailure } = await load()
    const error = await rejectionOf(loadMarket(NOW))
    expect(error).toBeInstanceOf(MarketDataError)
    expect(error).toMatchObject({ reason: 'no-sessions' })
    expect(classifyFailure(error)).toBe('unavailable')
    expect(requested()).toEqual([HISTORY])
  })

  it('aborting while the pair is in flight rejects as an abort and never steps back', async () => {
    routes.set(pairPath(D, P), () => new Promise<Response>(() => {}))
    const { loadMarket, isAbort } = await load()
    const controller = new AbortController()
    const settled = rejectionOf(loadMarket(NOW, controller.signal))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    controller.abort()
    expect(isAbort(await settled)).toBe(true)
    expect(requested()).toEqual([HISTORY, pairPath(D, P)])
  })

  it('an already-aborted load rejects as an abort and costs nothing', async () => {
    const { loadMarket, isAbort } = await load()
    const controller = new AbortController()
    controller.abort()
    const error = await rejectionOf(loadMarket(NOW, controller.signal))
    expect(isAbort(error)).toBe(true)
    expect(error).toMatchObject({ name: 'AbortError' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ── End to end ────────────────────────────────────────────────────────────────
// Visitors (fresh tabs) load the market through an edge cache that honours
// s-maxage (for any status), in front of the real proxy, in front of a provider
// that rewrites past closes when a split is adjusted. The visitors' own
// requests are never spelled out, only what the provider was asked for and what
// the visitors saw, so these hold whatever shape the request takes.

describe('end to end: visitors, an edge cache, the proxy and a provider that adjusts for splits', () => {
  const UPSTREAM = 'https://provider.test'
  const STOCKS = '/v2/aggs/grouped/locale/us/market/stocks/'
  /** Enough valid rows for a published day; the test's own stocks come on top. */
  const FILLER = Array.from({ length: MIN_ROWS_FOR_FINAL }, (_, i) => ({
    T: `F${String(i).padStart(4, '0')}`,
    c: 10,
    v: 1_000_000,
  }))

  interface Provider {
    /** AAPL's sessions, which the app reads as the trading calendar. */
    calendar: string[]
    /** Each published day's closes by symbol, on the provider's CURRENT adjustment basis. */
    closes: Record<string, Record<string, number>>
    /** A status the provider answers for a day instead of its data. */
    refuse: Record<string, number>
    /** How long the provider takes to answer for a day, in ms. */
    latency: Record<string, number>
  }
  let world: Provider
  /** The grouped days the provider was asked for, in order: each one a paid call. */
  let paid: string[]
  /** Answers kept by full request URL until their s-maxage runs out. */
  let edge: Map<string, { status: number; body: string; until: number }>
  /** The only statuses Vercel's CDN stores, whatever the Cache-Control says (its "cacheable response criteria"). */
  const EDGE_CACHEABLE = new Set([200, 404, 410, 301, 302, 307, 308])

  async function providerAnswers(url: URL): Promise<Response> {
    if (!url.pathname.startsWith(STOCKS)) {
      return json({
        ticker: 'AAPL',
        resultsCount: world.calendar.length,
        results: world.calendar.map((day) => ({ t: stamp(day), o: 1, h: 1, l: 1, c: 1, v: 1 })),
      })
    }
    const day = url.pathname.slice(STOCKS.length)
    paid.push(day)
    const latency = world.latency[day]
    if (latency) await new Promise((resolve) => setTimeout(resolve, latency))
    if (world.refuse[day]) return json({ status: 'ERROR' }, world.refuse[day])
    const closes = world.closes[day]
    const results = closes ? [...Object.entries(closes).map(([T, c]) => ({ T, c, v: 1_000_000 })), ...FILLER] : []
    return json({ status: 'OK', adjusted: true, resultsCount: results.length, results })
  }

  async function edgeAnswers(url: URL): Promise<Response> {
    const key = url.pathname + url.search
    const kept = edge.get(key)
    if (kept && Date.now() < kept.until) {
      return new Response(kept.body, { status: kept.status, headers: { 'x-vercel-cache': 'HIT' } })
    }
    const result = await proxyMassive(url.searchParams.get('path') ?? '', 'test-key', UPSTREAM, 'same-origin')
    const maxAge = /^public, s-maxage=(\d+)/.exec(result.cacheControl)
    if (maxAge && EDGE_CACHEABLE.has(result.status)) {
      edge.set(key, { status: result.status, body: result.body, until: Date.now() + Number(maxAge[1]) * 1000 })
    }
    return new Response(result.body, { status: result.status, headers: { 'x-vercel-cache': 'MISS' } })
  }

  beforeEach(() => {
    paid = []
    edge = new Map()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input), 'https://app.test')
        return url.origin === UPSTREAM ? providerAnswers(url) : edgeAnswers(url)
      }),
    )
  })

  /** A new visitor: a fresh tab, with an empty cache and its own queue. */
  async function visit(): Promise<PromiseSettledResult<MarketLoad>> {
    const { loadMarket } = await load()
    return settle(loadMarket(Date.now()))
  }

  /** `symbol`'s move in a load that must have succeeded. */
  function moveOf(outcome: PromiseSettledResult<MarketLoad>, symbol: string) {
    if (outcome.status === 'rejected') throw outcome.reason
    return outcome.value.market.move(symbol)
  }

  const CALENDAR = ['2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09']

  it('a cold pair costs two calls, newest first; a newest day not yet published costs one', async () => {
    world = { calendar: CALENDAR, closes: { '2026-12-09': { S: 11 }, '2026-12-08': { S: 10 } }, refuse: {}, latency: {} }
    vi.setSystemTime(Date.UTC(2026, 11, 10, 1)) // Wed 9 Dec, 20:00 in New York
    expect(moveOf(await visit(), 'S')?.changePct).toBeCloseTo(10, 6)
    expect(paid).toEqual(['2026-12-09', '2026-12-08'])

    paid = []
    edge.clear()
    world = { ...world, closes: { '2026-12-08': { S: 10 }, '2026-12-07': { S: 8 } } }
    const late = await visit()
    expect(late.status === 'fulfilled' && late.value.market.date).toBe('2026-12-08')
    expect(paid).toEqual(['2026-12-09', '2026-12-08', '2026-12-07'])
  })

  it('a pair whose older day was rate-limited leaves no half behind for a later visitor to join across a split', async () => {
    // Findings 5 and 12.
    world = {
      calendar: CALENDAR,
      closes: { '2026-12-09': { SPLT: 1010 }, '2026-12-08': { SPLT: 1000 } },
      refuse: { '2026-12-08': 429 }, // other visitors spent the minute
      latency: {},
    }
    vi.setSystemTime(Date.UTC(2026, 11, 10, 1, 30)) // Wed 9 Dec, 20:30 in New York
    expect((await visit()).status).toBe('rejected')

    // Overnight, a 10:1 split: the provider rewrites every earlier close.
    world = { ...world, closes: { '2026-12-09': { SPLT: 101 }, '2026-12-08': { SPLT: 100 } }, refuse: {} }
    // Thu 10 Dec, noon: Thursday has not closed, so Wednesday is still the newest session.
    vi.setSystemTime(Date.UTC(2026, 11, 10, 17))
    expect(moveOf(await visit(), 'SPLT')?.changePct).toBeCloseTo(1, 6)
  })

  it('a pair requested before its newest day is published plants nothing for later visitors', async () => {
    // Finding 11.
    world = { calendar: CALENDAR, closes: { '2026-12-09': { SPLT: 1000 }, '2026-12-08': { SPLT: 990 } }, refuse: {}, latency: {} }
    vi.setSystemTime(Date.UTC(2026, 11, 10, 2)) // Wed 9 Dec, 21:00 in New York
    // A script outside a browser asks ahead of time for every spelling that
    // could fill a part of Thursday's pair.
    for (const path of [
      `${STOCKS}2026-12-09?adjusted=true&include_otc=false&asof=2026-12-10`,
      `${STOCKS}2026-12-10?adjusted=true&include_otc=false&asof=2026-12-10`,
      `${STOCKS}2026-12-10?adjusted=true&include_otc=false&prev=2026-12-09`,
    ]) {
      await fetch(`/api/massive?path=${encodeURIComponent(path)}`)
    }

    // Thursday: a 10:1 split rewrites the past before the open, and Thursday's
    // closes are published after the close.
    world = {
      ...world,
      calendar: [...CALENDAR, '2026-12-10'],
      closes: { '2026-12-10': { SPLT: 101 }, '2026-12-09': { SPLT: 100 }, '2026-12-08': { SPLT: 99 } },
    }
    vi.setSystemTime(Date.UTC(2026, 11, 11, 1, 30)) // Thu 10 Dec, 20:30 in New York
    const outcome = await visit()
    expect(outcome.status === 'fulfilled' && outcome.value.market.date).toBe('2026-12-10')
    expect(moveOf(outcome, 'SPLT')?.changePct).toBeCloseTo(1, 6)
  })

  it('the two days of a pair expire together, so a refill never joins a fresh day to a cached one', async () => {
    // Finding 1. The previous day is slow to come back, so under one entry per
    // day it would be stored, and expire, 3 s after the newest.
    world = {
      calendar: CALENDAR,
      closes: { '2026-12-09': { SPLT: 1010 }, '2026-12-08': { SPLT: 1000 } },
      refuse: {},
      latency: { '2026-12-08': 3_000 },
    }
    const filled = Date.UTC(2026, 11, 10, 1) // Wed 9 Dec, 20:00 in New York
    vi.setSystemTime(filled)
    expect(moveOf(await visit(), 'SPLT')?.changePct).toBeCloseTo(1, 6)

    // A 10:1 split is adjusted. Thursday's closes are late, so Wednesday stays the newest session.
    world = { ...world, closes: { '2026-12-09': { SPLT: 101 }, '2026-12-08': { SPLT: 100 } } }
    // One day and one second after the fill.
    vi.setSystemTime(filled + 86_401_000)
    expect(moveOf(await visit(), 'SPLT')?.changePct).toBeCloseTo(1, 6)
  })

  it("a tab's expired copy, served when the refresh fails, is a whole pair on one basis", async () => {
    // The client half of finding 9.
    world = {
      calendar: ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'],
      closes: { '2026-12-08': { S: 100 }, '2026-12-07': { S: 98 } },
      refuse: {},
      latency: {},
    }
    vi.setSystemTime(Date.UTC(2026, 11, 9, 1)) // Tue 8 Dec, 20:00 in New York
    const { loadMarket } = await load() // one tab throughout
    expect(moveOf(await settle(loadMarket(Date.now())), 'S')).toMatchObject({ close: 100, prevClose: 98 })

    // 26 hours later, same tab: a 2:1 split has been adjusted, Wednesday is
    // late, and Monday's day is rate-limited.
    world = { ...world, closes: { '2026-12-08': { S: 50 }, '2026-12-07': { S: 49 } }, refuse: { '2026-12-07': 429 } }
    vi.setSystemTime(Date.UTC(2026, 11, 10, 3))
    const again = await settle(loadMarket(Date.now()))
    // Not a fresh 50 against an expired 98 (-49%): the earlier pair, whole, with its own dates.
    expect(again.status === 'fulfilled' && again.value.market).toMatchObject({ date: '2026-12-08', prevDate: '2026-12-07' })
    expect(moveOf(again, 'S')).toMatchObject({ close: 100, prevClose: 98 })
  })

  it('a newest day the provider refuses (403) is held a minute: six visitors cost one call for it', async () => {
    // Finding 7.
    world = {
      calendar: ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'],
      closes: { '2026-12-07': { S: 98 }, '2026-12-04': { S: 97 } },
      refuse: { '2026-12-08': 403 },
      latency: {},
    }
    const start = Date.UTC(2026, 11, 9, 1) // Tue 8 Dec, 20:00 in New York
    for (let visitor = 0; visitor < 6; visitor += 1) {
      vi.setSystemTime(start + visitor * 9_000)
      const outcome = await visit()
      expect(outcome.status === 'fulfilled' && outcome.value.market.date).toBe('2026-12-07') // stepped back
    }
    expect(paid).toEqual(['2026-12-08', '2026-12-07', '2026-12-04'])
  })

  it('an older day the provider refuses (403) is reported as it is, after two calls: no step back', async () => {
    // The newest day is published, so stepping back would say its closes are
    // not in yet, which is false, and ask for the refused day again.
    world = {
      calendar: ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'],
      closes: { '2026-12-08': { S: 100 }, '2026-12-07': { S: 98 }, '2026-12-04': { S: 97 } },
      refuse: { '2026-12-07': 403 },
      latency: {},
    }
    vi.setSystemTime(Date.UTC(2026, 11, 9, 1)) // Tue 8 Dec, 20:00 in New York
    const outcome = await visit()
    expect(outcome.status === 'rejected' && outcome.reason).toMatchObject({ status: 403 })
    expect(paid).toEqual(['2026-12-08', '2026-12-07'])
  })
})
