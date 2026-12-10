import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Massive = typeof import('./massive')
type Queue = typeof import('./requestQueue')

/** A fresh module per test: the cache, in-flight map and queue are module state. */
async function load(): Promise<Massive & Queue> {
  vi.resetModules()
  return { ...(await import('./massive')), ...(await import('./requestQueue')) }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

/**
 * A sessionStorage stand-in with a quota, counted as characters of key plus
 * value. The tests run in Node, which has none. Made once per test and stubbed
 * in, it outlives vi.resetModules() just as the real one outlives a reload.
 */
function fakeStorage(quota = Infinity): Storage & { quota: number; used(): number } {
  const items = new Map<string, string>()
  const size = (key: string, value: string | undefined) => (value === undefined ? 0 : key.length + value.length)
  const used = () => [...items].reduce((n, [key, value]) => n + size(key, value), 0)
  return {
    quota,
    used,
    get length() {
      return items.size
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem(key: string, value: string) {
      if (used() - size(key, items.get(key)) + size(key, String(value)) > this.quota) {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      }
      items.set(key, String(value))
    },
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  }
}

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers()
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('massiveGet', () => {
  it('two views asking for the same data at once make ONE call', async () => {
    const { massiveGet } = await load()
    fetchMock.mockResolvedValue(json({ results: [1] }))
    const [a, b] = await Promise.all([massiveGet('/v2/same'), massiveGet('/v2/same', { priority: 'low' })])
    expect(a).toEqual({ results: [1] })
    expect(b).toEqual({ results: [1] })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('serves a repeat from the cache without a call', async () => {
    const { massiveGet } = await load()
    fetchMock.mockResolvedValue(json({ ok: 1 }))
    await massiveGet('/v2/cached')
    await massiveGet('/v2/cached')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('waits out a rate limit and retries, instead of giving up', async () => {
    const { massiveGet } = await load()
    fetchMock.mockResolvedValueOnce(json({ error: 'limit' }, 429)).mockResolvedValueOnce(json({ late: true }))
    const result = massiveGet('/v2/limited', { priority: 'low' })
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(result).resolves.toEqual({ late: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('cancels a request everyone stopped waiting for before it costs a call', async () => {
    const { massiveGet } = await load()
    // Three slow requests fill every slot; a fourth has to queue.
    fetchMock.mockImplementation(() => new Promise(() => {}))
    for (const p of ['/v2/a', '/v2/b', '/v2/c']) void massiveGet(p).catch(() => {})
    const controller = new AbortController()
    const fourth = massiveGet('/v2/d', { signal: controller.signal })
    controller.abort()
    await expect(fourth).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain(
      `/api/massive?path=${encodeURIComponent('/v2/d')}`,
    )
  })

  it('asking again right after a cancel starts a fresh request (React StrictMode remounts)', async () => {
    const { massiveGet } = await load()
    // Fill every slot so the next request has to queue, then: mount, unmount, mount.
    const hold: Array<(r: Response) => void> = []
    fetchMock.mockImplementation((url: string) =>
      String(url).includes('%2Fv2%2Fwanted')
        ? Promise.resolve(json({ fresh: true }))
        : new Promise<Response>((resolve) => hold.push(resolve)),
    )
    for (const p of ['/v2/a', '/v2/b', '/v2/c']) void massiveGet(p).catch(() => {})
    const first = new AbortController()
    const mount1 = massiveGet('/v2/wanted', { signal: first.signal })
    first.abort() // unmount: its only waiter leaves, so the queued request is cancelled
    const mount2 = massiveGet('/v2/wanted') // remount in the SAME tick, as React does — no await between
    await expect(mount1).rejects.toMatchObject({ name: 'AbortError' })
    hold.forEach((resolve) => resolve(json({}))) // free the slots
    await vi.advanceTimersByTimeAsync(0)
    await expect(mount2).resolves.toEqual({ fresh: true })
  })

  it('one caller aborting does not cancel the request for another', async () => {
    const { massiveGet } = await load()
    fetchMock.mockResolvedValue(json({ shared: true }))
    const controller = new AbortController()
    const leaving = massiveGet('/v2/both', { signal: controller.signal })
    const staying = massiveGet('/v2/both')
    controller.abort()
    await expect(leaving).rejects.toMatchObject({ name: 'AbortError' })
    await expect(staying).resolves.toEqual({ shared: true })
  })
})

describe('classifyFailure', () => {
  it('only a missing API key means demo data', async () => {
    const { classifyFailure, MassiveError } = await load()
    expect(classifyFailure(new MassiveError(503, 'no_api_key'))).toBe('demo')
  })

  it('a rate limit is reported as a rate limit, not hidden behind demo prices', async () => {
    const { classifyFailure, RateLimitedError } = await load()
    expect(classifyFailure(new RateLimitedError())).toBe('rate-limited')
  })

  it.each([
    ['a 503 for another reason', () => 503, 'upstream_unreachable'],
    ['a 403 the plan does not cover', () => 403, 'NOT_AUTHORIZED'],
    ['a 404', () => 404, 'request_failed'],
  ])('%s is unavailable', async (_label, status, code) => {
    const { classifyFailure, MassiveError } = await load()
    expect(classifyFailure(new MassiveError(status(), code))).toBe('unavailable')
  })

  it('a network failure is unavailable', async () => {
    const { classifyFailure } = await load()
    expect(classifyFailure(new TypeError('Failed to fetch'))).toBe('unavailable')
  })
})

describe('massiveGet stale-if-error', () => {
  it('serves an expired copy of real data when the refresh fails, instead of failing', async () => {
    const { massiveGet } = await load()
    fetchMock.mockResolvedValueOnce(json({ real: 'old' })).mockResolvedValue(json({ error: 'boom' }, 500))
    await massiveGet('/v2/stale')
    await vi.advanceTimersByTimeAsync(11 * 60_000) // past the 10-minute TTL
    await expect(massiveGet('/v2/stale')).resolves.toEqual({ real: 'old' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

// A fixed instant for the tests below: the queue and the cache read Date.now(),
// and the real clock must never decide a test.
const T0 = Date.UTC(2026, 11, 9, 15, 0, 0)

describe('massiveGet background budget', () => {
  beforeEach(() => {
    vi.setSystemTime(T0)
  })

  /** Six watchlist rows' sparkline histories: distinct paths, so neither the cache nor in-flight sharing merges them. */
  const rows = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF'].map(
    (symbol) => `/v2/aggs/ticker/${symbol}/range/1/day/2024-12-09/2026-12-09?adjusted=true&sort=asc&limit=5000`,
  )
  /** The paths actually sent, in order. */
  const sent = () => fetchMock.mock.calls.map((c) => new URL(String(c[0]), 'http://x').searchParams.get('path'))
  /** A fresh Response per call: a body can be read only once. */
  const answer = (headers: Record<string, string>) => () => Promise.resolve(json({ results: [] }, 200, headers))

  it("LOW_BUDGET keeps 1 of the plan's 5 calls a minute for what the user does next", async () => {
    const { LOW_BUDGET } = await load()
    expect(LOW_BUDGET).toEqual({ calls: 4, windowMs: 60_000 })
  })

  it('rows the edge cache already holds (x-vercel-cache: HIT) cost no call, so they all fill at once', async () => {
    const { massiveGet } = await load()
    fetchMock.mockImplementation(answer({ 'x-vercel-cache': 'HIT' }))
    const all = rows.map((path) => massiveGet(path, { priority: 'low' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(6)
    await expect(Promise.all(all)).resolves.toHaveLength(6)
  })

  it.each([
    ['MISS', { 'x-vercel-cache': 'MISS' }],
    ['STALE (the edge revalidates upstream: a paid call)', { 'x-vercel-cache': 'STALE' }],
    ['no x-vercel-cache header (the dev server)', {}],
  ])('%s counts as paid: 4 rows now, the other 2 a minute later', async (_label, headers) => {
    const { massiveGet } = await load()
    fetchMock.mockImplementation(answer(headers))
    const all = rows.map((path) => massiveGet(path, { priority: 'low' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(sent()).toEqual(rows.slice(0, 4))
    await vi.advanceTimersByTimeAsync(59_999)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(1)
    expect(sent()).toEqual(rows)
    await expect(Promise.all(all)).resolves.toHaveLength(6)
  })

  it('what the user asks for goes out at once while rows wait for the budget', async () => {
    const { massiveGet } = await load()
    fetchMock.mockImplementation(answer({ 'x-vercel-cache': 'MISS' }))
    const all = rows.map((path) => massiveGet(path, { priority: 'low' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    const main = '/v2/aggs/ticker/ZZZ/range/1/day/2024-12-09/2026-12-09?adjusted=true&sort=asc&limit=5000'
    const selected = massiveGet(main)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent()).toEqual([...rows.slice(0, 4), main])
    await expect(selected).resolves.toEqual({ results: [] })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent()).toEqual([...rows.slice(0, 4), main, ...rows.slice(4)])
    await Promise.all(all)
  })

  it('a request the proxy answers with two upstream calls (the market pair) counts as two', async () => {
    const { massiveGet } = await load()
    fetchMock.mockImplementation(answer({ 'x-vercel-cache': 'MISS' }))
    const pair = '/v2/aggs/grouped/locale/us/market/stocks/2026-12-08?adjusted=true&include_otc=false&prev=2026-12-07'
    const main = '/v2/aggs/ticker/ZZZ/range/1/day/2024-12-09/2026-12-09?adjusted=true&sort=asc&limit=5000'
    const all = Promise.all([
      massiveGet(main),
      massiveGet(pair, { cost: 2 }),
      ...rows.map((path) => massiveGet(path, { priority: 'low' })),
    ])
    await vi.advanceTimersByTimeAsync(0)
    // History, the pair's two days and one row: four upstream calls, one of the five left.
    expect(sent()).toEqual([main, pair, rows[0]])
    await vi.advanceTimersByTimeAsync(59_999)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    // A new minute: four more rows.
    expect(sent()).toEqual([main, pair, ...rows.slice(0, 5)])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent()).toEqual([main, pair, ...rows])
    await all
  })

  it('an edge-cached failure costs no call either', async () => {
    const { massiveGet } = await load()
    fetchMock.mockImplementation(() =>
      Promise.resolve(json({ error: 'not_published' }, 404, { 'x-vercel-cache': 'HIT' })),
    )
    const all = Promise.allSettled(rows.map((path) => massiveGet(path, { priority: 'low' })))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(6)
    expect((await all).map((s) => s.status)).toEqual(Array(6).fill('rejected'))
  })

  /** Eight demo watchlist rows: more than the budget's 4 a minute. */
  const eightRows = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH'].map(
    (symbol) => `/v2/aggs/ticker/${symbol}/range/1/day/2024-12-09/2026-12-09?adjusted=true&sort=asc&limit=5000`,
  )

  it("the proxy's own no-key answer (503 no_api_key) costs no call, so the demo's rows all go out at once", async () => {
    const { massiveGet, classifyFailure } = await load()
    fetchMock.mockImplementation(() => Promise.resolve(json({ error: 'no_api_key' }, 503)))
    const main = '/v2/aggs/ticker/ZZZ/range/1/day/2024-12-09/2026-12-09?adjusted=true&sort=asc&limit=5000'
    const all = Promise.allSettled([massiveGet(main), ...eightRows.map((path) => massiveGet(path, { priority: 'low' }))])
    await vi.advanceTimersByTimeAsync(1_000) // well inside the budget's minute
    expect(sent()).toEqual([main, ...eightRows])
    const settled = await all
    expect(settled.map((s) => (s.status === 'rejected' ? classifyFailure(s.reason) : s.status))).toEqual(
      Array(9).fill('demo'),
    )
  })

  it.each([
    ['a 503 for another reason', 503, 'upstream_unreachable'],
    ['a 500', 500, 'boom'],
  ])('%s still counts as paid: 4 calls this minute', async (_label, status, error) => {
    const { massiveGet } = await load()
    fetchMock.mockImplementation(() => Promise.resolve(json({ error }, status)))
    const all = Promise.allSettled(eightRows.map((path) => massiveGet(path, { priority: 'low' })))
    await vi.advanceTimersByTimeAsync(59_999)
    expect(sent()).toEqual(eightRows.slice(0, 4))
    await vi.advanceTimersByTimeAsync(1)
    expect(sent()).toEqual(eightRows)
    await all
  })
})

describe('massiveGet failures are never cached', () => {
  beforeEach(() => {
    vi.setSystemTime(T0)
  })

  it('a pair whose newest day is not published yet is asked for again, and reads as unavailable', async () => {
    const { massiveGet, MassiveError, classifyFailure } = await load()
    fetchMock.mockImplementation(() => Promise.resolve(json({ error: 'not_published', date: '2026-12-08' }, 404)))
    const path = '/v2/aggs/grouped/locale/us/market/stocks/2026-12-08?adjusted=true&include_otc=false&prev=2026-12-07'
    const first: unknown = await massiveGet(path).catch((error: unknown) => error)
    expect(first).toBeInstanceOf(MassiveError)
    expect(first).toMatchObject({ status: 404, code: 'not_published' })
    expect(classifyFailure(first)).toBe('unavailable')
    await expect(massiveGet(path)).rejects.toMatchObject({ status: 404, code: 'not_published' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('massiveGet session cache upkeep', () => {
  beforeEach(() => {
    vi.setSystemTime(T0)
  })

  /** A cache entry as massive.ts writes it, `ageMs` old at T0. */
  const entry = (ageMs: number, data: unknown) => JSON.stringify({ ts: T0 - ageMs, data })
  const big = { results: 'r'.repeat(1_500) }

  it('when storage is full, drops our expired and unreadable entries and stores the new answer', async () => {
    const storage = fakeStorage()
    vi.stubGlobal('sessionStorage', storage)
    const { massiveGet } = await load()
    storage.setItem('mq:/v2/expired', entry(11 * 60_000, 'x'.repeat(2_000)))
    storage.setItem('mq:/v2/unreadable', `{"ts":${'y'.repeat(2_000)}`)
    storage.setItem('mq:/v2/fresh', entry(60_000, 'kept'))
    storage.setItem('theme', 'z'.repeat(2_000)) // not ours, however big
    storage.setItem('mq-budget', JSON.stringify({ paid: [], pausedUntil: 0 }))
    storage.quota = storage.used() + 1_000 // room for the budget's bookkeeping, not for the answer
    fetchMock.mockImplementation(() => Promise.resolve(json(big)))

    await expect(massiveGet('/v2/today')).resolves.toEqual(big)
    expect(storage.getItem('mq:/v2/today')).not.toBeNull()
    expect(storage.getItem('mq:/v2/expired')).toBeNull()
    expect(storage.getItem('mq:/v2/unreadable')).toBeNull()
    expect(storage.getItem('mq:/v2/fresh')).not.toBeNull()
    expect(storage.getItem('theme')).toBe('z'.repeat(2_000))
    expect(storage.getItem('mq-budget')).not.toBeNull()

    // So a reload within the 10 minutes is answered from storage, without a call.
    const reloaded = await load()
    await expect(reloaded.massiveGet('/v2/today')).resolves.toEqual(big)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('if it is still full, the answer is not stored and nothing else is lost; memory still serves it', async () => {
    const storage = fakeStorage()
    vi.stubGlobal('sessionStorage', storage)
    const { massiveGet } = await load()
    storage.setItem('mq:/v2/fresh', entry(60_000, 'kept'))
    storage.setItem('theme', 'dark')
    storage.quota = storage.used() + 200
    fetchMock.mockImplementation(() => Promise.resolve(json(big)))

    await expect(massiveGet('/v2/big')).resolves.toEqual(big)
    await expect(massiveGet('/v2/big')).resolves.toEqual(big)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(storage.getItem('mq:/v2/big')).toBeNull()
    expect(storage.getItem('mq:/v2/fresh')).not.toBeNull()
    expect(storage.getItem('theme')).toBe('dark')
  })

  it('on load, drops our entries more than a day old, and keeps younger ones and every other key', async () => {
    const storage = fakeStorage()
    const budget = JSON.stringify({ paid: [], pausedUntil: 0 })
    storage.setItem('mq:/v2/last-week', entry(7 * 24 * 3_600_000, 'gone'))
    storage.setItem('mq:/v2/ancient', entry(25 * 3_600_000, 'gone'))
    storage.setItem('mq:/v2/yesterday', entry(23 * 3_600_000, { real: 'yesterday' }))
    storage.setItem('mq:/v2/unreadable', 'not json')
    storage.setItem('theme', 'dark')
    storage.setItem('mq-budget', budget)
    vi.stubGlobal('sessionStorage', storage)
    const { massiveGet } = await load()

    expect(storage.getItem('mq:/v2/last-week')).toBeNull()
    expect(storage.getItem('mq:/v2/ancient')).toBeNull()
    expect(storage.getItem('mq:/v2/unreadable')).toBeNull()
    expect(storage.getItem('theme')).toBe('dark')
    expect(storage.getItem('mq-budget')).toBe(budget)
    // A copy under a day old stays for stale-if-error, which needs the same path.
    fetchMock.mockImplementation(() => Promise.resolve(json({ error: 'boom' }, 500)))
    await expect(massiveGet('/v2/yesterday')).resolves.toEqual({ real: 'yesterday' })
  })
})

describe('massiveGet background budget across a reload', () => {
  beforeEach(() => {
    vi.setSystemTime(T0)
  })

  const history = (symbol: string) =>
    `/v2/aggs/ticker/${symbol}/range/1/day/2024-12-09/2026-12-09?adjusted=true&sort=asc&limit=5000`
  const sent = () => fetchMock.mock.calls.map((c) => new URL(String(c[0]), 'http://x').searchParams.get('path'))
  const miss = () => Promise.resolve(json({ results: [] }, 200, { 'x-vercel-cache': 'MISS' }))
  /** A reload: the old page's timers die with it; the clock and sessionStorage go on. */
  const reload = () => {
    const now = Date.now()
    vi.clearAllTimers() // which also winds the fake clock back to where it started
    vi.setSystemTime(now)
    return load()
  }

  it('a reload keeps the paid calls: a row waits until the oldest is a minute old', async () => {
    vi.stubGlobal('sessionStorage', fakeStorage())
    fetchMock.mockImplementation(miss)
    const before = await load()
    await before.massiveGet(history('AAPL')) // the main panel, at 0 s
    await vi.advanceTimersByTimeAsync(5_000)
    // Three rows at 5 s: the minute's 4 paid calls are spent.
    await Promise.all(['MSFT', 'NVDA', 'AMZN'].map((s) => before.massiveGet(history(s), { priority: 'low' })))
    await vi.advanceTimersByTimeAsync(3_000)

    const after = await reload() // at 8 s
    const row = after.massiveGet(history('META'), { priority: 'low' })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(60_000 - 8_000 - 1)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(1) // AAPL's call, the oldest, leaves the window
    expect(sent()).toEqual([...['AAPL', 'MSFT', 'NVDA', 'AMZN'].map(history), history('META')])
    await row
  })

  it('a reload during a 429 pause keeps the pause', async () => {
    vi.stubGlobal('sessionStorage', fakeStorage())
    fetchMock.mockImplementationOnce(() => Promise.resolve(json({ error: 'limit' }, 429))).mockImplementation(miss)
    const before = await load()
    // Paused from 0 s to 15 s.
    await expect(before.massiveGet(history('AAPL'), { rateLimitRetries: 0 })).rejects.toBeInstanceOf(
      before.RateLimitedError,
    )
    await vi.advanceTimersByTimeAsync(5_000)

    const after = await reload() // at 5 s
    const main = after.massiveGet(history('MSFT'))
    await vi.advanceTimersByTimeAsync(9_999)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sent()).toEqual([history('AAPL'), history('MSFT')])
    await expect(main).resolves.toEqual({ results: [] })
  })

  it.each([
    ['not JSON', '{oops'],
    ['not an object', '[1, 2]'],
    ['the wrong types', JSON.stringify({ paid: 'lots', pausedUntil: 'soon' })],
    ['a list of non-numbers', JSON.stringify({ paid: [null, '1', {}, true], pausedUntil: null })],
    ['numbers out of range', '{"paid":[1e999,-1e999],"pausedUntil":1e999}'],
  ])('a saved budget that is %s is ignored, then replaced', async (_label, saved) => {
    const storage = fakeStorage()
    storage.setItem('mq-budget', saved)
    vi.stubGlobal('sessionStorage', storage)
    fetchMock.mockImplementation(miss)
    const { massiveGet } = await load()
    const rows = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map(history)
    const all = Promise.all(rows.map((path) => massiveGet(path, { priority: 'low' })))
    await vi.advanceTimersByTimeAsync(0)
    expect(sent()).toEqual(rows.slice(0, 4)) // a fresh minute, not paused
    await vi.advanceTimersByTimeAsync(60_000)
    await all
    expect(JSON.parse(storage.getItem('mq-budget')!)).toEqual({ paid: [T0 + 60_000], pausedUntil: 0 })
  })
})
