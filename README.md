# Security Sentinel

**Free, open-source security monitoring for your Workday tenant.**

Security Sentinel connects to your Workday tenant, pulls the security signals
that matter (sign-ons, user activity, security group membership, integration
events), and alerts you when something looks wrong. Think of it as a smoke
detector for your HR system.

Built by [Koluit](https://koluit.com). Licensed under [Apache 2.0](LICENSE).

> Security Sentinel is an independent project and is not affiliated with,
> endorsed by or sponsored by Workday, Inc.

> [!IMPORTANT]
> **This is an early-stage MVP**, built to give teams a starting point for
> monitoring their tenant. It is provided as is, without warranty (see the
> [LICENSE](LICENSE)). Before you connect it to a production tenant, do your own
> vetting and security review: read the code, test it in a sandbox or
> implementation tenant, give it read-only access only, and confirm it meets your
> organization's security and compliance requirements.

![Overview dashboard](docs/screenshots/overview.png)

| Alerts | Recommendations |
| --- | --- |
| ![Alerts](docs/screenshots/alerts.png) | ![Recommendations](docs/screenshots/recommendations.png) |

![Detection rules](docs/screenshots/rules.png)

## Features

- **Tenant connections.** Connect one or more Workday tenants with an OAuth API
  client (recommended) or an Integration System User. Credentials are encrypted
  at rest with AES-256-GCM.
- **Built-in data sources.** One click to add any of these:
  - Privacy v1 user activity logging (REST)
  - Workday account sign-ons and unidentified (failed) sign-ons (SOAP, Identity Management)
  - Security group members by group, and assignments by user (SOAP, Human Resources)
  - Integration events (SOAP, Integrations)
- **Custom reports.** Add any report-as-a-service (RaaS) report as a data
  source and map its fields.
- **Detection rules.** Eight rules ship enabled, each with a tunable threshold
  and time window (see [Detection rules](#detection-rules)).
- **Alerts and recommendations.** Severity, owner, status and evidence for every
  alert, plus remediation recommendations.
- **Slack notifications (coming soon).** Send alerts above a chosen severity to a channel or user.
- **AI security assistant (coming soon).** Bring your own OpenAI, Anthropic or Gemini API key
  and ask questions about your tenant's security data in plain English.
- **Customizable overview dashboard** and **role-based access** (Admin, Analyst, Viewer).
- **Demo tenant** with sample data, so you can explore before connecting a real tenant.

## Detection rules

| Rule | Default severity | Default trigger |
| --- | --- | --- |
| Security policy or privileged group activity | Critical | 1 event per user in 24h |
| Repeated sensitive data access | High | 3 sensitive tasks per user in 24h |
| High-volume user activity | High | 40 tasks per user in 24h |
| Multiple source IPs for one user | High | 3 distinct IPs per user in 24h |
| Repeated failed or unidentified sign-ons | High | 3 failures per user in 24h |
| Integration execution failures | High | 1 failed integration event in 24h |
| Off-hours tenant activity | Medium | 5 events per user outside 06:00 to 20:00 UTC in 24h |
| Data source sync failure or permission gap | Medium | 1 failed data source in 24h |

Thresholds, windows and on/off state are editable per tenant on the Rules page.
Rule logic lives in [`artifacts/api-server/src/lib/sync-engine.ts`](artifacts/api-server/src/lib/sync-engine.ts).

**Known limitation:** off-hours detection uses UTC, not your company's time zone.

## How it works

```
Workday tenant ──(REST / SOAP, read-only)──> API server ──> PostgreSQL
                                                │
                                   rules engine ┤──> alerts ──> Slack
                                                │
                                   web app <────┘<── AI assistant (your LLM key)
```

- **`artifacts/api-server`**: Express 5 API. Syncs data from Workday, runs
  rules, stores everything in PostgreSQL, sends Slack messages.
- **`artifacts/security-sentinel`**: React and Vite web app.
- **`lib/api-spec`**: OpenAPI spec, the source of truth for the API. Client
  hooks and Zod schemas are generated from it.
- **`lib/db`**: Drizzle ORM schema.

## Workday setup

Security Sentinel only needs to **read** from Workday. Give it the least access
that works.

1. **Create an Integration System User (ISU)** dedicated to Security Sentinel,
   and put it in an integration system security group.
2. **Grant read-only (Get/View) access** to the domains behind the data sources
   you plan to use. These typically include:
   - User activity logging (needed for the Privacy API source)
   - Workday account sign-ons and unidentified sign-ons
   - Security group membership and security configuration
   - Integration events
   - Any domains used by custom RaaS reports you add

   Domain names vary by Workday release and tenant setup. Confirm them with your
   security administrator. Do **not** grant Put/Modify permissions.
3. **Activate pending security policy changes.**
4. **Register an API client** (for OAuth) tied to the ISU and generate a
   refresh token. The Privacy v1 activity logging source requires OAuth; the
   SOAP sources also accept ISU username and password.
5. In Security Sentinel, add the tenant (host, tenant name, credentials) and
   click **Test connection**.

Custom data sources can send any web service request you configure. With a
read-only ISU, write requests will fail. That is the point.

## Running it

### On Replit (easiest)

This project was built on Replit and runs there with no extra setup:

1. Import the repo into Replit.
2. Add a PostgreSQL database (sets `DATABASE_URL`).
3. Set the secrets listed under [Environment variables](#environment-variables).
4. Enable Replit Auth (Clerk) from the Auth pane.
5. Press **Run**.

### Self-hosting

Self-hosting works but is less polished. You will need:

- Node.js 24 and pnpm
- PostgreSQL
- Your own [Clerk](https://clerk.com) application for sign-in (publishable and secret keys)
- A reverse proxy that serves the web app at `/` and the API at `/api` on the same origin

```bash
pnpm install
pnpm --filter @workspace/db run push          # create database tables
PORT=5173 BASE_PATH=/ pnpm run build          # typecheck and build everything (the web build needs PORT and BASE_PATH set)

# API server
PORT=8080 NODE_ENV=production node artifacts/api-server/dist/index.mjs

# Web app (serve the built files from artifacts/security-sentinel/dist, or run the dev server)
PORT=5173 BASE_PATH=/ pnpm --filter @workspace/security-sentinel run dev
```

The production Clerk proxy (`/api/__clerk`) is designed for Replit deployments.
If you host elsewhere, you may need to point Clerk at your own domain instead.
Improvements to self-hosting are very welcome.

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `SENTINEL_ENCRYPTION_KEY` | Yes | Secret used to encrypt stored credentials (use a long random value, and keep it safe: losing it means re-entering all credentials) |
| `CLERK_SECRET_KEY` | Yes | Clerk server key |
| `CLERK_PUBLISHABLE_KEY` / `VITE_CLERK_PUBLISHABLE_KEY` | Yes | Clerk publishable key (server and web app) |
| `VITE_CLERK_PROXY_URL` | No | Clerk proxy URL, if you use one |
| `PORT` | Yes | Port for each service |
| `BASE_PATH` | Yes (web app) | Base path the web app is served from, usually `/` |
| `LOG_LEVEL` | No | Log level for the API server |

### First admin

Sign in once, then run:

```bash
node artifacts/api-server/scripts/invite-admin.mjs you@yourcompany.com
```

The script currently expects the Replit development workspace. On other hosts,
adjust the `REPLIT_DEV_DOMAIN` check.

## Development

```bash
pnpm --filter @workspace/api-server run dev        # API server
pnpm --filter @workspace/api-server run test       # API tests
pnpm run typecheck                                 # typecheck all packages
pnpm --filter @workspace/api-spec run codegen      # regenerate client and schemas after editing openapi.yaml
```

## Security

Found a vulnerability? Please report it privately. See [SECURITY.md](SECURITY.md).

## Contributing

New detection rules, data sources and self-hosting fixes are all welcome. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## Need help?

Security Sentinel is free to use. If you'd like help with setup, rule tuning,
custom detections, managed hosting or a Workday security review,
[Koluit](https://koluit.com) can help.

More how-to guides and support resources are coming in the next few weeks,
covering setup, Workday security configuration and rule tuning. Watch this repo
to get notified as they're added.

## License

Copyright 2026 Koluit LLC. Licensed under the [Apache License, Version 2.0](LICENSE).
See [NOTICE](NOTICE) for attribution and trademark details.
