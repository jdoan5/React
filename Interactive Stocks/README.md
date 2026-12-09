# Interactive Stocks

> **🔗 Live: https://interactive-stocks-zeta.vercel.app**

A stock dashboard built with **React 19 + TypeScript + Vite** that pulls live market data from
the [massive.com](https://massive.com) REST API — ticker search, a live quote, an interactive
hand-built SVG price chart with range tabs, and a saved watchlist with sparklines.

The API key is kept **server-side** behind a tiny proxy, and the app falls back to deterministic
**demo data** when no key is configured, so it always runs.

## Features

- **Search** any ticker (debounced) and see its live quote — price, $ and % change, day O/H/L,
  previous close, and volume.
- **Interactive SVG chart** with a hover crosshair + tooltip and **1W / 1M / 3M / 1Y** ranges.
  The line/area is coloured green or red by the range's overall move.
- **Watchlist** saved to `localStorage`. Each row shows the last close, the day's change, and a
  sparkline of the stock's **real** past month — from the same request as the price, so it costs
  nothing extra.
- **Honest data states** — demo data appears only when no API key is configured, and then the whole
  app says so. A rate limit waits and retries; any other failure shows as "No data" with a retry
  button. Nothing is ever silently replaced with invented prices.
- **Tested core** — the request queue, the API client, parsers, chart geometry and the mock
  generator have a Vitest suite.

## Architecture — keeping the API key safe

The browser never sees the key. It calls a same-origin `/api/massive` proxy that attaches the
key server-side. The exact same proxy logic ([`api/_handler.ts`](api/_handler.ts)) runs in a
**Vercel Edge Function** (production) and a **Vite dev middleware** (local), so behaviour is
identical in both.

The proxy forwards **only the two requests the app makes** — a stock's daily history and a ticker
search — and it **rebuilds** each one from validated parts rather than passing the path along.
A path is one of those two requests or it is refused (`400`) before it costs a call: no other
endpoint, no `..` or percent-encoded tricks, no extra or altered parameters. The key travels in an
`Authorization` header, never in a URL. Requests another website triggers in a visitor's browser
(`Sec-Fetch-Site: cross-site`) are refused (`403`), so no other page can spend the shared quota.

That is not authentication: a script outside a browser can still make the two allowed requests.
They are read-only, end-of-day and cached at the edge, which keeps the cost of that low — a hard
per-visitor limit would need a shared store such as Vercel KV.

```mermaid
flowchart LR
    UI["React UI<br/>hooks: useQuote · useBars · useTickerSearch"] -->|/api/massive?path=…| P["proxy<br/>(Edge fn / Vite middleware)"]
    P -->|"history or search only, rebuilt<br/>+ key in Authorization header"| M["massive.com REST API"]
    M --> P --> UI
    P -. "no key configured" .-> D["503 → client shows labelled<br/>deterministic demo data"]
    D -. dashed = fallback .-> UI
```

```
api/
├── _handler.ts        shared proxy logic (the two allowed requests + key)
└── massive.ts         Vercel Edge Function
vite.config.ts         dev middleware mirroring the Edge fn (port 5176)
src/
├── lib/
│   ├── massive.ts     client for /api/massive
│   ├── transform.ts   response parsers + chart geometry   (tested)
│   ├── mock.ts        deterministic demo data              (tested)
│   └── format.ts      price / %, compact, dates
├── hooks/             useQuote · useBars · useTickerSearch · useWatchlist · useLocalStorage
└── components/        SearchBar · QuoteHeader · PriceChart · RangeTabs · StatGrid · Watchlist · Sparkline
```

The endpoints used are Polygon.io-compatible: `/v3/reference/tickers` (search) and
`/v2/aggs/ticker/{t}/range/1/day/{from}/{to}` (daily bars). The quote is derived from the daily bars
— the snapshot endpoint is not part of the free plan (it answers `403 NOT_AUTHORIZED`).

## Working within five calls a minute

The free massive.com plan allows **5 requests a minute**, and because one key sits behind the proxy,
every visitor shares that budget. Four things keep the app inside it:

1. **One request per stock.** Each stock's full two years of daily bars are fetched once, and every
   view is a slice of that: the 1W/1M/3M/1Y charts, the quote, the watchlist sparkline. Switching
   ranges, or clicking a watchlist row you have already loaded, costs nothing.
2. **Shared requests.** When the main panel and a watchlist row ask for the same stock at the same
   moment, they share one call ([`lib/massive.ts`](src/lib/massive.ts)).
3. **A request queue** ([`lib/requestQueue.ts`](src/lib/requestQueue.ts)). The stock you are looking
   at goes before the watchlist rows. On a `429`, the whole queue pauses — 15s, then 30s, then 60s
   — and retries, instead of every caller colliding again. A request nobody is waiting for any more
   is cancelled before it is sent.
4. **Edge caching.** The data is end-of-day, so successful responses are cached at Vercel's edge for
   15 minutes (with a day of stale-while-revalidate): repeat visitors are served without spending
   the quota. Errors are never cached.

## Getting started

```bash
npm install
cp .env.example .env        # then paste your key into MASSIVE_API_KEY
npm run dev                 # http://localhost:5176
npm test                    # parser + chart + mock unit tests
npm run build               # type-check + production build
```

Without a key the app runs on demo data (look for the **Demo data** badge). Add a key from your
[massive.com dashboard](https://massive.com/dashboard) to `.env` and restart to see live prices.

### Deploying to Vercel

The proxy is a zero-config Vercel Edge Function. After importing/deploying the project, add the
environment variable in **Project → Settings → Environment Variables**:

```
MASSIVE_API_KEY = <your key>
```

Redeploy and the live site serves real data. (Optionally set `MASSIVE_BASE_URL` if your dashboard
shows a different API host than `https://api.massive.com`.)

> **Note:** Node is installed via [nvm](https://github.com/nvm-sh/nvm) on this machine; run
> `nvm use --lts` if `node`/`npm` aren't found. Educational project — not investment advice.
