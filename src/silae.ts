import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { fetchJson, HttpError } from './http'
import type { Env } from './index'
import { pick, result } from './result'

// Silae only allows AI tools on an approved "modèle 1A" configuration. See README before setting any key.
const TOKEN_URL = 'https://payroll-api-auth.silae.fr/oauth2/v2.0/token'
const API_URL = 'https://payroll-api.silae.fr/payroll'
const SCOPE = 'https://silaecloudb2c.onmicrosoft.com/36658aca-9556-41b7-9e48-77e90b006f34/.default'

const annotations = { readOnlyHint: true }
const header = /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/
const numeroDossier = z.string().regex(header).describe('Payroll file number, from silae_list_dossiers')
const matriculeSalarie = z.string().min(1).describe('Employee number, from silae_list_salaries')
const identifiantEmploi = z.number().int().describe('Job id, from silae_list_emplois')
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).describe('YYYY-MM')

// Kept between requests: Silae limits token requests and asks for tokens to be reused for their 60 minutes.
let cached: { value: string; expiresAt: number } | undefined

async function accessToken(env: Env) {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value
  const token = (await fetchJson(env.SILAE_TOKEN_URL || TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.SILAE_CLIENT_ID,
      client_secret: env.SILAE_CLIENT_SECRET,
      scope: env.SILAE_SCOPE || SCOPE,
    }),
  })) as { access_token?: string; expires_in?: number | string }
  if (!token.access_token) throw new Error('Silae returned no access token')
  cached = { value: token.access_token, expiresAt: Date.now() + Number(token.expires_in ?? 0) * 1000 }
  return cached.value
}

async function call(env: Env, path: string, dossier: string, body: object) {
  const send = async () =>
    fetchJson(`${env.SILAE_API_URL || API_URL}/v1/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await accessToken(env)}`,
        'Ocp-Apim-Subscription-Key': env.SILAE_SUBSCRIPTION_KEY,
        // Must be present even when no file is targeted.
        dossiers: dossier,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  try {
    return (await send().catch((error) => {
      // The token may have been revoked before its expiry: try once with a new one.
      if (!(error instanceof HttpError) || error.status !== 401 || !cached) throw error
      cached = undefined
      return send()
    })) as Record<string, unknown>
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    throw new Error(`Silae answered HTTP ${error.status} on ${path}: ${reason(error.body)}`)
  }
}

function reason(body: string) {
  try {
    const { errors, error, error_description } = JSON.parse(body)
    return errors?.map((e: { message?: string }) => e.message).join('; ') ?? error_description ?? error ?? 'no details'
  } catch {
    return 'no details (Silae is under maintenance every day from 01:00 to 05:00, Paris time)'
  }
}

const DOSSIER = ['numero', 'raisonSociale', 'siret', 'etatDossier']
const EMPLOI = ['identifiantEmploi', 'libelleEmploi', 'typeContrat', 'dateDebut', 'dateFin']
const LIGNE = [
  'codeLibelle', 'libelle', 'baseSalariale', 'tauxOuMontantSalarial', 'resultatSalarial',
  'basePatronale', 'tauxOuMontantPatronal', 'resultatPatronal',
]
const ETATS = { inactif: 0, en_montage: 1, en_production: 2 }

export function silaeServer(env: Env) {
  const server = new McpServer({ name: 'silae-unofficial', version: '1.0.0' })

  server.registerTool(
    'silae_list_dossiers',
    {
      description: 'List payroll client files (dossiers) in Silae. Start here to get a numeroDossier.',
      inputSchema: {
        search: z.string().optional().describe('Part of the company name or file number'),
        etat: z.enum(['inactif', 'en_montage', 'en_production']).default('en_production'),
        take: z.number().int().min(1).max(100).default(50),
        skip: z.number().int().min(0).default(0),
      },
      annotations,
    },
    async ({ search = '', etat, take, skip }) => {
      const { listeDossiers } = await call(env, 'InfosTechniquesDossiers/ListeDossiers', '', {
        typeDossiers: 0,
        etatDossier: ETATS[etat],
      })
      const rows = pick(listeDossiers, DOSSIER).filter((d) =>
        `${d.numero} ${d.raisonSociale}`.toLowerCase().includes(search.toLowerCase()),
      )
      return result({ total: rows.length, rows: rows.slice(skip, skip + take) })
    },
  )

  server.registerTool(
    'silae_list_salaries',
    {
      description: 'List the employees of a payroll file who are active on a given date.',
      inputSchema: { numeroDossier, date: z.iso.date().describe('YYYY-MM-DD') },
      annotations,
    },
    async ({ numeroDossier, date }) => {
      const { listeSalariesInformations } = await call(env, 'InfosSalaries/ListeSalaries', numeroDossier, {
        numeroDossier,
        listeSalariesOptions: { optionActifALaDate: `${date}T00:00:00` },
      })
      // Silae also returns social security numbers and emails here: they stop at pick().
      return result(pick(listeSalariesInformations, ['matriculeSalarie', 'nomAffiche']))
    },
  )

  server.registerTool(
    'silae_list_emplois',
    {
      description: 'List the jobs (contracts) of an employee, past and current. Payslips are attached to a job.',
      inputSchema: { numeroDossier, matriculeSalarie },
      annotations,
    },
    async ({ numeroDossier, matriculeSalarie }) => {
      const { syntheseCarriere } = await call(env, 'InfosSalaries/SalarieSyntheseCarriere', numeroDossier, {
        numeroDossier,
        matriculeSalarie,
      })
      return result(pick(syntheseCarriere, EMPLOI))
    },
  )

  server.registerTool(
    'silae_list_bulletins',
    {
      description:
        'List which payslips exist for an employee\'s job over a range of months. A month can have several, each with its own indicePeriode.',
      inputSchema: { numeroDossier, matriculeSalarie, identifiantEmploi, monthStart: month, monthEnd: month },
      annotations,
    },
    async ({ numeroDossier, matriculeSalarie, identifiantEmploi, monthStart, monthEnd }) => {
      const { salariesBulletins } = await call(env, 'InfosBulletins/SalarieBulletinsIndices', numeroDossier, {
        numeroDossier,
        requeteSalariesBulletins: {
          matriculeSalarie,
          identifiantEmploi,
          periodeDebut: `${monthStart}-01T00:00:00`,
          periodeFin: `${monthEnd}-01T00:00:00`,
          bulletinsOriginauxSeulement: false,
        },
      })
      return result(
        pick(salariesBulletins, ['periode', 'indices']).map(({ periode, indices }) => ({
          periode,
          indices: pick(indices, ['indicePeriode']).map((i) => i.indicePeriode),
        })),
      )
    },
  )

  server.registerTool(
    'silae_get_bulletin',
    {
      description:
        'Payslip of one job for one month: gross, net, taxable net and hours, plus the detailed lines on request. Check silae_list_bulletins first when a month may have several.',
      inputSchema: {
        numeroDossier,
        matriculeSalarie,
        identifiantEmploi,
        month,
        indicePeriode: z.number().int().optional().describe('Which payslip of the month. Default: the first one generated.'),
        lignes: z.boolean().default(false).describe('Include every payslip line. Only when the totals are not enough.'),
      },
      annotations,
    },
    async ({ numeroDossier, matriculeSalarie, identifiantEmploi, month, indicePeriode, lignes }) => {
      const response = await call(env, 'InfosBulletins/SalarieBulletinDetails', numeroDossier, {
        numeroDossier,
        requeteSalarieBulletinDetails: {
          typeDetails: lignes ? 3 : 1,
          matriculeSalarie,
          identifiantEmploi,
          periode: `${month}-01T00:00:00`,
          indicePeriode,
        },
      })
      return result({
        periode: response.periode,
        intituleEmploi: response.intituleEmploi,
        bulletins: pick(response.bulletins, ['entete', 'lignesBulletin']).map(({ entete, lignesBulletin }) => ({
          entete,
          ...(lignes ? { lignes: pick(lignesBulletin, LIGNE) } : {}),
        })),
      })
    },
  )

  return server
}
