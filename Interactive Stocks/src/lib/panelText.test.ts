import { describe, expect, it } from 'vitest'
import { pickAnnouncement, unavailableText } from './panelText'

describe('unavailableText', () => {
  it('says why a stock or a chart did not load', () => {
    expect(unavailableText('NVDA', 'rate-limited')).toBe(
      "Couldn't load NVDA: the data provider allows only a few calls a minute.",
    )
    expect(unavailableText('the 1M chart', 'unavailable')).toBe('No data came back for the 1M chart.')
    // No reason recorded: still a failure, said plainly.
    expect(unavailableText('NVDA')).toBe('No data came back for NVDA.')
  })
})

describe('pickAnnouncement', () => {
  it('says which stock is loading while the panel still shows the previous one', () => {
    expect(pickAnnouncement({ symbol: 'NVDA', shown: 'AAPL', status: 'loading' })).toBe('Loading NVDA…')
  })

  it('says which stock the panel shows', () => {
    expect(pickAnnouncement({ symbol: 'NVDA', shown: 'NVDA', status: 'ready' })).toBe('Showing NVDA')
    expect(pickAnnouncement({ symbol: 'NVDA', shown: 'NVDA', status: 'demo' })).toBe('Showing NVDA')
  })

  it('says why a pick failed, in the words the panel shows', () => {
    for (const failure of ['rate-limited', 'unavailable', undefined] as const) {
      expect(pickAnnouncement({ symbol: 'NVDA', shown: null, status: 'unavailable', failure })).toBe(
        unavailableText('NVDA', failure),
      )
    }
  })

  it('says nothing while nothing is shown and nothing has failed, so a retry that fails again is announced again', () => {
    expect(pickAnnouncement({ symbol: 'NVDA', shown: null, status: 'loading' })).toBe('')
  })
})
