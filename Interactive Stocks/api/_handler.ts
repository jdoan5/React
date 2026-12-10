// Shared proxy logic used by BOTH the Vercel Edge function (api/massive.ts) and
// the Vite dev middleware (vite.config.ts), so local and production behave the
// same. Framework-agnostic — just the Web `fetch`/`URL` globals.

export interface ProxyResult {
  status: number
  body: string
  /** Sent verbatim as Cache-Control by api/massive.ts and vite.config.ts. */
  cacheControl: string
}

// ── Cache policy ──────────────────────────────────────────────────────────────
// Decided here, next to the answer it describes, so the Edge function and the
// dev middleware send the same header.
//
// The data is end-of-day: it changes about once a day. Caching at Vercel's edge
// means repeat visitors are served from the CDN instead of spending the plan's
// five calls a minute — a budget every visitor shares, since one key sits behind
// this proxy.
//
// Failures are NEVER cached, with one exception. A rate-limit (429) or
// missing-key (503) response cached at the edge would be handed to every visitor
// after it. The exception is a market pair whose newest day is not in yet: the
// 404 not_published, which is also the answer when the provider refuses that
// day with a 403 (Vercel's CDN never stores a 403). It is held for one minute,
// so a burst of visitors costs one call instead of one each, and no longer,
// because it stops being true the moment the day lands.
//
// A market pair is ONE request and ONE edge entry. With adjusted=true,
// massive.com rewrites past closes when a split executes, so a pair's two days
// must share one adjustment basis: a previous close from before the rewrite
// joined to a newest close from after it would turn a 2:1 split into a -50%
// loser and a 1:10 reverse split into a +900% gainer. One invocation fetches
// both days, seconds apart, newest first, and the edge stores the joined answer
// as one entry, so the halves cannot be cached, expire, be evicted or be planted
// apart. Asking for a pair before its newest day is published (planting a
// future pair) gets the not_published 404, held for 60 s; the older day is not
// even fetched. What remains is a rewrite landing in the seconds between the
// two fetches.
//
// A pair is kept until its refresh moment (pairCache), and gets no
// stale-while-revalidate. The moment is the next time New York's clock reads
// 08:00 plus a jitter of up to an hour, drawn afresh for each answer
// (proxyMassive), so each region's copy of a pair has its own moment between
// 08:00 and 09:00. One moment for all would expire every region's copy at the
// same second, and the first visitor in each region would spend 2 of the
// plan's shared 5 calls a minute at once. The cost of drawing per answer: a
// copy stored inside that hour can draw a moment later in the same hour, and
// then expires again that morning, to be refilled by the next request.
//
// The provider is assumed (not verified) to re-adjust past closes for a split
// overnight, before 08:00. A copy stored before a re-adjustment keeps the old
// basis until its refresh moment. If the re-adjustment lands before 08:00, as
// assumed, that is by 09:00, before the 09:30 open. That bounds how long its
// closes can disagree with the stock's re-adjusted history, which the main
// panel shows. A stale-while-revalidate copy would be served past the refresh
// moment and break that bound. The residual: for a re-adjustment that lands
// after 08:00, a copy stored before it can keep the old basis until its
// refresh moment the next morning. After a new session is published, the app
// can still ask for the old entry while the calendar a client reads (AAPL's
// history, which can be a copy cached before the new bar) lacks that session,
// or while the edge still holds the newer pair's 60-second 404, which makes it
// step back to the old pair. Once neither holds, it names the new pair.
//
// History is not held to that bound (HISTORY_CACHE). It is fresh at the edge
// for fifteen minutes. After that, for up to a day, a request can be answered
// with the stale copy while the edge refreshes it in the background (one
// upstream call, the same as a miss). In practice that lasts until the
// history's path changes, because the path names the UTC day it is asked on.
// So just after a re-adjustment, a visitor whose request finds the stale copy
// still gets the old basis.
//
// The client answers from its own copy of a path for ten minutes, and after
// that serves it, expired, when a request for that path fails (stale-if-error,
// src/lib/massive.ts). A pair's copy is a whole pair too: consistent with
// itself, and labelled with its own two dates.

/** History and search 200s: fifteen minutes, plus a day of stale-while-revalidate. */
export const HISTORY_CACHE = 'public, s-maxage=900, stale-while-revalidate=86400'
/** A pair whose newest day is not in yet (404 not_published): absorbs a burst for a minute; never final. */
export const PENDING_CACHE = 'public, s-maxage=60'
/**
 * Fewer valid rows than this means the day is not (fully) published. A real US
 * session has ~10–13k. Without a floor, a partial publication would be cached as
 * the market's close until the pair expired.
 */
export const MIN_ROWS_FOR_FINAL = 1000

const DAY_MS = 86_400_000

/**
 * The New York hour a cached pair's refresh window opens: after the assumed
 * overnight re-adjustment. The window lasts PAIR_REFRESH_WINDOW_SECONDS, so it
 * closes at 09:00, before the 09:30 open.
 */
const PAIR_REFRESH_HOUR = 8
/** How far into the window a pair's refresh moment can fall: a jitter is a whole number of seconds below this. */
const PAIR_REFRESH_WINDOW_SECONDS = 3600
const MIN_PAIR_SECONDS = 60
const MAX_PAIR_SECONDS = 86_400

const NEW_YORK_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  // h23, not hour12: false, which some engines answer with "24" at midnight.
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
})

/** New York's wall-clock time at `ms`, to the second, written as if it were UTC. */
function newYorkWall(ms: number): number {
  const part: Record<string, number> = {}
  for (const { type, value } of NEW_YORK_CLOCK.formatToParts(ms)) part[type] = Number(value)
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second)
}

/**
 * The edge lifetime of a pair answered at `now`: until the next time New York's
 * clock reads 08:00:00 plus `jitterSeconds` (see the cache policy above), at
 * least a minute and at most a day. Pure: the caller draws the jitter.
 *
 * `jitterSeconds` is a whole number in [0, PAIR_REFRESH_WINDOW_SECONDS). Any
 * other value is rounded down and pulled into that range (NaN reads as 0), so
 * the refresh moment stays between 08:00:00 and 08:59:59.
 *
 * The count is real elapsed seconds, so the evening before a clock change is an
 * hour shorter or longer. The time zone comes from Intl, so the rule follows
 * daylight saving without a table of dates.
 */
export function pairCache(now: number, jitterSeconds: number): string {
  const jitter = Number.isNaN(jitterSeconds)
    ? 0
    : Math.min(PAIR_REFRESH_WINDOW_SECONDS - 1, Math.max(0, Math.floor(jitterSeconds)))
  const wall = newYorkWall(now)
  const today = new Date(wall)
  let target = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), PAIR_REFRESH_HOUR, 0, jitter)
  // Wall-clock arithmetic: a day later on the calendar, whatever the clocks do.
  if (target <= wall) target += DAY_MS
  // The wall time `target` as an instant: subtract New York's offset from UTC.
  // The offset at `now` is the first guess; the offset at that guess corrects
  // it across a clock change. 08:00 to 08:59:59 is never inside a change (they
  // happen at 02:00), so the second answer is exact.
  const offset = (ms: number) => newYorkWall(ms) - Math.floor(ms / 1000) * 1000
  const guess = target - offset(now)
  const instant = target - offset(guess)
  const seconds = Math.ceil((instant - now) / 1000)
  return `public, s-maxage=${Math.min(MAX_PAIR_SECONDS, Math.max(MIN_PAIR_SECONDS, seconds))}`
}

const NO_STORE = 'no-store'

function json(status: number, data: unknown, cacheControl = NO_STORE): ProxyResult {
  return { status, body: JSON.stringify(data), cacheControl }
}

// The app asks for 730 days (src/lib/series.ts) — the free plan's two years.
const MAX_HISTORY_DAYS = 740

/** Search text is capped in the search box too (SearchBar.tsx), at the same length. */
const MAX_SEARCH_LENGTH = 64

// The app only ever pairs consecutive sessions, which are a few days apart even
// across a holiday weekend or an unscheduled closure. Two weeks leaves room for
// those while keeping the number of distinct cache entries per newest day small.
const MAX_PAIR_SPAN_DAYS = 14

// A ticker can never be `.` or `..` (it starts with a letter or digit) and has no
// `/` or `%`, so it cannot change which endpoint a path reaches. Class shares
// carry a dot (BRK.B) and some listings a hyphen.
const TICKER = /^[A-Za-z0-9][A-Za-z0-9.-]{0,14}$/
const HISTORY_ROUTE = /^\/v2\/aggs\/ticker\/([^/]+)\/range\/1\/day\/([^/]+)\/([^/]+)$/
const HISTORY_QUERY = { adjusted: 'true', sort: 'asc', limit: '5000' }
const SEARCH_ROUTE = '/v3/reference/tickers'
const GROUPED_PREFIX = '/v2/aggs/grouped/locale/us/market/stocks/'
const GROUPED_ROUTE = /^\/v2\/aggs\/grouped\/locale\/us\/market\/stocks\/([^/]+)$/
// include_otc is sent explicitly so the upstream request never depends on the
// provider's default; OTC rows are also dropped in compactGrouped.
const GROUPED_QUERY = { adjusted: 'true', include_otc: 'false' }

type Route =
  | { readonly kind: 'history' | 'search'; readonly upstream: string }
  | { readonly kind: 'pair'; readonly day: string; readonly prev: string }

/** The provider's grouped request for one day. It never carries `prev`. */
function groupedUpstream(day: string): string {
  return `${GROUPED_PREFIX}${day}?${new URLSearchParams(GROUPED_QUERY)}`
}

/**
 * The upstream path(s) for one of the three requests the app makes — a stock's
 * daily history, a ticker search, or every US stock's close on two consecutive
 * sessions — REBUILT from validated parts. Anything else is null.
 *
 * The proxy used to check that a path began `/v2/` or `/v3/` and forward the
 * rest as given. URL parsing then resolved dot segments, so `/v2/../v1/...`
 * reached any massive.com endpoint with the owner's key attached. Rebuilding
 * from parts means a path either is one of these requests or goes nowhere:
 * there is no input left over to be reinterpreted.
 *
 * The pair request is the newest session's grouped path plus `prev`, the session
 * before it. It costs two upstream calls, the newest day first (see the cache
 * policy above); `prev` itself never reaches the provider.
 */
export function upstreamPaths(raw: string): readonly string[] | null {
  const request = route(raw)
  if (!request) return null
  if (request.kind !== 'pair') return [request.upstream]
  return [groupedUpstream(request.day), groupedUpstream(request.prev)]
}

function route(raw: string): Route | null {
  const q = raw.indexOf('?')
  const pathname = q === -1 ? raw : raw.slice(0, q)
  const query = q === -1 ? '' : raw.slice(q + 1)
  // No percent-encoding, backslashes, whitespace or fragments in the path.
  if (!/^\/[A-Za-z0-9/._-]+$/.test(pathname) || query.includes('#')) return null
  const params = new URLSearchParams(query)

  const history = HISTORY_ROUTE.exec(pathname)
  if (history) {
    const [, ticker, from, to] = history
    if (!TICKER.test(ticker) || !exactly(params, HISTORY_QUERY)) return null
    const start = dayNumber(from)
    const end = dayNumber(to)
    if (start === null || end === null || start > end || end - start > MAX_HISTORY_DAYS) return null
    const upstream = `/v2/aggs/ticker/${ticker}/range/1/day/${from}/${to}?${new URLSearchParams(HISTORY_QUERY)}`
    return { kind: 'history', upstream }
  }

  if (pathname === SEARCH_ROUTE) {
    const search = params.get('search') ?? ''
    const expected = { search, active: 'true', market: 'stocks', limit: '8' }
    if (!search.trim() || search.length > MAX_SEARCH_LENGTH || !exactly(params, expected)) return null
    return { kind: 'search', upstream: `${SEARCH_ROUTE}?${new URLSearchParams(expected)}` }
  }

  const grouped = GROUPED_ROUTE.exec(pathname)
  if (grouped) {
    const [, day] = grouped
    const prev = params.get('prev') ?? ''
    if (!exactly(params, { ...GROUPED_QUERY, prev })) return null
    // Weekend days are refused: the app's dates come from real bars, so it never
    // asks for one, and each would cost a call to learn there is nothing there.
    const newest = weekdayNumber(day)
    const before = weekdayNumber(prev)
    if (newest === null || before === null || before >= newest || newest - before > MAX_PAIR_SPAN_DAYS) return null
    return { kind: 'pair', day, prev }
  }

  return null
}

/** Exactly these parameters, each once, with these values — nothing missing, repeated or extra. */
function exactly(params: URLSearchParams, expected: Record<string, string>): boolean {
  const names = [...params.keys()]
  return (
    names.length === Object.keys(expected).length &&
    Object.entries(expected).every(([name, value]) => {
      const values = params.getAll(name)
      return values.length === 1 && values[0] === value
    })
  )
}

/** Days since the epoch for a real calendar date `YYYY-MM-DD`; null for `2024-02-30` and the like. */
function dayNumber(iso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null
  const ms = Date.parse(`${iso}T00:00:00Z`)
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== iso) return null
  return ms / DAY_MS
}

/** dayNumber, for a Monday-to-Friday date only. */
function weekdayNumber(iso: string): number | null {
  const day = dayNumber(iso)
  if (day === null) return null
  const weekday = new Date(day * DAY_MS).getUTCDay()
  return weekday >= 1 && weekday <= 5 ? day : null
}

// ── The market pair ──────────────────────────────────────────────────────────

/**
 * What the proxy answers for a market pair. Deliberately duplicated as
 * MarketPairWire in src/lib/market.ts (api/ must not import src at runtime); a
 * contract test keeps them equal (src/lib/market.test.ts, which tsc checks).
 */
export interface MarketPairWire {
  readonly v: 2
  /** The newest session, D: YYYY-MM-DD. */
  readonly date: string
  /** The session before it, P: YYYY-MM-DD. */
  readonly prevDate: string
  /** D's symbols: sorted by code unit, unique, each matches TICKER, no OTC. */
  readonly tickers: readonly string[]
  /** D's closes: finite, > 0; index-aligned with tickers. */
  readonly close: readonly number[]
  /** D's volumes: whole shares, >= 0; index-aligned with tickers. */
  readonly volume: readonly number[]
  /** P's close for tickers[i], or null when that symbol has no valid row on P. */
  readonly prevClose: readonly (number | null)[]
}

/** One day's valid rows, as compactGrouped keeps them. Never sent on its own: see joinPair. */
export interface CompactDay {
  readonly date: string
  /** Sorted by code unit, unique, each matches TICKER, no OTC. */
  readonly tickers: readonly string[]
  /** Finite, > 0; index-aligned with tickers. */
  readonly close: readonly number[]
  /** Whole shares, >= 0; index-aligned with tickers. */
  readonly volume: readonly number[]
}

export type Compacted =
  | { readonly kind: 'ok'; readonly day: CompactDay }
  | { readonly kind: 'not_published' }
  | { readonly kind: 'invalid' }

const INVALID: Compacted = { kind: 'invalid' }
const NOT_PUBLISHED: Compacted = { kind: 'not_published' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Validate, filter and shrink one upstream grouped-daily body. Pure.
 *
 * The upstream day is ~1.38 MB of every US stock's bar; the app needs only each
 * close and volume, so the compact form of a day is about a fifth of that. A
 * pair adds one previous close per row and is still small enough for the
 * browser's session cache next to the histories.
 *
 * `status` is not checked: both OK and DELAYED are seen on good days. `o`, `h`,
 * `l`, `vw`, `n` and `t` are ignored: `vw` and `n` can be missing, and what `t`
 * marks is unverified, so nothing here depends on it.
 */
export function compactGrouped(body: string, day: string): Compacted {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return INVALID
  }
  if (!isRecord(parsed) || parsed.adjusted === false) return INVALID
  // A day with no data comes back with no `results` at all; null is read the
  // same way (the empty-day shape is unverified live), so a newest day that is
  // not in yet reads as not published, and the app steps back to the previous
  // pair, instead of calling the whole day invalid.
  const results = parsed.results === undefined || parsed.results === null ? [] : parsed.results
  if (!Array.isArray(results)) return INVALID

  const kept = new Map<string, { close: number; volume: number }>()
  for (const row of results) {
    if (!isRecord(row)) continue
    const { T: symbol, c: close, v: volume } = row
    // Every symbol kept must be one the history route accepts, so any row the
    // app shows can be opened in the main panel.
    if (typeof symbol !== 'string' || !TICKER.test(symbol) || kept.has(symbol)) continue
    if (row.otc === true) continue
    if (!isFiniteNumber(close) || close <= 0 || !isFiniteNumber(volume) || volume < 0) continue
    // Upstream sends fractional volume; whole shares are all the app shows.
    kept.set(symbol, { close, volume: Math.round(volume) })
  }
  if (kept.size < MIN_ROWS_FOR_FINAL) return NOT_PUBLISHED

  // Code-unit order, not localeCompare: it does not depend on the runtime's
  // locale data, so every edge region sends the same bytes for the same day.
  const rows = [...kept].sort(([a], [b]) => (a < b ? -1 : 1))
  return {
    kind: 'ok',
    day: {
      date: day,
      tickers: rows.map(([symbol]) => symbol),
      close: rows.map(([, row]) => row.close),
      volume: rows.map(([, row]) => row.volume),
    },
  }
}

/**
 * The pair as sent: `latest`'s rows, each with its close on `previous`. Pure.
 *
 * A symbol with no row on `previous` (a new listing, or halted that day) gets
 * null; a symbol only on `previous` is dropped, because the app shows the newest
 * session. Should `previous` repeat a symbol, its first row wins, as it does in
 * compactGrouped.
 */
export function joinPair(latest: CompactDay, previous: CompactDay): MarketPairWire {
  const before = new Map<string, number>()
  previous.tickers.forEach((ticker, i) => {
    if (!before.has(ticker)) before.set(ticker, previous.close[i])
  })
  return {
    v: 2,
    date: latest.date,
    prevDate: previous.date,
    tickers: [...latest.tickers],
    close: [...latest.close],
    volume: [...latest.volume],
    prevClose: latest.tickers.map((ticker) => before.get(ticker) ?? null),
  }
}

// ── The proxy ─────────────────────────────────────────────────────────────────

interface Upstream {
  readonly ok: boolean
  readonly status: number
  readonly text: string
}

/** One upstream call with the key attached; null when the provider cannot be reached. */
async function callUpstream(baseUrl: string, upstream: string, apiKey: string): Promise<Upstream | null> {
  try {
    // The key travels in a header, never in the URL, so it cannot end up in a
    // logged or echoed request line. massive.com accepts `Bearer` auth.
    const response = await fetch(baseUrl.replace(/\/+$/, '') + upstream, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
    })
    return { ok: response.ok, status: response.status, text: await response.text() }
  } catch {
    return null
  }
}

const UNREACHABLE = { error: 'upstream_unreachable' }
const UPSTREAM_INVALID = { error: 'upstream_invalid' }

/**
 * Forward one of the app's three requests, attaching the server-side API key.
 *
 * `fetchSite` is the request's `Sec-Fetch-Site` header. Browsers set it and pages
 * cannot forge it, so a request another website triggers in a visitor's browser
 * is refused before it spends the plan's shared five calls a minute. It is not
 * authentication — a script outside a browser can still call the allowed
 * requests, which is why they are the ONLY ones, and cached at the edge.
 *
 * `now` is the clock a pair's cache lifetime is computed from, and
 * `jitterSeconds` how far past 08:00 New York time that pair's refresh moment
 * falls (pairCache). Both are injected so tests can choose them. The jitter is
 * drawn afresh for each call by default, so each region's fill of a pair
 * refreshes at its own moment in the hour (see the cache policy above).
 *
 * Returns 503 `no_api_key` when unconfigured, so the app can run its labelled demo.
 */
export async function proxyMassive(
  path: string,
  apiKey: string | undefined,
  baseUrl: string,
  fetchSite?: string | null,
  now: number = Date.now(),
  jitterSeconds: number = Math.floor(Math.random() * PAIR_REFRESH_WINDOW_SECONDS),
): Promise<ProxyResult> {
  const request = route(path)
  if (!request) return json(400, { error: 'invalid_path' })
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return json(403, { error: 'cross_site' })
  }
  if (!apiKey) return json(503, { error: 'no_api_key' })
  const get = (upstream: string) => callUpstream(baseUrl, upstream, apiKey)

  if (request.kind !== 'pair') {
    const answer = await get(request.upstream)
    if (!answer) return json(502, UNREACHABLE)
    // Passed through so the app can tell a 429 (busy) from a 403 (outside the
    // plan), and never cached.
    if (!answer.ok) return { status: answer.status, body: answer.text, cacheControl: NO_STORE }
    return { status: answer.status, body: answer.text, cacheControl: HISTORY_CACHE }
  }

  // The newest day first: when it is not in yet, the older day is never fetched,
  // so the answer costs one call, not two.
  const newest = await get(groupedUpstream(request.day))
  if (!newest) return json(502, UNREACHABLE)
  const notPublished = () => json(404, { error: 'not_published', date: request.day }, PENDING_CACHE)
  // The provider refuses a date it has not released yet with a 403: to the app,
  // the same "not in yet". It is answered as the 404, not passed through,
  // because Vercel's CDN stores only some statuses (404 yes, 403 never), and
  // held for a minute like it.
  if (newest.status === 403) return notPublished()
  if (!newest.ok) return { status: newest.status, body: newest.text, cacheControl: NO_STORE }
  const latest = compactGrouped(newest.text, request.day)
  if (latest.kind === 'not_published') return notPublished()
  if (latest.kind === 'invalid') return json(502, UPSTREAM_INVALID)

  // Then the session before it. Any failure here is passed on uncached and
  // leaves nothing of the pair at the edge, so the client retries the WHOLE
  // pair: a 429 on this call wastes the newest day's call just made. That is
  // the price of the two days never being cached apart.
  const older = await get(groupedUpstream(request.prev))
  if (!older) return json(502, UNREACHABLE)
  // An older day refused is not a day "not in yet", so even a 403 is passed on
  // as it is and not held, and the client reports it without stepping back
  // (src/lib/marketLoad.ts).
  if (!older.ok) return { status: older.status, body: older.text, cacheControl: NO_STORE }
  const previous = compactGrouped(older.text, request.prev)
  // A previous session must be complete: short or empty is as broken as invalid.
  if (previous.kind !== 'ok') return json(502, UPSTREAM_INVALID)

  return json(200, joinPair(latest.day, previous.day), pairCache(now, jitterSeconds))
}
