// Client for our own /api/massive proxy (which holds the API key).
//
// Three layers, outermost first:
//   1. A short-lived cache. The data is end-of-day, so re-selecting a symbol or
//      switching back to a range is served without touching the network.
//   2. In-flight sharing. Two components asking for the same path at once —
//      the main panel and a watchlist row for the same stock — share ONE call.
//   3. The RequestQueue: priorities, one shared pause after a rate limit, and
//      cancellation before a call is spent (see requestQueue.ts).

import { abortError, RateLimitedError, RequestQueue, type Outcome, type Priority, type Ticket } from './requestQueue'

export class MassiveError extends Error {
  status: number
  code: string
  constructor(status: number, code: string) {
    super(`massive ${status} ${code}`)
    this.status = status
    this.code = code
  }
}

/**
 * Why a request failed, in the terms the UI needs.
 *
 * Only 'demo' — no API key configured — justifies showing invented data, and
 * then the whole app says so. A rate limit or any other failure is reported as
 * what it is; before this, every failure silently became demo prices.
 */
export type Failure = 'demo' | 'rate-limited' | 'unavailable'

export function classifyFailure(error: unknown): Failure {
  if (error instanceof RateLimitedError) return 'rate-limited'
  if (error instanceof MassiveError && error.status === 503 && error.code === 'no_api_key') return 'demo'
  return 'unavailable'
}

export function isAbort(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError'
}

const TTL_MS = 10 * 60_000
interface Entry {
  ts: number
  data: unknown
}
const memory = new Map<string, Entry>()

function fromSession(key: string): Entry | undefined {
  try {
    const raw = sessionStorage.getItem(`mq:${key}`)
    return raw ? (JSON.parse(raw) as Entry) : undefined
  } catch {
    return undefined
  }
}

function toSession(key: string, entry: Entry): void {
  try {
    sessionStorage.setItem(`mq:${key}`, JSON.stringify(entry))
  } catch {
    // storage full / unavailable — memory cache still applies
  }
}

const queue = new RequestQueue()

/** One network attempt, reported as an Outcome the queue understands. */
async function fetchOnce(path: string): Promise<Outcome<unknown>> {
  try {
    // Deliberately no abort signal: other callers may be sharing this request.
    const res = await fetch(`/api/massive?path=${encodeURIComponent(path)}`)
    if (res.status === 429) return { kind: 'rate-limited' }
    if (!res.ok) {
      let code = 'request_failed'
      try {
        const body = (await res.json()) as { error?: string }
        if (body.error) code = body.error
      } catch {
        // non-JSON error body
      }
      return { kind: 'error', error: new MassiveError(res.status, code) }
    }
    return { kind: 'ok', value: await res.json() }
  } catch (error) {
    return { kind: 'error', error }
  }
}

interface Shared {
  ticket: Ticket<unknown>
  promise: Promise<unknown>
  waiters: number
}
const inflight = new Map<string, Shared>()

export interface GetOptions {
  signal?: AbortSignal
  /** 'low' for background rows, so the view the user is looking at goes first. */
  priority?: Priority
  /** Rate-limit retries before giving up. 0 for things the user is waiting on, like search. */
  rateLimitRetries?: number
}

export function massiveGet<T>(path: string, options: GetOptions = {}): Promise<T> {
  const { signal, priority = 'high', rateLimitRetries } = options
  if (signal?.aborted) return Promise.reject(abortError())

  const hit = memory.get(path) ?? fromSession(path)
  if (hit && Date.now() - hit.ts < TTL_MS) {
    memory.set(path, hit)
    return Promise.resolve(hit.data as T)
  }

  let shared = inflight.get(path)
  if (!shared) {
    const ticket = queue.enqueue(() => fetchOnce(path), priority, rateLimitRetries)
    const entry: Shared = {
      ticket,
      waiters: 0,
      promise: ticket.promise.then(
        (data) => {
          const cached: Entry = { ts: Date.now(), data }
          memory.set(path, cached)
          toSession(path, cached)
          return data
        },
        (error: unknown) => {
          // Stale-if-error: an EXPIRED copy of real data beats an error, and by
          // far beats invented data. The data is end-of-day, so an entry from
          // earlier in this session is at worst a day behind. Not on abort —
          // nobody is waiting for it then.
          if (hit && !isAbort(error)) return hit.data
          throw error
        },
      ),
    }
    const clear = () => {
      if (inflight.get(path) === entry) inflight.delete(path)
    }
    entry.promise.then(clear, clear)
    inflight.set(path, entry)
    shared = entry
  } else if (priority === 'high') {
    shared.ticket.promote()
  }

  const entry = shared
  entry.waiters++
  if (!signal) return entry.promise as Promise<T>

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      entry.waiters--
      // The last one out cancels it — if it has not been sent yet, it costs nothing.
      // And it leaves the map NOW, not when its rejection settles a microtask
      // later: React remounts in the same tick (StrictMode does it on every
      // mount), and a remount that found this dead entry would join it, receive
      // its AbortError, ignore it as an abort, and wait forever.
      if (entry.waiters === 0 && entry.ticket.cancel() && inflight.get(path) === entry) {
        inflight.delete(path)
      }
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    entry.promise.then(
      (data) => {
        signal.removeEventListener('abort', onAbort)
        resolve(data as T)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}
