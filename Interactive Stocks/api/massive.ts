import { proxyMassive } from './_handler.js'

// Vercel Edge Function: the only place the massive.com API key is used. The
// browser calls /api/massive?path=/v2/... and never sees the key.
export const config = { runtime: 'edge' }

// `process.env` is provided by the Vercel Edge runtime; declared here because the
// function's type-check doesn't include Node's type definitions.
declare const process: { env: Record<string, string | undefined> }

export default async function handler(req: Request): Promise<Response> {
  const path = new URL(req.url).searchParams.get('path') ?? ''
  const result = await proxyMassive(
    path,
    process.env.MASSIVE_API_KEY,
    process.env.MASSIVE_BASE_URL ?? 'https://api.massive.com',
    req.headers.get('sec-fetch-site'),
  )
  const ok = result.status >= 200 && result.status < 300
  return new Response(result.body, {
    status: result.status,
    headers: {
      'content-type': 'application/json',
      // The data is end-of-day: it changes about once a day. Fifteen minutes at
      // Vercel's edge, plus a day of stale-while-revalidate, means repeat
      // visitors are served from the CDN instead of spending the plan's five
      // calls a minute — a budget every visitor shares, since one key sits
      // behind this proxy.
      //
      // Failures are NEVER cached. A rate-limit (429) or missing-key (503)
      // response cached at the edge would be handed to every visitor after it.
      'cache-control': ok ? 'public, s-maxage=900, stale-while-revalidate=86400' : 'no-store',
    },
  })
}
