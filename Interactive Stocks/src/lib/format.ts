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
