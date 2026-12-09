// Every call to the data API goes through one queue.
//
// The free massive.com plan allows 5 calls a minute, and that budget is shared
// by every visitor, because one API key sits behind the proxy. Before this
// queue, a call that hit the limit fell back to invented demo prices without
// saying so. Now it waits:
//
//   - Priority. What the user is looking at (the main panel, a search) runs
//     before the watchlist rows trickling in beside it.
//   - One pause for everyone. When any call is rate-limited, the whole queue
//     waits — 15s, then 30s, then 60s — instead of each caller retrying on its
//     own and colliding again. A success resets the escalation.
//   - Cancel before spend. A request nobody is waiting for any more (the user
//     moved on) is dropped before it costs a call.
//
// Pure apart from the clock and timers, which are injected so the tests can
// drive time.

export type Priority = 'high' | 'low'

/** What a task reports: data, a rate limit, or any other failure. */
export type Outcome<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'rate-limited' }
  | { readonly kind: 'error'; readonly error: unknown }

export class RateLimitedError extends Error {
  constructor() {
    super('The data provider allows only a few calls a minute, and the limit was reached.')
    this.name = 'RateLimitedError'
  }
}

export function abortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

export interface Ticket<T> {
  readonly promise: Promise<T>
  /** Drop the request if it has not started yet. True if it was dropped. */
  cancel(): boolean
  /** Move a still-queued request into the high-priority line. */
  promote(): void
}

export interface QueueOptions {
  maxConcurrent?: number
  baseCooldownMs?: number
  maxCooldownMs?: number
  /** How many times a rate-limited request is retried before giving up. */
  maxRateLimitRetries?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => void
}

interface Job {
  readonly seq: number
  priority: Priority
  attempts: number
  /** When this attempt went out — to tell a fresh rate limit from the tail of a burst. */
  sentAt: number
  readonly retries: number
  readonly run: () => Promise<Outcome<unknown>>
  readonly resolve: (value: unknown) => void
  readonly reject: (error: unknown) => void
}

const RANK: Record<Priority, number> = { high: 0, low: 1 }

export class RequestQueue {
  private readonly maxConcurrent: number
  private readonly baseCooldownMs: number
  private readonly maxCooldownMs: number
  private readonly maxRateLimitRetries: number
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => void

  private waiting: Job[] = []
  private inFlight = 0
  private pausedUntil = 0
  private cooldownMs: number
  private seq = 0
  private wakeAt = Infinity
  /** When the latest rate-limit event began. */
  private lastLimitAt = -Infinity

  constructor(options: QueueOptions = {}) {
    this.maxConcurrent = options.maxConcurrent ?? 3
    this.baseCooldownMs = options.baseCooldownMs ?? 15_000
    this.maxCooldownMs = options.maxCooldownMs ?? 60_000
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? 4
    this.now = options.now ?? (() => Date.now())
    this.setTimer = options.setTimer ?? ((fn, ms) => void setTimeout(fn, ms))
    this.cooldownMs = this.baseCooldownMs
  }

  enqueue<T>(
    run: () => Promise<Outcome<T>>,
    priority: Priority = 'high',
    retries: number = this.maxRateLimitRetries,
  ): Ticket<T> {
    let job!: Job
    const promise = new Promise<T>((resolve, reject) => {
      job = {
        seq: this.seq++,
        priority,
        attempts: 0,
        sentAt: 0,
        retries,
        run: run as () => Promise<Outcome<unknown>>,
        resolve: resolve as (value: unknown) => void,
        reject,
      }
    })
    this.insert(job)
    this.pump()
    return {
      promise,
      cancel: () => {
        const index = this.waiting.indexOf(job)
        if (index === -1) return false
        this.waiting.splice(index, 1)
        job.reject(abortError())
        return true
      },
      promote: () => {
        if (job.priority === 'high' || !this.waiting.includes(job)) return
        this.waiting.splice(this.waiting.indexOf(job), 1)
        job.priority = 'high'
        this.insert(job)
        this.pump()
      },
    }
  }

  /** Milliseconds until the queue may send again; 0 when it is not paused. */
  pausedForMs(): number {
    return Math.max(0, this.pausedUntil - this.now())
  }

  /** High before low; within a priority, first come first served. A retried job keeps its place. */
  private insert(job: Job): void {
    const after = this.waiting.findIndex(
      (other) => RANK[other.priority] > RANK[job.priority] || (other.priority === job.priority && other.seq > job.seq),
    )
    if (after === -1) this.waiting.push(job)
    else this.waiting.splice(after, 0, job)
  }

  private pump(): void {
    const now = this.now()
    if (now < this.pausedUntil) {
      this.wake(this.pausedUntil)
      return
    }
    while (this.inFlight < this.maxConcurrent && this.waiting.length > 0) {
      this.start(this.waiting.shift()!)
    }
  }

  /** One timer at a time, for the earliest moment anything can run again. */
  private wake(at: number): void {
    if (at >= this.wakeAt) return
    this.wakeAt = at
    this.setTimer(() => {
      this.wakeAt = Infinity
      this.pump()
    }, Math.max(0, at - this.now()))
  }

  private start(job: Job): void {
    this.inFlight++
    job.sentAt = this.now()
    job.run().then(
      (outcome) => {
        this.inFlight--
        if (outcome.kind === 'rate-limited') {
          // One burst is one event. Requests that were already on the wire when
          // the first 429 came back return 429 too; escalating for each would
          // turn a single 15s pause into 60s. Only a request sent AFTER the
          // latest event began is fresh evidence that the limit still holds.
          if (job.sentAt > this.lastLimitAt) {
            this.lastLimitAt = this.now()
            this.pausedUntil = Math.max(this.pausedUntil, this.now() + this.cooldownMs)
            this.cooldownMs = Math.min(this.cooldownMs * 2, this.maxCooldownMs)
          }
          job.attempts++
          if (job.attempts > job.retries) job.reject(new RateLimitedError())
          else this.insert(job)
        } else if (outcome.kind === 'ok') {
          this.cooldownMs = this.baseCooldownMs
          job.resolve(outcome.value)
        } else {
          job.reject(outcome.error)
        }
        this.pump()
      },
      (error: unknown) => {
        this.inFlight--
        job.reject(error)
        this.pump()
      },
    )
  }
}
