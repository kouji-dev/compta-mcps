# compta-mcps

Two small [MCP](https://modelcontextprotocol.io) servers for French accounting and payroll tools,
in one [Hono](https://hono.dev) app on Cloudflare Workers.

**Unofficial.** Not affiliated with, or endorsed by, Cegid or Silae.

| Server | Path |
|---|---|
| Cegid Loop (accounting) | `/cegid-loop/mcp` |
| Silae (payroll) | `/silae/mcp` |

Both call the real APIs. There is no demo data.

## Tools

| Tool | Returns |
|---|---|
| `cegid_list_dossiers` | Client files |
| `cegid_get_balance` | Trial balance: general, detailed, third-party (who owes what) or analytical |
| `cegid_compare_balance` | Two periods side by side, or the year-end review balance |
| `cegid_list_ecritures` | Accounting entry lines, filtered |
| `cegid_list_setup` | Accounts, journals, VAT codes, axes, sections, fiscal periods |
| `cegid_list_third_parties` | Customers, suppliers, employees, others |
| `cegid_get_dossier` | SIREN and legal form, establishments, legal registration |
| `cegid_list_collaborateurs` | Firm staff, or staff on one file |
| `cegid_list_applications` | Applications active on each file |
| `cegid_list_imports`, `cegid_get_import_status` | Import history, progress of one import |
| `cegid_list_missions` | Engagement letters and their activities |
| `cegid_list_access` | Files by collaborative offer, by contact or by API key |
| `cegid_list_firm` | Engagements, groups, offices (**paid Cabinet key**) |
| `cegid_start_fec_export`, `cegid_get_fec_export` | Full ledger as a FEC file (**beta** at Cegid) |
| `silae_list_dossiers` | Payroll files, searchable by name |
| `silae_list_salaries` | Employees active on a date |
| `silae_list_emplois` | An employee's jobs; payslips are attached to a job |
| `silae_get_bulletin` | One payslip: totals, and lines on request |
| `silae_list_bulletins` | Which payslips exist over a range of months |

## Test mode (currently on)

With `KEYS_AS_PARAMS` set to `"true"` in `wrangler.jsonc`, a server with no stored keys accepts them as tool parameters:
you give your keys in the conversation and the AI passes them on. No access token is needed.

```bash
claude mcp add --transport http cegid-loop https://compta-mcps.compta-mcps.workers.dev/cegid-loop/mcp
claude mcp add --transport http silae https://compta-mcps.compta-mcps.workers.dev/silae/mcp
```

**For short tests only:**

- The keys end up in the conversation, its saved history and at the AI provider. Use test-environment keys, and **regenerate them afterwards**.
- Text the AI reads (an entry label, a web page) could trick it into sending the keys elsewhere. Use a conversation with no other tools.
- Only use a deployment you trust: the keys pass through it. This code does not store or log them; a Silae login stays in memory for up to an hour.
- Silae's rules are unchanged: AI tools need the 1A approval described below.
- For Silae's test environment, the deployment itself must have `SILAE_TOKEN_URL`, `SILAE_API_URL` and `SILAE_SCOPE` set.

To turn it off, remove `KEYS_AS_PARAMS` and redeploy. Storing any key on a server also turns it off for that server.
Without test mode, a server answers `503` until all its keys are set.

## Connect it with stored keys

Each server has its own token, so access to the accounting does not open the payroll.

Claude Code:

```bash
claude mcp add --transport http cegid-loop https://compta-mcps.compta-mcps.workers.dev/cegid-loop/mcp --header "Authorization: Bearer <CEGID_MCP_TOKEN>"
claude mcp add --transport http silae https://compta-mcps.compta-mcps.workers.dev/silae/mcp --header "Authorization: Bearer <SILAE_MCP_TOKEN>"
```

claude.ai: add a custom connector with the URL, choose the **API key** sign-in, header `Authorization: Bearer`, and paste the token.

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
- [ ] Only then: set the secrets (below).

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

#### Once Silae has approved: switch it on

**Do not set these keys before the written approval.** Setting them connects an AI tool to Silae's API.

In Silae, limit the access configuration to the read functions (group DATA001) and to the files you need.

```bash
pnpm exec wrangler secret put SILAE_MCP_TOKEN          # long random value, different from the Cegid one
pnpm exec wrangler secret put SILAE_CLIENT_ID
pnpm exec wrangler secret put SILAE_CLIENT_SECRET
pnpm exec wrangler secret put SILAE_SUBSCRIPTION_KEY
```

Start with Silae's test environment: also set `SILAE_TOKEN_URL`, `SILAE_API_URL` and `SILAE_SCOPE` to the values Silae sends.
Delete those three to move to production.

### Cegid Loop: get keys, then switch it on

Cegid's API terms do not mention AI. They do forbid giving API data to third parties without the proper licences,
and an AI provider receives whatever the tools return. So ask first.

- [ ] Ask Cegid for written confirmation that an AI tool may read this data (message below).
- [ ] A CegidLife admin subscribes to "Cegid Developers - APIs Cegid Loop".
- [ ] Create the **subscription key** on [developers.cegid.com](https://developers.cegid.com) (Subscription menu).
- [ ] Generate a **Loop APIKey Standard (P04448)**, free, in CegidLife. Save the key and secret: they are shown once.
- [ ] Activate that key in Loop's **LoopHub**, for the client files concerned.
- [ ] Set the three secrets:

```bash
pnpm exec wrangler secret put CEGID_MCP_TOKEN          # long random value
pnpm exec wrangler secret put CEGID_API_KEY            # format key:clientSecret
pnpm exec wrangler secret put CEGID_SUBSCRIPTION_KEY
```

- [ ] Test on a non-client file first and compare with what Loop shows.

To switch a server off, delete its token: `pnpm exec wrangler secret delete CEGID_MCP_TOKEN`.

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

To run it locally with real keys, copy `.dev.vars.example` to `.dev.vars` (gitignored).

## Limits

- **Never run with valid keys yet.** Addresses and login formats were checked against the real servers, but field names come from the documentation. Compare the first results with what Loop and Silae show on screen.
- **One shared token per server.** No per-user access and no audit log: everyone holding a token sees every file its keys can read. Change the token when someone leaves.
- **What reaches the AI provider:** employee names, pay amounts, company names and entry labels. Social security numbers, bank details, phone numbers and postal addresses are removed. Emails too, except the contacts' ones in `cegid_list_access`.
- **Cegid entries:** 100 lines per call, general and opening entries only, matched and unmatched lines in separate queries. For a full ledger, use the FEC export.
- **Cegid FEC export:** one per client file per day, provisional only, in beta. The download link gives the whole ledger to anyone who has it. The period id comes from a Cegid function missing from their guide, which could change.
- **Paid functions:** `cegid_list_firm` needs the Cabinet key (P04454), and `cegid_list_missions` may too. Without it, Cegid refuses the call.
- **Cegid balance:** cut at 500 accounts, with `truncated: true`. Narrow it with `accountStart` and `accountEnd`.
- **Silae maintenance:** calls may fail every day from 01:00 to 05:00, Paris time.
- **Silae payslips:** without `indicePeriode`, Silae returns the first payslip generated that month, which may not be the final one.
- **Failures:** calls time out after 25 seconds. Temporary errors (429, 502, 503, 504) are tried 3 times in total (never for starting a FEC export), unless the API asks for a wait over 10 seconds.
- **No changes to the books.** Nothing can be created, edited or deleted in Loop or Silae. The only action is starting a FEC export.
- **Cloudflare free plan** has daily request and CPU limits; past them, requests fail until reset.
