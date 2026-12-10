import { describe, expect, it } from 'vitest'
import type { Bar } from '../types'
import { settleAnswer } from '../hooks/useSeries'
import type { MarketStatus } from './market'
import { pairGeneration, retryTrendKeepingFocus, rowTrendRequest, rowWantsTrend, trendLoaded } from './rowTrend'

describe('rowWantsTrend', () => {
  it('asks for a row not loaded yet only while it is on screen and the market has settled', () => {
    expect(rowWantsTrend({ loaded: false, inView: true, market: 'ready' })).toBe(true)
    expect(rowWantsTrend({ loaded: false, inView: true, market: 'demo' })).toBe(true)
    expect(rowWantsTrend({ loaded: false, inView: true, market: 'unavailable' })).toBe(true)
    // Prices first.
    expect(rowWantsTrend({ loaded: false, inView: true, market: 'loading' })).toBe(false)
    // Scrolled away before its turn: the queued request is cancelled.
    expect(rowWantsTrend({ loaded: false, inView: false, market: 'ready' })).toBe(false)
  })

  it('keeps asking for a loaded row, so scrolling out and back, or a market reload, never fetches it again', () => {
    expect(rowWantsTrend({ loaded: true, inView: false, market: 'ready' })).toBe(true)
    expect(rowWantsTrend({ loaded: true, inView: true, market: 'loading' })).toBe(true)
    expect(rowWantsTrend({ loaded: true, inView: false, market: 'loading' })).toBe(true)
  })
})

describe('trendLoaded', () => {
  it('counts real and demo histories as loaded', () => {
    expect(trendLoaded('ready')).toBe(true)
    expect(trendLoaded('demo')).toBe(true)
  })

  it('does not count a failure: its retry stays gated by visibility', () => {
    expect(trendLoaded('unavailable')).toBe(false)
    expect(trendLoaded('unavailable', false)).toBe(false)
    expect(trendLoaded('loading')).toBe(false)
  })

  it("counts an answer with too little history as loaded: it is the provider's answer, not a failure", () => {
    expect(trendLoaded('unavailable', true)).toBe(true)
  })
})

describe('an answer as useSeries settles it', () => {
  const bar = (t: number): Bar => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 })
  const T = Date.UTC(2026, 11, 8, 5)

  it('is a history, and loaded, with two bars or more', () => {
    const settled = settleAnswer('k', 'AAPL', [bar(T - 86_400_000), bar(T)], T)
    expect(settled).toMatchObject({ status: 'ready', empty: false })
    expect(trendLoaded(settled.status, settled.empty)).toBe(true)
  })

  it.each([0, 1])('is an empty answer, unavailable yet loaded, with %i bar(s)', (count) => {
    const settled = settleAnswer('k', 'AAPL', Array.from({ length: count }, (_, i) => bar(T + i)), T)
    expect(settled).toMatchObject({ status: 'unavailable', failure: 'unavailable', empty: true, history: null })
    expect(trendLoaded(settled.status, settled.empty)).toBe(true)
  })
})

describe('pairGeneration', () => {
  it('names a pair by both of its days', () => {
    expect(pairGeneration({ date: '2026-12-08', prevDate: '2026-12-07' })).toBe('2026-12-08|2026-12-07')
    expect(pairGeneration({ date: '2026-12-08', prevDate: '2026-12-04' })).not.toBe(
      pairGeneration({ date: '2026-12-08', prevDate: '2026-12-07' }),
    )
  })

  it('is null without a pair', () => {
    expect(pairGeneration(null)).toBeNull()
  })
})

const K = '2026-12-07|2026-12-04'
const K2 = '2026-12-08|2026-12-07'

describe('rowTrendRequest', () => {
  it.each([
    // [what, loadedUnder, pair, inView, market] -> generation, loaded, wants
    ['nothing loaded, market loading', null, null, true, 'loading', '', false, false],
    ['nothing loaded, market unavailable, on screen', null, null, true, 'unavailable', '', false, true],
    ['nothing loaded, pair on screen', null, K, true, 'ready', K, false, true],
    ['nothing loaded, off screen', null, K, false, 'ready', K, false, false],
    ['loaded under this pair, off screen', K, K, false, 'ready', K, true, true],
    ['loaded under this pair, a re-check brought the same pair', K, K, true, 'ready', K, true, true],
    ['loaded, market reloading', K, null, false, 'loading', K, true, true],
    ['loaded, market unavailable', K, null, false, 'unavailable', K, true, true],
    ['loaded under an older pair, on screen', K, K2, true, 'ready', K2, false, true],
    ['loaded under an older pair, off screen', K, K2, false, 'ready', K2, false, false],
    ['loaded with no pair, a pair has arrived', '', K, true, 'ready', K, false, true],
    ['loaded with no pair, still none', '', null, false, 'unavailable', '', true, true],
  ] as const)('%s', (_, loadedUnder, pair, inView, market, generation, loaded, wants) => {
    expect(rowTrendRequest({ loadedUnder, pair, inView, market })).toEqual({ generation, loaded, wants })
  })

  type Step = { readonly pair: string | null; readonly market: MarketStatus; readonly inView: boolean }

  /**
   * A row's life as useSeries sees it: a request starts whenever the row asks
   * for its symbol under a key it was not already asking under, and (here) its
   * history arrives before the next step. Returns the generations requested.
   */
  function requests(steps: readonly Step[]): string[] {
    let loadedUnder: string | null = null
    let key = ''
    const asked: string[] = []
    for (const step of steps) {
      const { generation, loaded, wants } = rowTrendRequest({ ...step, loadedUnder })
      const next = wants ? `AAPL|${generation}` : ''
      if (next && next !== key) asked.push(generation)
      key = next
      if (next && !loaded) loadedUnder = generation
    }
    return asked
  }

  it('asks once per pair, and for a new pair only once the row is on screen', () => {
    expect(
      requests([
        { pair: null, market: 'loading', inView: true },
        { pair: K, market: 'ready', inView: true }, // first load
        { pair: K, market: 'ready', inView: false }, // scrolled away
        { pair: K, market: 'ready', inView: true }, // and back
        { pair: K, market: 'ready', inView: true }, // a re-check found the same pair
        { pair: K2, market: 'ready', inView: false }, // one found the newest day, off screen
        { pair: K2, market: 'ready', inView: false },
        { pair: K2, market: 'ready', inView: true }, // scrolled to it
        { pair: K2, market: 'ready', inView: false },
        { pair: K2, market: 'ready', inView: true },
      ]),
    ).toEqual([K, K2])
  })

  it('does not ask again when the market reloads to the same pair', () => {
    expect(
      requests([
        { pair: K, market: 'demo', inView: true },
        { pair: null, market: 'loading', inView: true },
        { pair: null, market: 'loading', inView: false },
        { pair: K, market: 'demo', inView: false },
        { pair: K, market: 'demo', inView: true },
      ]),
    ).toEqual([K])
  })

  it('asks again under the pair that arrives after a history loaded without one', () => {
    expect(
      requests([
        { pair: null, market: 'unavailable', inView: true },
        { pair: null, market: 'loading', inView: true },
        { pair: K, market: 'ready', inView: true },
      ]),
    ).toEqual(['', K])
  })
})

describe('retryTrendKeepingFocus', () => {
  it('moves focus to the row before retrying, since the retry button unmounts as it runs', () => {
    const calls: string[] = []
    retryTrendKeepingFocus({ focus: () => calls.push('focus') }, () => calls.push('retry'))
    expect(calls).toEqual(['focus', 'retry'])
  })

  it('still retries without a row to focus', () => {
    const calls: string[] = []
    retryTrendKeepingFocus(null, () => calls.push('retry'))
    expect(calls).toEqual(['retry'])
  })
})
