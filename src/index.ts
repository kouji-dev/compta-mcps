import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { Hono, type Context } from 'hono'
import { bearerAuth } from 'hono/bearer-auth'
import { cegidServer } from './cegid'
import { silaeServer } from './silae'

export type Env = {
  CEGID_SUBSCRIPTION_KEY?: string
  CEGID_API_KEY?: string
  MCP_TOKEN?: string
}

const app = new Hono<{ Bindings: Env }>()

// Stateless: a new server per request, so no session storage is needed.
async function serve(server: McpServer, request: Request) {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(request)
}

app.get('/', (c) =>
  c.json({
    name: 'compta-mcps',
    notice: 'Unofficial. Not affiliated with Cegid or Silae.',
    servers: {
      '/cegid-loop/mcp': c.env.CEGID_SUBSCRIPTION_KEY || c.env.CEGID_API_KEY ? 'live' : 'mock',
      '/silae/mcp': 'mock',
    },
  }),
)

// Without a session there is nothing to stream or delete: POST only.
app.on(['GET', 'DELETE'], ['/cegid-loop/mcp', '/silae/mcp'], (c) =>
  c.json({ error: 'Method not allowed' }, 405, { Allow: 'POST' }),
)

// Mock mode is open (fake data). Any Cegid key switches to live, which must never be served without a token.
app.use('/cegid-loop/mcp', async (c, next) => {
  const { CEGID_SUBSCRIPTION_KEY, CEGID_API_KEY, MCP_TOKEN } = c.env
  if (!CEGID_SUBSCRIPTION_KEY && !CEGID_API_KEY) return next()
  if (!CEGID_SUBSCRIPTION_KEY || !CEGID_API_KEY || !MCP_TOKEN) {
    return c.json({ error: 'Live mode needs CEGID_SUBSCRIPTION_KEY, CEGID_API_KEY and MCP_TOKEN' }, 503)
  }
  return bearerAuth({ token: MCP_TOKEN })(c as Context, next)
})

app.post('/cegid-loop/mcp', (c) => serve(cegidServer(c.env), c.req.raw))
app.post('/silae/mcp', (c) => serve(silaeServer(), c.req.raw))

export default app
