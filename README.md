# compta-mcps

Two small, read-only [MCP](https://modelcontextprotocol.io) servers for French accounting and payroll tools,
in one [Hono](https://hono.dev) app on Cloudflare Workers.

**Unofficial.** Not affiliated with, or endorsed by, Cegid or Silae.

| Server | Path | Data today |
|---|---|---|
| Cegid Loop (accounting) | `/cegid-loop/mcp` | Invented data; real API once keys are set |
| Silae (payroll) | `/silae/mcp` | **Invented data only**, no code calls Silae |

## Tools

| Tool | Returns |
|---|---|
| `cegid_list_dossiers` | Client files |
| `cegid_get_balance` | Trial balance, by fiscal period or date range |
| `cegid_list_ecritures` | Accounting entry lines, filtered |
| `silae_list_dossiers` | Payroll files (demo) |
| `silae_list_salaries` | Employees of a file (demo) |
| `silae_get_bulletin` | Payslip totals for a month (demo) |

## Connect it

Claude Code:

```bash
claude mcp add --transport http cegid-loop https://compta-mcps.compta-mcps.workers.dev/cegid-loop/mcp
claude mcp add --transport http silae https://compta-mcps.compta-mcps.workers.dev/silae/mcp
```

claude.ai: Settings > Connectors > Add custom connector, then paste a URL.

Try: *"List the Cegid client files, then show the balance of DEMO001 for October 2026."*

## What is left for you to do

### Silae: get permission first

Silae's [contract page](https://silae-api.document360.io/docs/contractualisation-et-facturation) (updated 2026-12-10)
restricts AI tools by access type:

| Access | AI tool allowed? |
|---|---|
| 1A, internal payroll use | On request only: temporary, strictly internal, credentials dedicated to each declared tool |
| 1B, internal HR use | No, direct or indirect |
| 2, provided to an end client | No, direct or indirect |

The ban is described as temporary, until Silae's own official MCP is released.

- [ ] The firm checks that it has its own Silae contract with the API annex (Annexe 7). If it goes through a reseller, the reseller must ask.
- [ ] The firm asks Silae for a **1A configuration dedicated to an AI tool** (message below).
- [ ] The firm and the developer sign a confidentiality and GDPR subcontracting agreement.
- [ ] Silae approves **in writing**, and provides test environment access, `ClientID`, `ClientSecret` and `SubscriptionKey`.
- [ ] Only then: add the real calls (next section).

If the official Silae MCP ships first, use it and delete `src/silae.ts`.

<details><summary>Message to send to Silae</summary>

> Bonjour,
>
> Notre cabinet utilise Silae Paie. Nous souhaitons connecter un outil d'IA (serveur MCP, lecture seule) à l'API Silae, pour un usage strictement interne à notre équipe paie.
>
> 1. Notre contrat inclut-il l'accès API (Annexe 7) ?
> 2. Pouvons-nous obtenir une configuration modèle 1A dédiée à un outil d'IA, et à quel tarif ?
> 3. Un environnement de test est-il disponible ?
> 4. L'outil est développé par un prestataire externe : est-ce compatible avec l'usage interne ?
> 5. Quand votre MCP officiel sera-t-il disponible, et existe-t-il une bêta ?

</details>

#### Once Silae has approved: what to build

Not built yet. Everything goes in `src/silae.ts`, plus the same token check `/cegid-loop/mcp` has in `src/index.ts`.

1. Token: `POST https://payroll-api-auth.silae.fr/oauth2/v2.0/token` (OAuth2 client credentials). Valid 60 minutes, token requests are rate limited, so reuse it.
2. Calls: `POST https://payroll-api.silae.fr/payroll/...` with headers `Authorization: Bearer`, `Ocp-Apim-Subscription-Key` and `dossiers` (present but empty when no file applies).
3. Replace the mock data:

| Tool | Endpoint |
|---|---|
| `silae_list_dossiers` | `/v1/InfosTechniquesDossiers/ListeDossiers` |
| `silae_list_salaries` | `/v1/InfosSalaries/ListeSalaries` (drop `numeroSecuriteSociale`, `mel`, `melPerso`) |
| `silae_get_bulletin` | `/v1/InfosBulletins/SalarieBulletinDetails` |

The test environment has its own URLs, sent by Silae. No calls between 01:00 and 05:00 Paris time (daily maintenance).
Check these details against Silae's current documentation: some come from third-party copies of it.

### Cegid Loop: get keys, then switch to live

Cegid's API terms do not mention AI. They do forbid giving API data to third parties without the proper licences,
and an AI provider receives whatever the tools return. So ask first.

- [ ] Ask Cegid for written confirmation that an AI tool may read this data (message below).
- [ ] A CegidLife admin subscribes to "Cegid Developers - APIs Cegid Loop".
- [ ] Create the **subscription key** on [developers.cegid.com](https://developers.cegid.com) (Subscription menu).
- [ ] Generate a **Loop APIKey Standard (P04448)**, free, in CegidLife. Save the key and secret: they are shown once.
- [ ] Activate that key in Loop's **LoopHub**, for the client files concerned.
- [ ] Set the three secrets, `MCP_TOKEN` first (a long random value):

```bash
pnpm exec wrangler secret put MCP_TOKEN
pnpm exec wrangler secret put CEGID_API_KEY            # format key:clientSecret
pnpm exec wrangler secret put CEGID_SUBSCRIPTION_KEY
```

- [ ] Reconnect with the token:

```bash
claude mcp add --transport http cegid-loop https://compta-mcps.compta-mcps.workers.dev/cegid-loop/mcp --header "Authorization: Bearer <MCP_TOKEN>"
```

- [ ] Test on a non-client file first and compare with what Loop shows.

To go back to mock mode, delete both `CEGID_*` secrets with `wrangler secret delete`.

<details><summary>Message to send to Cegid</summary>

> Bonjour,
>
> Notre cabinet utilise Cegid Loop. Nous souhaitons connecter un outil d'IA (serveur MCP, lecture seule) à vos API, pour un usage interne.
>
> 1. Est-ce autorisé par vos conditions d'utilisation des API, sachant que des données seraient transmises à un fournisseur d'IA ?
> 2. La clé APIKey Standard suffit-elle pour lire les dossiers, les balances et les écritures ?
> 3. Un environnement de test est-il disponible ?

</details>

## Develop

```bash
pnpm install
pnpm dev                                # http://localhost:8787
pnpm exec vitest run test/mcp.test.ts
pnpm typecheck
pnpm run deploy
```

For local live mode, copy `.dev.vars.example` to `.dev.vars` (gitignored).

## Limits

- **Live Cegid mode has never run against the real API.** It follows the public docs. The balance call is the least certain: the guide says `GET`, but shows a JSON body, so this uses `POST`.
- **Mock servers are public**, no login. Fine for invented data only.
- **One shared token in live mode.** No per-user access or audit log: everyone holding it sees every file the key can read. Clients that cannot send a custom header cannot connect; those need OAuth.
- **Entries:** 100 lines per call, general and opening entries only, and matched and unmatched lines are separate queries. A full ledger needs Cegid's FEC export (in beta), not included.
- **Balance:** cut at 500 accounts, with `truncated: true`. Narrow it with `accountStart` and `accountEnd`.
- **Failures:** Cegid calls time out after 25 seconds and are not retried. The model gets the HTTP status only.
- **Read-only.** Nothing can be created, changed or deleted.
- **Personal data:** contact details and technical ids are removed, but entry labels can still contain names.
- **Cloudflare free plan** has daily request and CPU limits; past them, requests fail until reset.
