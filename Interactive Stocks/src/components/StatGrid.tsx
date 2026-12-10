import type { ReactNode } from 'react'
import type { Quote } from '../types'
import { formatCompact, formatPrice } from '../lib/format'

interface Props {
  quote: Quote
  /** The quote's bars hold a previous close; with one bar, quote.prevClose is that bar's own close. */
  hasPrevious: boolean
}

export function StatGrid({ quote, hasPrevious }: Props) {
  const items: [string, ReactNode][] = [
    ['Open', formatPrice(quote.open)],
    ['High', formatPrice(quote.high)],
    ['Low', formatPrice(quote.low)],
    [
      'Prev close',
      hasPrevious ? (
        formatPrice(quote.prevClose)
      ) : (
        <>
          <span aria-hidden>—</span>
          <span className="sr-only">none</span>
        </>
      ),
    ],
    ['Volume', formatCompact(quote.volume)],
  ]
  return (
    <div className="stats">
      {items.map(([label, value]) => (
        <div className="stat" key={label}>
          <span className="stat__label">{label}</span>
          <span className="stat__value">{value}</span>
        </div>
      ))}
    </div>
  )
}
