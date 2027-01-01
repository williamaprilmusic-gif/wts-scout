# WTS Scout — Production Setup

WTS Scout uses this production architecture:

```text
GitHub → Vercel → Neon Postgres → Vercel Blob → Vercel AI Gateway
```

## 1. Database — Neon Postgres

Provision a Neon database through the Vercel Marketplace and connect it to the `wts-scout` project for Production and Preview environments.

The repository contains the unified schema in:

```text
db/schema.sql
```

Apply that schema to the connected Neon database. It includes authentication users, workspaces, memberships, sessions and the scouting data tables.

Required variable:

```text
DATABASE_URL
```

The Neon database is server-side only. The browser never receives `DATABASE_URL`.

## 2. Authentication — WTS Scout application identity

WTS Scout uses database-backed application authentication rather than a browser-generated workspace ID.

The current system provides:

- Email/password signup and sign-in
- Salted `scrypt` password hashing
- Cryptographically random opaque session tokens
- SHA-256 token hashes stored in Neon
- `HttpOnly`, `SameSite=Lax` session cookies with `Secure` on Vercel
- Automatic workspace creation at signup
- Workspace membership records for authorization
- Server-derived workspace context for player, shortlist, notes, reports, AI and media APIs

No external hosted authentication project is required.

Before a large public launch, add email verification, password reset/recovery, login abuse/rate limiting, audit logs and a workspace invitation flow.

## 3. Media — Vercel Blob

WTS Scout uses a **private** Vercel Blob store for workspace-owned scouting evidence:
- Player photos and images
- Match footage and video clips
- Scouting reports and supporting documents

The Media library uses direct browser-to-Blob uploads so large video files do not pass through a Vercel Function request body. The server issues upload tokens only after verifying the signed-in user's active workspace, role and selected player. Upload metadata is recorded in Neon. File listing, streaming and deletion re-check workspace membership; the browser never receives the Blob read/write token.

Required variables supplied by the connected Vercel Blob store:

```text
BLOB_READ_WRITE_TOKEN
BLOB_STORE_ID
```

Keep the Blob store private. Never make scouting evidence public or accept a browser-supplied workspace ID as authorization.

## 4. AI — Vercel AI Gateway

Production scouting generation uses Vercel AI Gateway through its OpenAI-compatible Chat Completions endpoint. This provides a single managed integration and leaves model routing behind a server-side adapter.

Required variables:

```text
AI_GATEWAY_API_KEY
WTS_SCOUT_MODEL=google/gemini-2.5-flash-lite
```

On Vercel, a supported OIDC configuration may be used instead of a static gateway key.

## 5. Environment variables

Keep these values server-side in Vercel Project Settings:

```text
DATABASE_URL
BLOB_STORE_ID (OIDC Blob stores)
BLOB_READ_WRITE_TOKEN (legacy Blob stores only)
AI_GATEWAY_API_KEY (or supported Vercel OIDC)
WTS_SCOUT_MODEL
```

Do not place database, Blob or AI secrets in Vite `VITE_*` variables.

## Neon production connection

WTS Scout uses Neon Postgres through the Vercel Marketplace. The repository already contains the Neon serverless driver, production database helper and `db/schema.sql`; the remaining step is connecting the Vercel project to a Neon resource so Vercel injects `DATABASE_URL`.

From an authenticated Vercel CLI session in the WTS Scout project directory:

```bash
vercel integration add neon --name wts-scout-db -e production -e preview
```

The current Neon/Vercel flow provisions the resource and connects environment variables such as `DATABASE_URL` to the selected Vercel environments. Vercel/Neon also support isolated Neon branches for Preview deployments. citeturn646448search1turn646448search2

After the connection is created, apply the complete `db/schema.sql` in the connected Neon database, then create a fresh Vercel deployment. The WTS health endpoint should change from database `configured=false / schemaReady=false` to `configured=true / healthy=true / schemaReady=true` once the connection and schema are correct.


## Preview / Demo mode

Preview is isolated from production. Configure the Preview environment in Vercel with:

```text
VITE_WTS_SCOUT_MODE=preview
```

Do **not** set this variable in the Production environment. The application treats Production as the default mode.

Preview mode:
- Uses the bundled sample player profiles plus browser-local preview data.
- Stores preview players, shortlists, notes and reports under the isolated `wts_scout_preview_v1:` local-storage namespace.
- Never calls the production player, shortlist, notes, reports, profile-picture or AI API paths for preview data.
- Generates scouting reports locally as clearly marked simulated preview output.
- Has no dependency on Neon, Blob or AI Gateway.

For local development, set `VITE_WTS_SCOUT_MODE=demo` before running Vite to use the same isolated local adapter.

Production safety rule: preview data is only selected when the Preview mode variable is present. Keep that variable configured only for Vercel Preview deployments; Production must leave it unset.


## 6. Deploy

The Git repository is connected to Vercel and `main` is configured to allow Git deployments.

Manual CLI equivalents:

```bash
vercel deploy
vercel deploy --prod
```

## 7. Health check

Use:

```text
/api/health
```

The endpoint checks database connectivity/schema readiness and reports whether Blob and Vercel AI Gateway are configured. It does not expose secret values.

## 8. Production checklist

- Neon database provisioned through Vercel Marketplace
- `db/schema.sql` applied successfully
- `DATABASE_URL` configured in Production and Preview
- Private Vercel Blob store connected
- Blob token/OIDC configured
- Vercel AI Gateway configured
- Real authentication enabled
- Workspace authorization enabled on all protected APIs
- GitHub CI production build passing
- Current `main` commit deployed to Vercel Production
- Preview auth, player creation, shortlist, notes, reports and profile-picture handling tested before public launch
