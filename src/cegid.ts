import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { fetchJson, HttpError } from './http'
import type { Env } from './index'
import { failure, pick, result, secretParam } from './result'

const BASE = 'https://api.cegid.com/loop-api-publiques'
const MAX_ACCOUNTS = 500
const annotations = { readOnlyHint: true }

const codeDossier = z.string().regex(/^[\w-]+$/).describe('Client file code, from cegid_list_dossiers')
const date = z.iso.date().describe('YYYY-MM-DD')
const account = z.string().regex(/^\w+$/)
const take = z.number().int().min(1).max(100).default(50)
const skip = z.number().int().min(0).default(0)

const KEYS = {
  CEGID_SUBSCRIPTION_KEY: secretParam('Cegid Developers subscription key'),
  CEGID_API_KEY: secretParam('Cegid Loop API key, format key:clientSecret'),
}

const HINTS: Record<number, string> = {
  401: 'the subscription key is wrong',
  403: 'access denied: check that the API key is activated in LoopHub for this client file',
  429: 'rate limit reached, try again later',
  500: 'Cegid also answers 500 when the API key is wrong',
}

async function call(env: Env, path: string, query: Record<string, string>, body?: unknown) {
  // %20 rather than "+", which not every server decodes as a space in filters.
  const search = new URLSearchParams(query).toString().replaceAll('+', '%20')
  try {
    return await fetchJson(`${BASE}/${path}${search && `?${search}`}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Ocp-Apim-Subscription-Key': env.CEGID_SUBSCRIPTION_KEY,
        'x-apikey': env.CEGID_API_KEY,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    // The response body is left out: Cegid's errors expose database names and queries.
    const hint = HINTS[error.status]
    throw new Error(`Cegid Loop answered HTTP ${error.status} on ${path}${hint ? ` (${hint})` : ''}`)
  }
}

const page = (rows: unknown, keys: string[], take: number) => {
  const picked = pick(rows, keys)
  return result({ rows: picked, mayHaveMore: picked.length >= take })
}

const DOSSIER = ['codeDossier', 'raisonSociale', 'nomUsuel', 'siren', 'naf', 'localite', 'dtSortie']
const ECRITURE = [
  'datePiece', 'journalCode', 'journalLibelle', 'refPiece', 'compteNumero', 'compteLibelle',
  'tiersCode', 'libelle', 'debit', 'credit', 'dateEcheance', 'codeLettrage',
]
const COMPTE = ['numero', 'libelle', 'debit', 'credit', 'solde']

export function cegidServer(env: Env, keysAsParams: boolean) {
  // Without test mode the schema has no key fields, so any key sent by the model is dropped.
  const keyParams = (keysAsParams ? KEYS : {}) as typeof KEYS
  const server = new McpServer({ name: 'cegid-loop-unofficial', version: '1.0.0' })

  server.registerTool(
    'cegid_list_dossiers',
    {
      description: 'List the accounting firm\'s client files (dossiers) in Cegid Loop. Start here to get a codeDossier.',
      inputSchema: { ...keyParams, take, skip },
      annotations,
    },
    async ({ take, skip, ...keys }) =>
      page(await call({ ...env, ...keys }, 'dossierClient', { codeDossier: 'cabinet', take: `${take}`, skip: `${skip}` }), DOSSIER, take),
  )

  server.registerTool(
    'cegid_get_balance',
    {
      description:
        'General ledger trial balance of a client file. Give either period (N = current fiscal year, N1, N2) or both dateStart and dateEnd.',
      inputSchema: {
        ...keyParams,
        codeDossier,
        period: z.enum(['N', 'N1', 'N2']).optional(),
        dateStart: date.optional(),
        dateEnd: date.optional(),
        accountStart: account.optional().describe('First account, e.g. 60000000'),
        accountEnd: account.optional().describe('Last account, e.g. 69999999'),
      },
      annotations,
    },
    async ({ codeDossier, period, dateStart, dateEnd, accountStart, accountEnd, ...keys }) => {
      if (Boolean(dateStart) !== Boolean(dateEnd) || Boolean(period) === Boolean(dateStart)) {
        return failure('Give either period, or both dateStart and dateEnd.')
      }
      // Cegid's guide says GET, but the API only has this operation as POST.
      const response = (await call({ ...env, ...keys }, 'getBalanceGeneral', {}, {
        codeDossier,
        period,
        dateStart: dateStart && `${dateStart}T00:00:00Z`,
        dateEnd: dateEnd && `${dateEnd}T00:00:00Z`,
        accountStart,
        accountEnd,
      })) as { data?: { result?: { data?: unknown } } } | null
      const accounts = pick(response?.data?.result?.data, COMPTE)
      return result({ accounts: accounts.slice(0, MAX_ACCOUNTS), truncated: accounts.length > MAX_ACCOUNTS })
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
      const rows = await call({ ...env, ...keys }, 'EcritureComptable', { codeDossier, filter, take: `${take}`, skip: `${skip}` })
      return page(rows, ECRITURE, take)
    },
  )

  return server
}
