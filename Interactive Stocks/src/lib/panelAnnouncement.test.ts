import { describe, expect, it } from 'vitest'
import { chartWhat, panelAnnouncement } from './panelAnnouncement'
import { pickAnnouncement, unavailableText } from './panelText'

type Panel = Parameters<typeof panelAnnouncement>[0]
const ready = { range: '1M', status: 'ready' } as const

describe('chartWhat', () => {
  it('names a chart by its range', () => {
    expect(chartWhat('1M')).toBe('the 1M chart')
    expect(chartWhat('1Y')).toBe('the 1Y chart')
  })
})

describe('panelAnnouncement', () => {
  it('says what pickAnnouncement says while the picked stock is not shown', () => {
    const picks: Omit<Panel, 'chart'>[] = [
      { symbol: 'NVDA', shown: 'AAPL', status: 'loading' },
      { symbol: 'NVDA', shown: null, status: 'loading' },
      { symbol: 'NVDA', shown: null, status: 'unavailable', failure: 'rate-limited' },
      { symbol: 'NVDA', shown: null, status: 'unavailable' },
    ]
    for (const pick of picks) {
      for (const status of ['loading', 'ready', 'unavailable'] as const) {
        expect(panelAnnouncement({ ...pick, chart: { range: '1M', status } })).toBe(pickAnnouncement(pick))
      }
    }
  })

  it('says which stock the panel shows once its chart has loaded too', () => {
    expect(panelAnnouncement({ symbol: 'NVDA', shown: 'NVDA', status: 'ready', chart: ready })).toBe('Showing NVDA')
    expect(
      panelAnnouncement({ symbol: 'NVDA', shown: 'NVDA', status: 'demo', chart: { range: '1M', status: 'demo' } }),
    ).toBe('Showing NVDA')
  })

  it.each([
    ['rate-limited', "Showing NVDA. Couldn't load the 3M chart: the data provider allows only a few calls a minute."],
    ['unavailable', 'Showing NVDA. No data came back for the 3M chart.'],
    [undefined, 'Showing NVDA. No data came back for the 3M chart.'],
  ] as const)('adds why the chart did not load (%s), in the words the panel shows', (failure, said) => {
    const chart = { range: '3M', status: 'unavailable', failure } as const
    expect(panelAnnouncement({ symbol: 'NVDA', shown: 'NVDA', status: 'ready', chart })).toBe(said)
    expect(said).toContain(unavailableText(chartWhat('3M'), failure))
  })

  it('says nothing while the chart of the stock shown loads, so a retry that fails again is announced again', () => {
    expect(
      panelAnnouncement({ symbol: 'NVDA', shown: 'NVDA', status: 'ready', chart: { range: '1M', status: 'loading' } }),
    ).toBe('')
  })
})
