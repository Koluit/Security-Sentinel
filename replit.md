# Security Sentinel

Open-source security monitoring hub for Workday tenants: syncs sign-ons, activity logging, security group and integration data, runs detection rules, and raises alerts. Public docs live in README.md; this file is notes for the Replit Agent.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- API routes: `artifacts/api-server/src/routes/sentinel.ts`
- Detection rules: `artifacts/api-server/src/lib/sync-engine.ts`
- Prebuilt Workday endpoints: `artifacts/api-server/src/lib/prebuilt-endpoints.ts`
- API contract (source of truth): `lib/api-spec/openapi.yaml`
- DB schema: `lib/db/src/schema/sentinel.ts`
- Web app: `artifacts/security-sentinel/src`

## Architecture decisions

- All records live in one `sentinel_records` table keyed by `kind`, with JSONB data.
- Tenant, Slack and LLM credentials are encrypted with AES-256-GCM using `SENTINEL_ENCRYPTION_KEY`.
- Outbound request hosts are resolved and private or reserved IPs are blocked (SSRF guard).
- Workday access is read-only by design; built-in sources only call Get operations.

## Product

See the Features section of README.md.

## User preferences

- This repo is public under Apache 2.0. Never commit real tenant data, credentials or employee screenshots.
- Avoid using "Workday" in product names (trademark).

## Gotchas

- The web app build fails unless `PORT` and `BASE_PATH` are set.
- Off-hours detection uses UTC.
- `scripts/invite-admin.mjs` only runs in the Replit dev workspace.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
