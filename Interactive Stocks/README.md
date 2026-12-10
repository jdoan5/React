# Interactive Stocks

> **🔗 Live site: https://interactive-stocks-zeta.vercel.app**

A stock dashboard built with **React 19 + TypeScript + Vite** that pulls **end-of-day** market data
from the [massive.com](https://massive.com) REST API — ticker search, a stock's latest close, an
interactive hand-built SVG price chart with range tabs, an unlimited watchlist with sparklines, and
the day's market movers.

Every price is a daily close, labelled with the session it belongs to. Nothing here is a live,
intraday quote: the free plan has no real-time data.

The API key is kept **server-side** behind a tiny proxy, and the app falls back to deterministic
**demo data** when no key is configured, so it runs without one.

## Features

- **Search** any ticker (debounced) and see its latest close — price, $ and % change, day O/H/L,
  previous close, and volume — with the line "Close of Tue, Dec 8 · end-of-day" under the price.
- **Interactive SVG chart** with a hover crosshair + tooltip and **1W / 1M / 3M / 1Y** ranges.
  The line/area is coloured green or red by the range's overall move.
- **Unlimited watchlist** saved to `localStorage`. Every row's price and day change come from one
  market-wide request, the **market pair** (the whole US market's close on the last two sessions,
  two upstream calls), shared by all rows and, through the edge cache, by all visitors. On a cold
  visit, 25 stocks' prices normally cost 3 calls (AAPL's history, which the main panel needs
  anyway, plus the pair's two); it is 4 while the newest session is late, and more under rate
  limits (see [The call budget](#the-call-budget)). The header says which session the prices are
  from. A row's 1-month sparkline is that stock's own history, first requested only once the
  market load has settled (prices arrived, or the load failed) and the row is on screen, and
  paced so it leaves room for what you click. A row asks for it once per market pair: scrolling
  away and back, a "Check again" that brings back the same pair, or a market reload that comes
  back to the same pair does not ask again. A new pair does, once the row is on screen. An answer
  with too little history (fewer than 2 bars: a renamed or delisted ticker, or a stock's first
  day) is kept like a loaded one, and the row's ↻ asks again on demand. A rate-limit, network or
  server failure is not kept: that row asks again when it is next on screen, or from its ↻.
- **Rows that agree with their own history** — when the market pair has a close for a row's
  stock, the row shows that close, except in one case: it shows its own history's close and
  change instead when that history was asked for under the market pair now shown, ends on the
  same session, and differs from the pair's close by more than half a cent. That happens when a
  split was re-adjusted and one of the two, cached apart, is still on the old basis. Until that
  answer is in, the row shows the pair's close. The row then agrees with its own sparkline, and
  with the main panel when both were fetched together. It does not promise the newest basis: a
  history is fresh at the edge for 15 minutes and after that can be served stale while the edge
  refreshes it, so a row (and a panel that fetched at the same time) can still show a
  pre-adjustment close under the header's date. A row with no market close (the market load
  failed, or the pair has no row for that stock) shows its own history's close and change
  whenever it has that history, with none of those three conditions. Its date is shown beside the
  symbol when it differs from the market pair's newest session, so always after a failed load,
  when there is no pair. In a tab left open across a split's ex-date, the market pair and the rows
  stay as they were loaded, while the main panel asks again for a stock you pick unless this tab
  holds a copy of that same request under 10 minutes old (a history request names the UTC date,
  so a copy made before 00:00 UTC does not answer a pick after it: see
  [3](#working-within-five-calls-a-minute)). So the panel can show the new basis while a row
  shows the old. When the pair changes (a "Check again" that finds the newest session, or a "Try
  again" that brings another pair), each row asks for its history again once it is on screen;
  reloading the page asks for everything again. A row showing its own
  history's close, when that history has a single bar in its month, shows "—" (no previous
  close), not an invented +0.00%, and so does the main panel for such a stock.
- **Market movers** — the day's top 10 gainers, losers and most traded (by $) US-listed stocks and
  ETFs, from the same market pair. Switching lists costs nothing, and starring a stock costs
  nothing until its new watchlist row asks for its sparkline; picking one opens it in the main
  panel.
- **Sector funds** — the 11 SPDR sector ETFs (XLK … XLC), each showing its own day change from the
  same data, at no extra call. See [Why there is no sector heatmap](#why-there-is-no-sector-heatmap).
- **Honest data states** — demo data appears only when no API key is configured, and then the whole
  app says so. Every number carries its date; "loading", "busy" (rate-limited) and "unavailable"
  are each said plainly, with a retry where retrying can help. A failure is not silently replaced
  with invented prices.
- **Accessible** — keyboard reachable, labelled for screen readers, ▲/▼ and a sign on every change
  (never colour alone), 44 px touch targets on touch screens, and a layout that reflows down to
  320 px wide without scrolling sideways. More in [Accessibility](#accessibility).
- **Tested core** — the proxy, the request queue, the API client, the market pair, movers ranking,
  watchlist row states and request rules, the market load state machine, the live-region wording,
  parsers, chart geometry and the mock generator have a Vitest suite. So does the stylesheet
  (contrast worked out from the theme tokens, reflow rules, forced colours), and App, Movers,
  Watchlist, SectorFunds and SearchBar have server-rendered component tests.

## Architecture — keeping the API key safe

The browser never sees the key. It calls a same-origin `/api/massive` proxy that attaches the
key server-side. The exact same proxy logic ([`api/_handler.ts`](api/_handler.ts)) runs in a
**Vercel Edge Function** (production) and a **Vite dev middleware** (local), so behaviour is
identical in both — including the `Cache-Control` header, which the handler decides.

The proxy forwards **only the three requests the app makes**, and it **rebuilds** each one from
validated parts rather than passing the path along:

| Request | Client path → upstream | Used for |
|---|---|---|
| History | `/v2/aggs/ticker/{T}/range/1/day/{from}/{to}?adjusted=true&sort=asc&limit=5000`, the same upstream | one stock's two years of daily bars: chart, quote, sparkline |
| Search | `/v3/reference/tickers?search={q}&active=true&market=stocks&limit=8`, the same upstream | the search box |
| Market pair | `/v2/aggs/grouped/locale/us/market/stocks/{D}?adjusted=true&include_otc=false&prev={P}` → **two** upstream calls: `…/stocks/{D}?adjusted=true&include_otc=false` first, then the same for `{P}`. `prev` never reaches the provider. | every US stock's close on D, the pair's newest session, and on P, the session before it: watchlist prices, movers, sector funds |

A path is one of those three requests or it is refused (`400`) before it costs a call: no other
endpoint, no `..` or percent-encoded tricks, no extra, repeated or altered parameters (an old
`asof=` is refused like any other). A pair's D and P must be real Monday-to-Friday dates, with P
before D and at most 14 calendar days apart. The key travels in an `Authorization` header, never
in a URL. Requests another website triggers in a visitor's browser (a `Sec-Fetch-Site` header
other than `same-origin` or `none`) are refused (`403`), so no other page can spend the shared
quota.

**A market pair is one request and one cache entry.** With `adjusted=true` the provider rewrites
past closes when a split executes, so the two days of a pair must share one adjustment basis: a
previous close from before a 10:1 split joined to a close from after it would show the split as a
−90% loser. So one proxy invocation fetches D, then P, seconds apart, and the edge stores the
joined answer as **one** entry: the two days cannot be cached, expire, be evicted or be planted
apart. If D is not in yet, the answer is `404 not_published` after one call, and P is not fetched;
held for 60 s, that is all a script asking ahead of time can leave at the edge. Any failure on P
leaves nothing cached. The client's queue retries a `429` as the whole pair, so D's call is spent
again; any other failure on P, a `403` included, is reported as it is, without stepping back.

**A pair is kept until its refresh moment, between 08:00 and 09:00 New York time**, with no
stale-while-revalidate. Each pair the proxy answers gets its own moment: the next time New York's
clock reads 08:00:00 plus a random whole number of seconds under an hour, drawn for that answer.
So each region's copy refreshes at its own moment in that hour. One fixed moment would expire
every region's copy at the same second, and the first visitor in each region would spend 2 of
the shared 5 calls a minute at once. The cost: a copy stored inside that hour can draw a moment
later in the same hour, and then expires again that morning, to be refilled by the next request
(see [The call budget](#the-call-budget)).

The provider is assumed (this is not verified for massive.com) to re-adjust past closes for a
split overnight, before 08:00 New York time, so a pair cached before the re-adjustment expires by
09:00, before the 09:30 open, and the next request fetches it again. What that does not catch:

- A re-adjustment that lands after 08:00. A copy stored before it keeps the old basis (consistent
  with itself) until its refresh moment. If that moment comes after the re-adjustment, the copy is
  caught that morning; if not, a copy refilled before the re-adjustment can keep the old basis
  until the next morning's moment. It need not: each refill draws its own moment, and one made
  inside the hour can draw a later moment that same morning, expire then, and be refilled by the
  next request, on the new basis if the re-adjustment has landed by then. Meanwhile a mover or
  sector fund can show a different price from the main panel for the same session. A watchlist row
  shows its own history's close instead only under the conditions in [Rows that agree with their
  own history](#features).
- A rewrite landing in the seconds between one invocation's D and P fetches. That one entry would
  mix the two bases until that copy's refresh moment.
- A script can still fill entries for D paired with any weekday within 14 days before it, at 2
  calls each. The app never asks for those keys, and before D is published a script gets only
  the 60-second 404.

**History is not held to that bound.** A stock's history (and a search) is fresh at the edge for
15 minutes. After that, for up to a day, a request in a region can be answered with the stale
copy while the edge refreshes it in the background: one upstream call, the same count as a miss.
In practice that lasts until the history's path changes at 00:00 UTC, because the path names the
UTC day it is asked on. So just after a re-adjustment, the main panel or a watchlist row whose
history came from a stale copy can still show the old basis. A row that has its history does not
ask for it again until the market pair changes or the page is reloaded.

**The pair is compacted at the proxy.** One upstream day is about 1.38 MB of JSON (~12k rows with
open, high, low, VWAP, trade count…). The proxy keeps only each day's valid, non-OTC rows and
returns `{ v: 2, date: D, prevDate: P, tickers[], close[], volume[], prevClose[] }`: D's symbols
(sorted, unique), closes and volumes, and for each one its close on P, or `null` when it had no
valid row on P (a new listing, or halted). Symbols only on P are dropped. Compacted, one day
measured about 275 KB (about 120 KB gzipped); the pair adds the `prevClose` column. Fewer than
1,000 valid rows means a day is not (fully) published: for D that is the `404 not_published`,
for P a `502`, never cached as the market's close. The client checks the whole answer, both
dates included, before it shows anything from it.

That is not authentication: a script outside a browser can still make the three allowed requests.
They are read-only, end-of-day and cached at the edge, which keeps the cost of that low — a hard
per-visitor limit would need a shared store such as Vercel KV.

```mermaid
flowchart LR
    UI["React UI<br/>hooks: useMarket · useQuote · useBars · useTickerSearch"] -->|/api/massive?path=…| P["proxy<br/>(Edge fn / Vite middleware)"]
    P -->|"history, search or a grouped day only, rebuilt<br/>+ key in Authorization header"| M["massive.com REST API"]
    M -->|"grouped: 2 × ~1.38 MB"| P
    P -->|"pair: compacted"| UI
    P -. "no key configured" .-> D["503 → client shows labelled<br/>deterministic demo data"]
    D -. dashed = fallback .-> UI
```

```
api/
├── _handler.ts        shared proxy logic: the three allowed requests, compaction, pair join, cache policy (tested)
└── massive.ts         Vercel Edge Function
vite.config.ts         dev middleware mirroring the Edge fn (port 5176)
src/
├── lib/
│   ├── massive.ts       client for /api/massive: caching, sharing, background budget   (tested)
│   ├── requestQueue.ts  priorities, 429 pauses, per-tab pacing                         (tested)
│   ├── market.ts        pair wire format and parser (pairPath, parseMarketPair)         (tested)
│   ├── marketLoad.ts    trading calendar + one pair request, with one step back         (tested)
│   ├── marketMachine.ts the market's load states, re-check rules included               (tested)
│   ├── marketText.ts    what the market's live region and lag note say                  (tested)
│   ├── movers.ts        movers filter and ranking                                       (tested)
│   ├── watchRow.ts      what a watchlist row shows, for every state                     (tested)
│   ├── rowTrend.ts      when a watchlist row asks for its sparkline                     (tested)
│   ├── panelText.ts     what the main panel and its pick live region say                (tested)
│   ├── panelAnnouncement.ts the pick live region's words, the chart's included            (tested)
│   ├── seriesHold.ts    what a stock's series keeps on screen between answers           (tested)
│   ├── focus.ts         moving focus to the main panel after a pick                     (tested)
│   ├── series.ts        history request + range slicing                                 (tested)
│   ├── transform.ts     response parsers + chart geometry                               (tested)
│   ├── mock.ts          deterministic demo data                                         (tested)
│   └── format.ts        price / %, compact, market dates                                (tested)
├── data/              universe (demo names) · sectorFunds (the 11 SPDR funds)
├── hooks/             useMarket · useQuote · useBars · useSeries · useInView · useTickerSearch · useWatchlist · useLocalStorage
└── components/        SearchBar · QuoteHeader · PriceChart · RangeTabs · StatGrid · Watchlist · Movers · SectorFunds · Sparkline · DemoBadge
```

The endpoints are Polygon.io-compatible. The quote is derived from the daily bars — the snapshot
endpoints are not part of the free plan (they answer `403 NOT_AUTHORIZED`).

**Which two sessions?** The trading calendar is the history of AAPL — the stock the app opens on,
so the main panel already requests it on every visit (one shared call). Its last two bars give the
newest session D and the one before, P; the provider's own bars already account for holidays,
early closes and its release time. If D is not in the market-wide data yet (`404 not_published`,
which is also how the proxy answers the provider refusing D with a `403`), the app steps back once
to the pair (P, P−1) and says so: "Wed, Dec 9 closes aren't in the market-wide data yet. Showing
Tue, Dec 8." Only that `404` steps back. A bare `403` on the pair means the provider refused the
older day P, after the two grouped calls D then P, or that the proxy refused a cross-site request.
Either is reported as unavailable, with no step back, unless this tab holds an expired copy of
that pair, which is then shown instead (see [3](#working-within-five-calls-a-minute)). A refused P
is not cached, so while it stays refused each load pays for D and P again.

**Check again** next to the lag note is a re-check: the market on screen (prices, movers, funds,
sparklines) stays while it runs and the button reads "Checking…"; a failed check says so inline
("Couldn't check right now.", or that the provider is busy) and keeps the market. Only a load
that succeeds replaces it (or the demo, if the check finds no key configured). A check that
succeeds says what it found. While the newest closes are still missing, the lag note shows
"Checked: Thu, Dec 10 closes still aren't in. Showing Wed, Dec 9.", and screen readers hear the
same words. When they have arrived, the lag note goes away and screen readers hear "Thu, Dec 10
closes are in."; no line on screen says so. Every check that ends in a market or a failure is
announced, two alike in a row included; one that switches to the demo is not.

A re-check does not retry its own requests (AAPL's history, which is the calendar, and the pair, or
both pairs when it steps back) after a `429`. A `429` on a request this tab holds no copy of fails
the check, and you can try again. A `429` on a request it holds an expired copy of is answered with
that copy instead (stale-if-error, see [3](#working-within-five-calls-a-minute)), and the check
goes on. So a `429` on AAPL's history ends the check only when this tab has no copy of that UTC
day's AAPL history, as when AAPL's history has not been fetched in this tab since 00:00 UTC. With a
copy, the copy is the calendar, and the check goes on to the pair: up to 3 more grouped calls (see
[The call budget](#the-call-budget)). Two caveats. As with every request, none of its requests is
sent while a `429` pause runs in the tab, one that its own `429` started included. And AAPL's
history is shared while in flight, with the retries of whoever asked first: a re-check that joins
an AAPL request already in flight keeps that request's retries, and a main-panel or watchlist AAPL
request that joins a re-check's gets the re-check's outcome after one `429`: the expired copy if
this tab holds one, otherwise the failure. Both need the two at the same moment, which is rare.

## Working within five calls a minute

The free massive.com plan allows **5 requests a minute**, and because one key sits behind the proxy,
every visitor shares that budget. These things keep the app inside it:

1. **One request prices every row.** Watchlist prices, movers and sector funds all come from the
   same market pair (two upstream calls), however many stocks you watch.
2. **One request per stock.** One request fetches a stock's full two years of daily bars, and every
   view is a slice of that: the 1W/1M/3M/1Y charts, the quote, the watchlist sparkline. Switching
   ranges costs nothing: it asks for nothing. Clicking a watchlist row costs nothing if this tab
   holds a copy of that stock's history under 10 minutes old from the same UTC day (see 3).
   Otherwise the click asks again: no upstream call if the edge answers from a fresh copy (under
   15 minutes old), and one history call if it has none, or serves a stale one while it refetches.
3. **Shared requests.** When the main panel and a watchlist row ask for the same stock at the same
   moment, they share one call ([`lib/massive.ts`](src/lib/massive.ts)). Each answer is kept in
   memory and `sessionStorage` under its request path, and answers a request for that same path
   while it is under 10 minutes old; errors are not kept. A history request's path names the UTC
   date it is asked on, so it changes at 00:00 UTC (19:00 New York time in winter, 20:00 in
   summer), and a copy made before then does not answer a request made after it, fresh or
   expired. When a request fails (a `429` once its retries are spent included; a cancelled one
   does not count) and this tab holds an expired copy of the same path, that copy is served
   instead: stale-if-error (a market pair's copy is one whole answer for the same two dates,
   never pieced together from two). In `sessionStorage` each answer is one key, `mq:<path>`,
   holding `{ts, data}`. Each page load removes the `mq:` entries 24 hours or
   older, and any it cannot read. If storage is full when an answer is written, the `mq:` entries
   10 minutes or older (or unreadable) are removed and the write is tried once more; if it is
   still full, the answer is kept in memory only. Pruning removes only keys with the `mq:` prefix.
4. **A request queue** ([`lib/requestQueue.ts`](src/lib/requestQueue.ts)). The stock you are looking
   at and the market pair go before the watchlist sparklines. On a `429`, the whole queue
   pauses — 15s, then 30s, then 60s — and retries, instead of every caller colliding again. The
   pause is kept in `sessionStorage`, so reloading the tab does not end it early. A request nobody
   is waiting for any more (a row scrolled away, a superseded search) is cancelled before it is
   sent.
5. **A background budget.** Sparklines are low priority: one starts only while this tab has made
   **fewer than 4 paid calls in the last minute** (any priority), so a sparkline does not take the
   fifth: that is left for whatever you click next (other visitors share the plan's five too).
   The market pair counts as **2**, the two days the proxy fetches for it.
   Two kinds of answer that cost no upstream call are not counted: those served by Vercel's edge
   cache (`x-vercel-cache: HIT`), and the proxy's own `503 no_api_key` (the demo), which it sends
   before calling anyone. Everything else counts as paid, even the proxy's own `400` or cross-site
   `403`, which call no one, and a pair's `404`, which cost one call, not two; erring that way can
   only slow sparklines down. The paid-call times and the end of any pause are
   kept in `sessionStorage` under `mq-budget` (`{"paid": number[], "pausedUntil": number}`), so a
   reload of the tab carries on with them instead of opening a fresh minute. Rows first ask for
   their sparkline only once the market load has settled, whether it succeeded or failed, and
   only while they are on screen. A row asks once per market pair: scrolling away and back, or a
   "Check again" that comes back to the same pair, does not ask again. When the pair changes,
   each row asks again once it is on screen. That costs nothing if this tab holds a copy of that
   history under 10 minutes old from the same UTC day (see 3); otherwise it is one paced
   low-priority request per row, which costs no upstream call when the edge answers it from a
   fresh copy.
6. **Edge caching**, decided in [`api/_handler.ts`](api/_handler.ts). Vercel's CDN keeps a copy per
   region, and stores only some statuses (200 and 404 among them; never 403):

| Answer | `Cache-Control` | Why |
|---|---|---|
| Market pair, 200 | `public, s-maxage=N`, **no** stale-while-revalidate. N is the seconds until the next time New York's clock reads 08:00:00 + J, counted in real elapsed seconds (so it follows daylight saving), at least 60 and at most 86,400. J is a whole number of seconds in [0, 3600), drawn at random by the proxy for each answer it sends. In EST: at 20:00, 43,200 with J=0, 45,000 with J=1,800 and 46,799 with J=3,599; with J=0, 60 at 07:59:30 and 86,400 at 08:00:00. Across a clock change, with J=0: 39,600 at 20:00 on Sat 7 Mar 2026 (clocks go forward), 46,800 at 20:00 on Sat 31 Oct 2026 (clocks go back), and 86,400 at 08:00 that Saturday (a 25-hour day, capped). | Both days in one entry, refetched between 08:00 and 09:00, before the open, at a moment of its own (see [A market pair is one request](#architecture--keeping-the-api-key-safe)). The edge does not serve a stale pair. After a new session is published, the app can still ask for the old entry while the calendar a tab reads (AAPL's history, which can be a copy cached before the new bar) lacks that session, or while the edge still holds the newer pair's 60-second `404`, which makes it step back to the old pair. Once neither holds, it names the new pair. |
| Market pair whose newest day is not in yet: `404 not_published` | `public, s-maxage=60` | One upstream call, and P is not fetched. The provider refusing D with a `403` gets this same answer, because the CDN would not store a `403`. Absorbs a burst of visitors for a minute; never treated as final. |
| History and search, 200 | `public, s-maxage=900, stale-while-revalidate=86400` | Unchanged: fresh for 15 minutes, then for up to a day a stale copy can be served while the edge refreshes it (one upstream call, like a miss). See [History is not held to that bound](#architecture--keeping-the-api-key-safe). |
| Every other answer | `no-store` | Never cached: a rate limit cached at the edge would be handed to every visitor after it. That covers a `429` or `5xx` on D (P is then not fetched); any failure on P, `403` included, and a P that is not published, short or invalid (`502 upstream_invalid`); either day unreachable (`502`); any history or search error; and the proxy's own `400`, cross-site `403` and `503`. |

### The call budget

Upstream calls, for a visitor whose region's edge cache is cold (the default watchlist is AAPL,
MSFT and NVDA, and the app opens on AAPL):

| Scenario | Calls |
|---|---|
| Cold visit, 3 stocks | **5**: AAPL history, then the market pair (D, then P, in one request), then the MSFT and NVDA sparklines — **4 in the first minute**; NVDA's waits for the next minute. All 3 prices appear as soon as the pair arrives. |
| Cold visit, 25 stocks | **3** for all 25 prices, which appear after the 3rd call; then one sparkline call for each row on screen (none for an AAPL row when the main panel's AAPL copy answers it), with no more than 4 paid calls in any minute. How many rows are on screen depends on the window's size: wider than 880 px, the list scrolls in its own box, no taller than the window's height minus 200 px; at 880 px or narrower, it flows with the page. Rows further down cost nothing until scrolled to. While the newest session is late, add 1 (see below). |
| Repeat visit within 10 minutes, same tab | **0** for each answer this tab stored in `sessionStorage` less than 10 minutes before, when the same path is asked for again (see 3 above). A history's path names the UTC date, so after 00:00 UTC its request is a new one. A reload carries on the minute's paid calls and any `429` pause, so sparklines still waiting go on at the same pace instead of 4 more going at once. |
| Another visitor in the same region | **0** for anything the edge holds fresh. A history or search copy past its 15 minutes is still served at once, but the edge's background refresh costs 1. |
| Switch movers lists, star a stock | **0** (a newly starred row then asks for its sparkline, paced, once on screen) |
| Click a mover, sector fund or watchlist row | **1** history call for that stock. 0 if this tab holds a copy of that stock's history under 10 minutes old from the same UTC day (see 3 above), or if the edge answers from a fresh copy (under 15 minutes old). A stale edge copy is served at once but still costs the background refresh. |
| Newest session not in the market-wide data yet | **4** on a cold visit: AAPL history, D (answered `404`, so the newer pair stops there), then P and P−1 (the step-back pair). |
| "Check again" while the newest session is still late | **1** for D (0 while the edge holds its `404`), then the step-back pair: 0 when this tab's copy of it is under 10 minutes old or the edge holds it, otherwise 2. Once D is in: **2** for D and P instead (0 if the edge already holds that pair). Plus AAPL's history (the calendar): 0 when this tab holds a copy under 10 minutes old from the same UTC day (see 3 above) or the edge answers from a fresh copy, otherwise 1. Sparklines are asked for again only when the check brings a different pair: then each row on screen asks once (see the next row). |
| The market pair changes on screen | Each watchlist row on screen asks for its history again: 0 if this tab holds a copy of it under 10 minutes old from the same UTC day (see 3 above), otherwise one paced low-priority call per row (0 if the edge answers from a fresh copy). After 00:00 UTC (19:00 New York time in winter, 20:00 in summer), no copy made before then answers. Rows off screen wait until they are scrolled to. |
| A `429` on P | The pair is retried whole, so each attempt spends D's call again: with the queue's default (1 attempt and 4 retries, after 15, 30, 60 and 60 s) a load whose P stays rate-limited costs up to **10** grouped calls; a re-check (no retries) spends **2** once. Either then fails, unless this tab holds an expired copy of that pair, which is shown instead (see 3 above). A re-check whose AAPL history request gets a `429` spends that **1** call and ends there, unless this tab holds a copy of that UTC day's AAPL history: then the copy is the calendar, and once any `429` pause is over the check goes on to the pair, for up to **3** more grouped calls: D's `404` and then the step-back pair while the newest session is late, or D and P once it is in. |
| P refused by the provider (`403`) | **2** grouped calls, D then P, and the load is reported as unavailable, with no step back, unless this tab holds an expired copy of that pair, which is shown instead (see 3 above). Nothing is cached, so while P stays refused each load pays the 2 again. |
| Grouped calls per region per weekday | **2** when a new pair is first asked for, and **2** more each time it is refilled after its refresh moment (between 08:00 and 09:00 New York time) while it is still the newest pair. That is usually once a weekday, because a pair stays the newest through the trading day until that day's closes are published (over a weekend, once a day). A busy region can refill more than once in that hour: a copy stored inside it draws a new moment, which can fall later in the same hour. Those refills are spread across the hour, not every region's at the same second. Plus 2 per deploy (which empties the CDN). While the newest session is late, add one call per minute of traffic for D's `404`, and the step-back pair (2, unless the edge still holds it from when it was the newest). |
| Demo (no key) | **0**. The proxy's `503 no_api_key` costs nothing, so demo rows are not paced: every row on screen asks at once, up to 3 at a time. |

A handful of grouped calls a day per region covers every price, mover and sector fund. Charts and
sparklines still cost one call per distinct stock: a history is fresh at the edge for 15 minutes,
and after that a stale copy can be served while the edge refreshes it, which costs that call
again.

## Market movers: the rules

A stock is ranked only if all of these hold:

- **It looks like a common listing:** 1–5 capital letters, optionally a share class (`BRK.B`), but
  not a fifth letter W, R or U (Nasdaq warrants, rights, units) and not a `.W`/`.R`/`.U` suffix.
  Preferreds such as `KIMpL` and `.WS` warrants are left out.
- **It traded on both sessions**, so it has a real day change.
- **Its previous close is at least $5.** This blocks $1 → $6 penny spikes but keeps a real crash from
  $10 to $4 in the losers.
- **At least $10M traded** on the day (close × volume), by dollars rather than shares, so penny
  stocks trading millions of shares do not dominate.

| List | Order |
|---|---|
| Gainers | change % above 0, highest first |
| Losers | change % below 0, lowest first |
| Most active | $ traded, highest first |

Ties break on $ traded (highest first), then symbol (A→Z). Change % is compared exactly, from the
two closes taken as whole hundredths of a cent (a close with more decimals is rounded to four), so
moves with exactly the same ratio tie even when floating-point arithmetic would make them differ in
the last digits: $6 → $6.60 and $10 → $11 (both +10%), or $10.24 → $11.26 and $15.36 → $16.89
(both +9.9609375%, which a key rounded to a millionth of a point would split). The $-traded tie
break is exact too: the close in hundredths of a cent times the volume in whole shares, exact below
about $900 billion traded in a day. Each list shows up to 10 rows.
ETFs cannot be told apart from stocks in this feed, so they stay in; the feed has no company names
either, so the lists show tickers. Both are said in the panel's footnote, with how many symbols
passed the filter.

## Why there is no sector heatmap

**There is no sector heatmap on the free plan, and nothing in the app is labelled as one.** An
honest one cannot be built from what this plan offers:

- The grouped daily data has no sector field, and the ticker list has no sector or SIC code either.
- Ticker details does have an industry (SIC) description, but costs one call per stock: covering the
  ~2,000 names that pass the movers filter would take about 400 minutes of the whole site's shared
  budget. SIC industry codes are not sectors anyway, and sector classifications such as GICS are
  proprietary, so any mapping would be our own invention.
- The snapshot endpoints answer `403` on this plan.

**What is offered instead: the Sector funds strip.** The 11 Select Sector SPDR ETFs (XLK, XLF, XLV,
XLY, XLP, XLE, XLI, XLB, XLU, XLRE, XLC), each showing **that fund's own** close-to-close change
from the same grouped data, at no extra call. The tiles are equal-sized in a fixed order (no market
caps are known, so nothing is weighted); the change is text with a sign and an arrow, and the colour
tint is only a secondary cue. Each tile opens the fund in the main panel. A fund missing from the
data shows "No data", and if none of them are present the strip is not shown at all.

## Accessibility

- **Keyboard and focus.** Picking a stock (from search, the watchlist, the movers or the sector
  funds) on a screen 880 px wide or less scrolls the main panel into view (at once if you prefer
  reduced motion) and moves keyboard focus to it, so the next Tab starts there; on wider screens
  focus stays where it was. A "Try again" button hands focus to its panel's heading, or to the main
  panel, before it retries, instead of dropping it when the button goes away. A watchlist row's ↻
  (retry its trend) hands focus to the row itself the same way. "Check again" stays in place
  while the check runs; if a successful check removes the lag note while it has focus, focus
  moves to the movers heading.
- **A picked stock loading.** The main panel keeps the previous stock, with a visible
  "Loading NVDA…" line. Its chart's line and area fade to half. The name, price, change, date and
  stat values fade lightly (to 0.85 opacity), and each still reads at 4.5:1 or more (the down red
  is the lowest, at 4.95:1). The symbol, its star and the stat labels are not faded, and the
  chart's hover tooltip is not either. The star names the stock it acts on ("Remove AAPL from
  watchlist"), which while the next pick loads is the one still shown. Screen readers hear
  "Loading NVDA…" and then "Showing NVDA", or, if the pick fails, the words the panel shows:
  "Couldn't load NVDA: the data provider allows only a few calls a minute." or "No data came back
  for NVDA." When the stock's quote is shown but its chart could not load, they hear "Showing
  NVDA. Couldn't load the 1M chart: …" or "Showing NVDA. No data came back for the 1M chart.";
  the region is empty while that chart loads. "Try again" clears the region first, so a repeat
  failure is announced again, and the panel's quote "Try again" retries the chart as well.
- **One voice per message.** One live region announces market failures, failed re-checks and
  what each successful re-check found, so the watchlist and the movers show their status without
  announcing it a second time. Another, always present, says which stock the main panel shows,
  is loading or could not load, and why its chart could not load. The search box has one status region, always present, that
  announces a failed search.
- **Labels.** Lists and tiles name the session they show ("Top 10 gainers, close of Dec 9"); in
  the demo they say "demo data" instead of a date.
- **Colour.** Every change carries ▲/▼ and a sign. Red change text is `#f87171`, at least 4.5:1
  against every panel surface (`#ef4444` is kept for lines and tints). The search dropdown's
  "No matches" and its failure message ("Search is busy: …") are `#93a0b4`, 6.11:1 on the
  dropdown. Muted text (`#5f6c81`: the stat labels such as "Open", the date in the chart's
  tooltip, the footer) is below the 4.5:1 AA asks of small text: 3.35:1 on the panel, 2.65:1 in
  the tooltip. In Windows High Contrast (forced colours), the pressed list button and the active
  chart range are filled with the system highlight colour, and their focus ring is forced to the
  system text colour; the current mover, sector fund and watchlist row are outlined in the
  highlight colour.
- **Small screens.** The layout reflows down to 320 px wide without scrolling sideways, with
  44 px touch targets on touch screens. At 360 px and below, each mover row stacks its price over
  its change, so the ticker keeps its width: measured at 320 px, no ticker is cut short.

## Getting started

```bash
npm install
cp .env.example .env        # then paste your key into MASSIVE_API_KEY
npm run dev                 # http://localhost:5176
npm test                    # proxy, queue, market data, movers, UI state, components, stylesheet, chart + mock
npm run build               # type-check + production build
```

Without a key the app runs on demo data (look for the **Demo data** badge): the movers then rank
30 sample stocks, and the watchlist and sector funds show demo closes, consistent with what the
main panel shows for each. Each symbol has one deterministic daily walk, a year long, and every
chart range is cut from it (1W the last 7 days, 1M the last 30, 3M 45 two-day bars, 1Y 52 weekly
bars), so the header, every chart range, the watchlist row, the mover and the sector fund all end
on the same close. The walk has one bar per New York calendar day: the last at the moment the
demo loaded, each earlier one at noon UTC on its New York date, so no date repeats or goes missing
across a daylight-saving change and none is in the future. The demo market's previous session is
the New York day before. Demo prices do not change from day to day; only their dates move.
Accessible names in the demo say "demo data" rather than a session date.
Add a key from your [massive.com dashboard](https://massive.com/dashboard) to `.env` and restart
to see real end-of-day prices.

### Deploying to Vercel

The proxy is a zero-config Vercel Edge Function. After importing/deploying the project, add the
environment variable in **Project → Settings → Environment Variables**:

```
MASSIVE_API_KEY = <your key>
```

Redeploy and the deployed site serves real data. (Optionally set `MASSIVE_BASE_URL` if your
dashboard shows a different API host than `https://api.massive.com`.)

> **Note:** Node is installed via [nvm](https://github.com/nvm-sh/nvm) on this machine; run
> `nvm use --lts` if `node`/`npm` aren't found. Educational project — not investment advice.
