# Run the personally owned release

This release uses a new Supabase project, individual accounts and `bc_` tables. The competition prototype at commit `a8839a9` used a shared team code; its credentials and database are not migrated.

## 1. New database

Create a project in your own Supabase organization. Keep Data API enabled, disable automatic grants to new tables, and enable automatic RLS. Run [the migration](../supabase/migrations/20261120_product.sql) once in the fresh project's SQL Editor. The migration supplies its own explicit grants, policies and privileged functions. `Success. No rows returned` is expected. The `facility-evidence` bucket must be private.

Do not run the older `supabase/setup.sql` for this release; it is retained only as competition history.

## 2. Email authentication

In Supabase Authentication:

- Enable email/password registration and **Confirm email**.
- Set minimum password length to 12 characters.
- Set Site URL to your app's exact origin and allow redirect URLs for that origin, `/` and `/?recovery=1`. Add the exact local development equivalents when testing.
- Configure your own SMTP provider for public email delivery. Supabase's default sender has restrictions; configure and test delivery before opening public signup.
- Verification and reset use PKCE. Open the email link in the same browser/device that requested it. If the verifier is absent, request a new link there.

The app independently fetches the authenticated user from Supabase for every protected request. Email confirmation is mandatory. Administrator rights come from the server allowlist, never signup metadata.

## 3. Private configuration

From `web/`, copy `.dev.vars.example` to `.dev.vars` and fill it privately. This file is ignored by Git.

| Setting | Value |
| --- | --- |
| `SUPABASE_URL` | New project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Browser-safe publishable key, or legacy anon key |
| `SUPABASE_SECRET_KEY` | Server-only secret, or legacy service-role key |
| `ADMIN_EMAILS` | Your verified administrator email; no former team members |
| `MODEL_BASE_URL` | Optional HTTPS OpenAI-compatible base URL, including `/v1` if needed |
| `MODEL_NAME` / `MODEL_API_KEY` | Optional vision model and server credential |

The browser receives only the project URL and publishable key. Never use a secret as the publishable key. Model settings can stay empty: manual photo review still works. No `.env` key is needed in a browser bundle.

## 4. Install and run

```sh
cd web
npm ci
npm run dev
```

Use the exact local URL printed by the server. The map initially has no real facilities. Explore demo shows ten simulated points in a separate, read-only mode. Demo data is never inserted into the new database.

```sh
npm test
npm run lint:product
npx tsc --noEmit --incremental false
npm run build
```

Tests exercise validation, server authorization and the migration/permissions in an in-memory PostgreSQL runtime. They do not replace live Supabase Auth, Storage, SMTP and hosting acceptance.

## 5. Activate ownership and hosting

Register and verify the allowlisted administrator account. Configure the same server environment values through your hosting service. Publishing requires access to the existing Site source repository; setting local variables does not update production.

The hosted competition version remains separate until the new release is deployed. The old shared code stops working only after deployment of this release: `/api/*` outside `/api/v2/*` responds 410. A public GitHub repo remains readable by anyone; repository visibility is different from write/admin rights.

## Release acceptance

1. Verify signup email, signed-out verification, password recovery and signout in the target browsers.
2. Anonymous and unverified visitors cannot submit or see pending photos.
3. A normal contributor can submit but cannot review, even if their metadata claims to be an admin.
4. A new submission stays hidden, persists across refresh and appears in its owner's submissions.
5. The administrator reviews a photo and independently checks the location before approval; approval publishes one facility and its dated history. A second review gets a conflict.
6. A missing/moved/obstructed report updates status without inventing new pin coordinates. Unavailable records have no directions action.
7. Rejection remains visible only to the owner/admin; public history excludes contributor/reviewer identifiers and internal review notes.
8. Public map pagination, GPS denial, narrow/mobile layout, cached list and offline write prevention work. Tile caching is not provided.
9. Check GitHub collaborators, Supabase organization members, hosting editors, deployment tokens and secrets. Remove old access or rotate shared credentials where it actually exists.

See [security boundaries](SECURITY.md) and [validation evidence](VALIDATION.md).

## References

- [Supabase passwords](https://supabase.com/docs/guides/auth/passwords)
- [PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow)
- [API keys](https://supabase.com/docs/guides/api/api-keys)
- [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)
