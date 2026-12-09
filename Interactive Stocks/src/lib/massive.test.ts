import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Massive = typeof import('./massive')
type Queue = typeof import('./requestQueue')

/** A fresh module per test: the cache, in-flight map and queue are module state. */
async function load(): Promise<Massive & Queue> {
  vi.resetModules()
  return { ...(await import('./massive')), ...(await import('./requestQueue')) }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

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
