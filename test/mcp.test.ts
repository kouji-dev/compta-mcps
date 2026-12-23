import { afterEach, expect, test, vi } from 'vitest'
import app from '../src/index'
import { ecritures } from '../src/cegid-mock'

const LIVE = { CEGID_SUBSCRIPTION_KEY: 'sub', CEGID_API_KEY: 'key:secret', MCP_TOKEN: 'token' }

const post = (path: string, method: string, params: object, env = {}, headers = {}) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    },
    env,
  )

async function tool(path: string, name: string, args: object, env = {}, headers = {}) {
  const response = await post(path, 'tools/call', { name, arguments: args }, env, headers)
  const { result } = (await response.json()) as any
  return { isError: result.isError, text: result.content[0].text as string }
}
const cegid = (name: string, args: object) => tool('/cegid-loop/mcp', name, args)
const live = (name: string, args: object) => tool('/cegid-loop/mcp', name, args, LIVE, { Authorization: 'Bearer token' })

afterEach(() => vi.unstubAllGlobals())

test.each([['/cegid-loop/mcp', 3], ['/silae/mcp', 3]])('%s lists read-only tools', async (path, count) => {
  const { result } = (await (await post(path, 'tools/list', {})).json()) as any
  expect(result.tools).toHaveLength(count)
  expect(result.tools.every((t: any) => t.annotations.readOnlyHint)).toBe(true)
})

test('mock pieces are balanced', () => {
  const totals = new Map<string, number>()
  for (const e of ecritures) totals.set(e.refPiece, (totals.get(e.refPiece) ?? 0) + e.debit.amount - e.credit.amount)
  expect([...totals.values()].every((t) => t === 0)).toBe(true)
})

test('mock balance sums entries and respects the date bounds', async () => {
  const { text } = await cegid('cegid_get_balance', { codeDossier: 'DEMO001', dateStart: '2026-10-05', dateEnd: '2026-10-31' })
  const { source, data } = JSON.parse(text)
  expect(source).toContain('MOCK')
  expect(data.accounts.find((a: any) => a.numero === '51200000')).toMatchObject({ debit: 8440, credit: 1055, solde: 7385 })
  expect(data.accounts.some((a: any) => a.numero === '61320000')).toBe(false)
})

test('balance needs exactly one of period or a full date range', async () => {
  for (const args of [{}, { dateStart: '2026-01-01' }, { period: 'N', dateStart: '2026-01-01', dateEnd: '2026-02-01' }]) {
    expect((await cegid('cegid_get_balance', { codeDossier: 'DEMO001', ...args })).isError).toBe(true)
  }
})

test('mock entries filter on lettering', async () => {
  const { text } = await cegid('cegid_list_ecritures', { codeDossier: 'DEMO001', lettered: true })
  expect(JSON.parse(text).data).toHaveLength(2)
})

test('live mode never serves without full configuration and the right token', async () => {
  expect((await post('/cegid-loop/mcp', 'tools/list', {}, { ...LIVE, MCP_TOKEN: undefined })).status).toBe(503)
  expect((await post('/cegid-loop/mcp', 'tools/list', {}, { CEGID_API_KEY: 'x' })).status).toBe(503)
  expect((await post('/cegid-loop/mcp', 'tools/list', {}, LIVE)).status).toBe(401)
  expect((await post('/cegid-loop/mcp', 'tools/list', {}, LIVE, { Authorization: 'Bearer nope' })).status).toBe(401)
})

test('live entries send the Cegid filter and drop unlisted fields', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json([{ journalCode: 'AC', tiersNomUsuel: 'private', journalId: 'uuid' }]))
  vi.stubGlobal('fetch', fetch)
  const { text } = await live('cegid_list_ecritures', { codeDossier: 'ABC', lettered: false, journalCode: 'AC', dateStart: '2026-01-01' })
  const [url, init] = fetch.mock.calls[0]
  expect(new URL(url).searchParams.get('filter')).toBe(
    'codeLettrage == null && journalCode == "AC" && datePiece >= "2026-01-01T00:00:00Z"')
  expect(init.headers).toMatchObject({ 'Ocp-Apim-Subscription-Key': 'sub', 'x-apikey': 'key:secret' })
  expect(text).toContain('"journalCode":"AC"')
  expect(text).not.toMatch(/private|uuid/)
})

test('filter injection is rejected before any call', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  expect((await live('cegid_list_ecritures', { codeDossier: 'ABC', lettered: true, journalCode: 'A" || "1"=="1' })).isError).toBe(true)
  expect(fetch).not.toHaveBeenCalled()
})

test('live balance unwraps the nested response; upstream errors hide the body', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ data: { result: { data: [{ numero: '12000000', solde: -5 }] } } }))
  const ok = await live('cegid_get_balance', { codeDossier: 'ABC', period: 'N' })
  expect(JSON.parse(ok.text).data.accounts[0]).toMatchObject({ numero: '12000000', solde: -5 })
  vi.stubGlobal('fetch', async () => new Response('sensitive', { status: 500 }))
  const ko = await live('cegid_get_balance', { codeDossier: 'ABC', period: 'N' })
  expect(ko.isError).toBe(true)
  expect(ko.text).toContain('500')
  expect(ko.text).not.toContain('sensitive')
})

test('silae payslip: known month works, unknown one is an error', async () => {
  const args = { numeroDossier: 'DEMO-01', matriculeSalarie: '00001' }
  expect((await tool('/silae/mcp', 'silae_get_bulletin', { ...args, periode: '2026-11' })).text).toContain('"brut":2300')
  expect((await tool('/silae/mcp', 'silae_get_bulletin', { ...args, periode: '2020-01' })).isError).toBe(true)
})
