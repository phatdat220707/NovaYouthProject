# Personally owned Supabase setup

Follow [SETUP.md](SETUP.md) for the current release. Run only `supabase/migrations/20261120_product.sql` in a **new project owned by you**.

Expected resources: `bc_facilities`, `bc_photos`, `bc_observations`, `bc_limits`, the atomic `bc_review` function, and a private `facility-evidence` bucket. No prototype records, former shared team codes or reviewer accounts are imported.

Email verification and password recovery are part of this release. Keep confirmation enabled; configure SMTP and exact redirect URLs before public use. Place secrets in ignored `web/.dev.vars` locally and host-managed secrets in production. The first administrator is the verified email in server-only `ADMIN_EMAILS`.

The older `supabase/setup.sql` files describe the competition database and are retained for historical reproduction only.
