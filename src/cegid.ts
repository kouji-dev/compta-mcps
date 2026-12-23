import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { fetchJson, HttpError } from './http'
import type { Env } from './index'
import { failure, pick, result, secretParam } from './result'

const BASE = 'https://api.cegid.com/loop-api-publiques'
const MAX_ACCOUNTS = 500
const CABINET = 'cabinet' // the code Cegid expects for firm-wide data
const annotations = { readOnlyHint: true }

const codeDossier = z.string().regex(/^[\w-]+$/).describe('Client file code, from cegid_list_dossiers')
const date = z.iso.date().describe('YYYY-MM-DD')
const account = z.string().regex(/^\w+$/)
const take = z.number().int().min(1).max(100).default(50)
const skip = z.number().int().min(0).default(0)
const dossierId = z.uuid().describe('objectId of the client file, from cegid_list_dossiers')
const etablissement = z.uuid().optional().describe('Limit to one establishment: its objectId, from cegid_get_dossier')
const code = z.string().regex(/^[\w.@ -]+$/).optional().describe('Only the item with this exact code or account number')

const KEYS = {
  CEGID_SUBSCRIPTION_KEY: secretParam('Cegid Developers subscription key'),
  CEGID_API_KEY: secretParam('Cegid Loop API key, format key:clientSecret'),
}

const HINTS: Record<number, string> = {
  401: 'the subscription key is wrong',
  403: 'access denied: the API key may not be activated in LoopHub for this client file, or this function may need the paid Cabinet key',
  404: 'not found: check the codes and ids',
  409: 'only one FEC export per client file per day, or the file is not ready yet',
  410: 'the export failed or its file is no longer available',
  429: 'rate limit reached, try again later',
  500: 'Cegid also answers 500 when the API key is wrong',
}

type Query = Record<string, string | number | undefined>

function address(path: string, query: Query) {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query)) if (value !== undefined) params.set(name, `${value}`)
  // %20 rather than "+", which not every server decodes as a space in filters.
  const search = params.toString().replaceAll('+', '%20')
  return `${BASE}/${path}${search && `?${search}`}`
}

const explain = (path: string, status: number) => {
  // The response body is left out: Cegid's errors expose database names and queries.
  const hint = HINTS[status]
  return new Error(`Cegid Loop answered HTTP ${status} on ${path}${hint ? ` (${hint})` : ''}`)
}

async function call(env: Env, path: string, query: Query, body?: unknown, attempts?: number) {
  try {
    return await fetchJson(address(path, query), {
      method: body ? 'POST' : 'GET',
      headers: {
        'Ocp-Apim-Subscription-Key': env.CEGID_SUBSCRIPTION_KEY,
        'x-apikey': env.CEGID_API_KEY,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }, attempts)
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    throw explain(path, error.status)
  }
}

// Cegid answers with a bare list, a list under "data", or a single object, depending on the function.
const list = (response: any) =>
  Array.isArray(response) ? response : Array.isArray(response?.data) ? response.data : response?.objectId ? [response] : response

const page = (response: unknown, keys: string[], take: number) => {
  const rows = pick(list(response), keys)
  return result({ rows, mayHaveMore: rows.length >= take })
}

// Column names vary (debit, debit_0, debit0, Exercice_2025...), so balances keep every column except the technical id.
function balance(response: any) {
  const rows = response?.data?.result?.data
  if (!Array.isArray(rows)) throw new Error('Unexpected Cegid Loop response: expected a balance')
  return result({
    accounts: rows.slice(0, MAX_ACCOUNTS).map(({ objectId, ...row }) => row),
    truncated: rows.length > MAX_ACCOUNTS,
  })
}

const midnight = (day?: string) => day && `${day}T00:00:00Z`

const DOSSIER = ['codeDossier', 'objectId', 'raisonSociale', 'nomUsuel', 'siren', 'naf', 'localite', 'dtSortie']
const ECRITURE = [
  'datePiece', 'journalCode', 'journalLibelle', 'refPiece', 'compteNumero', 'compteLibelle',
  'tiersCode', 'libelle', 'debit', 'credit', 'dateEcheance', 'codeLettrage', 'periode',
]
const TIERS = ['code', 'nomUsuel', 'raisonSociale', 'nom', 'prenom', 'nature', 'SIRET', 'numeroTva', 'actif', 'lettrable']

const BALANCES = {
  general: 'getBalanceGeneral',
  detailed: 'getBalanceGeneralDeveloped',
  third_party: 'getBalanceThirdParty',
  analytical: 'getAnalyticalBalance',
} as const
const SETUP = {
  comptes: { path: 'compte', code: 'numero', keys: ['numero', 'libelle', 'type', 'collectif', 'lettrable', 'analytique', 'ferme', 'tva'] },
  journaux: { path: 'journal', code: 'code', keys: ['code', 'libelle', 'type', 'compteContrepartie', 'ferme'] },
  tva: { path: 'tva', code: 'code', keys: ['code', 'description', 'regime', 'taux', 'collecte', 'deductible', 'deductibleImmo', 'encaissement', 'ferme'] },
  axes: { path: 'axe', code: 'code', keys: ['code', 'description', 'sousAxe', 'sectionDefaut', 'ferme'] },
  sections: { path: 'section', code: 'code', keys: ['code', 'description', 'axe', 'ferme'] },
}
const TIERS_PATHS = {
  clients: 'tiersClient',
  fournisseurs: 'tiersFournisseur',
  salaries: 'tiersSalarie',
  divers: 'tiersDivers',
} as const
const DETAILS = {
  legal: { path: 'DossierComplet', keys: ['siren', 'formeJuridique'] },
  etablissements: { path: 'etablissementComplet', keys: ['objectId', 'description', 'type', 'site', 'missionECF', 'fiscal'] },
  etablissements_juridiques: {
    path: 'etablissementJuridique',
    keys: ['objectId', 'description', 'nature', 'raisonSociale', 'enseigne', 'type', 'nic', 'juridique', 'ferme'],
  },
}
const FIRM = {
  engagements: {
    path: 'engagement',
    keys: ['codeIBS', 'description', 'profitCenter', 'entiteIbsId', 'dateDebut', 'dateFin', 'engStatut', 'engMission', 'dateRenouvellement'],
  },
  groupes: { path: 'groupe', keys: ['code', 'description', 'agence'] },
  agences: { path: 'AgenceCabinet', keys: ['code', 'libelle', 'siret', 'codePostal', 'localite'] },
}
const names = <T extends object>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]]

export function cegidServer(env: Env, keysAsParams: boolean) {
  // Without test mode the schema has no key fields, so any key sent by the model is dropped.
  const keyParams = (keysAsParams ? KEYS : {}) as typeof KEYS
  const server = new McpServer({ name: 'cegid-loop-unofficial', version: '1.1.0' })

  server.registerTool(
    'cegid_list_dossiers',
    {
      description:
        'List the accounting firm\'s client files (dossiers) in Cegid Loop. Start here to get a codeDossier, and the objectId some tools need.',
      inputSchema: { ...keyParams, codeDossier: codeDossier.optional().describe('Only this client file'), take, skip },
      annotations,
    },
    async ({ codeDossier, take, skip, ...keys }) => {
      const filter = codeDossier && `codeDossier == "${codeDossier}"`
      return page(await call({ ...env, ...keys }, 'dossierClient', { codeDossier: CABINET, filter, take, skip }), DOSSIER, take)
    },
  )

  server.registerTool(
    'cegid_get_balance',
    {
      description:
        'Trial balance of a client file. type: general (default), detailed (opening, movements, closing), third_party (what customers owe or suppliers are due; needs accountType), analytical (by axis and section). Dates: give period N (current fiscal year), N1 or N2; or period S (interim) with dateEnd; or dateStart and dateEnd without period.',
      inputSchema: {
        ...keyParams,
        codeDossier,
        type: z.enum(names(BALANCES)).default('general'),
        accountType: z.enum(['customer', 'provider', 'employee', 'prospect', 'other']).optional().describe('For third_party only'),
        period: z.enum(['N', 'N1', 'N2', 'S']).optional(),
        dateStart: date.optional(),
        dateEnd: date.optional(),
        accountStart: account.optional().describe('First account, e.g. 60000000. Not for analytical.'),
        accountEnd: account.optional().describe('Last account, e.g. 69999999. Not for analytical.'),
        axe: z.string().optional().describe('Axis code, analytical only'),
        section: z.string().optional().describe('Section code, analytical only'),
        etablissement,
      },
      annotations,
    },
    async ({ codeDossier, type, accountType, period, dateStart, dateEnd, accountStart, accountEnd, axe, section, etablissement, ...keys }) => {
      const datesOk = period === 'S' ? dateEnd && !dateStart : period ? !dateStart && !dateEnd : dateStart && dateEnd
      if (!datesOk) return failure('Give period N, N1 or N2 alone; or period S with dateEnd; or both dateStart and dateEnd without period.')
      if ((type === 'third_party') !== Boolean(accountType)) return failure('accountType is required for third_party, and only for it.')
      if (type === 'analytical' ? accountStart || accountEnd : axe || section) {
        return failure('axe and section are for analytical only; accountStart and accountEnd are for the other types.')
      }
      // Cegid's guide says GET, but the API only has the balances as POST.
      const body = {
        codeDossier, accountType, period, accountStart, accountEnd, axe, section, etablissement,
        dateStart: midnight(dateStart),
        dateEnd: midnight(dateEnd),
      }
      return balance(await call({ ...env, ...keys }, BALANCES[type], {}, body))
    },
  )

  server.registerTool(
    'cegid_compare_balance',
    {
      description:
        'Compare account balances between two periods. type compared (default): a period against the previous one, with the variation in %. type review: current fiscal year against the previous one, balances only.',
      inputSchema: {
        ...keyParams,
        codeDossier,
        type: z.enum(['compared', 'review']).default('compared'),
        period: z.enum(['N', 'N1', 'N2', 'S']).optional().describe('For compared only. Default N. S = interim, needs dateEnd.'),
        dateEnd: date.optional().describe('For period S only'),
        etablissement,
      },
      annotations,
    },
    async ({ codeDossier, type, period, dateEnd, etablissement, ...keys }) => {
      if (type === 'review') {
        if (period || dateEnd) return failure('review takes no period: it always compares the current fiscal year with the previous one.')
        return balance(await call({ ...env, ...keys }, 'getBalanceRevision', {}, { codeDossier, etablissement }))
      }
      if ((period === 'S') !== Boolean(dateEnd)) return failure('dateEnd is required for period S, and only for it.')
      return balance(await call({ ...env, ...keys }, 'getBalanceCompared', {}, { codeDossier, period: period ?? 'N', dateEnd, etablissement }))
    },
  )

  server.registerTool(
    'cegid_list_ecritures',
    {
      description:
        'List accounting entry lines of a client file. Only general and opening entries, 100 lines at most per call: page with skip while mayHaveMore is true. For totals, use cegid_get_balance instead.',
      inputSchema: {
        ...keyParams,
        codeDossier,
        lettered: z.boolean().describe('true = matched (lettrées) lines, false = unmatched ones. Cegid requires this filter.'),
        journalCode: z.string().regex(/^\w+$/).optional().describe('e.g. AC, VE, BQ'),
        compteNumero: account.optional(),
        dateStart: date.optional(),
        dateEnd: date.optional(),
        take,
        skip,
      },
      annotations,
    },
    async ({ codeDossier, lettered, journalCode, compteNumero, dateStart, dateEnd, take, skip, ...keys }) => {
      // Safe to interpolate: the input schema only lets word characters and dates through.
      const filter = [
        `codeLettrage ${lettered ? '!=' : '=='} null`,
        journalCode && `journalCode == "${journalCode}"`,
        compteNumero && `compteNumero == "${compteNumero}"`,
        dateStart && `datePiece >= "${dateStart}T00:00:00Z"`,
        dateEnd && `datePiece <= "${dateEnd}T00:00:00Z"`,
      ].filter(Boolean).join(' && ')
      const rows = await call({ ...env, ...keys }, 'EcritureComptable', { codeDossier, filter, take, skip })
      return page(rows, ECRITURE, take)
    },
  )

  server.registerTool(
    'cegid_list_setup',
    {
      description:
        'Accounting setup of a client file: comptes (chart of accounts), journaux (journals), tva (VAT codes), axes and sections (analytical), periodes (fiscal periods, whose objectId the FEC export needs).',
      inputSchema: { ...keyParams, codeDossier, type: z.enum([...names(SETUP), 'periodes']), code, take, skip },
      annotations,
    },
    async ({ codeDossier, type, code, take, skip, ...keys }) => {
      const merged = { ...env, ...keys }
      if (type === 'periodes') {
        if (code) return failure('code does not apply to periodes.')
        // This function exists but is not in Cegid's guide, so its fields are unknown: returned as they come.
        const rows = list(await call(merged, 'periode', { codeDossier, take, skip }))
        if (!Array.isArray(rows)) throw new Error('Unexpected Cegid Loop response: expected a list')
        return result({ rows, mayHaveMore: rows.length >= take })
      }
      const setup = SETUP[type]
      const filter = code && `${setup.code} == "${code}"`
      return page(await call(merged, setup.path, { codeDossier, filter, take, skip }), setup.keys, take)
    },
  )

  server.registerTool(
    'cegid_list_third_parties',
    {
      description:
        'List the third parties of a client file: clients (customers), fournisseurs (suppliers), salaries (employees) or divers (others). For amounts owed, use cegid_get_balance with type third_party.',
      inputSchema: { ...keyParams, codeDossier, type: z.enum(names(TIERS_PATHS)), code, take, skip },
      annotations,
    },
    async ({ codeDossier, type, code, take, skip, ...keys }) => {
      const filter = code && `code == "${code}"`
      return page(await call({ ...env, ...keys }, TIERS_PATHS[type], { codeDossier, filter, take, skip }), TIERS, take)
    },
  )

  server.registerTool(
    'cegid_get_dossier',
    {
      description:
        'Details of one client file: legal (SIREN and legal form), etablissements (sites and tax settings) or etablissements_juridiques (legal registration of each site).',
      inputSchema: { ...keyParams, codeDossier, type: z.enum(names(DETAILS)).default('legal') },
      annotations,
    },
    async ({ codeDossier, type, ...keys }) =>
      result(pick(list(await call({ ...env, ...keys }, DETAILS[type].path, { codeDossier })), DETAILS[type].keys)),
  )

  server.registerTool(
    'cegid_list_collaborateurs',
    {
      description: 'List the accounting firm\'s staff, or only those assigned to one client file.',
      inputSchema: { ...keyParams, dossierId: dossierId.optional(), take, skip },
      annotations,
    },
    async ({ dossierId, take, skip, ...keys }) => {
      const path = dossierId ? 'CollaborateurDossierCabinet' : 'collaborateurCabinet'
      const filter = dossierId && `dossierId == "${dossierId}"`
      const response = await call({ ...env, ...keys }, path, { codeDossier: CABINET, filter, take, skip })
      return page(response, ['identifiant', 'nom', 'prenom', 'roleOrga', 'actif', 'groupeTravail', 'groupeDeTravail', 'competences'], take)
    },
  )

  server.registerTool(
    'cegid_list_applications',
    {
      description: 'List which applications (Cegid, partner or firm) are active on each client file.',
      inputSchema: {
        ...keyParams,
        codeDossier: codeDossier.optional(),
        appName: z.string().optional(),
        appType: z.enum(['Partenaire', 'Cabinet', 'Cegid']).optional(),
        take,
        skip,
      },
      annotations,
    },
    async ({ codeDossier, appName, appType, take, skip, ...keys }) => {
      const response: any = await call({ ...env, ...keys }, 'applications', { codeDossier, appName, appType, take, skip })
      return result({ total: response?.total, rows: pick(response?.folders, ['folderCode', 'applications']) })
    },
  )

  server.registerTool(
    'cegid_list_imports',
    {
      description:
        'History of the entry imports of a client file. statut: 10 waiting, 20 running, 25 waiting for validation, 30 done, 40 failed, 50 rejected, 99 cancelled.',
      inputSchema: { ...keyParams, codeDossier, take, skip },
      annotations,
    },
    async ({ codeDossier, take, skip, ...keys }) =>
      page(
        await call({ ...env, ...keys }, 'historiqueImport', { codeDossier, take, skip }),
        ['nomFichier', 'statut', 'erreur', 'origine', 'detail', 'creation', 'misajour'],
        take,
      ),
  )

  server.registerTool(
    'cegid_get_import_status',
    {
      description: 'Progress of one import request. status: 1 waiting, 2 running, 3 done, 4 failed.',
      inputSchema: {
        ...keyParams,
        accountingImportRequestId: z.string().regex(/^[\w-]+$/).describe('Id returned by Cegid when the import was started'),
      },
      annotations,
    },
    async ({ accountingImportRequestId, ...keys }) => {
      const response = await call({ ...env, ...keys }, 'getImportStatus', { accountingImportRequestId })
      return result(pick([response], ['id', 'status', 'codeIBS', 'creationDate', 'lastUpdate'])[0])
    },
  )

  server.registerTool(
    'cegid_list_missions',
    {
      description:
        'Engagement letters (lettres de mission) of a client file, or the activities agreed in one letter. Give dossierId or lettreMissionId, not both. May need the paid Cabinet key.',
      inputSchema: {
        ...keyParams,
        dossierId: dossierId.optional(),
        lettreMissionId: z.uuid().optional().describe('objectId of a letter, from this tool called with dossierId'),
        take,
        skip,
      },
      annotations,
    },
    async ({ dossierId, lettreMissionId, take, skip, ...keys }) => {
      if (Boolean(dossierId) === Boolean(lettreMissionId)) return failure('Give either dossierId or lettreMissionId.')
      const merged = { ...env, ...keys }
      if (dossierId) {
        const query = { codeDossier: CABINET, filter: `entite.objectId == "${dossierId}"`, take, skip }
        return page(
          await call(merged, 'LettresDeMissions', query),
          ['objectId', 'codeIBS', 'description', 'entiteIbsId', 'dateDebut', 'dateFin'],
          take,
        )
      }
      const query = { codeDossier: CABINET, filter: `lettreMissionId == "${lettreMissionId}"`, take, skip }
      return page(
        await call(merged, 'giActivitesMission', query),
        ['activite', 'activiteCabinet', 'activiteClient', 'unite', 'frequence', 'dateFreq', 'calage', 'decalage', 'quantite', 'datePrevObligation'],
        take,
      )
    },
  )

  server.registerTool(
    'cegid_list_access',
    {
      description:
        'Who and what can access client files. by offers: active collaborative offers per file, with the contacts\' emails. by contact: files and applications of one contact (needs email). by api_key: files the current API key can reach.',
      inputSchema: {
        ...keyParams,
        by: z.enum(['offers', 'contact', 'api_key']),
        email: z.email().optional().describe('Contact email: required for contact, optional filter for offers'),
        codeDossier: codeDossier.optional().describe('Only this client file, for offers only'),
        take,
        skip,
      },
      annotations,
    },
    async ({ by, email, codeDossier, take, skip, ...keys }) => {
      const merged = { ...env, ...keys }
      if (codeDossier && by !== 'offers') return failure('codeDossier only applies to offers.')
      if (by === 'offers') {
        const response = await call(merged, 'collaborativeOffer/listCollaborativeOffers', { codeDossier, take, skip }, { interlocuteur: email })
        return page(response, ['folderCode', 'offers'], take)
      }
      if (by === 'contact' && !email) return failure('email is required for contact.')
      if (by === 'api_key' && email) return failure('email does not apply to api_key.')
      // These two return everything at once: paged here.
      const rows =
        by === 'contact'
          ? pick(await call(merged, 'provisionningCollab/getDossiersByInterlocuteur', {}, { email }), ['dossierId', 'dossierName', 'applications'])
          : pick(await call(merged, 'loopHub/getDossiersByApiKey', {}, {}), ['codeIbs', 'objectId', 'nomUsuel', 'raisonSociale'])
      return result({ total: rows.length, rows: rows.slice(skip, skip + take) })
    },
  )

  server.registerTool(
    'cegid_list_firm',
    {
      description:
        'Firm management data: engagements (contracts with clients), groupes (work groups) or agences (offices). Needs the paid Cabinet API key. engStatut: 1 draft, 2 open, 3 frozen, 4 closed.',
      inputSchema: { ...keyParams, type: z.enum(names(FIRM)), take, skip },
      annotations,
    },
    async ({ type, take, skip, ...keys }) =>
      page(await call({ ...env, ...keys }, FIRM[type].path, { codeDossier: CABINET, take, skip }), FIRM[type].keys, take),
  )

  server.registerTool(
    'cegid_start_fec_export',
    {
      description:
        'Start a provisional FEC export (the full ledger) of a client file. Cegid allows ONE per file per day: confirm the file, period and end date with the user first. Then follow it with cegid_get_fec_export. Beta on Cegid\'s side.',
      inputSchema: {
        ...keyParams,
        codeDossier,
        periodeObjectId: z.uuid().describe('Fiscal period objectId, from cegid_list_setup with type periodes'),
        dateEnd: date,
        etablissement,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ codeDossier, periodeObjectId, dateEnd, etablissement, ...keys }) => {
      const body = { periodeObjectId, dateFinGeneration: midnight(dateEnd), sousDossierId: etablissement }
      // One attempt: a repeat could spend the daily quota or hide the id of an export that did start.
      const response = await call({ ...env, ...keys }, 'exportFec', { codeDossier }, body, 1)
      return result(pick([response], ['demandeId'])[0])
    },
  )

  server.registerTool(
    'cegid_get_fec_export',
    {
      description:
        'Status of a FEC export (Acceptee, EnCours, Terminee, EnErreur) and, once Terminee, a temporary download link to the .zip. Anyone with the link can download the ledger.',
      inputSchema: { ...keyParams, codeDossier, demandeId: z.uuid().describe('From cegid_start_fec_export') },
      annotations,
    },
    async ({ codeDossier, demandeId, ...keys }) => {
      const merged = { ...env, ...keys }
      const status: any = await call(merged, 'statutExport', { codeDossier, demandeId })
      if (status?.statut !== 'Terminee') return result({ statut: status?.statut })
      // Not followed: the link goes to the user, and the API keys must not reach the storage host.
      const response = await fetch(address('fichierExport', { codeDossier, demandeId }), {
        headers: { 'Ocp-Apim-Subscription-Key': merged.CEGID_SUBSCRIPTION_KEY, 'x-apikey': merged.CEGID_API_KEY },
        redirect: 'manual',
        signal: AbortSignal.timeout(25_000),
      })
      await response.body?.cancel()
      const downloadUrl = response.headers.get('Location')
      if (!downloadUrl) throw explain('fichierExport', response.status)
      return result({ statut: status.statut, downloadUrl })
    },
  )

  return server
}
