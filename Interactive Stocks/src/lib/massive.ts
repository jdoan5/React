// Client for our own /api/massive proxy (which holds the API key).
//
// Three layers, outermost first:
//   1. A short-lived cache, keyed by the request path. The data is end-of-day,
//      so a path whose answer it holds from the last ten minutes is served
//      again without touching the network: re-selecting a symbol, for one, on
//      the same UTC day (a history's path names it). It is kept in memory and
//      in sessionStorage (`mq:<path>`). Each page load prunes sessionStorage of
//      the entries a day old or more, and a write that finds it full prunes
//      those ten minutes old or more; both also drop any they cannot read.
//   2. In-flight sharing. Two components asking for the same path at once —
//      the main panel and a watchlist row for the same stock — share ONE call.
//   3. The RequestQueue: priorities, one shared pause after a rate limit, a
//      background budget, and cancellation before a call is spent (see
//      requestQueue.ts).

import {
  abortError,
  RateLimitedError,
  RequestQueue,
  type LowBudget,
  type Outcome,
  type Priority,
  type Ticket,
} from './requestQueue'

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
/**
 * Stored answers older than this are dropped when the page loads, so old days
 * cannot pile up. A history's path names the UTC day it was asked on, so a
 * day-old one is never asked for again, not even by stale-if-error (which
 * needs the same path). A market pair's path names its two sessions, so over
 * a weekend a day-old copy could still have backed stale-if-error: that is the
 * cost.
 */
const SESSION_MAX_AGE_MS = 24 * 60 * 60_000
/** Every cache key starts with this, and only cache keys do: pruning touches nothing else. */
const CACHE_PREFIX = 'mq:'
interface Entry {
  ts: number
  data: unknown
}
const memory = new Map<string, Entry>()

function fromSession(key: string): Entry | undefined {
  try {
    const raw = sessionStorage.getItem(`${CACHE_PREFIX}${key}`)
    return raw ? (JSON.parse(raw) as Entry) : undefined
  } catch {
    return undefined
  }
}

function toSession(key: string, entry: Entry): void {
  store(`${CACHE_PREFIX}${key}`, JSON.stringify(entry))
}

/**
 * Write to sessionStorage. When it is full, make room by dropping the cache
 * entries that have expired, then try once more. If it is still full, the value
 * is not kept: the memory cache still applies.
 */
function store(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value)
  } catch {
    pruneSession(TTL_MS)
    try {
      sessionStorage.setItem(key, value)
    } catch {
      // still full, or no storage at all
    }
  }
}

/**
 * Remove the cache entries written `maxAgeMs` or more ago, and any that cannot
 * be read (they could never be served anyway). Only `mq:` keys are touched:
 * the budget's `mq-budget` and anything else in the tab's storage are left alone.
 */
function pruneSession(maxAgeMs: number): void {
  try {
    const now = Date.now()
    const keys: string[] = []
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i)
      if (key?.startsWith(CACHE_PREFIX)) keys.push(key)
    }
    for (const key of keys) {
      const ts = writtenAt(sessionStorage.getItem(key))
      if (ts === undefined || now - ts >= maxAgeMs) sessionStorage.removeItem(key)
    }
  } catch {
    // storage unavailable: nothing to prune
  }
}

function writtenAt(raw: string | null): number | undefined {
  try {
    const entry = JSON.parse(raw ?? 'null') as Partial<Entry> | null
    return typeof entry?.ts === 'number' && Number.isFinite(entry.ts) ? entry.ts : undefined
  } catch {
    return undefined
  }
}

// Once per page load. sessionStorage outlives a reload, so without this the
// entries of earlier days would pile up until every write failed.
pruneSession(SESSION_MAX_AGE_MS)

/**
 * The app queue's background budget. 4 leaves 1 of the plan's 5 calls a minute
 * per tab for what the user does next, so a long watchlist filling its
 * sparklines never makes the user's next click wait out a 429.
 */
export const LOW_BUDGET: LowBudget = { calls: 4, windowMs: 60_000 }

/**
 * The queue's paid calls and 429 pause, kept in sessionStorage so a reload of
 * the tab carries on with them, instead of opening a fresh minute (4 more calls
 * at once) or ending a pause early. Deliberately not under the cache's `mq:`
 * prefix, so pruning the cache never drops it.
 */
const BUDGET_KEY = 'mq-budget'
interface SavedBudget {
  paid: readonly number[]
  pausedUntil: number
}

const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** What the tab's previous page life kept. Anything unreadable counts as nothing. */
function loadBudget(): SavedBudget {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(BUDGET_KEY) ?? 'null')
    const { paid, pausedUntil } = (saved ?? {}) as { paid?: unknown; pausedUntil?: unknown }
    return {
      paid: Array.isArray(paid) ? paid.filter(isTime) : [],
      pausedUntil: isTime(pausedUntil) ? pausedUntil : 0,
    }
  } catch {
    return { paid: [], pausedUntil: 0 }
  }
}

let budget = loadBudget()
function saveBudget(change: Partial<SavedBudget>): void {
  budget = { ...budget, ...change }
  store(BUDGET_KEY, JSON.stringify(budget))
}

const queue = new RequestQueue({
  lowBudget: LOW_BUDGET,
  initialPaid: budget.paid,
  initialPausedUntil: budget.pausedUntil,
  onPaidChange: (paid) => saveBudget({ paid }),
  onPauseChange: (pausedUntil) => saveBudget({ pausedUntil }),
})

/** One network attempt, reported as an Outcome the queue understands. */
async function fetchOnce(path: string): Promise<Outcome<unknown>> {
  // An answer is free when no upstream call was spent, and the queue's
  // background budget then gets it back: x-vercel-cache: HIT (Vercel answered
  // from its edge cache), or the proxy's own 503 no_api_key (the demo), which it
  // sends before calling upstream. Everything else counts as paid: MISS, STALE
  // (the edge revalidates upstream in the background: a paid call), no header
  // at all (the dev server), and any other error. Erring that way can only slow
  // sparklines down, never push the tab over the provider's limit.
  let free = false
  try {
    // Deliberately no abort signal: other callers may be sharing this request.
    const res = await fetch(`/api/massive?path=${encodeURIComponent(path)}`)
    if (res.status === 429) return { kind: 'rate-limited' }
    free = res.headers.get('x-vercel-cache') === 'HIT'
    if (!res.ok) {
      let code = 'request_failed'
      try {
        const body = (await res.json()) as { error?: string }
        if (body.error) code = body.error
      } catch {
        // non-JSON error body
      }
      // The same exact answer classifyFailure reads as the demo.
      if (res.status === 503 && code === 'no_api_key') free = true
      return { kind: 'error', error: new MassiveError(res.status, code), free }
    }
    return { kind: 'ok', value: await res.json(), free }
  } catch (error) {
    return { kind: 'error', error, free }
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
  /**
   * Rate-limit retries before giving up. 0 for things the user is waiting on,
   * like search. Set by whoever asks for a path first: a caller that joins a
   * request already in flight gets that request's retries, not its own.
   */
  rateLimitRetries?: number
  /**
   * Upstream calls the proxy can spend on this one request, all counted against
   * the background budget: 2 for the market pair (its two days). Default 1.
   */
  cost?: number
}

export function massiveGet<T>(path: string, options: GetOptions = {}): Promise<T> {
  const { signal, priority = 'high', rateLimitRetries, cost } = options
  if (signal?.aborted) return Promise.reject(abortError())

  const hit = memory.get(path) ?? fromSession(path)
  if (hit && Date.now() - hit.ts < TTL_MS) {
    memory.set(path, hit)
    return Promise.resolve(hit.data as T)
  }

  let shared = inflight.get(path)
  if (!shared) {
    const ticket = queue.enqueue(() => fetchOnce(path), priority, rateLimitRetries, cost)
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
          // far beats invented data. Any failure but an abort counts (nobody is
          // waiting for an aborted one), a 429 whose retries are spent
          // included. The copy is of this same path only: for a history, one
          // asked for on the same UTC day (the path names it); for a pair, the
          // same two sessions' closes, perhaps on an older split-adjustment
          // basis.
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
