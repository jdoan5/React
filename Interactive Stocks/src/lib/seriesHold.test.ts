import { describe, expect, it } from 'vitest'
import type { Bar } from '../types'
import { settleAnswer } from '../hooks/useSeries'
import { trendLoaded } from './rowTrend'
import { heldFor, hold, type Answer, type Held } from './seriesHold'

const DAY = 86_400_000
const T = Date.UTC(2026, 11, 9, 23)
const bar = (t: number): Bar => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 })

// The market pairs a watchlist row asks its history under, oldest first.
const K = '2026-12-08|2026-12-07'
const K2 = '2026-12-09|2026-12-08'

/** useSeries' key for a request. */
const keyOf = (symbol: string, generation: string, attempt = 0) => JSON.stringify([symbol, generation, attempt])

function ready(symbol: string, generation: string, attempt = 0): Answer {
  return settleAnswer(keyOf(symbol, generation, attempt), symbol, [bar(T - DAY), bar(T)], T)
}
function demo(symbol: string, generation: string): Answer {
  return { key: keyOf(symbol, generation), symbol, status: 'demo' }
}
function failed(symbol: string, generation: string, attempt = 0, failure: 'rate-limited' | 'unavailable' = 'rate-limited') {
  return { key: keyOf(symbol, generation, attempt), symbol, status: 'unavailable', failure } as const
}
function emptyAnswer(symbol: string, generation: string): Answer {
  return settleAnswer(keyOf(symbol, generation), symbol, [bar(T)], T)
}

/** Answers settling one after another, each asked under its generation. */
function settleAll(steps: readonly (readonly [Answer, string])[]): Held<Answer> | null {
  return steps.reduce<Held<Answer> | null>((held, [next, generation]) => hold(held, next, generation), null)
}

describe('hold', () => {
  it('shows a history once it is answered', () => {
    const first = ready('NVDA', K)
    expect(heldFor(hold(null, first, K), keyOf('NVDA', K))).toEqual({ current: first, shown: first })
  })

  describe("a row's refresh under a new market pair that fails", () => {
    it.each(['rate-limited', 'unavailable'] as const)(
      'keeps the history it was showing, and still reports the failure (%s)',
      (failure) => {
        const old = ready('NVDA', K)
        const refresh = failed('NVDA', K2, 0, failure)
        const held = settleAll([
          [old, K],
          [refresh, K2],
        ])
        const { current, shown } = heldFor(held, keyOf('NVDA', K2))
        // The sparkline and the quote are still the last answer.
        expect(shown).toBe(old)
        // The request's own status is the failure: the row's ↻ shows, and it is
        // neither loaded under the new pair nor compared with it.
        expect(current).toBe(refresh)
        expect(current?.status).toBe('unavailable')
        expect(trendLoaded(current!.status, current!.empty)).toBe(false)
      },
    )

    it('keeps a demo history the same way', () => {
      const old = demo('NVDA', K)
      expect(heldFor(settleAll([[old, K], [failed('NVDA', K2), K2]]), keyOf('NVDA', K2)).shown).toBe(old)
    })

    it('keeps it while the row is off screen, while its retry loads, and when that fails too', () => {
      const old = ready('NVDA', K)
      let held = settleAll([
        [old, K],
        [failed('NVDA', K2), K2],
      ])
      // Off screen the row passes '' as its symbol; a retry asks under a new attempt.
      expect(heldFor(held, keyOf('', K2))).toEqual({ current: null, shown: old })
      expect(heldFor(held, keyOf('NVDA', K2, 1))).toEqual({ current: null, shown: old })
      held = hold(held, failed('NVDA', K2, 1), K2)
      expect(heldFor(held, keyOf('NVDA', K2, 1)).shown).toBe(old)
      // Until an answer arrives, which replaces it.
      const fresh = ready('NVDA', K2, 2)
      expect(heldFor(hold(held, fresh, K2), keyOf('NVDA', K2, 2))).toEqual({ current: fresh, shown: fresh })
    })

    it('keeps a history answered before there was a pair', () => {
      const old = ready('NVDA', '')
      expect(heldFor(settleAll([[old, ''], [failed('NVDA', K), K]]), keyOf('NVDA', K)).shown).toBe(old)
    })
  })

  describe('behaves as before', () => {
    it('for a failure for another stock', () => {
      const held = settleAll([
        [ready('AAPL', K), K],
        [failed('NVDA', K2), K2],
      ])
      expect(heldFor(held, keyOf('NVDA', K2)).shown).toBeNull()
    })

    it("for the main panel, which asks under '': a failure clears what it showed", () => {
      expect(heldFor(settleAll([[ready('NVDA', ''), ''], [failed('NVDA', '', 1), '']]), keyOf('NVDA', '', 1)).shown).toBeNull()
      expect(heldFor(settleAll([[ready('AAPL', ''), ''], [failed('NVDA', ''), '']]), keyOf('NVDA', '')).shown).toBeNull()
    })

    it("for an answer with too little history: it is the provider's answer, not a failure to get one", () => {
      const held = settleAll([
        [ready('NVDA', K), K],
        [emptyAnswer('NVDA', K2), K2],
      ])
      expect(heldFor(held, keyOf('NVDA', K2)).shown).toBeNull()
    })

    it('while the next stock loads: the last one stays, labelled with its own symbol', () => {
      const old = ready('AAPL', '')
      expect(heldFor(hold(null, old, ''), keyOf('NVDA', ''))).toEqual({ current: null, shown: old })
    })

    it('after a failure, while the next request loads: nothing is shown', () => {
      const held = settleAll([[failed('NVDA', K), K]])
      expect(heldFor(held, keyOf('NVDA', K, 1))).toEqual({ current: null, shown: null })
    })
  })
})
