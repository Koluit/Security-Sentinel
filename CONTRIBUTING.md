# Contributing to Security Sentinel

Thanks for helping make Workday security monitoring better for everyone.
The most useful contributions are:

- **New detection rules** for risks you have seen in real tenants
- **New data sources** (Workday web services or report templates)
- **Self-hosting improvements** so it runs well outside Replit
- Bug fixes, tests and documentation

## Ground rules

- **Never commit real tenant data, credentials or screenshots** that show
  employee information. Use the Demo Tenant or made-up data.
- Security Sentinel must stay **read-only** toward Workday. Built-in data
  sources only use Get operations.
- Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Getting set up

See [Running it](README.md#running-it) in the README. Before opening a pull request:

```bash
pnpm run typecheck
pnpm --filter @workspace/api-server run test
```

If you change `lib/api-spec/openapi.yaml`, regenerate the client and schemas:

```bash
pnpm --filter @workspace/api-spec run codegen
```

## Adding a detection rule

Rules live in [`artifacts/api-server/src/lib/sync-engine.ts`](artifacts/api-server/src/lib/sync-engine.ts).

1. **Add a template** to `DEFAULT_RULE_TEMPLATES` with a unique `key`, a clear
   `name` and `description`, a default `severity`, the `source` it reads, and
   sensible `threshold` and `windowHours` defaults.
2. **Add the logic** as a new `else if (rule.key === "your_key")` branch in the
   rule evaluation loop. Work from the `windowed` events (already limited to the
   rule's time window), group them as needed, and call `makeAlert(...)` when the
   threshold is met. Include short, readable evidence lines.
3. **Add a test** that feeds sample events in and checks an alert comes out
   (and that a below-threshold case does not).
4. **Describe it in the PR:** what attack or mistake it catches, the Workday
   data it needs, and how you picked the default threshold.

Keep false positives in mind. A rule that fires every day gets turned off.

## Adding a built-in data source

Prebuilt endpoints are defined in
[`artifacts/api-server/src/lib/prebuilt-endpoints.ts`](artifacts/api-server/src/lib/prebuilt-endpoints.ts).
Add an entry to `PREBUILT_ENDPOINTS` with the protocol, service, operation and
response element, and list the Workday domain permissions it needs in your PR.

## Pull requests

- Keep each PR focused on one change.
- Explain the why, not just the what.
- By submitting a contribution, you agree it is licensed under the
  [Apache License 2.0](LICENSE), as described in Section 5 of the license.
