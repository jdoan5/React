import { describe, expect, it } from 'vitest'
import { caughtUpText, checkFailedText, marketAnnouncement, stillMissingText } from './marketText'

// What App passes: the whole MarketState. Only these fields are read.
type Announced = Parameters<typeof marketAnnouncement>[0]
function market(over: Partial<Announced>): Announced {
  return { status: 'ready', market: null, expected: null, checkFailed: null, checked: false, ...over }
}
// Wed 9 Dec shown; Thu 10 Dec is the newest session in the calendar.
const shown = { date: '2026-12-09' }

describe('checkFailedText', () => {
  it('says why a re-check failed', () => {
    expect(checkFailedText('rate-limited')).toBe("Couldn't check: the data provider is busy. Try again in a minute.")
    expect(checkFailedText('unavailable')).toBe("Couldn't check right now.")
  })
})

describe('the outcome of a finished re-check', () => {
  it('says the newest close is still missing, and which day is shown', () => {
    expect(stillMissingText('2026-12-10', '2026-12-09')).toBe(
      "Checked: Thu, Dec 10 closes still aren't in. Showing Wed, Dec 9.",
    )
  })

  it('says the newest close is in', () => {
    expect(caughtUpText('2026-12-10')).toBe('Thu, Dec 10 closes are in.')
  })
})

describe('marketAnnouncement', () => {
  it('says nothing while loading, so a retry that fails the same way is announced again', () => {
    expect(marketAnnouncement(market({ status: 'loading' }))).toBe('')
  })

  it('says nothing for a good market, the demo, or a check still running', () => {
    expect(marketAnnouncement(market({ market: shown, expected: '2026-12-10' }))).toBe('')
    expect(marketAnnouncement(market({ status: 'demo', market: shown, expected: shown.date }))).toBe('')
  })

  it('announces a market that could not load, with the reason', () => {
    expect(marketAnnouncement(market({ status: 'unavailable', failure: 'rate-limited' }))).toMatch(
      /^Couldn't load market prices: the data provider allows only a few calls a minute/,
    )
    expect(marketAnnouncement(market({ status: 'unavailable', failure: 'unavailable' }))).toBe(
      "Couldn't load market prices.",
    )
    // No reason recorded: still a failure, said plainly.
    expect(marketAnnouncement(market({ status: 'unavailable' }))).toBe("Couldn't load market prices.")
  })

  it('announces a failed re-check in the same words the lag note shows', () => {
    expect(marketAnnouncement(market({ checkFailed: 'rate-limited' }))).toBe(checkFailedText('rate-limited'))
    expect(marketAnnouncement(market({ checkFailed: 'unavailable' }))).toBe(checkFailedText('unavailable'))
  })

  describe('announces the outcome of a re-check that finished', () => {
    it('when the newest close is still not in, in the words the lag note shows', () => {
      expect(marketAnnouncement(market({ checked: true, market: shown, expected: '2026-12-10' }))).toBe(
        stillMissingText('2026-12-10', '2026-12-09'),
      )
    })

    it('when it is in', () => {
      expect(marketAnnouncement(market({ checked: true, market: shown, expected: '2026-12-09' }))).toBe(
        'Wed, Dec 9 closes are in.',
      )
    })

    it('only for a ready market', () => {
      expect(marketAnnouncement(market({ status: 'demo', checked: true, market: shown, expected: shown.date }))).toBe('')
    })
  })
})
