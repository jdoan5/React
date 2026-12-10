import type { SessionDate } from '../types'

export function formatPrice(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n)
}

export function formatSigned(n: number): string {
  return `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(2)}`
}

export function formatPct(n: number): string {
  return `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(2)}%`
}

export function formatCompact(n: number): string {
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(n)
}

/**
 * Market dates are read in the market's own time zone. massive.com stamps each
 * daily bar at midnight New York time, so formatting it in the VIEWER's zone put
 * every bar on the previous day for anyone west of New York — a Friday close
 * labelled as Thursday's. Created once: building an Intl formatter is not free.
 */
const MARKET_DATE = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})

export function formatDate(ms: number): string {
  return MARKET_DATE.format(ms)
}

export function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

/**
 * The session date is a KEY, not a label: it names the market-wide request and
 * is compared with the dates the server sends back. So it is assembled from the
 * formatter's parts rather than taken from format(): a locale's pattern (field
 * order, separator) is CLDR data that has changed between ICU releases, and a
 * browser on a different release must still produce 'YYYY-MM-DD'.
 */
const SESSION_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** New York calendar date of an instant, 'YYYY-MM-DD'. Daily bars are stamped at
 *  midnight New York time, so for a bar's `t` this is its session. */
export function sessionDateOf(ms: number): SessionDate {
  let year = ''
  let month = ''
  let day = ''
  for (const part of SESSION_DATE.formatToParts(ms)) {
    if (part.type === 'year') year = part.value
    else if (part.type === 'month') month = part.value
    else if (part.type === 'day') day = part.value
  }
  return `${year}-${month}-${day}`
}

// A session date has no time zone of its own. Formatting its noon in UTC, read
// back in UTC, cannot land on a neighbouring day for any viewer.
const SESSION_SHORT = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })
const SESSION_LONG = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
})

/** 'Dec 8' ('short', the default) or 'Tue, Dec 8' ('long'). */
export function formatSessionDate(day: SessionDate, style: 'short' | 'long' = 'short'): string {
  const [y, m, d] = day.split('-').map(Number)
  return (style === 'long' ? SESSION_LONG : SESSION_SHORT).format(Date.UTC(y, m - 1, d, 12))
}
