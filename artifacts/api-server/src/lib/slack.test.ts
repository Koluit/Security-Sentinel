import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildAlertBlockKit,
  describeSlackError,
  isValidBotTokenFormat,
  meetsMinSeverity,
  resolveSlackDestination,
  sendSlackAlertMessage,
  sendSlackTestMessage,
  validateSlackBotToken,
  type SafeRequestFn,
  type SlackAlertPayload,
} from "./slack";

type RecordedCall = {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

function createMockRequest(
  handler: (call: RecordedCall) => Promise<{ status: number; body: string; headers?: Record<string, string> }> | { status: number; body: string; headers?: Record<string, string> },
) {
  const calls: RecordedCall[] = [];
  const requestFn: SafeRequestFn = async (url, options) => {
    const call: RecordedCall = {
      url,
      method: options?.method,
      headers: options?.headers,
      body: options?.body,
    };
    calls.push(call);
    const res = await handler(call);
    return { status: res.status, body: res.body, headers: res.headers ?? {} };
  };
  return { calls, requestFn };
}

const sampleAlert: SlackAlertPayload = {
  id: "alt-123",
  severity: "Critical",
  rule: "Privileged group membership changed",
  user: "a.patel@northstar.example",
  status: "New",
  count: 2,
  firstSeen: "2026-12-10T10:00:00.000Z",
  lastSeen: "2026-12-10T11:30:00.000Z",
  evidence: [
    "Added to Tenant Security Administrator",
    "Initiated by m.roberts@northstar.example",
    "Production tenant",
    "IP 198.51.100.22",
    "Fifth line should be omitted",
  ],
};

describe("Slack helper utilities", () => {
  it("evaluates severity thresholds accurately", () => {
    assert.equal(meetsMinSeverity("Critical", "Critical"), true);
    assert.equal(meetsMinSeverity("Critical", "High"), true);
    assert.equal(meetsMinSeverity("High", "Critical"), false);
    assert.equal(meetsMinSeverity("High", "High"), true);
    assert.equal(meetsMinSeverity("Medium", "High"), false);
    assert.equal(meetsMinSeverity("Medium", "Medium"), true);
    assert.equal(meetsMinSeverity("Low", "Medium"), false);
    assert.equal(meetsMinSeverity("Info", "Info"), true);
    assert.equal(meetsMinSeverity("Unknown", "Low"), false);
    assert.equal(meetsMinSeverity("Unknown", "Info"), true);
  });

  it("validates xoxb- bot token format", () => {
    assert.equal(isValidBotTokenFormat("xoxb-1234567890-abcdef"), true);
    assert.equal(isValidBotTokenFormat("  xoxb-1234567890  "), true);
    assert.equal(isValidBotTokenFormat("xoxp-1234567890-abcdef"), false);
    assert.equal(isValidBotTokenFormat("xoxb-short"), false);
    assert.equal(isValidBotTokenFormat(""), false);
  });

  it("maps known and unknown Slack API error codes to clear messages", () => {
    assert.match(describeSlackError("invalid_auth"), /Invalid Slack Bot Token/i);
    assert.match(describeSlackError("not_authed"), /Invalid Slack Bot Token/i);
    assert.match(describeSlackError("token_revoked"), /inactive or has been revoked/i);
    assert.match(describeSlackError("account_inactive"), /inactive or has been revoked/i);
    assert.match(describeSlackError("channel_not_found"), /channel not found/i);
    assert.match(describeSlackError("not_in_channel"), /not in that channel/i);
    assert.match(describeSlackError("is_archived"), /archived/i);
    assert.match(describeSlackError("users_not_found"), /No Slack user was found/i);
    assert.match(describeSlackError("user_not_found"), /No Slack user was found/i);
    assert.match(describeSlackError("missing_scope", "users:read.email"), /missing required scope: users:read\.email/i);
    assert.match(describeSlackError("missing_scope"), /missing a required OAuth scope/i);
    assert.match(describeSlackError("cant_dm_bot"), /bot user/i);
    assert.match(describeSlackError("invalid_arguments"), /rejected the request arguments/i);
    assert.match(describeSlackError("rate_limited"), /rate-limited/i);
    assert.equal(describeSlackError("internal_error"), "Slack API error: internal_error");
  });

  it("builds Block Kit payload with truncated header, max 4 evidence items, note, and context", () => {
    const longRule = "R".repeat(200);
    const { text, blocks } = buildAlertBlockKit(
      "Northstar Prod",
      { ...sampleAlert, rule: longRule, lastSeen: "not-a-date" },
      { note: "Escalate to IAM lead", sentBy: "user_analyst_1" },
    );

    assert.match(text, /^\[CRITICAL\] R+… — Northstar Prod \(a\.patel@northstar\.example\)$/);
    const headerBlock = blocks[0] as { type: string; text: { text: string } };
    assert.equal(headerBlock.type, "header");
    assert.equal(headerBlock.text.text.length, 148);

    const fieldsBlock = blocks[1] as { type: string; fields: Array<{ text: string }> };
    assert.ok(fieldsBlock.fields.some((f) => f.text.includes("not-a-date")));

    const evidenceBlock = blocks[2] as { type: string; text: { text: string } };
    assert.match(evidenceBlock.text.text, /IP 198\.51\.100\.22/);
    assert.doesNotMatch(evidenceBlock.text.text, /Fifth line should be omitted/);

    const noteBlock = blocks[3] as { type: string; text: { text: string } };
    assert.match(noteBlock.text.text, /Escalate to IAM lead/);

    const contextBlock = blocks[4] as { type: string; elements: Array<{ text: string }> };
    assert.match(contextBlock.elements[0].text, /Dispatched by user_analyst_1/);
    assert.match(contextBlock.elements[0].text, /alt-123/);
  });
});

describe("validateSlackBotToken (auth.test)", () => {
  it("calls auth.test with Bearer token and returns workspace and bot user", async () => {
    const { calls, requestFn } = createMockRequest(() => ({
      status: 200,
      body: JSON.stringify({ ok: true, team: "Northstar SecOps", user: "sentinel_bot" }),
    }));

    const result = await validateSlackBotToken(requestFn, "  xoxb-valid-token-123  ");
    assert.deepEqual(result, { workspaceName: "Northstar SecOps", botUser: "sentinel_bot" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://slack.com/api/auth.test");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].headers?.authorization, "Bearer xoxb-valid-token-123");
  });

  it("rejects malformed token format without making a network request", async () => {
    const { calls, requestFn } = createMockRequest(() => ({
      status: 200,
      body: JSON.stringify({ ok: true }),
    }));

    await assert.rejects(
      () => validateSlackBotToken(requestFn, "xoxp-not-a-bot-token"),
      /must start with xoxb-/i,
    );
    assert.equal(calls.length, 0);
  });

  it("maps Slack auth.test error responses, non-2xx HTTP status, and invalid JSON", async () => {
    const invalidAuth = createMockRequest(() => ({
      status: 200,
      body: JSON.stringify({ ok: false, error: "invalid_auth" }),
    }));
    await assert.rejects(
      () => validateSlackBotToken(invalidAuth.requestFn, "xoxb-invalid-token-123"),
      /Invalid Slack Bot Token/i,
    );

    const missingScope = createMockRequest(() => ({
      status: 200,
      body: JSON.stringify({ ok: false, error: "missing_scope", needed: "chat:write" }),
    }));
    await assert.rejects(
      () => validateSlackBotToken(missingScope.requestFn, "xoxb-missing-scope-123"),
      /missing required scope: chat:write/i,
    );

    const httpError = createMockRequest(() => ({
      status: 503,
      body: "Service Unavailable",
    }));
    await assert.rejects(
      () => validateSlackBotToken(httpError.requestFn, "xoxb-http-error-123"),
      /HTTP 503/,
    );

    const badJson = createMockRequest(() => ({
      status: 200,
      body: "<html>not json</html>",
    }));
    await assert.rejects(
      () => validateSlackBotToken(badJson.requestFn, "xoxb-bad-json-123"),
      /unreadable response/i,
    );
  });
});

describe("resolveSlackDestination", () => {
  it("returns channel IDs and DM channel IDs directly without API calls", async () => {
    const { calls, requestFn } = createMockRequest(() => ({
      status: 200,
      body: JSON.stringify({ ok: true }),
    }));

    const chan = await resolveSlackDestination(requestFn, "xoxb-token-123456", "channel", "  C0123456789  ");
    assert.deepEqual(chan, { channelId: "C0123456789", normalizedTarget: "C0123456789" });

    const dm = await resolveSlackDestination(requestFn, "xoxb-token-123456", "user", "D0123456789");
    assert.deepEqual(dm, { channelId: "D0123456789", normalizedTarget: "D0123456789" });
    assert.equal(calls.length, 0);
  });

  it("rejects empty targets with target-specific guidance", async () => {
    const { requestFn } = createMockRequest(() => ({ status: 200, body: "{}" }));
    await assert.rejects(
      () => resolveSlackDestination(requestFn, "xoxb-token-123456", "channel", "   "),
      /channel ID or #channel-name is required/i,
    );
    await assert.rejects(
      () => resolveSlackDestination(requestFn, "xoxb-token-123456", "user", ""),
      /User ID or email address is required/i,
    );
  });

  it("resolves email addresses via users.lookupByEmail followed by conversations.open", async () => {
    const { calls, requestFn } = createMockRequest((call) => {
      if (call.url.startsWith("https://slack.com/api/users.lookupByEmail")) {
        return {
          status: 200,
          body: JSON.stringify({ ok: true, user: { id: "U987654321" } }),
        };
      }
      if (call.url === "https://slack.com/api/conversations.open") {
        return {
          status: 200,
          body: JSON.stringify({ ok: true, channel: { id: "D999888777" } }),
        };
      }
      throw new Error(`Unexpected URL: ${call.url}`);
    });

    const resolved = await resolveSlackDestination(
      requestFn,
      "xoxb-token-123456",
      "user",
      "analyst@northstar.example",
    );

    assert.deepEqual(resolved, {
      channelId: "D999888777",
      normalizedTarget: "analyst@northstar.example",
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].method, "GET");
    assert.equal(
      calls[0].url,
      "https://slack.com/api/users.lookupByEmail?email=analyst%40northstar.example",
    );
    assert.equal(calls[1].method, "POST");
    assert.equal(calls[1].url, "https://slack.com/api/conversations.open");
    assert.deepEqual(JSON.parse(calls[1].body ?? "{}"), { users: "U987654321" });
  });

  it("opens a DM directly for a Slack User ID and handles lookup/open errors", async () => {
    const { calls, requestFn } = createMockRequest(() => ({
      status: 200,
      body: JSON.stringify({ ok: true, channel: { id: "D111222333" } }),
    }));

    const resolved = await resolveSlackDestination(requestFn, "xoxb-token-123456", "user", "U12345678");
    assert.deepEqual(resolved, { channelId: "D111222333", normalizedTarget: "U12345678" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://slack.com/api/conversations.open");

    const notFound = createMockRequest(() => ({
      status: 200,
      body: JSON.stringify({ ok: false, error: "users_not_found" }),
    }));
    await assert.rejects(
      () => resolveSlackDestination(notFound.requestFn, "xoxb-token-123456", "user", "missing@northstar.example"),
      /No Slack user was found/i,
    );

    const missingChannel = createMockRequest(() => ({
      status: 200,
      body: JSON.stringify({ ok: true, channel: {} }),
    }));
    await assert.rejects(
      () => resolveSlackDestination(missingChannel.requestFn, "xoxb-token-123456", "user", "U12345678"),
      /Could not open a direct message channel/i,
    );
  });
});

describe("sendSlackTestMessage and sendSlackAlertMessage", () => {
  it("runs auth.test + chat.postMessage for channel test delivery", async () => {
    const { calls, requestFn } = createMockRequest((call) => {
      if (call.url === "https://slack.com/api/auth.test") {
        return { status: 200, body: JSON.stringify({ ok: true, team: "SecOps HQ", user: "sentinel" }) };
      }
      if (call.url === "https://slack.com/api/chat.postMessage") {
        return { status: 200, body: JSON.stringify({ ok: true, channel: "C01SECOPS", ts: "1733999000.000100" }) };
      }
      throw new Error(`Unexpected URL: ${call.url}`);
    });

    const outcome = await sendSlackTestMessage(requestFn, {
      botToken: "xoxb-test-token-12345",
      tenantName: "Northstar Prod",
      targetType: "channel",
      target: "#sec-alerts",
    });

    assert.equal(outcome.ok, true);
    assert.equal(outcome.workspaceName, "SecOps HQ");
    assert.equal(outcome.botUser, "sentinel");
    assert.equal(outcome.resolvedChannel, "C01SECOPS");
    assert.equal(outcome.messageTs, "1733999000.000100");
    assert.equal(outcome.error, null);
    assert.equal(calls.length, 2);

    const postBody = JSON.parse(calls[1].body ?? "{}") as Record<string, unknown>;
    assert.equal(postBody.channel, "#sec-alerts");
    assert.equal(postBody.unfurl_links, false);
    assert.equal(postBody.unfurl_media, false);
    assert.ok(Array.isArray(postBody.blocks));
  });

  it("posts an alert to an email DM destination and maps Slack errors cleanly", async () => {
    const { calls, requestFn } = createMockRequest((call) => {
      if (call.url.startsWith("https://slack.com/api/users.lookupByEmail")) {
        return { status: 200, body: JSON.stringify({ ok: true, user: { id: "U555111" } }) };
      }
      if (call.url === "https://slack.com/api/conversations.open") {
        return { status: 200, body: JSON.stringify({ ok: true, channel: { id: "D555111" } }) };
      }
      if (call.url === "https://slack.com/api/chat.postMessage") {
        return { status: 200, body: JSON.stringify({ ok: true, channel: "D555111", ts: "1733999111.000200" }) };
      }
      throw new Error(`Unexpected URL: ${call.url}`);
    });

    const okOutcome = await sendSlackAlertMessage(requestFn, {
      botToken: "xoxb-alert-token-12345",
      tenantName: "Northstar Prod",
      targetType: "user",
      target: "oncall@northstar.example",
      alert: sampleAlert,
      note: "Please verify with IT",
      sentBy: "user_admin_1",
    });

    assert.equal(okOutcome.ok, true);
    assert.equal(okOutcome.resolvedChannel, "D555111");
    assert.equal(okOutcome.messageTs, "1733999111.000200");
    assert.equal(calls.length, 3);

    const failing = createMockRequest(() => ({
      status: 200,
      body: JSON.stringify({ ok: false, error: "not_in_channel" }),
    }));
    const failOutcome = await sendSlackAlertMessage(failing.requestFn, {
      botToken: "xoxb-alert-token-12345",
      tenantName: "Northstar Prod",
      targetType: "channel",
      target: "C01PRIVATE",
      alert: sampleAlert,
    });
    assert.equal(failOutcome.ok, false);
    assert.match(failOutcome.error ?? "", /not in that channel/i);
    assert.equal(failOutcome.resolvedChannel, null);

    const networkFail = createMockRequest(async () => {
      throw new Error("connect ECONNREFUSED 198.51.100.1:443");
    });
    const networkOutcome = await sendSlackAlertMessage(networkFail.requestFn, {
      botToken: "xoxb-alert-token-12345",
      tenantName: "Northstar Prod",
      targetType: "channel",
      target: "C01SECOPS",
      alert: sampleAlert,
    });
    assert.equal(networkOutcome.ok, false);
    assert.match(networkOutcome.error ?? "", /ECONNREFUSED/);
  });
});
