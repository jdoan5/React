import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RateLimitedError, RequestQueue, type Outcome } from './requestQueue'

/** A task the test finishes by hand, recording when it started. */
function controllable<T>(log: string[], name: string) {
  let finish!: (outcome: Outcome<T>) => void
  const run = () => {
    log.push(name)
    return new Promise<Outcome<T>>((resolve) => {
      finish = resolve
    })
  }
  return { run, finish: (outcome: Outcome<T>) => finish(outcome) }
}

const ok = <T,>(value: T): Outcome<T> => ({ kind: 'ok', value })
const limited: Outcome<never> = { kind: 'rate-limited' }

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('RequestQueue ordering', () => {
  it('never runs more than maxConcurrent at once', async () => {
    const log: string[] = []
    const queue = new RequestQueue({ maxConcurrent: 2 })
    const tasks = ['a', 'b', 'c'].map((n) => controllable<string>(log, n))
    tasks.forEach((t) => queue.enqueue(t.run))
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toEqual(['a', 'b'])
    tasks[0]!.finish(ok('a'))
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toEqual(['a', 'b', 'c'])
  })

  it('serves what the user is looking at before the watchlist', async () => {
    const log: string[] = []
    const queue = new RequestQueue({ maxConcurrent: 1 })
    const first = controllable<string>(log, 'first')
    queue.enqueue(first.run) // occupies the only slot
    queue.enqueue(controllable<string>(log, 'row-1').run, 'low')
    queue.enqueue(controllable<string>(log, 'row-2').run, 'low')
    queue.enqueue(controllable<string>(log, 'main').run, 'high')
    first.finish(ok('x'))
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toEqual(['first', 'main'])
  })

  it('promote moves a queued row ahead of the other rows', async () => {
    const log: string[] = []
    const queue = new RequestQueue({ maxConcurrent: 1 })
    const first = controllable<string>(log, 'first')
    queue.enqueue(first.run)
    queue.enqueue(controllable<string>(log, 'row-1').run, 'low')
    const row2 = queue.enqueue(controllable<string>(log, 'row-2').run, 'low')
    row2.promote()
    first.finish(ok('x'))
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toEqual(['first', 'row-2'])
  })
})

describe('RequestQueue rate limits', () => {
  it('pauses everyone after a 429, then retries the same request', async () => {
    const log: string[] = []
    const queue = new RequestQueue({ maxConcurrent: 1, baseCooldownMs: 15_000 })
    let calls = 0
    const ticket = queue.enqueue<string>(async () => {
      log.push(`try-${++calls}`)
      return calls === 1 ? limited : ok('data')
    })
    const other = queue.enqueue<string>(async () => {
      log.push('other')
      return ok('other')
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toEqual(['try-1'])
    expect(queue.pausedForMs()).toBeGreaterThan(14_000)

    await vi.advanceTimersByTimeAsync(14_999)
    expect(log).toEqual(['try-1']) // nobody sends during the pause
    await vi.advanceTimersByTimeAsync(1)
    await expect(ticket.promise).resolves.toBe('data')
    await expect(other.promise).resolves.toBe('other')
    expect(log).toEqual(['try-1', 'try-2', 'other']) // the retried request keeps its place
  })

  it('doubles the pause on repeated limits, up to the cap', async () => {
    const queue = new RequestQueue({ maxConcurrent: 1, baseCooldownMs: 15_000, maxCooldownMs: 60_000, maxRateLimitRetries: 9 })
    const startedAt: number[] = []
    queue.enqueue(async () => {
      startedAt.push(Date.now())
      return startedAt.length < 5 ? limited : ok('done')
    })
    await vi.advanceTimersByTimeAsync(200_000)
    const gaps = startedAt.slice(1).map((t, i) => t - startedAt[i]!)
    expect(gaps).toEqual([15_000, 30_000, 60_000, 60_000])
  })

  it('one burst of 429s is ONE rate-limit event, not three escalations', async () => {
    // Three requests sent together all come back 429. The pause must be the
    // base 15s — escalating once per reply would make one burst cost 60s.
    const queue = new RequestQueue({ maxConcurrent: 3, baseCooldownMs: 15_000 })
    const startedAt: number[] = []
    let n = 0
    const task = async () => {
      startedAt.push(Date.now())
      return n++ < 3 ? limited : ok('x')
    }
    const tickets = [queue.enqueue(task), queue.enqueue(task), queue.enqueue(task)]
    const t0 = Date.now()
    await vi.advanceTimersByTimeAsync(15_000)
    await Promise.all(tickets.map((t) => t.promise))
    expect(startedAt.slice(3).every((t) => t - t0 === 15_000)).toBe(true)
  })

  it('a success resets the escalation', async () => {
    const queue = new RequestQueue({ maxConcurrent: 1, baseCooldownMs: 15_000 })
    const startedAt: number[] = []
    const outcomes: Outcome<string>[] = [limited, ok('a'), limited, ok('b')]
    const task = async () => {
      startedAt.push(Date.now())
      return outcomes[startedAt.length - 1]!
    }
    void queue.enqueue(task).promise
    await vi.advanceTimersByTimeAsync(20_000)
    void queue.enqueue(task).promise
    await vi.advanceTimersByTimeAsync(20_000)
    // Both limits cost the base 15s: the success between them reset the doubling.
    expect([startedAt[1]! - startedAt[0]!, startedAt[3]! - startedAt[2]!]).toEqual([15_000, 15_000])
  })

  it('gives up after its retries with a RateLimitedError — never invented data', async () => {
    const queue = new RequestQueue({ maxConcurrent: 1, maxRateLimitRetries: 2 })
    const ticket = queue.enqueue(async () => limited)
    const settled = expect(ticket.promise).rejects.toBeInstanceOf(RateLimitedError)
    await vi.advanceTimersByTimeAsync(300_000)
    await settled
  })

  it('retries = 0 fails fast, for searches the user is waiting on', async () => {
    const queue = new RequestQueue()
    const ticket = queue.enqueue(async () => limited, 'high', 0)
    await expect(ticket.promise).rejects.toBeInstanceOf(RateLimitedError)
  })

  it('passes other failures straight through without pausing', async () => {
    const queue = new RequestQueue()
    const boom = new Error('boom')
    await expect(queue.enqueue(async () => ({ kind: 'error', error: boom })).promise).rejects.toBe(boom)
    expect(queue.pausedForMs()).toBe(0)
  })
})

describe('RequestQueue cancel', () => {
  it('drops a request that has not started, so it never spends a call', async () => {
    const log: string[] = []
    const queue = new RequestQueue({ maxConcurrent: 1 })
    queue.enqueue(controllable<string>(log, 'busy').run)
    const later = queue.enqueue(controllable<string>(log, 'later').run)
    expect(later.cancel()).toBe(true)
    await expect(later.promise).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    expect(log).toEqual(['busy'])
  })

  it('cannot cancel a request already on the wire', async () => {
    const log: string[] = []
    const queue = new RequestQueue()
    const started = controllable<string>(log, 'started')
    const ticket = queue.enqueue(started.run)
    await vi.advanceTimersByTimeAsync(0)
    expect(ticket.cancel()).toBe(false)
    started.finish(ok('still delivered'))
    await expect(ticket.promise).resolves.toBe('still delivered')
  })
})

describe('RequestQueue background budget', () => {
  // A fixed instant, so every start time below is exact and the real clock never leaks in.
  const T0 = Date.UTC(2026, 11, 9, 15, 0, 0)
  const lowBudget = { calls: 4, windowMs: 60_000 }

  beforeEach(() => {
    vi.setSystemTime(T0)
  })

  /** A task that answers at once, recording in `at` how long after T0 it started. */
  function instant(at: Map<string, number>, name: string, extra: { free?: boolean } = {}) {
    return async (): Promise<Outcome<string>> => {
      at.set(name, Date.now() - T0)
      return { kind: 'ok', value: name, ...extra }
    }
  }

  const rows = (n: number) => Array.from({ length: n }, (_, i) => `row-${i + 1}`)

  it('background work takes at most 4 calls a minute, and resumes when the oldest leaves the window', async () => {
    const queue = new RequestQueue({ maxConcurrent: 3, lowBudget })
    const at = new Map<string, number>()
    const tickets = rows(6).map((name) => queue.enqueue(instant(at, name), 'low'))
    await vi.advanceTimersByTimeAsync(0)
    expect([...at.keys()]).toEqual(['row-1', 'row-2', 'row-3', 'row-4'])
    await vi.advanceTimersByTimeAsync(59_999)
    expect(at.size).toBe(4) // slots were free all along: only the budget held them
    await vi.advanceTimersByTimeAsync(1)
    expect(Object.fromEntries(at)).toEqual({
      'row-1': 0,
      'row-2': 0,
      'row-3': 0,
      'row-4': 0,
      'row-5': 60_000,
      'row-6': 60_000,
    })
    await expect(Promise.all(tickets.map((t) => t.promise))).resolves.toEqual(rows(6))
  })

  it("the user's own calls never wait for the budget, but they count against it", async () => {
    const queue = new RequestQueue({ maxConcurrent: 3, lowBudget })
    const at = new Map<string, number>()
    const tickets = [
      queue.enqueue(instant(at, 'main'), 'high'),
      queue.enqueue(instant(at, 'search'), 'high'),
      queue.enqueue(instant(at, 'picked'), 'high'),
      queue.enqueue(instant(at, 'row-1'), 'low'),
      queue.enqueue(instant(at, 'row-2'), 'low'),
    ]
    await vi.advanceTimersByTimeAsync(0)
    // Three paid calls leave room for one row; the fourth paid call fills the minute.
    expect(Object.fromEntries(at)).toEqual({ main: 0, search: 0, picked: 0, 'row-1': 0 })
    await vi.advanceTimersByTimeAsync(59_999)
    expect(at.has('row-2')).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(at.get('row-2')).toBe(60_000)
    await Promise.all(tickets.map((t) => t.promise))
  })

  it('a request that can cost two upstream calls counts as two: the market pair', async () => {
    // The proxy answers the market pair with two upstream calls (its two days),
    // so the one request costs two of the provider's five a minute.
    const queue = new RequestQueue({ maxConcurrent: 3, lowBudget })
    const at = new Map<string, number>()
    const tickets = [
      queue.enqueue(instant(at, 'main'), 'high'),
      queue.enqueue(instant(at, 'pair'), 'high', undefined, 2),
      queue.enqueue(instant(at, 'row-1'), 'low'),
      queue.enqueue(instant(at, 'row-2'), 'low'),
    ]
    await vi.advanceTimersByTimeAsync(0)
    // Three upstream calls leave room for one row, as when the pair's days were two requests.
    expect(Object.fromEntries(at)).toEqual({ main: 0, pair: 0, 'row-1': 0 })
    await vi.advanceTimersByTimeAsync(59_999)
    expect(at.has('row-2')).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(at.get('row-2')).toBe(60_000)
    await Promise.all(tickets.map((t) => t.promise))
  })

  it('a free answer to a two-call request gives both calls back', async () => {
    const queue = new RequestQueue({ maxConcurrent: 1, lowBudget })
    const at = new Map<string, number>()
    const paid: (readonly number[])[] = []
    const watched = new RequestQueue({ maxConcurrent: 1, lowBudget, onPaidChange: (p) => paid.push(p) })
    const tickets = [
      queue.enqueue(instant(at, 'pair', { free: true }), 'high', undefined, 2),
      ...rows(4).map((name) => queue.enqueue(instant(at, name), 'low')),
      watched.enqueue(instant(new Map(), 'pair', { free: true }), 'high', undefined, 2),
    ]
    await vi.advanceTimersByTimeAsync(0)
    expect(Object.fromEntries(at)).toEqual({ pair: 0, 'row-1': 0, 'row-2': 0, 'row-3': 0, 'row-4': 0 })
    expect(paid).toEqual([[T0, T0], []])
    await Promise.all(tickets.map((t) => t.promise))
  })

  it('answers served from the edge cache are refunded, so cached rows fill at once', async () => {
    const queue = new RequestQueue({ maxConcurrent: 3, lowBudget })
    const at = new Map<string, number>()
    const tickets = rows(6).map((name) => queue.enqueue(instant(at, name, { free: true }), 'low'))
    await vi.advanceTimersByTimeAsync(0)
    expect(Object.fromEntries(at)).toEqual(Object.fromEntries(rows(6).map((name) => [name, 0])))
    await Promise.all(tickets.map((t) => t.promise))
  })

  it('an edge-cached failure is refunded too', async () => {
    const queue = new RequestQueue({ maxConcurrent: 3, lowBudget })
    const at = new Map<string, number>()
    const boom = new Error('not published yet')
    const tickets = rows(6).map((name) =>
      queue.enqueue(async (): Promise<Outcome<string>> => {
        at.set(name, Date.now() - T0)
        return { kind: 'error', error: boom, free: true }
      }, 'low'),
    )
    const settled = Promise.allSettled(tickets.map((t) => t.promise))
    await vi.advanceTimersByTimeAsync(0)
    expect(at.size).toBe(6)
    expect((await settled).every((s) => s.status === 'rejected' && s.reason === boom)).toBe(true)
  })

  it('a held row that the user selects (promote) starts at once', async () => {
    const queue = new RequestQueue({ maxConcurrent: 3, lowBudget })
    const at = new Map<string, number>()
    const tickets = rows(5).map((name) => queue.enqueue(instant(at, name), 'low'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(at.has('row-5')).toBe(false)
    tickets[4]!.promote()
    await vi.advanceTimersByTimeAsync(0)
    expect(at.get('row-5')).toBe(10_000)
    await Promise.all(tickets.map((t) => t.promise))
  })

  it('a held row that scrolls away is cancelled for free, and the rows behind it still start', async () => {
    const queue = new RequestQueue({ maxConcurrent: 3, lowBudget })
    const at = new Map<string, number>()
    const first = rows(4).map((name) => queue.enqueue(instant(at, name), 'low'))
    const held = queue.enqueue(instant(at, 'scrolled-away'), 'low')
    const behind = ['row-6', 'row-7', 'row-8', 'row-9'].map((name) => queue.enqueue(instant(at, name), 'low'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(held.cancel()).toBe(true)
    await expect(held.promise).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(50_000)
    expect(at.has('scrolled-away')).toBe(false)
    // All four start the moment the window frees: the cancelled job recorded no call.
    expect(['row-6', 'row-7', 'row-8', 'row-9'].map((name) => at.get(name))).toEqual([60_000, 60_000, 60_000, 60_000])
    await Promise.all([...first, ...behind].map((t) => t.promise))
  })

  it('is off unless asked for: without a budget, rows start as slots free, as before', async () => {
    const queue = new RequestQueue({ maxConcurrent: 3 })
    const at = new Map<string, number>()
    const tickets = rows(6).map((name) => queue.enqueue(instant(at, name), 'low'))
    await vi.advanceTimersByTimeAsync(0)
    expect(Object.fromEntries(at)).toEqual(Object.fromEntries(rows(6).map((name) => [name, 0])))
    await Promise.all(tickets.map((t) => t.promise))
  })

  it('a 429 pause still holds a row whose budget has room', async () => {
    const queue = new RequestQueue({ maxConcurrent: 3, baseCooldownMs: 15_000, lowBudget })
    const at = new Map<string, number>()
    const main = queue.enqueue(async () => limited, 'high', 0)
    await expect(main.promise).rejects.toBeInstanceOf(RateLimitedError)
    const row = queue.enqueue(instant(at, 'row-1'), 'low') // 1 paid call so far: room for 3 more
    await vi.advanceTimersByTimeAsync(14_999)
    expect(at.has('row-1')).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(at.get('row-1')).toBe(15_000)
    await row.promise
  })

  it('a row held by both the budget and a 429 pause waits for the later of the two', async () => {
    const queue = new RequestQueue({ maxConcurrent: 3, baseCooldownMs: 15_000, lowBudget })
    const at = new Map<string, number>()
    const tickets = rows(5).map((name) => queue.enqueue(instant(at, name), 'low'))
    await vi.advanceTimersByTimeAsync(50_000)
    // The budget reopens at 60 s, but this 429 at 50 s pauses everyone until 65 s.
    const main = queue.enqueue(async () => limited, 'high', 0)
    await expect(main.promise).rejects.toBeInstanceOf(RateLimitedError)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(at.has('row-5')).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(at.get('row-5')).toBe(65_000)
    await Promise.all(tickets.map((t) => t.promise))
  })
})

describe('RequestQueue state handed over from an earlier page life', () => {
  // The queue itself never touches storage: its owner hands the state in and is
  // told when it changes. These tests stand in for that owner.
  const T0 = Date.UTC(2026, 11, 9, 15, 0, 0)
  const lowBudget = { calls: 4, windowMs: 60_000 }

  beforeEach(() => {
    vi.setSystemTime(T0)
  })

  /** A task that answers at once, recording in `at` how long after T0 it started. */
  function instant(at: Map<string, number>, name: string, extra: { free?: boolean } = {}) {
    return async (): Promise<Outcome<string>> => {
      at.set(name, Date.now() - T0)
      return { kind: 'ok', value: name, ...extra }
    }
  }

  it('paid calls from before a reload still hold a row until the oldest is a minute old', async () => {
    const initialPaid = [T0 - 50_000, T0 - 40_000, T0 - 30_000, T0 - 20_000]
    const queue = new RequestQueue({ maxConcurrent: 3, lowBudget, initialPaid })
    const at = new Map<string, number>()
    const row = queue.enqueue(instant(at, 'row-1'), 'low')
    await vi.advanceTimersByTimeAsync(9_999)
    expect(at.has('row-1')).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(at.get('row-1')).toBe(10_000)
    await row.promise
  })

  it('drops handed-over calls already out of the window, and says so', async () => {
    const changes: number[][] = []
    const queue = new RequestQueue({
      lowBudget,
      initialPaid: [T0 - 90_000, T0 - 60_000, T0 - 5_000],
      onPaidChange: (paid) => changes.push([...paid]),
    })
    expect(changes).toEqual([[T0 - 5_000]])
    const at = new Map<string, number>()
    const rows = ['row-1', 'row-2', 'row-3'].map((name) => queue.enqueue(instant(at, name), 'low'))
    await vi.advanceTimersByTimeAsync(0)
    expect(at.size).toBe(3) // 1 call in the window leaves room for 3
    await Promise.all(rows.map((t) => t.promise))
  })

  it('reports the window each time it changes: on start, on refund and on prune', async () => {
    const changes: number[][] = []
    const queue = new RequestQueue({ maxConcurrent: 1, lowBudget, onPaidChange: (paid) => changes.push([...paid]) })
    const at = new Map<string, number>()
    await queue.enqueue(instant(at, 'paid'), 'low').promise
    expect(changes).toEqual([[T0]])
    await vi.advanceTimersByTimeAsync(1_000)
    await queue.enqueue(instant(at, 'edge-cached', { free: true }), 'low').promise
    expect(changes).toEqual([[T0], [T0, T0 + 1_000], [T0]])
    await vi.advanceTimersByTimeAsync(59_000)
    // A row checking the budget finds the first call gone, then spends one.
    await queue.enqueue(instant(at, 'later'), 'low').promise
    expect(changes).toEqual([[T0], [T0, T0 + 1_000], [T0], [], [T0 + 60_000]])
  })

  it('says nothing when nothing changed', async () => {
    const onPaidChange = vi.fn()
    const onPauseChange = vi.fn()
    new RequestQueue({ lowBudget, initialPaid: [T0 - 1_000], initialPausedUntil: 0, onPaidChange, onPauseChange })
    new RequestQueue({ lowBudget, onPaidChange, onPauseChange })
    expect(onPaidChange).not.toHaveBeenCalled()
    expect(onPauseChange).not.toHaveBeenCalled()
  })

  it('a 429 pause from before a reload holds everyone, the user too, until it ends', async () => {
    const pauses: number[] = []
    const queue = new RequestQueue({
      lowBudget,
      initialPausedUntil: T0 + 10_000,
      onPauseChange: (until) => pauses.push(until),
    })
    expect(queue.pausedForMs()).toBe(10_000)
    const at = new Map<string, number>()
    const main = queue.enqueue(instant(at, 'main'), 'high')
    await vi.advanceTimersByTimeAsync(9_999)
    expect(at.has('main')).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(at.get('main')).toBe(10_000)
    await main.promise
    expect(pauses).toEqual([0]) // over, so the owner can forget it
  })

  it('a pause that already ended before the reload is dropped at once', () => {
    const pauses: number[] = []
    const queue = new RequestQueue({ initialPausedUntil: T0 - 1, onPauseChange: (until) => pauses.push(until) })
    expect(queue.pausedForMs()).toBe(0)
    expect(pauses).toEqual([0])
  })

  it('reports a pause when a 429 sets it and when it ends', async () => {
    const pauses: number[] = []
    const queue = new RequestQueue({ baseCooldownMs: 15_000, onPauseChange: (until) => pauses.push(until) })
    let calls = 0
    const ticket = queue.enqueue<string>(async () => (++calls === 1 ? limited : ok('data')))
    await vi.advanceTimersByTimeAsync(0)
    expect(pauses).toEqual([T0 + 15_000])
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(ticket.promise).resolves.toBe('data')
    expect(pauses).toEqual([T0 + 15_000, 0])
  })

  it('times from a clock that has since moved back hold for one window or one longest pause, not for ever', async () => {
    const paidChanges: number[][] = []
    const pauses: number[] = []
    const queue = new RequestQueue({
      lowBudget,
      maxCooldownMs: 60_000,
      initialPaid: [T0 + 3_600_000, T0 + 3_600_000, T0 + 3_600_000, T0 + 3_600_000],
      initialPausedUntil: T0 + 3_600_000,
      onPaidChange: (paid) => paidChanges.push([...paid]),
      onPauseChange: (until) => pauses.push(until),
    })
    // Counted as spent now, and paused for the longest pause a 429 can set.
    expect(paidChanges).toEqual([[T0, T0, T0, T0]])
    expect(pauses).toEqual([T0 + 60_000])
    const at = new Map<string, number>()
    const main = queue.enqueue(instant(at, 'main'), 'high')
    const row = queue.enqueue(instant(at, 'row-1'), 'low')
    await vi.advanceTimersByTimeAsync(59_999)
    expect(at.size).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(Object.fromEntries(at)).toEqual({ main: 60_000, 'row-1': 60_000 })
    await Promise.all([main.promise, row.promise])
  })
})
