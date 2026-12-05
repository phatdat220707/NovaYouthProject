# Validation record

## Recovery verification, 5 December 2026

Recovered the personal configuration from the relocated laptop backup without changing the backup. Current branch matched `9ff4326`. Fresh install completed; 39/39 tests, TypeScript and production build passed. Product lint passed with the same five warnings. Live read-only checks passed: Auth settings and public facilities returned 200; direct observation and photo-table reads with the publishable key returned 401. No database writes were performed.

Added `npm run check:backend` for read-only backend diagnosis without sending or printing the server secret, and corrected the release runbook variable from `SUPABASE_SERVICE_ROLE_KEY` to the actual `SUPABASE_SECRET_KEY`. Current machine localhost preview printed ready but requests failed from both execution contexts; browser acceptance remains unverified. SMTP configuration and production activation remain pending.


## Personal Edition verification, 29 November 2026

Verified the `feat/product-release` Personal Edition workspace locally (Node.js v24.18.0, npm 11.16.0):

| Check | Result |
| --- | --- |
| `npm test` (`api`, `database` via PGlite, `policy`) | Passed: 39/39 tests (including empty `search_path` check on `SECURITY DEFINER` RPCs, PGlite upgrade rehearsal of `20261129_harden_product.sql`, and publishable-key allowlist API check) |
| `npm run lint:product` | Passed: 0 errors, 5 existing warnings (`--max-warnings 5`) |
| `npx tsc --noEmit --incremental false` | Passed |
| `npm run build` (`vinext build`) | Passed: client, RSC, and SSR Worker bundles generated |
| GitHub Actions CI (`ubuntu-latest`) | Passed: Run `46281722315` (`de82362`) and Run `46282867647` (`246440c`) green across `npm test`, `lint:product`, `tsc`, and `vinext build` |
| `sanitizePhoto` on `web/public/samples/historical-bin.jpg` | Passed: stripped 656 bytes of JPEG metadata (`402,057` → `401,401` bytes) |
| Built Worker HTTP smoke test (`wrangler dev --config dist/server/wrangler.json --local`) | Passed: `GET /` (200 + security headers), `GET /api/v2/config` (200, `ready: false`, `no-store`), `GET /api/v2/facilities` (503 unconfigured), `GET /api/facilities` & `POST /api/session` (410 retired), `/vendor/leaflet.js`, `/vendor/leaflet.css`, `/favicon.svg` (200) |
| Live migration `20261129_harden_product.sql` on `rkeinzqdgrkydkdnwhxl` | Applied & verified (version `20261129151325`): both constraints validated, all 4 FK indexes created (clearing all `unindexed_foreign_keys` Performance Advisors), both `SECURITY DEFINER` RPCs hardened with empty `search_path` and `service_role`-only grants, RLS and private `facility-evidence` bucket intact, temporary write OAuth token purged locally and MCP restored to `read_only=true` |
| Live local preview (`npm start` via `scripts/start-preview.mjs`) + `npm run verify:live` against `rkeinzqdgrkydkdnwhxl` | Passed: 15/15 checks (`GET /` 200 + security headers, `/api/v2/config` `ready: true`, `/api/v2/facilities` 200, unauthorized `401`/`403`, retired `/api/*` `410`, live `anon` PostgREST `bc_facilities` 200 and `bc_observations`/`bc_photos`/`bc_limits`/`bc_review`/`bc_rate_limit` 401, public Storage `facility-evidence` denied) |
| Live non-mutating API & Auth settings verification | Passed: 17/17 checks (forged Bearer rejected live, `/api/v2/history` & `/api/v2/photos` live queries, all protected routes 401/403/410, live Storage private read denied); live `/auth/v1/settings` confirmed `email_enabled: true`, `disable_signup: false`, `mailer_autoconfirm: false` |

Remaining manual/browser acceptance items before opening public use: verifying Supabase Auth dashboard settings not exposed publicly (12-character minimum password, exact production + local redirect URLs including `/?recovery=1`, and custom SMTP), interactive browser walkthrough of email signup/verification, password recovery, photo upload, admin approval/rejection, and post-deploy smoke checks on the production `bincheck-hk-personal` hostname.

## Portfolio cleanup, 20 November 2026

Checked the GitHub handoff checkout independently of the original deployment:

| Check | Result |
| --- | --- |
| `npm ci --prefer-offline --no-audit --no-fund` | Passed, 682 packages installed |
| `npx tsc --noEmit --incremental false` | Passed |
| `npm run build` | Passed, client / RSC / SSR Worker bundles generated |
| `npm run lint` | Failed: 16 errors and 367 warnings in the existing prototype/starter, including vendored Leaflet |
| Root vs web Supabase setup SQL | Byte-identical |
| Known local secret values and common key patterns | No matches in candidate public files, including XML inside the deck |

Lint is not claimed as passing. Current issues include explicit `any` types, state updates in effects, a non-hook handler named with a `use` prefix that triggers hook rules, and linting of minified vendor code. Typechecking/build success does not resolve that debt or prove runtime correctness. CI currently gates typechecking/build; it does not suppress or certify lint.

The static route classifier printed its existing Vinext limitation for `/`. This did not fail the build. A first built-preview launch hit restricted access to Wrangler's user configuration directory in this validation environment; it is not a build failure. A retry with a workspace-local `XDG_CONFIG_HOME` reached the server-ready state. The interrupted validation did not produce completed HTTP smoke-check results, so runtime acceptance is not claimed.

No production write, live AI assessment, new field study or public-deployment change was performed as part of this documentation cleanup. GitHub-hosted CI results must be read from the actual workflow run; a local pass is not a remote CI result.

## Historical competition checks, 14 November 2026

Local integration records from the competition report:

- Supabase submission/photo persistence.
- Pending-evidence visibility check passed.
- Approval made the demo record publicly readable.
- Demo labelling remained after approval.

These are historical integration results, not a fresh production retest. Raw records with live object identifiers and private API diagnostics are deliberately omitted from the public repo.

A separate synthetic image check tested two-colour reading. It was not a real-world bin-classification benchmark and must not be cited as classification accuracy.

## Not yet established

Field-verified coverage, model accuracy, sustained user demand, measured litter/health benefits, confirmed funding and production security. Manual acceptance steps for a separately configured backend are in SETUP.md.
