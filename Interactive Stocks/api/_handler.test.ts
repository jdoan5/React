import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HISTORY_CACHE, PENDING_CACHE, pairCache, proxyMassive, upstreamPaths } from './_handler'
import { historyPath } from '../src/lib/series'
import { pairPath, parseMarketPair } from '../src/lib/market'

const BASE = 'https://api.massive.com'
const KEY = 'test-key-123'
const HISTORY = '/v2/aggs/ticker/AAPL/range/1/day/2024-12-09/2026-12-09?adjusted=true&sort=asc&limit=5000'
const SEARCH = '/v3/reference/tickers?search=apple&active=true&market=stocks&limit=8'

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response('{"status":"OK"}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const calledUrl = () => String(fetchMock.mock.calls[0]?.[0])

describe('the two requests the app makes are forwarded', () => {
  it('a stock history', async () => {
    expect((await proxyMassive(HISTORY, KEY, BASE)).status).toBe(200)
    expect(calledUrl()).toBe(`${BASE}${HISTORY}`)
  })

  it('a ticker with a class suffix, like BRK.B', async () => {
    const path = HISTORY.replace('AAPL', 'BRK.B')
    expect((await proxyMassive(path, KEY, BASE)).status).toBe(200)
    expect(calledUrl()).toBe(`${BASE}${path}`)
  })

  it('a search', async () => {
    expect((await proxyMassive(SEARCH, KEY, BASE)).status).toBe(200)
    expect(calledUrl()).toBe(`${BASE}${SEARCH}`)
  })

  it('a search with spaces and punctuation', async () => {
    const path = `/v3/reference/tickers?search=${encodeURIComponent('Coca-Cola & Co')}&active=true&market=stocks&limit=8`
    expect((await proxyMassive(path, KEY, BASE)).status).toBe(200)
    expect(new URL(calledUrl()).searchParams.get('search')).toBe('Coca-Cola & Co')
  })
})

describe('the paths the app really builds are accepted unchanged', () => {
  it.each([
    ['today', Date.UTC(2026, 11, 9, 15)],
    ['a two-year window spanning a leap day', Date.UTC(2025, 1, 28, 23)],
    ['just after midnight UTC', Date.UTC(2028, 2, 1, 0, 5)],
  ])('history requested %s', (_when, now) => {
    for (const symbol of ['AAPL', 'BRK.B', 'BF-B']) {
      const path = historyPath(symbol, now)
      expect(upstreamPaths(path)).toEqual([path])
    }
  })
})

describe('the API key', () => {
  it('travels in an Authorization header, never in a URL', async () => {
    await proxyMassive(HISTORY, KEY, BASE)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(calledUrl()).not.toContain(KEY)
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${KEY}`)
  })
})

describe('everything else is refused, before it costs a call', () => {
  const q = '?adjusted=true&sort=asc&limit=5000'
  it.each([
    ['dot segments', '/v2/../v1/marketstatus/now'],
    ['dot segments mid-path', '/v2/a/../../v1/open-close/AAPL/2025-12-05'],
    ['dot segments after a valid route', `/v2/aggs/ticker/AAPL/range/1/day/2024-01-01/2024-02-01/../../../../../../v1/marketstatus/now${q}`],
    ['percent-encoded dots', '/v3/./%2e%2e/vX/reference/financials?ticker=AAPL'],
    ['an encoded slash', '/v2%2F..%2Fv1/marketstatus/now'],
    ['a backslash', '/v2\\..\\v1/marketstatus/now'],
    ['protocol-relative', '//evil.example/v2/aggs'],
    ['an endpoint the app never calls', '/v2/snapshot/locale/us/markets/stocks/tickers/AAPL'],
    ['another endpoint the app never calls', '/v3/reference/dividends?ticker=AAPL'],
    ['a different bar size', `/v2/aggs/ticker/AAPL/range/1/minute/2024-12-09/2026-12-09${q}`],
    ['an extra query parameter', `${HISTORY}&apiKey=attacker`],
    ['a parameter with another value', HISTORY.replace('limit=5000', 'limit=4999')],
    ['a missing parameter', '/v2/aggs/ticker/AAPL/range/1/day/2024-12-09/2026-12-09?adjusted=true&sort=asc'],
    ['a repeated parameter', `${HISTORY}&limit=5000`],
    ['a date that does not exist', `/v2/aggs/ticker/AAPL/range/1/day/2024-02-30/2026-12-09${q}`],
    ['dates in the wrong order', `/v2/aggs/ticker/AAPL/range/1/day/2026-12-09/2024-12-09${q}`],
    ['more history than the plan has', `/v2/aggs/ticker/AAPL/range/1/day/2020-01-01/2026-12-09${q}`],
    ['an odd ticker', `/v2/aggs/ticker/aapl;x/range/1/day/2024-12-09/2026-12-09${q}`],
    ['an empty search', '/v3/reference/tickers?search=&active=true&market=stocks&limit=8'],
    ['an overlong search', `/v3/reference/tickers?search=${'a'.repeat(65)}&active=true&market=stocks&limit=8`],
    ['a fragment', `${HISTORY}#x`],
    ['nothing at all', ''],
  ])('%s', async (_why, path) => {
    const result = await proxyMassive(path, KEY, BASE)
    expect(result.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('requests another website triggers', () => {
  it.each([['cross-site'], ['same-site']])(
    'Sec-Fetch-Site %s is refused — a page elsewhere could otherwise spend the shared quota',
    async (site) => {
      const result = await proxyMassive(HISTORY, KEY, BASE, site)
      expect(result.status).toBe(403)
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it.each([['same-origin'], ['none'], [null]])('Sec-Fetch-Site %s is allowed', async (site) => {
    expect((await proxyMassive(HISTORY, KEY, BASE, site)).status).toBe(200)
  })
})

describe('with no key configured', () => {
  it('answers no_api_key, so the app can run its labelled demo', async () => {
    const result = await proxyMassive(HISTORY, undefined, BASE)
    expect(result.status).toBe(503)
    expect(JSON.parse(result.body)).toEqual({ error: 'no_api_key' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('still refuses a bad path first', async () => {
    expect((await proxyMassive('/v2/../v1/x', undefined, BASE)).status).toBe(400)
  })
})

// ── The market pair ───────────────────────────────────────────────────────────

const D = '2026-12-08' // a Tuesday: the pair's newest session
const P = '2026-12-07' // the Monday before it
const STOCKS = '/v2/aggs/grouped/locale/us/market/stocks/'
/** The app's pair request, spelled out so that a change to pairPath must change this test too. */
const PAIR = `${STOCKS}${D}?adjusted=true&include_otc=false&prev=${P}`
const pairQuery = (query: string, day = D) => `${STOCKS}${day}?${query}`
/** The upstream request for one grouped day. The provider never sees `prev`. */
const dayUpstream = (day: string) => `${STOCKS}${day}?adjusted=true&include_otc=false`
/** 20:00 in New York on Wed 9 Dec 2026: twelve hours before the next 08:00. */
const EVENING = Date.UTC(2026, 11, 10, 1)

/** `count` valid rows shaped as massive.com sends them, with distinct symbols. */
function rows(count: number, from = 0) {
  return Array.from({ length: count }, (_, i) => ({
    T: `S${String(from + i).padStart(5, '0')}`,
    o: 20,
    h: 21,
    l: 19,
    c: 20 + (i % 50) / 10,
    v: 10_000 + i,
    vw: 20.1,
    n: 150,
    t: Date.UTC(2026, 11, 8, 21),
  }))
}

/** A grouped-daily body; with no `results` key at all when `results` is undefined. */
function dayBody(results?: unknown[]): string {
  const head = { status: 'DELAYED', adjusted: true, queryCount: results?.length ?? 0, resultsCount: results?.length ?? 0 }
  return JSON.stringify(results === undefined ? head : { ...head, results })
}

const published = () => dayBody(rows(1200))
const RATE_LIMITED = { status: 429, body: '{"status":"ERROR","error":"You\'ve exceeded the maximum requests per minute"}' }
const OUTSIDE_PLAN = {
  status: 403,
  body: JSON.stringify({ status: 'NOT_AUTHORIZED', message: "Your plan doesn't include this data timeframe" }),
}
const SERVER_ERROR = { status: 500, body: '{"status":"ERROR"}' }

type Answer = string | { readonly status: number; readonly body: string } | Error

/** The provider answers each grouped day from `answers`; a day it has no answer for is a 500. */
function provider(answers: Record<string, Answer>) {
  fetchMock.mockImplementation(async (url: unknown) => {
    const answer = answers[new URL(String(url)).pathname.slice(STOCKS.length)]
    if (answer instanceof Error) throw answer
    if (answer === undefined) return new Response(SERVER_ERROR.body, { status: 500 })
    return typeof answer === 'string' ? new Response(answer) : new Response(answer.body, { status: answer.status })
  })
}

/** The grouped days the provider was asked for, in order. */
const daysFetched = () => fetchMock.mock.calls.map((call) => new URL(String(call[0])).pathname.slice(STOCKS.length))

describe('a pair is forwarded as its two grouped days, newest first, each without prev', () => {
  beforeEach(() => provider({ [D]: published(), [P]: published() }))

  it('the newest session, then the one before it', async () => {
    expect((await proxyMassive(PAIR, KEY, BASE)).status).toBe(200)
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      `${BASE}${dayUpstream(D)}`,
      `${BASE}${dayUpstream(P)}`,
    ])
  })

  it('with the key in an Authorization header on both calls, never in a URL', async () => {
    await proxyMassive(PAIR, KEY, BASE)
    for (const [url, init] of fetchMock.mock.calls as [unknown, RequestInit][]) {
      expect(String(url)).not.toContain(KEY)
      expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${KEY}`)
    }
  })

  it('with its parameters in another order, rebuilt in the one canonical order', async () => {
    const reordered = pairQuery(`prev=${P}&include_otc=false&adjusted=true`)
    expect((await proxyMassive(reordered, KEY, BASE)).status).toBe(200)
    expect(upstreamPaths(reordered)).toEqual([dayUpstream(D), dayUpstream(P)])
  })
})

describe("the client's spelling of the pair (src/lib/market.ts)", () => {
  it('is this one spelling', () => {
    expect(pairPath(D, P)).toBe(PAIR)
  })

  it.each([
    ['two consecutive weekdays', '2026-12-08', '2026-12-07'],
    ['a Monday and the Friday before it', '2026-12-07', '2026-12-04'],
    ['a pair across Thanksgiving', '2026-11-27', '2026-11-25'],
    ['a leap day as the newest session', '2028-02-29', '2028-02-28'],
    ['a leap day as the previous session', '2028-03-01', '2028-02-29'],
    ['sessions two weeks apart, the widest accepted', '2026-12-21', '2026-12-07'],
  ])('is accepted for %s: the newest day upstream, then the previous', (_what, day, prev) => {
    expect(upstreamPaths(pairPath(day, prev))).toEqual([dayUpstream(day), dayUpstream(prev)])
  })

  it.each([
    ['the same session twice', '2026-12-08', '2026-12-08'],
    ['a previous session after the newest', '2026-12-07', '2026-12-08'],
    ['sessions fifteen days apart', '2026-12-22', '2026-12-07'],
    ['a newest session on a Saturday', '2026-12-12', '2026-12-11'],
    ['a newest session on a Sunday', '2026-12-13', '2026-12-11'],
    ['a previous session on a Saturday', '2026-12-14', '2026-12-12'],
    ['a previous session on a Sunday', '2026-12-14', '2026-12-13'],
    ['a previous session without dashes', '2026-12-08', '20261207'],
    ['a previous session without zero padding', '2026-12-08', '2026-12-7'],
    ['a previous session that does not exist', '2026-03-02', '2026-02-30'],
    ['a newest session that does not exist', '2026-02-30', '2026-02-27'],
  ])('is refused for %s', (_why, day, prev) => {
    expect(upstreamPaths(pairPath(day, prev))).toBeNull()
  })

  it("is answered with a body the client's parser accepts", async () => {
    provider({ [D]: published(), [P]: published() })
    const result = await proxyMassive(pairPath(D, P), KEY, BASE)
    expect(result.status).toBe(200)
    const market = parseMarketPair(JSON.parse(result.body), D, P)
    expect(market.size).toBe(1200)
    expect(market.move('S00001')).toMatchObject({ close: 20.1, prevClose: 20.1, change: 0 })
  })
})

describe('anything but the pair request the app makes is refused, before it costs a call', () => {
  const Q = 'adjusted=true&include_otc=false'
  it.each([
    ['asof instead of prev (the old per-day request)', pairQuery(`${Q}&asof=${D}`)],
    ["the old request for a pair's older day", pairQuery(`${Q}&asof=${D}`, P)],
    ['asof as well as prev', `${PAIR}&asof=${D}`],
    ['no prev (the upstream path itself)', dayUpstream(D)],
    ['an empty prev', pairQuery(`${Q}&prev=`)],
    ['prev twice', `${PAIR}&prev=${P}`],
    ['prev twice with different values', `${PAIR}&prev=2026-12-04`],
    ['unadjusted closes', pairQuery(`adjusted=false&include_otc=false&prev=${P}`)],
    ['OTC included', pairQuery(`adjusted=true&include_otc=true&prev=${P}`)],
    ['include_otc left to the default', pairQuery(`adjusted=true&prev=${P}`)],
    ['a repeated parameter', pairQuery(`adjusted=true&${Q}&prev=${P}`)],
    ['an extra parameter', `${PAIR}&sort=asc`],
    ['the API key as a parameter', `${PAIR}&apiKey=x`],
    ['a previous session equal to the newest', pairQuery(`${Q}&prev=${D}`)],
    ['a previous session after the newest', pairQuery(`${Q}&prev=2026-12-09`)],
    ['sessions fifteen days apart', pairQuery(`${Q}&prev=2026-12-07`, '2026-12-22')],
    ['a Saturday', pairQuery(`${Q}&prev=2026-12-11`, '2026-12-12')],
    ['a Sunday', pairQuery(`${Q}&prev=2026-12-11`, '2026-12-13')],
    ['a previous session on a Sunday', pairQuery(`${Q}&prev=2026-12-13`, '2026-12-14')],
    ['a malformed prev', pairQuery(`${Q}&prev=2026-12-7`)],
    ['a date that does not exist', pairQuery(`${Q}&prev=2026-02-27`, '2026-02-30')],
    ['a date without dashes', pairQuery(`${Q}&prev=${P}`, '20261208')],
    ['a trailing slash', `${STOCKS}${D}/?${Q}&prev=${P}`],
    ['another locale', PAIR.replace('/us/', '/global/')],
    ['another market', PAIR.replace('/stocks/', '/crypto/')],
    ['dot segments after the pair route', `${STOCKS}../../../../v1/marketstatus/now`],
    ['an encoded slash', `${STOCKS}${D}%2F..%2F..%2Fcrypto?${Q}&prev=${P}`],
  ])('%s', async (_why, path) => {
    const result = await proxyMassive(path, KEY, BASE)
    expect(result).toMatchObject({ status: 400, cacheControl: 'no-store' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('the pair request goes through the same checks, in the same order', () => {
  it('an invalid one from another website is refused as invalid', async () => {
    const result = await proxyMassive(pairQuery(`adjusted=false&include_otc=false&prev=${P}`), KEY, BASE, 'cross-site')
    expect(result.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a valid one from another website is refused before it costs a call', async () => {
    const result = await proxyMassive(PAIR, KEY, BASE, 'cross-site')
    expect(result).toMatchObject({ status: 403, cacheControl: 'no-store' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a valid one with no key configured answers no_api_key without a call', async () => {
    const result = await proxyMassive(PAIR, undefined, BASE)
    expect(result.status).toBe(503)
    expect(JSON.parse(result.body)).toEqual({ error: 'no_api_key' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('what the app gets back for a pair', () => {
  it('both days published: 200, the joined pair, kept at the edge until 08:00 in New York plus the jitter', async () => {
    provider({ [D]: published(), [P]: published() })
    const result = await proxyMassive(PAIR, KEY, BASE, null, EVENING, 1800)
    expect(result.status).toBe(200)
    expect(result.cacheControl).toBe(pairCache(EVENING, 1800))
    expect(result.cacheControl).toBe('public, s-maxage=45000') // until 08:30:00
    const wire = JSON.parse(result.body)
    expect(wire).toMatchObject({ v: 2, date: D, prevDate: P })
    expect(wire.tickers).toHaveLength(1200)
    expect(daysFetched()).toEqual([D, P])
  })

  it.each([
    ['07:59:30, jitter 0: at least a minute', Date.UTC(2026, 11, 9, 12, 59, 30), 0, 'public, s-maxage=60'],
    ['08:00:00, jitter 0: until the next morning', Date.UTC(2026, 11, 9, 13), 0, 'public, s-maxage=86400'],
    ['20:00, jitter 3599: until 08:59:59', EVENING, 3599, 'public, s-maxage=46799'],
  ])('the header follows the clock and the jitter it is given: %s', async (_when, now, jitter, header) => {
    provider({ [D]: published(), [P]: published() })
    expect((await proxyMassive(PAIR, KEY, BASE, null, now, jitter)).cacheControl).toBe(header)
  })

  describe('with no clock or jitter given', () => {
    afterEach(() => vi.restoreAllMocks())

    it('reads the real clock', async () => {
      provider({ [D]: published(), [P]: published() })
      vi.spyOn(Date, 'now').mockReturnValue(EVENING)
      vi.spyOn(Math, 'random').mockReturnValue(0)
      expect((await proxyMassive(PAIR, KEY, BASE)).cacheControl).toBe('public, s-maxage=43200')
    })

    it('draws a whole-second jitter in [0, 3600) for each answer, so fills refresh at their own moments', async () => {
      provider({ [D]: published(), [P]: published() })
      const random = vi.spyOn(Math, 'random')
      const headers: string[] = []
      for (const draw of [0, 0.5, 0.9999999]) {
        random.mockReturnValueOnce(draw)
        headers.push((await proxyMassive(PAIR, KEY, BASE, null, EVENING)).cacheControl)
      }
      // 08:00:00, 08:30:00 and 08:59:59.
      expect(headers).toEqual([pairCache(EVENING, 0), pairCache(EVENING, 1800), pairCache(EVENING, 3599)])
      expect(headers).toEqual(['public, s-maxage=43200', 'public, s-maxage=45000', 'public, s-maxage=46799'])
    })
  })

  it("joins each stock to its own previous close: null when it had no row, dropped when it has none today, the first of a repeat", async () => {
    provider({
      [D]: dayBody([
        { T: 'BOTH', c: 105, v: 1_000 },
        { T: 'NEWCO', c: 20, v: 50 },
        { T: 'DUP', c: 11, v: 100 },
        { T: 'DUP', c: 99, v: 900 },
        ...rows(1200),
      ]),
      [P]: dayBody([
        { T: 'BOTH', c: 100, v: 900 },
        { T: 'GONE', c: 30, v: 10 },
        { T: 'DUP', c: 10, v: 100 },
        { T: 'DUP', c: 90, v: 900 },
        ...rows(1200),
      ]),
    })
    const market = parseMarketPair(JSON.parse((await proxyMassive(PAIR, KEY, BASE)).body), D, P)
    expect(market.move('BOTH')).toMatchObject({ close: 105, prevClose: 100, change: 5, changePct: 5 })
    expect(market.move('NEWCO')).toMatchObject({ close: 20, prevClose: null, change: null })
    expect(market.move('GONE')).toBeUndefined()
    expect(market.move('DUP')).toMatchObject({ close: 11, volume: 100, prevClose: 10 })
    expect(market.moves().filter((move) => move.symbol === 'DUP')).toHaveLength(1)
    expect(market.size).toBe(1203)
  })

  describe('the newest day', () => {
    it.each([
      ['no results at all', dayBody()],
      ['an empty results list', dayBody([])],
      ['fewer valid rows than a published day has', dayBody([...rows(999), ...rows(300, 5000).map((r) => ({ ...r, c: null }))])],
    ])('%s: 404 not_published, held a minute, for ONE upstream call', async (_what, body) => {
      provider({ [D]: body, [P]: published() })
      const result = await proxyMassive(PAIR, KEY, BASE)
      expect(result.status).toBe(404)
      expect(JSON.parse(result.body)).toEqual({ error: 'not_published', date: D })
      expect(result.cacheControl).toBe(PENDING_CACHE)
      expect(daysFetched()).toEqual([D])
    })

    it('refused by the provider (403): answered as 404 not_published, held a minute, the older day never asked for', async () => {
      // A date not yet released is refused with a 403: to the app, a day not in
      // yet. Answered as the 404, because Vercel's CDN never stores a 403, so a
      // burst of visitors costs one call instead of one each.
      provider({ [D]: OUTSIDE_PLAN, [P]: published() })
      const result = await proxyMassive(PAIR, KEY, BASE)
      expect(result).toEqual({
        status: 404,
        body: JSON.stringify({ error: 'not_published', date: D }),
        cacheControl: PENDING_CACHE,
      })
      expect(daysFetched()).toEqual([D])
    })

    it.each([
      ['a rate limit (429)', RATE_LIMITED],
      ['a server error (500)', SERVER_ERROR],
      ['a service unavailable (503)', { status: 503, body: '{"status":"ERROR"}' }],
    ])('%s: passed through, never cached, the older day never asked for', async (_what, answer) => {
      provider({ [D]: answer, [P]: published() })
      expect(await proxyMassive(PAIR, KEY, BASE)).toEqual({ status: answer.status, body: answer.body, cacheControl: 'no-store' })
      expect(daysFetched()).toEqual([D])
    })

    it.each([
      ['a body that is not JSON', 'not json'],
      ['unadjusted closes', JSON.stringify({ status: 'OK', adjusted: false, results: rows(1200) })],
    ])('%s: 502 upstream_invalid, never cached, the older day never asked for', async (_what, body) => {
      provider({ [D]: body, [P]: published() })
      const result = await proxyMassive(PAIR, KEY, BASE)
      expect(result).toEqual({ status: 502, body: JSON.stringify({ error: 'upstream_invalid' }), cacheControl: 'no-store' })
      expect(daysFetched()).toEqual([D])
    })

    it('unreachable: 502 upstream_unreachable, never cached', async () => {
      provider({ [D]: new TypeError('fetch failed'), [P]: published() })
      const result = await proxyMassive(PAIR, KEY, BASE)
      expect(result).toMatchObject({ status: 502, cacheControl: 'no-store' })
      expect(JSON.parse(result.body)).toEqual({ error: 'upstream_unreachable' })
      expect(daysFetched()).toEqual([D])
    })
  })

  describe('the previous day, once the newest is in', () => {
    it.each([
      // An older day refused is not a day "not in yet": passed on as it is and
      // never held, unlike the newest day's 403.
      ['refused by the provider (403)', OUTSIDE_PLAN],
      ['a rate limit (429)', RATE_LIMITED],
      ['a server error (500)', SERVER_ERROR],
    ])('%s: passed through, never cached', async (_what, answer) => {
      provider({ [D]: published(), [P]: answer })
      expect(await proxyMassive(PAIR, KEY, BASE)).toEqual({ status: answer.status, body: answer.body, cacheControl: 'no-store' })
      expect(daysFetched()).toEqual([D, P])
    })

    it.each([
      ['no results at all', dayBody()],
      ['fewer valid rows than a published day has', dayBody(rows(999))],
      ['a body that is not JSON', 'not json'],
    ])('%s: 502 upstream_invalid, never cached — a previous session must be complete', async (_what, body) => {
      provider({ [D]: published(), [P]: body })
      const result = await proxyMassive(PAIR, KEY, BASE)
      expect(result).toEqual({ status: 502, body: JSON.stringify({ error: 'upstream_invalid' }), cacheControl: 'no-store' })
      expect(daysFetched()).toEqual([D, P])
    })

    it('unreachable: 502 upstream_unreachable, never cached', async () => {
      provider({ [D]: published(), [P]: new TypeError('fetch failed') })
      const result = await proxyMassive(PAIR, KEY, BASE)
      expect(result).toMatchObject({ status: 502, cacheControl: 'no-store' })
      expect(JSON.parse(result.body)).toEqual({ error: 'upstream_unreachable' })
    })
  })
})

describe('the cache header on the other requests', () => {
  it('a history and a search are cached as before', async () => {
    expect(HISTORY_CACHE).toBe('public, s-maxage=900, stale-while-revalidate=86400')
    expect((await proxyMassive(HISTORY, KEY, BASE)).cacheControl).toBe(HISTORY_CACHE)
    expect((await proxyMassive(SEARCH, KEY, BASE)).cacheControl).toBe(HISTORY_CACHE)
  })

  it('a pending pair is held for one minute', () => {
    expect(PENDING_CACHE).toBe('public, s-maxage=60')
  })

  it.each([
    ['an invalid path (400)', () => proxyMassive('/v2/../v1/x', KEY, BASE)],
    ['a request from another website (403)', () => proxyMassive(HISTORY, KEY, BASE, 'cross-site')],
    ['no key configured (503)', () => proxyMassive(HISTORY, undefined, BASE)],
  ])('%s is never cached', async (_what, answer) => {
    expect((await answer()).cacheControl).toBe('no-store')
  })

  it.each([
    ['an upstream error on a history', HISTORY, SERVER_ERROR],
    ['a 403 on a history (only the newest day of a pair is held)', HISTORY, OUTSIDE_PLAN],
    ['a 403 on a search', SEARCH, OUTSIDE_PLAN],
    ['a 429 on a history', HISTORY, RATE_LIMITED],
  ])('%s is passed through, never cached', async (_what, path, answer) => {
    fetchMock.mockImplementation(async () => new Response(answer.body, { status: answer.status }))
    expect(await proxyMassive(path, KEY, BASE)).toEqual({ status: answer.status, body: answer.body, cacheControl: 'no-store' })
  })

  it('an unreachable upstream on a history: 502 upstream_unreachable, never cached', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const result = await proxyMassive(HISTORY, KEY, BASE)
    expect(result).toMatchObject({ status: 502, cacheControl: 'no-store' })
    expect(JSON.parse(result.body)).toEqual({ error: 'upstream_unreachable' })
  })
})
