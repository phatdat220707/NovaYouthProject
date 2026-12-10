# BinCheck HK Personal Edition

**Find the right bin. See the evidence.**

A Hong Kong map of checked cigarette-disposal facilities with photo observations and optional AI-assisted review. The Personal Edition is David's independent continuation of the prototype built by **David (Phat Dat Nguyen) and Biruk** for **Nova Youth 2026, HKU Station**. The team reported receiving **Bronze** after the competition on 14 November 2026.

**[Open the Personal Edition demo](https://bincheck-hk-personal.bincheck-hk.workers.dev/)** · [Architecture](docs/ARCHITECTURE.md) · [Setup](docs/SETUP.md)

Choose **Explore demo** to open the map and inspect the evidence behind a simulated pin. In the account-based version, a contributor submits a photo and location, a reviewer checks the submission, and the verified observation can then appear on the public map. The demo map is read-only.

| Version | What it shows |
| --- | --- |
| **Personal Edition** | David's continuation with individual accounts, private evidence uploads and an administrator review queue. |
| **Nova Youth prototype** | The two-person project that received Bronze at HKU Station. See the [competition deployment](https://bincheck-hk-nova-david.lonehoop2.chatgpt.site) and [pitch deck](docs/presentation/BinCheck-HK-Pitch.pptx). |

![Screenshot of the original competition demo with simulated map pins.](docs/assets/map-demo.png)

## The problem

A generic rubbish-bin marker does not establish whether a cigarette tray exists, whether a facility has moved, or what evidence supports the record. BinCheck HK combines a map with photographic observations and human-reviewed updates.

The implemented use case is adults looking for suitable disposal facilities in an unfamiliar area. A proposed second use case is people seeking to avoid secondhand smoke. **The app does not currently detect smoke or compute smoke-aware routes.** A bin pin does not establish smoking activity or permission to smoke.

## Personal Edition features

- **Public map:** Leaflet / OpenStreetMap, street-name filtering, browser geolocation, straight-line distance estimates and external walking-direction links.
- **Photo contributions:** people with confirmed email accounts can upload JPG, PNG, or WebP evidence for a new location or report a facility as present, missing, moved, or obstructed.
- **AI assistance:** contributors can request a structured category and visual evidence. The saved assessment supports the reviewer, and manual review remains available when AI is unavailable.
- **Human approval:** allowlisted administrators review the photo and location, record a decision, and explicitly confirm an independent field check before approving. Approved observations have a public history.
- **Private evidence:** the server validates and strips supported metadata from photos before sending them to Supabase Storage or optional AI. Evidence becomes public on approval.
- **Offline reading:** the last loaded public list is cached. Contributions require a connection.
- **Rules introduction:** concise smoking-rule information linked to official Hong Kong sources.

**Demo boundary:** Explore demo shows ten simulated, read-only pins around Sai Ying Pun and HKU. A fresh Personal Edition map starts empty and gains records through reviewed contributions. Coverage is limited to the records that have been independently checked.

## Technology

| Layer | Implementation |
| --- | --- |
| Interface | React 19, TypeScript, CSS / Tailwind |
| Runtime | Vinext, Next.js-style routes, Vite, Cloudflare Workers |
| Maps | Leaflet and OpenStreetMap tiles |
| Records / evidence | Supabase PostgreSQL and Storage |
| AI | Server-side vision request through a model gateway |
| Access | Individual Supabase Auth accounts with PKCE, verified email, server-side reviewer allowlist |

The Personal Edition uses the `/api/v2/*` routes and a fresh Supabase project with `bc_` tables. Retired shared-code `/api/*` routes return HTTP 410 in this edition. The competition deployment and its data are separate.

## Run locally

Requires **Node.js 22.13+**. For accounts and real records, use your own Supabase project and follow the [setup instructions](docs/SETUP.md) to apply the Personal Edition migration and configure email authentication.

```sh
cd web
npm ci
```

From `web/`, copy `.dev.vars.example` to `.dev.vars` and fill the server settings privately. Start the development server with:

```sh
npm run dev
```

Open the exact URL printed in the terminal. The read-only demo is available without backend settings. CI runs tests, product lint, TypeScript checking, and the build. Live verification of email, storage, and hosting requires a configured environment.

## Repository guide

| Path | Contents |
| --- | --- |
| `web/` | Application source, runtime helpers and lockfile |
| `supabase/migrations/20261120_product.sql` | Personal Edition database, review and rate-limit functions, and private storage bucket |
| `docs/ARCHITECTURE.md` | Data flow, endpoints and tradeoffs |
| `docs/SETUP.md` | Reproduction and hosting notes |
| `docs/PROJECT_SUMMARY.md` | Outcome, current scope and roadmap |
| `docs/PORTFOLIO.md` | English CV bullets and interview wording |
| `docs/VALIDATION.md` | Historical evidence and current checks |
| `docs/SECURITY.md` | Access boundaries and known hardening work |
| `docs/ATTRIBUTION.md` | Third-party assets and source links |
| `docs/presentation/` | Seven-slide competition deck and speaker notes |
| `docs/archive/` | Original planning documents, not current product claims |

## Outcome and limits

The team received **Bronze at Nova Youth 2026, HKU Station**. This is based on the team's report; an organiser-issued certificate or results URL is not attached. Qualification for a Shenzhen final has **not** been confirmed.

The evidence-to-review workflow is implemented. User demand, bin-classification accuracy, litter reduction, smoke-exposure reduction, and health benefits remain unvalidated. Government health or environmental funding was proposed during the competition. Funding and paying customers are unconfirmed.

## Team and provenance

David worked on implementation and integration with AI coding assistance. Biruk contributed to problem refinement and delivered the pitch. The product builds on an existing Vinext / Sites starter; third-party framework code is not presented as original team work.

The live demo depends on its original deployment and external services, with no availability guarantee. Read the [security notes](docs/SECURITY.md) before operating a public contribution service. Never commit credentials or filled environment files.
