import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { dossiers, ecritures } from './cegid-mock'
import type { Env } from './index'
import { failure, result } from './result'

const BASE = 'https://api.cegid.com/loop-api-publiques'
const MAX_ACCOUNTS = 500
const readOnly = { readOnlyHint: true }

const codeDossier = z.string().regex(/^[\w-]+$/).describe('Client file code, from cegid_list_dossiers')
const date = z.iso.date().describe('YYYY-MM-DD')
const account = z.string().regex(/^\w+$/)
const take = z.number().int().min(1).max(100).default(50)
const skip = z.number().int().min(0).default(0)

async function call(env: Env, path: string, query: Record<string, string>, body?: unknown) {
  const response = await fetch(`${BASE}/${path}?${new URLSearchParams(query)}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Ocp-Apim-Subscription-Key': env.CEGID_SUBSCRIPTION_KEY!,
      'x-apikey': env.CEGID_API_KEY!,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25_000),
  })
  // The upstream body is left out: it could carry client data or request details.
  if (!response.ok) throw new Error(`Cegid Loop answered HTTP ${response.status} on ${path}`)
  return response.json()
}

// Cegid forbids requesting more data than needed: contact details and technical ids never reach the model.
const pick = (rows: unknown, keys: string[]) => {
  if (!Array.isArray(rows)) throw new Error('Unexpected Cegid Loop response: expected a list')
  return rows.map((row) => Object.fromEntries(keys.map((key) => [key, row[key]])))
}

const DOSSIER = ['codeDossier', 'raisonSociale', 'nomUsuel', 'siren', 'naf', 'localite', 'dtSortie']
const ECRITURE = [
  'datePiece', 'journalCode', 'journalLibelle', 'refPiece', 'compteNumero', 'compteLibelle',
  'tiersCode', 'libelle', 'debit', 'credit', 'dateEcheance', 'codeLettrage',
]
const COMPTE = ['numero', 'libelle', 'debit', 'credit', 'solde']

export function cegidServer(env: Env) {
  const live = Boolean(env.CEGID_SUBSCRIPTION_KEY)
  const source = live ? 'live' : 'mock'
  const server = new McpServer({ name: 'cegid-loop-unofficial', version: '0.1.0' })

  server.registerTool(
    'cegid_list_dossiers',
    {
      description: 'List the accounting firm\'s client files (dossiers) in Cegid Loop. Start here to get a codeDossier.',
      inputSchema: { take, skip },
      annotations: readOnly,
    },
    async ({ take, skip }) => {
      const rows = live
        ? await call(env, 'dossierClient', { codeDossier: 'cabinet', take: `${take}`, skip: `${skip}` })
        : dossiers.slice(skip, skip + take)
      return result(source, pick(rows, DOSSIER))
    },
  )

  server.registerTool(
    'cegid_get_balance',
    {
      description:
        'General ledger trial balance of a client file. Give either period (N = current fiscal year, N1, N2) or both dateStart and dateEnd.',
      inputSchema: {
        codeDossier,
        period: z.enum(['N', 'N1', 'N2']).optional(),
        dateStart: date.optional(),
        dateEnd: date.optional(),
        accountStart: account.optional().describe('First account, e.g. 60000000'),
        accountEnd: account.optional().describe('Last account, e.g. 69999999'),
      },
      annotations: readOnly,
    },
    async ({ codeDossier, period, dateStart, dateEnd, accountStart, accountEnd }) => {
      if (Boolean(dateStart) !== Boolean(dateEnd) || Boolean(period) === Boolean(dateStart)) {
        return failure('Give either period, or both dateStart and dateEnd.')
      }
      let rows: unknown
      if (live) {
        // Cegid's guide says GET but shows a JSON body, and its operation id is "post-...": hence POST.
        const response = (await call(env, 'getBalanceGeneral', {}, {
          codeDossier,
          period,
          dateStart: dateStart && `${dateStart}T00:00:00Z`,
          dateEnd: dateEnd && `${dateEnd}T00:00:00Z`,
          accountStart,
          accountEnd,
        })) as { data?: { result?: { data?: unknown } } }
        rows = response.data?.result?.data
      } else {
        const year = { N: '2026', N1: '2025', N2: '2024' }[period ?? 'N']
        rows = mockBalance(codeDossier, dateStart ?? `${year}-01-01`, dateEnd ?? `${year}-12-31`, accountStart, accountEnd)
      }
      const accounts = pick(rows, COMPTE)
      return result(source, {
        accounts: accounts.slice(0, MAX_ACCOUNTS),
        truncated: accounts.length > MAX_ACCOUNTS,
      })
    },
  )

  server.registerTool(
    'cegid_list_ecritures',
    {
      description:
        'List accounting entry lines of a client file. Only general and opening entries, 100 lines at most per call: page with skip.',
      inputSchema: {
        codeDossier,
        lettered: z.boolean().describe('true = matched (lettrées) lines, false = unmatched ones. Cegid requires this filter.'),
        journalCode: z.string().regex(/^\w+$/).optional().describe('e.g. AC, VE, BQ'),
        compteNumero: account.optional(),
        dateStart: date.optional(),
        dateEnd: date.optional(),
        take,
        skip,
      },
      annotations: readOnly,
    },
    async ({ codeDossier, lettered, journalCode, compteNumero, dateStart, dateEnd, take, skip }) => {
      if (live) {
        // Safe to interpolate: the input schema only lets word characters and dates through.
        const filter = [
          `codeLettrage ${lettered ? '!=' : '=='} null`,
          journalCode && `journalCode == "${journalCode}"`,
          compteNumero && `compteNumero == "${compteNumero}"`,
          dateStart && `datePiece >= "${dateStart}T00:00:00Z"`,
          dateEnd && `datePiece <= "${dateEnd}T00:00:00Z"`,
        ].filter(Boolean).join(' && ')
        const rows = await call(env, 'EcritureComptable', { codeDossier, filter, take: `${take}`, skip: `${skip}` })
        return result(source, pick(rows, ECRITURE))
      }
      const rows = ecritures.filter(
        (e) =>
          e.codeDossier === codeDossier &&
          (e.codeLettrage !== null) === lettered &&
          (!journalCode || e.journalCode === journalCode) &&
          (!compteNumero || e.compteNumero === compteNumero) &&
          (!dateStart || e.datePiece >= dateStart) &&
          (!dateEnd || e.datePiece.slice(0, 10) <= dateEnd),
      )
      return result(source, pick(rows.slice(skip, skip + take), ECRITURE))
    },
  )

  return server
}

function mockBalance(codeDossier: string, start: string, end: string, first = '', last = '99999999') {
  const accounts = new Map<string, { numero: string; libelle: string; debit: number; credit: number; solde: number }>()
  for (const e of ecritures) {
    const day = e.datePiece.slice(0, 10)
    if (e.codeDossier !== codeDossier || day < start || day > end) continue
    if (e.compteNumero < first || e.compteNumero > last) continue
    const row = accounts.get(e.compteNumero) ?? { numero: e.compteNumero, libelle: e.compteLibelle, debit: 0, credit: 0, solde: 0 }
    row.debit += e.debit.amount
    row.credit += e.credit.amount
    row.solde = row.debit - row.credit
    accounts.set(e.compteNumero, row)
  }
  return [...accounts.values()].sort((a, b) => a.numero.localeCompare(b.numero))
}
