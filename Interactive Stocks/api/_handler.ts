// Shared proxy logic used by BOTH the Vercel Edge function (api/massive.ts) and
// the Vite dev middleware (vite.config.ts), so local and production behave the
// same. Framework-agnostic — just the Web `fetch`/`URL` globals.

export interface ProxyResult {
  status: number
  body: string
}

function json(status: number, data: unknown): ProxyResult {
  return { status, body: JSON.stringify(data) }
}

const DAY_MS = 86_400_000

// The app asks for 730 days (src/lib/series.ts) — the free plan's two years.
const MAX_HISTORY_DAYS = 740

/** Search text is capped in the search box too (SearchBar.tsx), at the same length. */
const MAX_SEARCH_LENGTH = 64

// A ticker can never be `.` or `..` (it starts with a letter or digit) and has no
// `/` or `%`, so it cannot change which endpoint a path reaches. Class shares
// carry a dot (BRK.B) and some listings a hyphen.
const TICKER = /^[A-Za-z0-9][A-Za-z0-9.-]{0,14}$/
const HISTORY_ROUTE = /^\/v2\/aggs\/ticker\/([^/]+)\/range\/1\/day\/([^/]+)\/([^/]+)$/
const SEARCH_ROUTE = '/v3/reference/tickers'
const HISTORY_QUERY = { adjusted: 'true', sort: 'asc', limit: '5000' }

/**
 * The upstream path for one of the two requests the app makes — a stock's daily
 * history, or a ticker search — REBUILT from validated parts. Anything else is
 * null.
 *
 * The proxy used to check that a path began `/v2/` or `/v3/` and forward the
 * rest as given. URL parsing then resolved dot segments, so `/v2/../v1/...`
 * reached any massive.com endpoint with the owner's key attached. Rebuilding
 * from parts means a path either is one of these two requests or goes nowhere:
 * there is no input left over to be reinterpreted.
 */
export function upstreamPath(raw: string): string | null {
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
    return `/v2/aggs/ticker/${ticker}/range/1/day/${from}/${to}?${new URLSearchParams(HISTORY_QUERY)}`
  }

  if (pathname === SEARCH_ROUTE) {
    const search = params.get('search') ?? ''
    const expected = { search, active: 'true', market: 'stocks', limit: '8' }
    if (!search.trim() || search.length > MAX_SEARCH_LENGTH || !exactly(params, expected)) return null
    return `${SEARCH_ROUTE}?${new URLSearchParams(expected)}`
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

/**
 * Forward one of the app's two requests, attaching the server-side API key.
 *
 * `fetchSite` is the request's `Sec-Fetch-Site` header. Browsers set it and pages
 * cannot forge it, so a request another website triggers in a visitor's browser
 * is refused before it spends the plan's shared five calls a minute. It is not
 * authentication — a script outside a browser can still call the two allowed
 * requests, which is why they are the ONLY two, and cached at the edge.
 *
 * Returns 503 `no_api_key` when unconfigured, so the app can run its labelled demo.
 */
export async function proxyMassive(
  path: string,
  apiKey: string | undefined,
  baseUrl: string,
  fetchSite?: string | null,
): Promise<ProxyResult> {
  const upstream = upstreamPath(path)
  if (!upstream) return json(400, { error: 'invalid_path' })
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return json(403, { error: 'cross_site' })
  }
  if (!apiKey) return json(503, { error: 'no_api_key' })

  try {
    // The key travels in a header, never in the URL, so it cannot end up in a
    // logged or echoed request line. massive.com accepts `Bearer` auth.
    const response = await fetch(baseUrl.replace(/\/+$/, '') + upstream, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
    })
    return { status: response.status, body: await response.text() }
  } catch {
    return json(502, { error: 'upstream_unreachable' })
  }
}
