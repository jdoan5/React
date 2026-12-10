// What one stock's series (useSeries) keeps on screen between answers, decided
// in pure functions so the hook only stores the result and the rules are tested.

/** The parts of a settled answer (useSeries' Settled) these functions read. */
export interface Answer {
  /** The request it answers: symbol, generation and attempt. */
  readonly key: string
  readonly symbol: string
  readonly status: 'ready' | 'demo' | 'unavailable'
  /** With 'unavailable': the provider answered with too little history. */
  readonly empty?: boolean
}

/** useSeries' state. */
export interface Held<A extends Answer> {
  /** The latest answer, under whichever key it was asked. */
  readonly answer: A
  /** What the series shows after it: a 'ready' or 'demo' answer, or null. */
  readonly shown: A | null
}

/**
 * The state once `next` settles. `generation` is the one `next` was asked under.
 *
 * A 'ready' or 'demo' answer is shown. A failure to get an answer (rate limit,
 * network, server error) for the stock already shown, asked under a generation
 * other than '', keeps that stock's last 'ready' or 'demo' answer on screen: a
 * watchlist row whose history, asked again under a new market pair, failed
 * keeps its sparkline and quote. The failure is still the answer, so the
 * request's status is 'unavailable' (heldFor's `current`).
 *
 * Any other 'unavailable' answer shows nothing: a failure for another stock,
 * any failure under '' (the main panel), and an answer with too little history
 * (`empty`), which is the provider's answer rather than a failure to get one.
 */
export function hold<A extends Answer>(held: Held<A> | null, next: A, generation: string): Held<A> {
  if (next.status !== 'unavailable') return { answer: next, shown: next }
  const last = held?.shown ?? null
  const keep =
    !next.empty && generation !== '' && last !== null && last.status !== 'unavailable' && last.symbol === next.symbol
  return { answer: next, shown: keep ? last : null }
}

/**
 * What a series reports while its request is `key`: the answer to that request
 * (`current`, null while it loads), and what it shows.
 */
export function heldFor<A extends Answer>(held: Held<A> | null, key: string): { current: A | null; shown: A | null } {
  return { current: held?.answer.key === key ? held.answer : null, shown: held?.shown ?? null }
}
