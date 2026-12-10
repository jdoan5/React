import { describe, expect, it } from 'vitest'
import { revealPanel, type PanelTarget } from './focus'

function recorder() {
  const calls: [string, unknown][] = []
  const panel: PanelTarget = {
    scrollIntoView: (options) => calls.push(['scrollIntoView', options]),
    focus: (options) => calls.push(['focus', options]),
  }
  return { panel, calls }
}

describe('revealPanel', () => {
  it('scrolls the panel into view, then moves focus into it without a second jump', () => {
    const { panel, calls } = recorder()
    revealPanel(panel, false)
    expect(calls).toEqual([
      ['scrollIntoView', { block: 'start', behavior: 'smooth' }],
      ['focus', { preventScroll: true }],
    ])
  })

  it('does not animate for anyone who asked for reduced motion', () => {
    const { panel, calls } = recorder()
    revealPanel(panel, true)
    expect(calls[0]).toEqual(['scrollIntoView', { block: 'start', behavior: 'auto' }])
    expect(calls[1]).toEqual(['focus', { preventScroll: true }])
  })
})
