import { describe, expect, it } from 'vitest'
import type { MarketClose } from './market'
import type { MarketLoad } from './marketLoad'
import {
  INITIAL_MARKET,
  loadOptionsOf,
  marketReducer,
  marketShown,
  type MarketAction,
  type MarketMachine,
  type MarketOutcome,
} from './marketMachine'

// The reducer never looks inside a market, so an empty one stands in.
function close(date: string, prevDate: string): MarketClose {
  return { date, prevDate, demo: false, size: 0, move: () => undefined, moves: () => [] }
}
// Tue 8 Dec shown, Wed 9 Dec expected but not in the market-wide data yet: a lagged market.
const lagged: MarketLoad = { market: close('2026-12-08', '2026-12-07'), expected: '2026-12-09' }
// The same check a minute later, once Wed 9 Dec is in.
const caughtUp: MarketLoad = { market: close('2026-12-09', '2026-12-08'), expected: '2026-12-09' }

const T = Date.UTC(2026, 11, 9, 23)

function settle(state: MarketMachine, outcome: MarketOutcome, asOf = T): MarketMachine {
  return marketReducer(state, { type: 'settle', attempt: state.attempt, outcome, asOf })
}
function run(...actions: ((s: MarketMachine) => MarketMachine)[]): MarketMachine {
  return actions.reduce((s, act) => act(s), INITIAL_MARKET)
}
const retry = (s: MarketMachine) => marketReducer(s, { type: 'retry' })
const loads = (load: MarketLoad) => (s: MarketMachine) => settle(s, { ok: true, load })
const fails = (failure: 'demo' | 'rate-limited' | 'unavailable') => (s: MarketMachine) =>
  settle(s, { ok: false, failure })

describe('marketReducer and marketShown', () => {
  it('starts loading, with nothing to show', () => {
    expect(marketShown(INITIAL_MARKET)).toEqual({ settled: null, checking: false, checkFailed: null, checked: false })
    expect(INITIAL_MARKET.recheck).toBe(false)
  })

  it('shows a loaded market, not checking, and not the result of a check', () => {
    const shown = marketShown(run(loads(lagged)))
    expect(shown).toMatchObject({ checking: false, checkFailed: null, checked: false })
    expect(shown.settled).toMatchObject({ status: 'ready', load: lagged })
  })

  describe('re-checking a ready market', () => {
    it('keeps the ready market on screen while the check runs', () => {
      const state = run(loads(lagged), retry)
      expect(state.recheck).toBe(true)
      const shown = marketShown(state)
      expect(shown.checking).toBe(true)
      expect(shown.checkFailed).toBeNull()
      expect(shown.settled).toMatchObject({ status: 'ready', load: lagged })
    })

    it.each(['rate-limited', 'unavailable'] as const)(
      'keeps the previous market when the check fails (%s), and says the check failed',
      (failure) => {
        const shown = marketShown(run(loads(lagged), retry, fails(failure)))
        expect(shown).toMatchObject({ checking: false, checkFailed: failure })
        expect(shown.settled).toMatchObject({ status: 'ready', load: lagged })
      },
    )

    it('replaces the market, and clears the failed check, when a check succeeds', () => {
      const shown = marketShown(run(loads(lagged), retry, fails('rate-limited'), retry, loads(caughtUp)))
      expect(shown).toMatchObject({ checking: false, checkFailed: null })
      expect(shown.settled).toMatchObject({ status: 'ready', load: caughtUp })
    })

    it('hides an earlier failed check while the next one runs', () => {
      const shown = marketShown(run(loads(lagged), retry, fails('rate-limited'), retry))
      expect(shown).toMatchObject({ checking: true, checkFailed: null })
      expect(shown.settled).toMatchObject({ load: lagged })
    })

    it('switches to the demo when the check finds no key', () => {
      const shown = marketShown(run(loads(lagged), retry, fails('demo')))
      expect(shown.settled).toMatchObject({ status: 'demo', asOf: T })
      expect(shown).toMatchObject({ checking: false, checkFailed: null })
    })

    describe('says when a check has finished, so its outcome can be announced', () => {
      it('marks a market loaded by a successful check as checked', () => {
        // Still lagged: the newest close is still not in.
        const still = marketShown(run(loads(lagged), retry, loads(lagged)))
        expect(still).toMatchObject({ checking: false, checkFailed: null, checked: true })
        expect(still.settled).toMatchObject({ status: 'ready', load: lagged })
        // Caught up.
        expect(marketShown(run(loads(lagged), retry, loads(caughtUp)))).toMatchObject({ checked: true })
      })

      it('is not checked while the next check runs, so two checks in a row are each announced', () => {
        const again = marketShown(run(loads(lagged), retry, loads(lagged), retry))
        expect(again).toMatchObject({ checking: true, checked: false })
        expect(marketShown(run(loads(lagged), retry, loads(lagged), retry, loads(lagged)))).toMatchObject({
          checking: false,
          checked: true,
        })
      })

      it.each(['rate-limited', 'unavailable'] as const)('is not checked when the check failed (%s)', (failure) => {
        const shown = marketShown(run(loads(lagged), retry, loads(lagged), retry, fails(failure)))
        expect(shown).toMatchObject({ checked: false, checkFailed: failure })
        expect(shown.settled).toMatchObject({ status: 'ready', load: lagged })
      })

      it('is not set by a load that is not a re-check', () => {
        expect(marketShown(run(fails('unavailable'), retry, loads(lagged)))).toMatchObject({ checked: false })
        expect(marketShown(run(fails('demo'), retry, loads(lagged)))).toMatchObject({ checked: false })
      })
    })

    it('ignores a second retry while a check is running: one check, one call', () => {
      const checking = run(loads(lagged), retry)
      expect(retry(checking)).toBe(checking)
    })
  })

  describe('retries that are not re-checks behave as before', () => {
    it('a retry from unavailable shows loading, not the old failure', () => {
      const state = run(fails('rate-limited'), retry)
      expect(state.recheck).toBe(false)
      expect(marketShown(state)).toEqual({ settled: null, checking: false, checkFailed: null, checked: false })
    })

    it('a failed retry from unavailable is unavailable again', () => {
      const shown = marketShown(run(fails('rate-limited'), retry, fails('unavailable')))
      expect(shown.settled).toMatchObject({ status: 'unavailable', failure: 'unavailable' })
      expect(shown.checkFailed).toBeNull()
    })

    it('a retry from demo shows loading', () => {
      const state = run(fails('demo'), retry)
      expect(state.recheck).toBe(false)
      expect(marketShown(state).settled).toBeNull()
    })

    it('a retry while the first load runs restarts it', () => {
      const state = retry(INITIAL_MARKET)
      expect(state).toEqual({ attempt: 1, recheck: false, settled: null })
    })
  })

  it('never shows a result from an attempt already superseded', () => {
    const state = run(fails('unavailable'), retry)
    const stale: MarketAction = { type: 'settle', attempt: 0, outcome: { ok: true, load: lagged }, asOf: T }
    expect(marketReducer(state, stale)).toBe(state)
  })
})

describe('loadOptionsOf', () => {
  it('gives a re-check no rate-limit retries, so its own first 429 ends it', () => {
    expect(loadOptionsOf(run(loads(lagged), retry))).toEqual({ rateLimitRetries: 0 })
  })

  it('leaves every other load to the queue defaults', () => {
    expect(loadOptionsOf(INITIAL_MARKET)).toBeUndefined()
    expect(loadOptionsOf(run(fails('rate-limited'), retry))).toBeUndefined()
  })
})
