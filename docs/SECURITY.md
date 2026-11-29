# Personal Edition security boundaries

Keep model credentials, Supabase server keys, and filled environment files in ignored local settings or host-managed secrets. The public configuration exposes a normalized project URL and a browser-safe publishable or legacy anon key only when the server configuration is ready. It rejects a key that matches the server secret, has the `sb_secret_` prefix, carries a privileged JWT role, or looks like a JWT and has an unreadable payload.

## Accounts and requests

- Individual email/password accounts use Supabase Auth with PKCE for email verification and password recovery. Open email links in the browser that requested them. Protected requests validate the bearer token with Supabase Auth and require a confirmed email. Review permission comes from the server's `ADMIN_EMAILS` allowlist.
- Write requests require an `Origin` that matches the application's origin exactly. The server bounds streamed JSON to 16,000 bytes and multipart bodies to 5,250,000 bytes, including when `Content-Length` is absent. Individual photo files are capped at 5,000,000 bytes.
- `bc_rate_limit` enforces per-account hourly upload and submission limits, plus aggregate hourly upload and AI limits. It prunes expired buckets and atomically updates a reused key.
- The Worker adds `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, and `Permissions-Policy: camera=(), microphone=()` when the upstream response leaves them unset.

## Evidence and publication

- Uploads require explicit consent. The server checks JPEG, PNG, and WebP signatures, container structure, and declared dimensions. It limits images to 10,000 pixels per side and 40 million total pixels. It removes JPEG APP1–APP15 and comment segments, PNG EXIF and text chunks, and WebP EXIF and XMP chunks before storage or optional AI analysis. The sanitizer works on the container without decoding the pixels.
- `facility-evidence` is a private Supabase Storage bucket. The API serves approved evidence publicly and limits other evidence to its owner and administrators, with `Cache-Control: no-store` on unapproved photos. RLS and explicit database grants restrict direct client access. The privileged server key bypasses RLS, so API authorization remains essential.
- `bc_review` locks the pending observation and commits the decision and any facility changes in one transaction. Approval requires an independent field check. For an existing facility, an older observation can enter approved history without replacing newer published details. Public history omits contributor and reviewer IDs and private review notes.
- When requested, the model provider receives the sanitized image and returns a category and short visual evidence for human review. Avoid submitting identifying or private images. Metadata stripping leaves identifying material visible in the pixels, and photos alone cannot establish location, date, authenticity, or current availability.

## Operational hardening

Before opening public signup, configure and test SMTP for verification and recovery. Define retention and deletion rules for pending, rejected, and unlinked photos, including objects left after a failed storage rollback. Monitor authentication, request limits, moderation activity, storage and model usage, and upstream failures. Review access to Supabase, source hosting, deployment, and the model provider. See [setup and release acceptance](SETUP.md).

The competition prototype used a shared team code and separate data. In the Personal Edition, legacy API requests return HTTP 410. The original deployment and its access settings are managed separately.
