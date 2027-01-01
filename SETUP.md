# WTS Scout — Production Setup

WTS Scout uses this production architecture:

```text
GitHub → Vercel → Neon Postgres → Vercel Blob → Neon AI Gateway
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
- Allowlisted administrator recovery using a one-time email code, subject to Resend sender verification

No external hosted authentication project is required.

## 3. Media — Vercel Blob

Create a **private** Vercel Blob store and connect it to the `wts-scout` project.

Vercel Blob is reserved for private player profile pictures. Player scouting videos are external YouTube or TikTok links and are not uploaded or stored by WTS Scout.

Profile-picture uploads must be authenticated and scoped to the active workspace and player. Do not expose arbitrary Blob path access.

For current Vercel Blob OIDC stores, connect the store to the project; Vercel supplies short-lived OIDC credentials and the connected store ID (`BLOB_STORE_ID`). Older/static-token stores can use `BLOB_READ_WRITE_TOKEN` instead.

## 4. AI — Neon AI Gateway

Production scouting generation uses Neon's OpenAI-compatible Chat Completions endpoint. The server-side adapter reads the Neon gateway URL and bearer token from Vercel environment variables.

Required variables:

```text
NEON_AI_GATEWAY_BASE_URL
NEON_AI_GATEWAY_TOKEN
WTS_SCOUT_MODEL=gemini-3-flash
```

The default model ID is `gemini-3-flash`, a Neon catalog model ID. Override it only with a currently released model that supports the Chat Completions endpoint and the structured JSON response format used by WTS Scout. The legacy `AI_GATEWAY_API_KEY` fallback is retained only for deployments that still use Vercel AI Gateway; it is not the Neon credential.

## 5. Environment variables

Keep these values server-side in Vercel Project Settings:

```text
DATABASE_URL
BLOB_STORE_ID (OIDC Blob stores)
BLOB_READ_WRITE_TOKEN (legacy Blob stores only)
NEON_AI_GATEWAY_BASE_URL
NEON_AI_GATEWAY_TOKEN
WTS_SCOUT_MODEL
WTS_ADMIN_EMAIL
WTS_Resend_API
WTS_RESEND_FROM (verified Resend sender recommended)
```

Do not place database, Blob or AI secrets in Vite `VITE_*` variables. The administrator email is an allowlist address, not an authentication credential. Never paste passwords, API keys or recovery codes into chat.

## Neon production connection

WTS Scout uses Neon Postgres through the Vercel Marketplace. The repository contains the Neon serverless driver, production database helper and `db/schema.sql`; connect the Vercel project to the Neon resource and ensure `DATABASE_URL` is present in the required environments.

After the connection is created, apply the complete `db/schema.sql` in the connected Neon database, then create a fresh Vercel deployment. The WTS health endpoint should report database `configured=true / healthy=true / schemaReady=true` once the connection and schema are correct.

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

The endpoint checks database connectivity/schema readiness and reports whether Blob and Neon AI Gateway are configured. It does not expose secret values and does not make a live model-generation request.

## 8. Production checklist

- Neon database provisioned and connected
- `db/schema.sql` applied successfully
- `DATABASE_URL` configured in Production and Preview
- Private Vercel Blob store connected
- Blob token/OIDC configured
- Neon AI Gateway base URL and token configured
- AI model ID verified against the Neon catalog
- Real authentication enabled
- Administrator recovery email sender verified and delivery tested
- Workspace authorization enabled on all protected APIs
- GitHub CI production build passing
- Current `main` commit deployed to Vercel Production
- Preview auth, player creation, shortlist, notes, reports and profile-picture handling tested before public launch
