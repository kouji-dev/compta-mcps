// Invented data, in the shape documented on developers.cegid.com.
export const dossiers = [
  { codeDossier: 'DEMO001', raisonSociale: 'BOULANGERIE FICTIVE SARL', nomUsuel: 'Boulangerie Fictive', siren: '000000001', naf: '1071C', localite: 'Lyon', dtSortie: null },
  { codeDossier: 'DEMO002', raisonSociale: 'STUDIO IMAGINAIRE SAS', nomUsuel: 'Studio Imaginaire', siren: '000000002', naf: '7410Z', localite: 'Nantes', dtSortie: null },
]

const labels: Record<string, string> = {
  '40100000': 'Fournisseurs',
  '41100000': 'Clients',
  '44566000': 'TVA déductible',
  '44571000': 'TVA collectée',
  '51200000': 'Banque',
  '60100000': 'Achats de matières premières',
  '61320000': 'Locations immobilières',
  '70100000': 'Ventes de produits finis',
  '70600000': 'Prestations de services',
}
const journals: Record<string, string> = { AC: 'ACHAT', VE: 'VENTE', BQ: 'BANQUE' }

type Line = [compte: string, debit: number, credit: number, lettrage?: string]

const piece = (codeDossier: string, day: string, journalCode: string, refPiece: string, libelle: string, lines: Line[]) =>
  lines.map(([compteNumero, debit, credit, codeLettrage = null]) => ({
    codeDossier,
    datePiece: `${day}T00:00:00Z`,
    journalCode,
    journalLibelle: journals[journalCode],
    refPiece,
    libelle,
    compteNumero,
    compteLibelle: labels[compteNumero],
    tiersCode: null,
    debit: { amount: debit, currency: 'EUR' },
    credit: { amount: credit, currency: 'EUR' },
    dateEcheance: null,
    codeLettrage,
  }))

export const ecritures = [
  ...piece('DEMO001', '2026-10-05', 'AC', 'FA-101', 'Minoterie Exemple', [['60100000', 1000, 0], ['44566000', 55, 0], ['40100000', 0, 1055, 'AA']]),
  ...piece('DEMO001', '2026-10-20', 'BQ', 'VIR-55', 'Règlement Minoterie Exemple', [['40100000', 1055, 0, 'AA'], ['51200000', 0, 1055]]),
  ...piece('DEMO001', '2026-10-31', 'VE', 'CA-10', 'Ventes octobre', [['51200000', 8440, 0], ['70100000', 0, 8000], ['44571000', 0, 440]]),
  ...piece('DEMO001', '2026-11-02', 'AC', 'LOY-11', 'Loyer novembre', [['61320000', 1500, 0], ['44566000', 300, 0], ['40100000', 0, 1800]]),
  ...piece('DEMO002', '2026-11-12', 'VE', 'F-2026-31', 'Client Exemple - site web', [['41100000', 6000, 0], ['70600000', 0, 5000], ['44571000', 0, 1000]]),
  ...piece('DEMO002', '2025-12-15', 'VE', 'F-2025-48', 'Client Exemple - logo', [['41100000', 1200, 0], ['70600000', 0, 1000], ['44571000', 0, 200]]),
]
