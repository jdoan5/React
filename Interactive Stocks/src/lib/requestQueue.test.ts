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
