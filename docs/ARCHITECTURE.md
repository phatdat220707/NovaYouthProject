# Personal Edition architecture

```mermaid
flowchart LR
  Visitor[Public visitor] --> UI[React / Leaflet interface]
  Account[Contributor or allowlisted reviewer] --> UI
  UI --> Auth[Supabase Auth with PKCE]
  UI --> API[Cloudflare Worker /api/v2]
  API --> Auth
  API --> DB[(Supabase PostgreSQL)]
  API --> Storage[Private photo storage]
  API --> AI[Vision model gateway]
```

## Evidence lifecycle

1. A contributor signs in with a confirmed email. They select a photo, confirm the photo terms, and choose whether to request AI analysis.
2. `/api/v2/upload` bounds the request, validates and sanitizes the photo, optionally calls the model, and records the result and private object reference.
3. `/api/v2/observations` creates a pending observation with a photo owned by the contributor. Reports about existing facilities link to the canonical facility. A new-location report creates a facility only after approval.
4. The review queue shows submitted details, linked facility details, and any saved assessment. An allowlisted administrator records a decision. `bc_review` commits the decision and any facility changes atomically. An older approved observation is recorded in history while the newer facility state stays in place.
5. Public visitors see checked facilities, approved observations, and approved evidence. A contributor can see their own pending and rejected submissions. Simulated pins are available separately in the read-only demo.

## Endpoints

| Route | Methods | Purpose / access |
| --- | --- | --- |
| `/api/v2/config` | GET | Readiness and browser-safe Supabase configuration |
| `/api/v2/session` | GET | Verified identity and administrator flag |
| `/api/v2/facilities` | GET | Paginated public checked facilities |
| `/api/v2/history/:id` | GET | Public approved history for a facility |
| `/api/v2/photos/:id` | GET | Approved evidence publicly, other evidence for owner and administrators |
| `/api/v2/upload` | POST | Photo upload and optional AI analysis for verified accounts |
| `/api/v2/observations` | POST | Submit a pending new-location or existing-facility observation |
| `/api/v2/mine` | GET | Signed-in contributor's own observations |
| `/api/v2/reviews` | GET, POST | Administrator queue and decisions |

The catch-all handler returns HTTP 410 for retired `/api/*` paths outside `/api/v2/*`. The Personal Edition uses `web/app/ProductApp.tsx`, `web/lib/product/`, and `web/worker/index.ts`. The competition code and its schema are retained as historical material.

## Data model

- `auth.users` holds individual Supabase identities. The server derives reviewer rights from `ADMIN_EMAILS` and email confirmation.
- `bc_facilities` holds canonical coordinates, type, status, current photo, and check timestamps.
- `bc_observations` holds the owner, required photo, submitted coordinates and type, report and review fields, and the associated facility when known.
- `bc_photos` links an owner to a private `facility-evidence` object and stores its MIME type and assessment.
- `bc_limits` holds expiring request counters that `bc_rate_limit` prunes and updates atomically.

## Design tradeoffs

- Leaflet uses OpenStreetMap tiles, which require a connection and are subject to the tile usage policy. Device distances are straight-line estimates. Walking directions open an external service.
- AI is optional and depends on a configured vision endpoint and model. Its assessment supports human review and cannot establish the location, date, authenticity, or availability of a facility.
- Observation review is transactional within PostgreSQL. Photo upload spans Storage and PostgreSQL, so the API attempts to delete the object when the metadata insert fails.
- Offline support caches the last public list. Tiles, directions, and writes require connectivity.
