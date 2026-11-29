# BinCheck HK Personal Edition — Release & Browser E2E Checklist

## 1. Automated Verification (Already Passing)
Run from `web/`:
- `npm test` — 39/39 unit, policy, API, and PGlite database/upgrade-migration tests
- `npm run lint:product` — 0 errors (`--max-warnings 5`)
- `npx tsc --noEmit --incremental false` — clean TypeScript check
- `npm run build` — production client, RSC, and Cloudflare Worker bundle (`bincheck-hk-personal`)
- `npm start` + `npm run verify:live` — 15/15 read-only live checks against personal Supabase `rkeinzqdgrkydkdnwhxl`
- `npm run test:e2e` — 7/7 headless Chrome CDP browser E2E checks (SSR + Leaflet mount, demo mode + search + detail panel, rules links, account auth tabs + 12-char password rule, auth callback URL sanitization, isolated synthetic API mock detail/history/evidence image flow, and zero uncaught page/console errors; zero live DB mutations)

## 2. Manual Browser & Supabase Auth Pre-Deploy Checks
1. **Supabase Auth Dashboard (`rkeinzqdgrkydkdnwhxl`):**
   - Minimum password length set to **12 characters**
   - Email confirmations enabled (`mailer_autoconfirm: false`, verified live)
   - Site URL and Redirect URLs restricted to `http://127.0.0.1:8787`, `http://127.0.0.1:8787/?recovery=1`, and the final production `bincheck-hk-personal` URL + `/?recovery=1`
   - Custom SMTP configured before opening public signup
2. **Interactive Local Browser Walkthrough (`http://127.0.0.1:8787`):**
   - Sign up with a personal test email and confirm verification link
   - Password reset flow via `/?recovery=1`
   - Upload a test photo (`web/public/samples/historical-bin.jpg`), verify EXIF strip and submission to pending review queue
   - Sign in as reviewer/admin (`ADMIN_EMAILS`), approve and/or reject pending observation, confirm public map visibility updates cleanly
   - Clean up any test observation rows afterward

## 3. Session-Only Cloudflare Production Deployment Runbook (Requires Explicit Approval)
Use a **session-only, least-privilege Cloudflare API token** (Workers Scripts: Edit, Account Settings: Read) — never commit or persist tokens to disk:
```powershell
# In a fresh PowerShell session (never saved to repo or profile):
$env:CLOUDFLARE_API_TOKEN = Read-Host -AsSecureString | ConvertFrom-SecureString -AsPlainText
Set-Location E:\BinCheck-HK-Personal\web

# 1. Verify authentication without exposing token:
npx wrangler whoami

# 2. Configure production Worker secrets interactively (never in git or wrangler.json):
npx wrangler secret put SUPABASE_URL --config dist/server/wrangler.json
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY --config dist/server/wrangler.json
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --config dist/server/wrangler.json
npx wrangler secret put ADMIN_EMAILS --config dist/server/wrangler.json

# 3. Deploy Worker `bincheck-hk-personal`:
npx wrangler deploy --config dist/server/wrangler.json

# 4. Run read-only post-deploy verification against the live production URL:
node scripts/verify-live.mjs --url https://<your-worker-url>
node scripts/e2e-browser.mjs --url https://<your-worker-url> --no-mock

# 5. Clear session token when finished:
Remove-Item Env:CLOUDFLARE_API_TOKEN
```
