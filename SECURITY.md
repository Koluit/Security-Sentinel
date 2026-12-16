# Security policy

Security Sentinel handles credentials for Workday tenants, so we take
vulnerability reports seriously.

## Reporting a vulnerability

**Please do not open a public GitHub issue for security problems.**

Instead, report it privately through GitHub:
**Security** tab > **Report a vulnerability** on this repository.

<!-- TODO: optionally add a security contact email, e.g. security@koluit.com -->

Please include:

- What you found and where (file, endpoint or screen)
- Steps to reproduce
- The impact you believe it has

We aim to acknowledge reports within 3 business days and to share a fix plan
within 14 days. We will credit you in the release notes unless you prefer
otherwise.

## Scope

In scope: this repository's code, including credential storage, authentication
and authorization, the Workday, Slack and LLM connectors, and the request
safeguards for custom data sources.

Out of scope: Workday itself, Clerk, Slack or LLM provider services, and
deployments you run yourself (though misconfiguration that our docs encourage
is in scope).

## Supported versions

Security fixes are made on the `main` branch. Please run the latest version.

## Hardening tips for operators

- Use a dedicated, **read-only** Integration System User.
- Set a long, random `SENTINEL_ENCRYPTION_KEY` and store it in a secrets manager.
- Restrict who can sign in, and give most users the Viewer or Analyst role.
- Rotate the Workday API client secret and refresh token on a schedule.
