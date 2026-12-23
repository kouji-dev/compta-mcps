import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const ENV = {
  CEGID_SUBSCRIPTION_KEY: 'c-sub',
  CEGID_API_KEY: 'key:secret',
  CEGID_MCP_TOKEN: 'cegid-token',
  SILAE_CLIENT_ID: 'id',
  SILAE_CLIENT_SECRET: 's&cret',
  SILAE_SUBSCRIPTION_KEY: 's-sub',
  SILAE_MCP_TOKEN: 'silae-token',
}
const CEGID = '/cegid-loop/mcp'
const SILAE = '/silae/mcp'

type Call = { url: URL; init: RequestInit }
let calls: Call[]
let app: typeof import('../src/index').default

// Stubs the network only: requests go through the real app, transport and clients.
function upstream(...responses: (() => Response)[]) {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url: new URL(url), init })
    if (url.endsWith('/token')) return Response.json({ access_token: `t${calls.length}`, expires_in: '3600' })
    return responses.length > 1 ? responses.shift()!() : responses[0]()
  })
}
const json = (body: unknown, status = 200, headers = {}) => () => Response.json(body, { status, headers })

beforeEach(async () => {
  calls = []
  vi.resetModules() // drops the cached Silae token
  app = (await import('../src/index')).default
})
afterEach(() => vi.unstubAllGlobals())

const post = (path: string, method: string, params: object, token?: string, env: object = ENV) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    },
    env,
  )

async function tool(name: string, args: object, env: object = ENV) {
  const [path, token] = name.startsWith('cegid') ? [CEGID, 'cegid-token'] : [SILAE, 'silae-token']
  const { result } = (await (await post(path, 'tools/call', { name, arguments: args }, token, env)).json()) as any
  const text = result.content[0].text as string
  return { isError: result.isError as boolean | undefined, text, data: result.isError ? undefined : JSON.parse(text) }
}
const body = (call: Call) => JSON.parse(call.init.body as string)

test.each([[CEGID, 'cegid-token', 16], [SILAE, 'silae-token', 5]])('%s lists its tools, read-only except the FEC start', async (path, token, count) => {
  const { result } = (await (await post(path, 'tools/list', {}, token)).json()) as any
  expect(result.tools).toHaveLength(count)
  expect(result.tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => t.name)).toEqual(
    path === CEGID ? ['cegid_start_fec_export'] : [])
})

test('each server needs its own token and its full configuration', async () => {
  expect((await post(SILAE, 'tools/list', {})).status).toBe(401)
  expect((await post(SILAE, 'tools/list', {}, 'cegid-token')).status).toBe(401)
  expect((await post(CEGID, 'tools/list', {}, 'silae-token')).status).toBe(401)
  for (const name of ['SILAE_MCP_TOKEN', 'SILAE_CLIENT_SECRET']) {
    expect((await post(SILAE, 'tools/list', {}, 'silae-token', { ...ENV, [name]: '' })).status).toBe(503)
  }
  expect((await app.request(CEGID, { headers: { Authorization: 'Bearer cegid-token' } }, ENV)).status).toBe(405)
})

const TEST_MODE = { KEYS_AS_PARAMS: 'true' }
const SILAE_KEYS = { SILAE_CLIENT_ID: 'mine', SILAE_CLIENT_SECRET: 'x', SILAE_SUBSCRIPTION_KEY: 'sub' }

test('test mode: keys are required parameters and are the ones used', async () => {
  upstream(json([]))
  expect((await tool('cegid_list_dossiers', {}, TEST_MODE)).isError).toBe(true)
  expect(calls).toHaveLength(0)
  await tool('cegid_list_dossiers', { CEGID_SUBSCRIPTION_KEY: 'mine', CEGID_API_KEY: 'k:s' }, TEST_MODE)
  expect(calls[0].init.headers).toMatchObject({ 'Ocp-Apim-Subscription-Key': 'mine', 'x-apikey': 'k:s' })
})

test('test mode never opens a server that has stored keys, and params cannot replace them', async () => {
  expect((await post(CEGID, 'tools/list', {}, undefined, { ...ENV, ...TEST_MODE })).status).toBe(401)
  expect((await post(CEGID, 'tools/list', {}, undefined, { ...TEST_MODE, CEGID_API_KEY: 'x' })).status).toBe(503)
  expect((await post(CEGID, 'tools/list', {}, undefined, {})).status).toBe(503)
  upstream(json([]))
  await tool('cegid_list_dossiers', { CEGID_API_KEY: 'other' }, { ...ENV, ...TEST_MODE })
  expect(calls[0].init.headers).toMatchObject({ 'x-apikey': 'key:secret' })
})

test('test mode: a Silae login is never shared between different keys', async () => {
  upstream(json({ listeDossiers: [] }))
  for (const secret of ['x', 'x', 'wrong']) {
    await tool('silae_list_dossiers', { ...SILAE_KEYS, SILAE_CLIENT_SECRET: secret }, TEST_MODE)
  }
  expect(calls.map((c) => c.url.pathname.split('/').pop())).toEqual([
    'token', 'ListeDossiers', 'ListeDossiers', 'token', 'ListeDossiers',
  ])
  expect(calls[4].init.headers).toMatchObject({ Authorization: 'Bearer t4' })
})

test('cegid entries: sends the filter and keys, drops unlisted fields', async () => {
  upstream(json([{ journalCode: 'AC', tiersNomUsuel: 'private', journalId: 'uuid' }]))
  const { data } = await tool('cegid_list_ecritures', {
    codeDossier: 'ABC', lettered: false, journalCode: 'AC', dateStart: '2026-01-01', take: 1,
  })
  expect(data).toEqual({ rows: [{ journalCode: 'AC' }], mayHaveMore: true })
  const { url, init } = calls[0]
  expect(url.pathname).toBe('/loop-api-publiques/EcritureComptable')
  expect(url.search).not.toContain('+')
  expect(url.searchParams.get('filter')).toBe(
    'codeLettrage == null && journalCode == "AC" && datePiece >= "2026-01-01T00:00:00Z"')
  expect(init.headers).toMatchObject({ 'Ocp-Apim-Subscription-Key': 'c-sub', 'x-apikey': 'key:secret' })
})

test('cegid entries: filter injection is rejected before any call', async () => {
  upstream(json([]))
  const args = { codeDossier: 'ABC', lettered: true, journalCode: 'A" || "1"=="1' }
  expect((await tool('cegid_list_ecritures', args)).isError).toBe(true)
  expect(calls).toHaveLength(0)
})

test('cegid balance: posts the query, unwraps the response, validates the period', async () => {
  upstream(json({ data: { result: { data: [{ numero: '12000000', solde: -5, objectId: 'uuid' }] } } }))
  const { data } = await tool('cegid_get_balance', { codeDossier: 'ABC', period: 'N1' })
  expect(data).toEqual({ accounts: [{ numero: '12000000', solde: -5 }], truncated: false })
  expect(calls[0].init.method).toBe('POST')
  expect(body(calls[0])).toEqual({ codeDossier: 'ABC', period: 'N1' })
  for (const args of [
    {}, { dateStart: '2026-01-01' }, { period: 'N', dateStart: '2026-01-01', dateEnd: '2026-02-01' }, { period: 'S' },
    { period: 'N', type: 'third_party' }, { period: 'N', accountType: 'customer' }, { period: 'N', axe: 'A' },
  ]) {
    expect((await tool('cegid_get_balance', { codeDossier: 'ABC', ...args })).isError).toBe(true)
  }
  expect(calls).toHaveLength(1)
})

test('cegid errors: explained, without the upstream body', async () => {
  upstream(json({ message: 'database: SECRETDB' }, 500))
  const { isError, text } = await tool('cegid_list_dossiers', {})
  expect(isError).toBe(true)
  expect(text).toMatch(/500.*API key/)
  expect(text).not.toContain('SECRETDB')
})

test('temporary failures are retried, long waits are not', async () => {
  upstream(json({}, 429, { 'Retry-After': '0.01' }), json([{ codeDossier: 'ABC' }]))
  expect((await tool('cegid_list_dossiers', {})).data.rows[0].codeDossier).toBe('ABC')
  expect(calls).toHaveLength(2)
  upstream(json({}, 429, { 'Retry-After': '60' }))
  expect((await tool('cegid_list_dossiers', {})).text).toContain('rate limit')
  expect(calls).toHaveLength(3)
})

test('silae: authenticates once, reuses the token, sends an empty dossiers header', async () => {
  upstream(json({ listeDossiers: [{ numero: '1', raisonSociale: 'Boulangerie' }, { numero: '2', raisonSociale: 'Studio' }] }))
  const { data } = await tool('silae_list_dossiers', { search: 'BOUL' })
  expect(data).toEqual({ total: 1, rows: [{ numero: '1', raisonSociale: 'Boulangerie' }] })
  await tool('silae_list_dossiers', {})
  expect(calls.filter((c) => c.url.pathname.endsWith('/token'))).toHaveLength(1)
  expect(Object.fromEntries(calls[0].init.body as URLSearchParams)).toMatchObject({ client_id: 'id', client_secret: 's&cret' })
  expect(calls[1].init.headers).toMatchObject({ Authorization: 'Bearer t1', 'Ocp-Apim-Subscription-Key': 's-sub', dossiers: '' })
  expect(body(calls[1])).toEqual({ typeDossiers: 0, etatDossier: 2 })
})

test('silae: a rejected token is renewed once', async () => {
  upstream(json({}, 401), json({ listeDossiers: [] }))
  expect((await tool('silae_list_dossiers', {})).data.total).toBe(0)
  expect(calls.map((c) => c.url.pathname.split('/').pop())).toEqual(['token', 'ListeDossiers', 'token', 'ListeDossiers'])
})

test('silae employees: social security numbers and emails never reach the model', async () => {
  upstream(json({ listeSalariesInformations: [{ matriculeSalarie: '1', nomAffiche: 'A', numeroSecuriteSociale: '299', mel: 'a@b.c' }] }))
  const { data } = await tool('silae_list_salaries', { numeroDossier: 'D1', date: '2026-12-01' })
  expect(data).toEqual([{ matriculeSalarie: '1', nomAffiche: 'A' }])
  expect(calls[1].init.headers).toMatchObject({ dossiers: 'D1' })
  expect(body(calls[1]).listeSalariesOptions).toEqual({ optionActifALaDate: '2026-12-01T00:00:00' })
})

test('silae jobs: salary fields are dropped', async () => {
  upstream(json({ syntheseCarriere: [{ identifiantEmploi: 7, libelleEmploi: 'Vendeur', salaireDeBase: 2000 }] }))
  expect((await tool('silae_list_emplois', { numeroDossier: 'D1', matriculeSalarie: '1' })).data).toEqual([
    { identifiantEmploi: 7, libelleEmploi: 'Vendeur' },
  ])
})

test('silae payslips: lists every index, returns lines only on request', async () => {
  const id = { numeroDossier: 'D1', matriculeSalarie: '1', identifiantEmploi: 7 }
  upstream(json({ salariesBulletins: [{ periode: '2026-11-01T00:00:00', indices: [{ indicePeriode: 1, bul_Com1: 'note' }, { indicePeriode: 2 }] }] }))
  expect((await tool('silae_list_bulletins', { ...id, monthStart: '2026-11', monthEnd: '2026-11' })).data).toEqual([
    { periode: '2026-11-01T00:00:00', indices: [1, 2] },
  ])
  upstream(json({ periode: 'p', intituleEmploi: 'Vendeur', bulletins: [{ entete: { brut: 10 }, lignesBulletin: [{ libelle: 'Salaire', marque1: 'x' }] }] }))
  const short = await tool('silae_get_bulletin', { ...id, month: '2026-11' })
  expect(short.data.bulletins).toEqual([{ entete: { brut: 10 } }])
  expect(body(calls.at(-1)!).requeteSalarieBulletinDetails).toEqual({
    typeDetails: 1, matriculeSalarie: '1', identifiantEmploi: 7, periode: '2026-11-01T00:00:00',
  })
  const full = await tool('silae_get_bulletin', { ...id, month: '2026-11', indicePeriode: 2, lignes: true })
  expect(full.data.bulletins[0].lignes).toEqual([{ libelle: 'Salaire' }])
  expect(body(calls.at(-1)!).requeteSalarieBulletinDetails).toMatchObject({ typeDetails: 3, indicePeriode: 2 })
})

test('silae errors: the documented message is passed on', async () => {
  upstream(json({ errors: [{ code: '1', message: 'Aucun bulletin ne correspond' }] }, 400))
  const { isError, text } = await tool('silae_list_emplois', { numeroDossier: 'D1', matriculeSalarie: '1' })
  expect(isError).toBe(true)
  expect(text).toContain('Aucun bulletin ne correspond')
})

const UUID = '1cb682a7-b7e7-4700-a0a3-f1325b15be42'
const X = { codeDossier: 'X' }
const paged = { take: '50', skip: '0' }

// Each Cegid read: the arguments, then the exact request expected.
test.each<[string, object, string, string, object]>([
  ['cegid_list_dossiers', X, 'GET', 'dossierClient', { codeDossier: 'cabinet', filter: 'codeDossier == "X"', ...paged }],
  ['cegid_list_setup', { ...X, type: 'comptes', code: '401' }, 'GET', 'compte', { ...X, filter: 'numero == "401"', ...paged }],
  ['cegid_list_setup', { ...X, type: 'journaux' }, 'GET', 'journal', { ...X, ...paged }],
  ['cegid_list_setup', { ...X, type: 'tva' }, 'GET', 'tva', { ...X, ...paged }],
  ['cegid_list_setup', { ...X, type: 'axes' }, 'GET', 'axe', { ...X, ...paged }],
  ['cegid_list_setup', { ...X, type: 'sections', code: 'SECA@AXE' }, 'GET', 'section', { ...X, filter: 'code == "SECA@AXE"', ...paged }],
  ['cegid_list_setup', { ...X, type: 'periodes' }, 'GET', 'periode', { ...X, ...paged }],
  ['cegid_list_third_parties', { ...X, type: 'clients' }, 'GET', 'tiersClient', { ...X, ...paged }],
  ['cegid_list_third_parties', { ...X, type: 'fournisseurs' }, 'GET', 'tiersFournisseur', { ...X, ...paged }],
  ['cegid_list_third_parties', { ...X, type: 'salaries' }, 'GET', 'tiersSalarie', { ...X, ...paged }],
  ['cegid_list_third_parties', { ...X, type: 'divers' }, 'GET', 'tiersDivers', { ...X, ...paged }],
  ['cegid_get_dossier', X, 'GET', 'DossierComplet', X],
  ['cegid_get_dossier', { ...X, type: 'etablissements' }, 'GET', 'etablissementComplet', X],
  ['cegid_get_dossier', { ...X, type: 'etablissements_juridiques' }, 'GET', 'etablissementJuridique', X],
  ['cegid_list_collaborateurs', {}, 'GET', 'collaborateurCabinet', { codeDossier: 'cabinet', ...paged }],
  ['cegid_list_collaborateurs', { dossierId: UUID }, 'GET', 'CollaborateurDossierCabinet', { codeDossier: 'cabinet', filter: `dossierId == "${UUID}"`, ...paged }],
  ['cegid_list_imports', X, 'GET', 'historiqueImport', { ...X, ...paged }],
  ['cegid_list_missions', { dossierId: UUID }, 'GET', 'LettresDeMissions', { codeDossier: 'cabinet', filter: `entite.objectId == "${UUID}"`, ...paged }],
  ['cegid_list_missions', { lettreMissionId: UUID }, 'GET', 'giActivitesMission', { codeDossier: 'cabinet', filter: `lettreMissionId == "${UUID}"`, ...paged }],
  ['cegid_list_access', { by: 'offers', ...X }, 'POST', 'collaborativeOffer/listCollaborativeOffers', { ...X, ...paged }],
  ['cegid_list_access', { by: 'contact', email: 'a@b.fr' }, 'POST', 'provisionningCollab/getDossiersByInterlocuteur', {}],
  ['cegid_list_access', { by: 'api_key' }, 'POST', 'loopHub/getDossiersByApiKey', {}],
  ['cegid_list_firm', { type: 'engagements' }, 'GET', 'engagement', { codeDossier: 'cabinet', ...paged }],
  ['cegid_list_firm', { type: 'groupes' }, 'GET', 'groupe', { codeDossier: 'cabinet', ...paged }],
  ['cegid_list_firm', { type: 'agences' }, 'GET', 'AgenceCabinet', { codeDossier: 'cabinet', ...paged }],
])('%s %j calls %s %s', async (name, args, method, path, query) => {
  upstream(json([{ email: 'private@x.fr', telephone: '0600000000', rib: ['FR76'] }]))
  const { isError, text } = await tool(name, args)
  expect(isError).toBeUndefined()
  const { url, init } = calls[0]
  expect([init.method, url.pathname]).toEqual([method, `/loop-api-publiques/${path}`])
  expect(Object.fromEntries(url.searchParams)).toEqual(query)
  if (!('type' in args && args.type === 'periodes')) expect(text).not.toMatch(/private@|0600000000|FR76/)
})

test.each([
  ['cegid_get_balance', { type: 'detailed', period: 'N' }, 'getBalanceGeneralDeveloped', { period: 'N' }],
  ['cegid_get_balance', { type: 'third_party', accountType: 'customer', period: 'S', dateEnd: '2026-06-30' }, 'getBalanceThirdParty',
    { accountType: 'customer', period: 'S', dateEnd: '2026-06-30T00:00:00Z' }],
  ['cegid_get_balance', { type: 'analytical', period: 'N', axe: 'A' }, 'getAnalyticalBalance', { period: 'N', axe: 'A' }],
  ['cegid_compare_balance', {}, 'getBalanceCompared', { period: 'N' }],
  ['cegid_compare_balance', { period: 'S', dateEnd: '2026-06-30' }, 'getBalanceCompared', { period: 'S', dateEnd: '2026-06-30' }],
  ['cegid_compare_balance', { type: 'review' }, 'getBalanceRevision', {}],
])('%s %j posts to %s', async (name, args, path, expected) => {
  upstream(json({ data: { result: { data: [{ numero: '1', Exercice_2025: 5, objectId: 'u' }] } } }))
  const { data } = await tool(name, { ...X, ...args })
  expect(data.accounts).toEqual([{ numero: '1', Exercice_2025: 5 }])
  expect(calls[0].url.pathname).toBe(`/loop-api-publiques/${path}`)
  expect(body(calls[0])).toEqual({ ...X, ...expected })
})

test('cegid: the three response shapes are read, an unknown one is an error', async () => {
  const row = { code: 'A', objectId: 'u' }
  for (const response of [[row], { data: [row] }, row]) {
    upstream(json(response))
    expect((await tool('cegid_list_firm', { type: 'groupes' })).data.rows).toEqual([{ code: 'A' }])
  }
  upstream(json({ message: 'odd' }))
  expect((await tool('cegid_list_firm', { type: 'groupes' })).isError).toBe(true)
})

test('cegid applications and import status keep only the documented fields', async () => {
  upstream(json({ total: 1, folders: [{ folderCode: 'X', applications: [{ appName: 'A' }], other: 1 }] }))
  expect((await tool('cegid_list_applications', X)).data).toEqual({ total: 1, rows: [{ folderCode: 'X', applications: [{ appName: 'A' }] }] })
  upstream(json({ id: 'i', status: 4, data: { file_owner: 'private' } }))
  expect((await tool('cegid_get_import_status', { accountingImportRequestId: 'i' })).data).toEqual({ id: 'i', status: 4 })
})

test('cegid: invalid combinations and filter injection never reach the API', async () => {
  upstream(json([]))
  for (const [name, args] of [
    ['cegid_compare_balance', { ...X, period: 'S' }],
    ['cegid_compare_balance', { ...X, type: 'review', period: 'N' }],
    ['cegid_list_missions', {}],
    ['cegid_list_missions', { dossierId: UUID, lettreMissionId: UUID }],
    ['cegid_list_access', { by: 'contact' }],
    ['cegid_list_access', { by: 'api_key', ...X }],
    ['cegid_list_setup', { ...X, type: 'periodes', code: '1' }],
    ['cegid_list_third_parties', { ...X, type: 'clients', code: 'A" || "1"=="1' }],
    ['cegid_list_collaborateurs', { dossierId: 'x" || "1"=="1' }],
  ] as const) expect((await tool(name, args)).isError, name).toBe(true)
  expect(calls).toHaveLength(0)
})

test('fec export: started once, never retried', async () => {
  const args = { ...X, periodeObjectId: UUID, dateEnd: '2026-11-30' }
  upstream(json({ demandeId: UUID }, 202))
  expect((await tool('cegid_start_fec_export', args)).data).toEqual({ demandeId: UUID })
  expect(body(calls[0])).toEqual({ periodeObjectId: UUID, dateFinGeneration: '2026-11-30T00:00:00Z' })
  upstream(json({}, 503, { 'Retry-After': '0.01' }))
  expect((await tool('cegid_start_fec_export', args)).isError).toBe(true)
  expect(calls).toHaveLength(2)
})

test('fec export: gives the link once finished, without following it', async () => {
  const args = { ...X, demandeId: UUID }
  upstream(json({ statut: 'EnCours' }))
  expect((await tool('cegid_get_fec_export', args)).data).toEqual({ statut: 'EnCours' })
  upstream(json({ statut: 'Terminee' }), () => new Response(null, { status: 302, headers: { Location: 'https://files/x.zip' } }))
  expect((await tool('cegid_get_fec_export', args)).data).toEqual({ statut: 'Terminee', downloadUrl: 'https://files/x.zip' })
  expect(calls.at(-1)!.init.redirect).toBe('manual')
  upstream(json({ statut: 'Terminee' }), json({}, 410))
  expect((await tool('cegid_get_fec_export', args)).text).toContain('no longer available')
})
