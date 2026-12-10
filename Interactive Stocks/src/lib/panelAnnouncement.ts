// What App's pick live region says, from both of the main panel's loads: the
// picked stock's quote and its chart. The words come from panelText, as the
// panel's own do, so the two cannot disagree.

import type { RangeKey } from '../types'
import type { Failure } from './massive'
import { pickAnnouncement, unavailableText } from './panelText'

type Load = 'loading' | 'ready' | 'demo' | 'unavailable'

/** The chart, as the panel's Unavailable text and the pick region name it: "the 1M chart". */
export function chartWhat(range: RangeKey): string {
  return `the ${range} chart`
}

/**
 * pickAnnouncement, with the chart. While the panel does not show the picked
 * stock, it is pickAnnouncement's text. Once it does, the region says so when
 * the stock's chart has settled, and adds why the chart did not load when it
 * failed ("Showing NVDA. No data came back for the 1M chart."). It is empty
 * while that chart loads, as while a failed chart is tried again, so a second
 * failure goes from empty back to the message and is announced again.
 */
export function panelAnnouncement(panel: {
  /** The stock picked. */
  readonly symbol: string
  /** The stock the panel's quote shows: the picked one, the previous one while it loads, or null. */
  readonly shown: string | null
  /** The picked stock's quote, as useQuote reports it. */
  readonly status: Load
  readonly failure?: Exclude<Failure, 'demo'>
  /** The picked stock's chart, as useBars reports it, and its range. */
  readonly chart: { readonly range: RangeKey; readonly status: Load; readonly failure?: Exclude<Failure, 'demo'> }
}): string {
  const { chart, ...pick } = panel
  if (pick.shown !== pick.symbol) return pickAnnouncement(pick)
  if (chart.status === 'loading') return ''
  const said = pickAnnouncement(pick)
  return chart.status === 'unavailable' ? `${said}. ${unavailableText(chartWhat(chart.range), chart.failure)}` : said
}
