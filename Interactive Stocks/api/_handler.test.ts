import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { proxyMassive, upstreamPath } from './_handler'
import { historyPath } from '../src/lib/series'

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
      expect(upstreamPath(path)).toBe(path)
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
