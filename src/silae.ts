import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { failure, result } from './result'

// Mock only, on purpose: Silae forbids connecting AI tools to its API without an approved
// "modèle 1A" configuration. See README before adding any real call.
// Invented data; field names follow Silae's OpenAPI file (2026-11-13).
const dossiers = [
  { numero: 'DEMO-01', raisonSociale: 'BOULANGERIE FICTIVE SARL', siret: '00000000100001' },
  { numero: 'DEMO-02', raisonSociale: 'STUDIO IMAGINAIRE SAS', siret: '00000000200001' },
]
const salaries = [
  { numeroDossier: 'DEMO-01', matriculeSalarie: '00001', nomAffiche: 'EXEMPLE Alice', intituleEmploi: 'Boulangère', brut: 2300, netAPayer: 1794 },
  { numeroDossier: 'DEMO-01', matriculeSalarie: '00002', nomAffiche: 'SPECIMEN Bruno', intituleEmploi: 'Vendeur', brut: 1900, netAPayer: 1482 },
  { numeroDossier: 'DEMO-02', matriculeSalarie: '00001', nomAffiche: 'FICTIF Camille', intituleEmploi: 'Graphiste', brut: 2800, netAPayer: 2184 },
]
const periods = ['2026-10', '2026-11']

const annotations = { readOnlyHint: true }
const numeroDossier = z.string().describe('Payroll file number, from silae_list_dossiers')

export function silaeServer() {
  const server = new McpServer({ name: 'silae-mock-unofficial', version: '0.1.0' })

  server.registerTool(
    'silae_list_dossiers',
    { description: 'List payroll client files (dossiers). Demo data only.', annotations },
    async () => result('mock', dossiers),
  )

  server.registerTool(
    'silae_list_salaries',
    { description: 'List the employees of a payroll file. Demo data only.', inputSchema: { numeroDossier }, annotations },
    async ({ numeroDossier }) =>
      result(
        'mock',
        salaries
          .filter((s) => s.numeroDossier === numeroDossier)
          .map(({ matriculeSalarie, nomAffiche }) => ({ matriculeSalarie, nomAffiche })),
      ),
  )

  server.registerTool(
    'silae_get_bulletin',
    {
      description: `Payslip totals of one employee for one month. Demo data only, months available: ${periods.join(', ')}.`,
      inputSchema: {
        numeroDossier,
        matriculeSalarie: z.string().describe('Employee number, from silae_list_salaries'),
        periode: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).describe('YYYY-MM'),
      },
      annotations,
    },
    async ({ numeroDossier, matriculeSalarie, periode }) => {
      const salarie = salaries.find((s) => s.numeroDossier === numeroDossier && s.matriculeSalarie === matriculeSalarie)
      if (!salarie || !periods.includes(periode)) return failure('No payslip for this employee and month.')
      const { intituleEmploi, brut, netAPayer } = salarie
      return result('mock', {
        matriculeSalarie,
        periode: `${periode}-01T00:00:00`,
        intituleEmploi,
        bulletins: [{ entete: { bulletinOriginal: true, brut, netAPayer, heuresNormales: 151.67 } }],
      })
    },
  )

  return server
}
