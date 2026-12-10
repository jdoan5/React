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
//   - A background budget (optional). The watchlist is unlimited and every row's
//     sparkline costs a call, so without one a long list spends calls until a
//     429, and that shared pause then stalls the user's own clicks too. With a
//     budget, low-priority work starts only while fewer than `calls` paid calls
//     went out in the last `windowMs`, so it never takes the last call of a
//     minute. The user's calls never wait for it, but they do count against it:
//     the provider's limit does not care who spent a call. A request the proxy
//     answers with more than one upstream call (the market pair: two) counts as
//     that many. Only an answer the task reports as free is refunded; in this
//     app that is an edge-cache HIT or the proxy's 503 no_api_key
//     (src/lib/massive.ts). Anything else counts as paid, even an answer the
//     proxy refused on its own, such as a 400.
//   - Across a reload (optional). The budget's paid calls and a 429 pause can be
//     handed in when the queue is built, and are reported each time they
//     change, so the owner can keep them for the tab's next page life. Without
//     that, a reload would open a fresh minute and end a pause early.
//
// Pure apart from the clock and timers, which are injected so the tests can
// drive time. The queue never touches storage itself: its owner does.

export type Priority = 'high' | 'low'

/**
 * What a task reports: data, a rate limit, or any other failure.
 *
 * `free`: the task says no upstream call was spent, so the background budget
 * gets it back. Which answers count is the task's call: in this app, an
 * edge-cache HIT or the proxy's 503 no_api_key (src/lib/massive.ts). A rate
 * limit is never free: it came from the provider.
 */
export type Outcome<T> =
  | { readonly kind: 'ok'; readonly value: T; readonly free?: boolean }
  | { readonly kind: 'rate-limited' }
  | { readonly kind: 'error'; readonly error: unknown; readonly free?: boolean }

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

export interface LowBudget {
  /** A LOW job starts only while fewer than `calls` paid calls (any priority) started in the last `windowMs`. */
  readonly calls: number
  readonly windowMs: number
}

export interface QueueOptions {
  maxConcurrent?: number
  baseCooldownMs?: number
  maxCooldownMs?: number
  /** How many times a rate-limited request is retried before giving up. */
  maxRateLimitRetries?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => void
  /** Off by default, so a queue without one behaves exactly as before. */
  lowBudget?: LowBudget
  /**
   * Start times of paid calls made before this queue was built (the tab's
   * previous page life), so a reload does not open a fresh minute. Used only
   * under a `lowBudget`; times already out of its window are dropped.
   */
  initialPaid?: readonly number[]
  /** Told the budget's paid start times each time they change (a copy), so they can be kept for `initialPaid`. */
  onPaidChange?: (paid: readonly number[]) => void
  /** The end of a 429 pause set before this queue was built, so a reload does not end it early. */
  initialPausedUntil?: number
  /** Told when a pause is set (its end) and when it is over (0), so it can be kept for `initialPausedUntil`. */
  onPauseChange?: (until: number) => void
}

interface Job {
  readonly seq: number
  priority: Priority
  attempts: number
  /** When this attempt went out — to tell a fresh rate limit from the tail of a burst. */
  sentAt: number
  readonly retries: number
  /** Upstream calls one attempt can spend: what it counts for against the budget. */
  readonly cost: number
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
  private readonly lowBudget: LowBudget | undefined
  private readonly onPaidChange: ((paid: readonly number[]) => void) | undefined
  private readonly onPauseChange: ((until: number) => void) | undefined

  private waiting: Job[] = []
  private inFlight = 0
  private pausedUntil = 0
  private cooldownMs: number
  private seq = 0
  private wakeAt = Infinity
  /** When the latest rate-limit event began. */
  private lastLimitAt = -Infinity
  /**
   * `sentAt` of every start that may have cost an upstream call, in start order,
   * beginning with any handed over in `initialPaid`; once per call a start can
   * spend, so a two-call start is here twice. Only kept under a budget.
   */
  private paid: number[] = []

  constructor(options: QueueOptions = {}) {
    this.maxConcurrent = options.maxConcurrent ?? 3
    this.baseCooldownMs = options.baseCooldownMs ?? 15_000
    this.maxCooldownMs = options.maxCooldownMs ?? 60_000
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? 4
    this.now = options.now ?? (() => Date.now())
    this.setTimer = options.setTimer ?? ((fn, ms) => void setTimeout(fn, ms))
    this.lowBudget = options.lowBudget
    this.onPaidChange = options.onPaidChange
    this.onPauseChange = options.onPauseChange
    this.cooldownMs = this.baseCooldownMs

    // What an earlier page life handed over. A time later than now can only come
    // from a clock that has since moved back. Taken at face value it could hold
    // the queue for hours, so it is cut to the most it could mean: a call spent
    // just now (held for one window), or a pause as long as a 429 can set.
    const now = this.now()
    const given = options.initialPaid ?? []
    if (this.lowBudget && given.length > 0) {
      const windowMs = this.lowBudget.windowMs
      this.paid = given.map((at) => Math.min(at, now)).filter((at) => now - at < windowMs)
      if (this.paid.length !== given.length || this.paid.some((at, i) => at !== given[i])) this.paidChanged()
    }
    const until = options.initialPausedUntil ?? 0
    const kept = Math.min(until, now + this.maxCooldownMs)
    this.pausedUntil = kept > now ? kept : 0
    if (this.pausedUntil !== until) this.onPauseChange?.(this.pausedUntil)
  }

  /** `cost`: how many upstream calls one attempt can spend, each counted against the budget. */
  enqueue<T>(
    run: () => Promise<Outcome<T>>,
    priority: Priority = 'high',
    retries: number = this.maxRateLimitRetries,
    cost = 1,
  ): Ticket<T> {
    let job!: Job
    const promise = new Promise<T>((resolve, reject) => {
      job = {
        seq: this.seq++,
        priority,
        attempts: 0,
        sentAt: 0,
        retries,
        cost,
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
    // The pause is over: say so, so it is not handed to the next page life.
    if (this.pausedUntil !== 0) this.setPausedUntil(0)
    while (this.inFlight < this.maxConcurrent && this.waiting.length > 0) {
      // `waiting` is high before low, so once a low job is held by the budget
      // everything behind it is low too and nothing else may start. High jobs —
      // a promoted row included — skip this: the user is waiting on them.
      if (this.waiting[0]!.priority === 'low') {
        const opensAt = this.budgetOpensAt(now)
        if (opensAt > now) {
          this.wake(opensAt)
          return
        }
      }
      this.start(this.waiting.shift()!)
    }
  }

  /** When a low job may start: `now` if the budget has room, else when the oldest paid call leaves the window. */
  private budgetOpensAt(now: number): number {
    const budget = this.lowBudget
    if (!budget) return now
    if (this.prunePaid(now, budget)) this.paidChanged()
    // An empty window has no oldest call to wait for: a budget of 0 would ask
    // for a timer at Infinity, which setTimeout treats as 0 — a busy loop.
    if (this.paid.length < budget.calls || this.paid.length === 0) return now
    return Math.min(...this.paid) + budget.windowMs
  }

  /** Drop the paid calls that have left the window. True if any did. */
  private prunePaid(now: number, budget: LowBudget): boolean {
    const before = this.paid.length
    this.paid = this.paid.filter((at) => now - at < budget.windowMs)
    return this.paid.length !== before
  }

  private paidChanged(): void {
    this.onPaidChange?.([...this.paid])
  }

  private setPausedUntil(at: number): void {
    if (at === this.pausedUntil) return
    this.pausedUntil = at
    this.onPauseChange?.(at)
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
    if (this.lowBudget) {
      // Paid until proven free: whether an answer cost nothing is only known
      // once the response is back. Pruned here too, so a stream of high jobs
      // with no low job to check the budget cannot grow the list for ever.
      this.prunePaid(job.sentAt, this.lowBudget)
      for (let call = 0; call < job.cost; call += 1) this.paid.push(job.sentAt)
      this.paidChanged()
    }
    job.run().then(
      (outcome) => {
        this.inFlight--
        if (outcome.kind !== 'rate-limited' && outcome.free) this.refund(job.sentAt, job.cost)
        if (outcome.kind === 'rate-limited') {
          // One burst is one event. Requests that were already on the wire when
          // the first 429 came back return 429 too; escalating for each would
          // turn a single 15s pause into 60s. Only a request sent AFTER the
          // latest event began is fresh evidence that the limit still holds.
          if (job.sentAt > this.lastLimitAt) {
            this.lastLimitAt = this.now()
            this.setPausedUntil(Math.max(this.pausedUntil, this.now() + this.cooldownMs))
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

  /**
   * Give back the `cost` calls a free answer did not spend. Entries are bare
   * times, so dropping any equal to `sentAt` is as good as dropping this start's
   * own. Already gone if the answer took longer than the window.
   */
  private refund(sentAt: number, cost: number): void {
    let given = 0
    while (given < cost) {
      const index = this.paid.indexOf(sentAt)
      if (index === -1) break
      this.paid.splice(index, 1)
      given += 1
    }
    if (given > 0) this.paidChanged()
  }
}
