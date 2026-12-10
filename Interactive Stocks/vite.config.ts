import { defineConfig, loadEnv, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import { proxyMassive } from './api/_handler'

/**
 * Dev-only middleware mirroring the Vercel `/api/massive` function, so the app's
 * data calls work identically in `npm run dev` and in production.
 */
function massiveDevProxy(env: Record<string, string>): PluginOption {
  return {
    name: 'massive-dev-proxy',
    configureServer(server) {
      server.middlewares.use('/api/massive', async (req, res) => {
        const path = new URL(req.url ?? '', 'http://localhost').searchParams.get('path') ?? ''
        const result = await proxyMassive(
          path,
          env.MASSIVE_API_KEY,
          env.MASSIVE_BASE_URL || 'https://api.massive.com',
          typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : null,
        )
        res.statusCode = result.status
        res.setHeader('content-type', 'application/json')
        // Sent so the policy can be checked locally, as in production. There is no
        // CDN here, so s-maxage does nothing, but the browser's own cache does honour
        // stale-while-revalidate: within a day it may answer a history or search
        // request itself (revalidating in the background) even after sessionStorage
        // is cleared. Use a fresh origin or a cleared HTTP cache for a cold run.
        res.setHeader('cache-control', result.cacheControl)
        res.end(result.body)
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react(), massiveDevProxy(env)],
    server: { port: 5176 },
  }
})
