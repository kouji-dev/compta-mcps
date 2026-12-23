import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { Hono, type Context } from 'hono'
import { bearerAuth } from 'hono/bearer-auth'
import { cegidServer } from './cegid'
import { silaeServer } from './silae'

export type Env = {
  CEGID_SUBSCRIPTION_KEY: string
  CEGID_API_KEY: string
  CEGID_MCP_TOKEN: string
  SILAE_CLIENT_ID: string
  SILAE_CLIENT_SECRET: string
  SILAE_SUBSCRIPTION_KEY: string
  SILAE_MCP_TOKEN: string
  // TEST ONLY: "true" lets the AI pass the API keys as tool parameters, without an access token.
  KEYS_AS_PARAMS?: string
  // Only for Silae's test environment, which has its own addresses.
  SILAE_TOKEN_URL?: string
  SILAE_API_URL?: string
  SILAE_SCOPE?: string
}

// One token per server, so that access to the accounting does not open the payroll.
const servers: { path: string; create: (env: Env, keysAsParams: boolean) => McpServer; token: keyof Env; secrets: (keyof Env)[] }[] = [
  {
    path: '/cegid-loop/mcp',
    create: cegidServer,
    token: 'CEGID_MCP_TOKEN',
    secrets: ['CEGID_SUBSCRIPTION_KEY', 'CEGID_API_KEY'],
  },
  {
    path: '/silae/mcp',
    create: silaeServer,
    token: 'SILAE_MCP_TOKEN',
    secrets: ['SILAE_CLIENT_ID', 'SILAE_CLIENT_SECRET', 'SILAE_SUBSCRIPTION_KEY'],
  },
]

// Any stored secret turns this off for that server, so stored keys are never reachable without the token.
const keysAsParams = (env: Env, names: (keyof Env)[]) =>
  env.KEYS_AS_PARAMS === 'true' && names.every((name) => !env[name])

const app = new Hono<{ Bindings: Env }>()

app.get('/', (c) =>
  c.json({
    name: 'compta-mcps',
    notice: 'Unofficial. Not affiliated with Cegid or Silae.',
    servers: servers.map((s) => s.path),
  }),
)

for (const { path, create, token, secrets } of servers) {
  app.use(path, async (c, next) => {
    if (keysAsParams(c.env, [token, ...secrets])) return next()
    const missing = [token, ...secrets].filter((name) => !c.env[name])
    if (missing.length) return c.json({ error: `Not configured, missing: ${missing.join(', ')}` }, 503)
    return bearerAuth({ token: c.env[token]! })(c as Context, next)
  })

  app.post(path, async (c) => {
    // Stateless: a new server per request, so no session storage is needed.
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    await create(c.env, keysAsParams(c.env, [token, ...secrets])).connect(transport)
    return transport.handleRequest(c.req.raw)
  })

  // Without a session there is nothing to stream or delete.
  app.all(path, (c) => c.json({ error: 'Method not allowed' }, 405, { Allow: 'POST' }))
}

export default app
