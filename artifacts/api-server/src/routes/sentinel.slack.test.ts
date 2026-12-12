import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import type { SafeRequestFn } from "../lib/slack";
import {
  createSentinelRouter,
  type SentinelRecordStore,
  type SentinelRole,
} from "./sentinel";

type Json = Record<string, unknown>;

type RecordedHttpCall = {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

class InMemorySentinelStore implements SentinelRecordStore {
  readonly records = new Map<string, { kind: string; id: string; tenantId: string | null; data: Json }>();

  async saveRecord(kind: string, id: string, tenantId: string | null, data: Json): Promise<void> {
    this.records.set(id, { kind, id, tenantId, data: structuredClone(data) });
  }

  async readRecords(kind: string, tenantId?: string): Promise<Json[]> {
    const output: Json[] = [];
    for (const row of this.records.values()) {
      if (row.kind !== kind) continue;
      if (tenantId !== undefined && row.tenantId !== tenantId) continue;
      output.push(structuredClone(row.data));
    }
    return output;
  }

  async readRecord(kind: string, id: string): Promise<Json | undefined> {
    const row = this.records.get(id);
    if (!row || row.kind !== kind) return undefined;
    return structuredClone(row.data);
  }

  async deleteRecord(kind: string, id: string): Promise<void> {
    const row = this.records.get(id);
    if (row && row.kind === kind) {
      this.records.delete(id);
    }
  }

  async listReportRows(tenantId: string): Promise<Array<{ id: string; data: Json }>> {
    const output: Array<{ id: string; data: Json }> = [];
    for (const row of this.records.values()) {
      if (row.kind === "report" && row.tenantId === tenantId) {
        output.push({ id: row.id, data: structuredClone(row.data) });
      }
    }
    return output;
  }
}

type TestHarness = {
  baseUrl: string;
  host: string;
  store: InMemorySentinelStore;
  httpCalls: RecordedHttpCall[];
  setHttpHandler: (
    handler: (call: RecordedHttpCall) => Promise<{ status: number; body: string; headers?: Record<string, string> }> | { status: number; body: string; headers?: Record<string, string> },
  ) => void;
  request: (
    path: string,
    options?: {
      method?: string;
      userId?: string | null;
      body?: unknown;
      origin?: string | null;
    },
  ) => Promise<{ status: number; json: Json }>;
  close: () => Promise<void>;
};

async function createTestHarness(users: Record<string, { role: SentinelRole; tenantIds: string[] }>): Promise<TestHarness> {
  const store = new InMemorySentinelStore();
  for (const [userId, config] of Object.entries(users)) {
    await store.saveRecord("member", `member-${userId}`, null, {
      id: `member-${userId}`,
      userId,
      role: config.role,
      tenantIds: config.tenantIds,
    });
  }

  const httpCalls: RecordedHttpCall[] = [];
  let httpHandler: (
    call: RecordedHttpCall,
  ) => Promise<{ status: number; body: string; headers?: Record<string, string> }> | { status: number; body: string; headers?: Record<string, string> } =
    () => ({ status: 200, body: JSON.stringify({ ok: true }) });

  const requestFn: SafeRequestFn = async (url, options) => {
    const call: RecordedHttpCall = {
      url,
      method: options?.method,
      headers: options?.headers,
      body: options?.body,
    };
    httpCalls.push(call);
    const res = await httpHandler(call);
    return { status: res.status, body: res.body, headers: res.headers ?? {} };
  };

  const router = createSentinelRouter({
    store,
    requestFn,
    getAuth: (req) => {
      const header = req.header("x-test-user");
      return { userId: header && header !== "none" ? header : null };
    },
    ensureUserRole: async (userId) => users[userId]?.role ?? "Viewer",
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    // Provide a silent pino-compatible logger stub for route error logging
    (req as unknown as { log: { error: () => void; warn: () => void; info: () => void } }).log = {
      error: () => {},
      warn: () => {},
      info: () => {},
    };
    next();
  });
  app.use("/api", router);

  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  const host = `127.0.0.1:${address.port}`;
  const baseUrl = `http://${host}`;

  return {
    baseUrl,
    host,
    store,
    httpCalls,
    setHttpHandler: (fn) => {
      httpHandler = fn;
    },
    request: async (path, options = {}) => {
      const method = options.method ?? "GET";
      const headers: Record<string, string> = {};
      if (options.userId !== null) {
        headers["x-test-user"] = options.userId ?? "admin-1";
      }
      if (options.body !== undefined) {
        headers["content-type"] = "application/json";
      }
      if (options.origin !== null && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        headers["origin"] = options.origin ?? baseUrl;
      }
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
      const json = (await res.json()) as Json;
      return { status: res.status, json };
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

const originalEncryptionKey = process.env.SENTINEL_ENCRYPTION_KEY;

before(() => {
  process.env.SENTINEL_ENCRYPTION_KEY = "unit-test-sentinel-encryption-key-32bytes!";
});

after(() => {
  if (originalEncryptionKey === undefined) {
    delete process.env.SENTINEL_ENCRYPTION_KEY;
  } else {
    process.env.SENTINEL_ENCRYPTION_KEY = originalEncryptionKey;
  }
});

describe("Slack integration route authorization, secret retention, dispatch, and tenant isolation", () => {
  let harness: TestHarness;

  beforeEach(async () => {
    process.env.SENTINEL_ENCRYPTION_KEY = "unit-test-sentinel-encryption-key-32bytes!";
    harness = await createTestHarness({
      "admin-1": { role: "Admin", tenantIds: ["demo", "tenant-a", "tenant-b"] },
      "analyst-1": { role: "Analyst", tenantIds: ["demo", "tenant-a", "tenant-b"] },
      "viewer-demo": { role: "Viewer", tenantIds: ["demo"] },
    });

    // Seed two live tenants and tenant-scoped alerts
    await harness.store.saveRecord("tenant", "tenant-tenant-a", "tenant-a", {
      id: "tenant-a",
      name: "Tenant Alpha",
      tenantId: "alpha_prod",
      host: "wd2-impl-services1.workday.com",
      restBaseUrl: "https://wd2-impl-services1.workday.com",
      demo: false,
      connectionConfigured: true,
      connectionCipher: null,
    });
    await harness.store.saveRecord("tenant", "tenant-tenant-b", "tenant-b", {
      id: "tenant-b",
      name: "Tenant Beta",
      tenantId: "beta_prod",
      host: "wd3-impl-services1.workday.com",
      restBaseUrl: "https://wd3-impl-services1.workday.com",
      demo: false,
      connectionConfigured: true,
      connectionCipher: null,
    });
    await harness.store.saveRecord("alert", "alt-a-1", "tenant-a", {
      id: "alt-a-1",
      tenantId: "tenant-a",
      severity: "Critical",
      rule: "Privileged group membership changed",
      user: "alice@alpha.example",
      firstSeen: "2026-12-10T09:00:00.000Z",
      lastSeen: "2026-12-10T09:15:00.000Z",
      count: 1,
      status: "New",
      assignee: null,
      notes: "",
      evidence: ["Added to Security Admin"],
    });
    await harness.store.saveRecord("alert", "alt-b-1", "tenant-b", {
      id: "alt-b-1",
      tenantId: "tenant-b",
      severity: "High",
      rule: "Repeated sensitive data access",
      user: "bob@beta.example",
      firstSeen: "2026-12-10T10:00:00.000Z",
      lastSeen: "2026-12-10T10:15:00.000Z",
      count: 4,
      status: "New",
      assignee: null,
      notes: "",
      evidence: ["4 compensation reads"],
    });
  });

  it("enforces Admin-only configuration writes and origin validation", async () => {
    try {
      const payload = {
        tenantId: "tenant-a",
        botToken: "xoxb-alpha-secret-token-1",
        targetType: "channel",
        target: "C01ALPHA",
        autoNotify: true,
        minSeverity: "High",
      };

      // Unauthenticated request rejected
      const unauth = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: null,
        body: payload,
      });
      assert.equal(unauth.status, 401);

      // Missing/bad origin rejected on mutating request
      const badOrigin = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: payload,
        origin: "https://evil.example",
      });
      assert.equal(badOrigin.status, 403);

      // Viewer and Analyst cannot write Slack configuration
      const viewerPut = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "viewer-demo",
        body: payload,
      });
      assert.equal(viewerPut.status, 403);

      const analystPut = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "analyst-1",
        body: payload,
      });
      assert.equal(analystPut.status, 403);

      // Admin can save Slack configuration
      const adminPut = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: payload,
      });
      assert.equal(adminPut.status, 200);
      assert.equal(adminPut.json.configured, true);
      assert.equal(adminPut.json.hasBotToken, true);
      assert.equal(adminPut.json.target, "C01ALPHA");
      assert.equal("tokenCipher" in adminPut.json, false);
      assert.equal("botToken" in adminPut.json, false);

      // Verify stored token is encrypted, never plaintext
      const stored = await harness.store.readRecord("slack_integration", "slack-tenant-a");
      assert.ok(stored);
      assert.equal(typeof stored.tokenCipher, "string");
      assert.doesNotMatch(String(stored.tokenCipher), /xoxb-alpha-secret-token-1/);

      // Viewer and Analyst cannot delete Slack configuration
      const viewerDel = await harness.request("/api/sentinel/integrations/slack?tenantId=tenant-a", {
        method: "DELETE",
        userId: "viewer-demo",
      });
      assert.equal(viewerDel.status, 403);

      const analystDel = await harness.request("/api/sentinel/integrations/slack?tenantId=tenant-a", {
        method: "DELETE",
        userId: "analyst-1",
      });
      assert.equal(analystDel.status, 403);

      // Admin can delete Slack configuration
      const adminDel = await harness.request("/api/sentinel/integrations/slack?tenantId=tenant-a", {
        method: "DELETE",
        userId: "admin-1",
      });
      assert.equal(adminDel.status, 200);
      assert.equal(adminDel.json.deleted, true);
      assert.equal(await harness.store.readRecord("slack_integration", "slack-tenant-a"), undefined);
    } finally {
      await harness.close();
    }
  });

  it("retains the encrypted bot token on blank-retain edits and rotates it when a new token is supplied", async () => {
    try {
      harness.setHttpHandler((call) => {
        if (call.url === "https://slack.com/api/chat.postMessage") {
          return { status: 200, body: JSON.stringify({ ok: true, channel: "C02UPDATED", ts: "1733999200.000100" }) };
        }
        return { status: 200, body: JSON.stringify({ ok: true }) };
      });

      // First save without token fails
      const missingInitial = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId: "tenant-a",
          botToken: "",
          targetType: "channel",
          target: "C01ALPHA",
          autoNotify: true,
          minSeverity: "High",
        },
      });
      assert.equal(missingInitial.status, 400);

      // Initial save with valid xoxb- token
      const created = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId: "tenant-a",
          botToken: "xoxb-original-token-9999",
          targetType: "channel",
          target: "C01ALPHA",
          autoNotify: false,
          minSeverity: "High",
        },
      });
      assert.equal(created.status, 200);
      const initialRecord = await harness.store.readRecord("slack_integration", "slack-tenant-a");
      const initialCipher = initialRecord?.tokenCipher;

      // Blank-retain update changes target/autoNotify/minSeverity without wiping token
      const blankUpdate = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId: "tenant-a",
          botToken: "   ",
          targetType: "channel",
          target: "C02UPDATED",
          autoNotify: true,
          minSeverity: "Critical",
        },
      });
      assert.equal(blankUpdate.status, 200);
      assert.equal(blankUpdate.json.hasBotToken, true);
      assert.equal(blankUpdate.json.target, "C02UPDATED");
      assert.equal(blankUpdate.json.minSeverity, "Critical");

      const retainedRecord = await harness.store.readRecord("slack_integration", "slack-tenant-a");
      assert.equal(retainedRecord?.tokenCipher, initialCipher);

      // Dispatch alert and verify original decrypted token is sent to Slack
      const dispatch1 = await harness.request("/api/sentinel/alerts/alt-a-1/slack", {
        method: "POST",
        userId: "analyst-1",
        body: {},
      });
      assert.equal(dispatch1.status, 200);
      assert.equal(dispatch1.json.ok, true);
      assert.equal(harness.httpCalls[0].headers?.authorization, "Bearer xoxb-original-token-9999");
      assert.equal(JSON.parse(harness.httpCalls[0].body ?? "{}").channel, "C02UPDATED");

      // Rotate token with a new xoxb- value
      const rotated = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId: "tenant-a",
          botToken: "xoxb-rotated-token-8888",
          targetType: "channel",
          target: "C02UPDATED",
          autoNotify: true,
          minSeverity: "Critical",
        },
      });
      assert.equal(rotated.status, 200);
      const rotatedRecord = await harness.store.readRecord("slack_integration", "slack-tenant-a");
      assert.notEqual(rotatedRecord?.tokenCipher, initialCipher);

      const dispatch2 = await harness.request("/api/sentinel/alerts/alt-a-1/slack", {
        method: "POST",
        userId: "admin-1",
        body: {},
      });
      assert.equal(dispatch2.status, 200);
      assert.equal(harness.httpCalls[1].headers?.authorization, "Bearer xoxb-rotated-token-8888");
    } finally {
      await harness.close();
    }
  });

  it("allows Analyst and Admin alert dispatch, blocks Viewers, and enforces Analyst ad-hoc token restriction on test", async () => {
    try {
      await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId: "tenant-a",
          botToken: "xoxb-dispatch-token-1234",
          targetType: "channel",
          target: "C01ALPHA",
          autoNotify: false,
          minSeverity: "High",
        },
      });

      harness.setHttpHandler((call) => {
        if (call.url === "https://slack.com/api/auth.test") {
          return { status: 200, body: JSON.stringify({ ok: true, team: "Alpha Workspace", user: "sentinel_bot" }) };
        }
        if (call.url.startsWith("https://slack.com/api/users.lookupByEmail")) {
          return { status: 200, body: JSON.stringify({ ok: true, user: { id: "U444555" } }) };
        }
        if (call.url === "https://slack.com/api/conversations.open") {
          return { status: 200, body: JSON.stringify({ ok: true, channel: { id: "D444555" } }) };
        }
        if (call.url === "https://slack.com/api/chat.postMessage") {
          return { status: 200, body: JSON.stringify({ ok: true, channel: "D444555", ts: "1733999300.000100" }) };
        }
        throw new Error(`Unexpected URL: ${call.url}`);
      });

      // Viewer blocked from dispatching alerts
      const viewerDispatch = await harness.request("/api/sentinel/alerts/alt-a-1/slack", {
        method: "POST",
        userId: "viewer-demo",
        body: {},
      });
      assert.equal(viewerDispatch.status, 403);

      // Analyst can dispatch alert with DM override and note
      const analystDispatch = await harness.request("/api/sentinel/alerts/alt-a-1/slack", {
        method: "POST",
        userId: "analyst-1",
        body: {
          targetType: "user",
          target: "secops@alpha.example",
          note: "Check change ticket CHG-441",
        },
      });
      assert.equal(analystDispatch.status, 200);
      assert.equal(analystDispatch.json.ok, true);
      assert.equal(analystDispatch.json.resolvedChannel, "D444555");

      // Admin can also dispatch alert
      const adminDispatch = await harness.request("/api/sentinel/alerts/alt-a-1/slack", {
        method: "POST",
        userId: "admin-1",
        body: {},
      });
      assert.equal(adminDispatch.status, 200);
      assert.equal(adminDispatch.json.ok, true);

      // Analyst can test using saved token, but cannot supply an ad-hoc botToken
      const analystSavedTest = await harness.request("/api/sentinel/integrations/slack/test", {
        method: "POST",
        userId: "analyst-1",
        body: { tenantId: "tenant-a" },
      });
      assert.equal(analystSavedTest.status, 200);
      assert.equal(analystSavedTest.json.ok, true);

      const analystAdHocTest = await harness.request("/api/sentinel/integrations/slack/test", {
        method: "POST",
        userId: "analyst-1",
        body: { tenantId: "tenant-a", botToken: "xoxb-adhoc-not-allowed-123" },
      });
      assert.equal(analystAdHocTest.status, 403);

      // Admin can test with an ad-hoc token and metadata persists
      const adminTest = await harness.request("/api/sentinel/integrations/slack/test", {
        method: "POST",
        userId: "admin-1",
        body: { tenantId: "tenant-a", botToken: "xoxb-admin-adhoc-token-123" },
      });
      assert.equal(adminTest.status, 200);
      assert.equal(adminTest.json.workspaceName, "Alpha Workspace");

      const getAfterTest = await harness.request("/api/sentinel/integrations/slack?tenantId=tenant-a", {
        userId: "admin-1",
      });
      assert.equal(getAfterTest.status, 200);
      assert.equal(getAfterTest.json.workspaceName, "Alpha Workspace");
      assert.equal(getAfterTest.json.lastTestStatus, "Passed");
    } finally {
      await harness.close();
    }
  });

  it("enforces tenant isolation for Slack reads and alert dispatches", async () => {
    try {
      // Configure Slack ONLY for tenant-b
      const setupB = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId: "tenant-b",
          botToken: "xoxb-beta-only-token-1234",
          targetType: "channel",
          target: "C01BETA",
          autoNotify: true,
          minSeverity: "High",
        },
      });
      assert.equal(setupB.status, 200);

      // Viewer assigned only to demo can read demo Slack config, but gets 403 for tenant-b
      const demoGet = await harness.request("/api/sentinel/integrations/slack?tenantId=demo", {
        userId: "viewer-demo",
      });
      assert.equal(demoGet.status, 200);

      const betaGetAsViewer = await harness.request("/api/sentinel/integrations/slack?tenantId=tenant-b", {
        userId: "viewer-demo",
      });
      assert.equal(betaGetAsViewer.status, 403);

      // Dispatching a tenant-a alert must NOT fall back to tenant-b's Slack integration
      const dispatchA = await harness.request("/api/sentinel/alerts/alt-a-1/slack", {
        method: "POST",
        userId: "admin-1",
        body: {},
      });
      assert.equal(dispatchA.status, 400);
      assert.match(String(dispatchA.json.error), /Slack is not configured for this tenant/i);

      // Configure tenant-a separately and confirm each tenant uses its own credentials
      await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId: "tenant-a",
          botToken: "xoxb-alpha-only-token-5678",
          targetType: "channel",
          target: "C01ALPHA",
          autoNotify: true,
          minSeverity: "High",
        },
      });

      harness.setHttpHandler(() => ({
        status: 200,
        body: JSON.stringify({ ok: true, channel: "C01RESP", ts: "1733999400.000100" }),
      }));

      await harness.request("/api/sentinel/alerts/alt-a-1/slack", { method: "POST", userId: "admin-1", body: {} });
      await harness.request("/api/sentinel/alerts/alt-b-1/slack", { method: "POST", userId: "admin-1", body: {} });

      assert.equal(harness.httpCalls.length, 2);
      assert.equal(harness.httpCalls[0].headers?.authorization, "Bearer xoxb-alpha-only-token-5678");
      assert.equal(JSON.parse(harness.httpCalls[0].body ?? "{}").channel, "C01ALPHA");
      assert.equal(harness.httpCalls[1].headers?.authorization, "Bearer xoxb-beta-only-token-1234");
      assert.equal(JSON.parse(harness.httpCalls[1].body ?? "{}").channel, "C01BETA");
    } finally {
      await harness.close();
    }
  });

  it("returns 503 when encryption key is unavailable during token write", async () => {
    try {
      delete process.env.SENTINEL_ENCRYPTION_KEY;
      const res = await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId: "tenant-a",
          botToken: "xoxb-no-key-token-12345",
          targetType: "channel",
          target: "C01ALPHA",
          autoNotify: false,
          minSeverity: "High",
        },
      });
      assert.equal(res.status, 503);
      assert.match(String(res.json.error), /encryption is not available/i);
    } finally {
      process.env.SENTINEL_ENCRYPTION_KEY = "unit-test-sentinel-encryption-key-32bytes!";
      await harness.close();
    }
  });
});

describe("Tenant and report sync automatic Slack notifications", () => {
  async function setupSyncHarness() {
    process.env.SENTINEL_ENCRYPTION_KEY = "unit-test-sentinel-encryption-key-32bytes!";
    const harness = await createTestHarness({
      "admin-1": { role: "Admin", tenantIds: ["demo"] },
      "analyst-1": { role: "Analyst", tenantIds: ["demo"] },
    });

    try {
      // Create a live tenant through the real route so credentials are encrypted with the active key
      const tenantRes = await harness.request("/api/sentinel/tenants", {
        method: "POST",
        userId: "admin-1",
        body: {
          name: "Northstar Live",
          tenantId: "northstar_prod",
          host: "wd2-impl-services1.workday.com",
          restBaseUrl: "https://wd2-impl-services1.workday.com",
          tokenEndpoint: "https://wd2-impl-services1.workday.com/ccx/oauth2/northstar_prod/token",
          clientId: "cid-1",
          clientSecret: "csec-1",
          refreshToken: "rtok-1",
        },
      });
      assert.equal(tenantRes.status, 201, JSON.stringify(tenantRes.json));
      const tenantId = String(tenantRes.json.id);

      // Add a prebuilt Privacy Activity Logging report
      const privacyReportRes = await harness.request("/api/sentinel/reports", {
        method: "POST",
        userId: "admin-1",
        body: {
          tenantId,
          name: "Privacy Activity Logging",
          sourceType: "prebuilt",
          endpointKey: "privacy_activity_logging",
          format: "REST",
          category: "Activity Logging",
          schedule: "Hourly",
        },
      });
      assert.equal(privacyReportRes.status, 201, JSON.stringify(privacyReportRes.json));

      // Add a second report that will fail to sync so it triggers the Medium `sync_source_errors` rule
      const failingReportRes = await harness.request("/api/sentinel/reports", {
        method: "POST",
        userId: "admin-1",
        body: {
          tenantId,
          name: "Failing Custom RaaS",
          sourceType: "report",
          endpointUrl: "https://wd2-impl-services1.workday.com/ccx/service/customreport2/northstar_prod/fail",
          wsdlUrl: "https://wd2-impl-services1.workday.com/ccx/service/customreport2/northstar_prod/fail?wsdl",
          format: "REST",
          category: "Sign-ons",
          schedule: "Daily",
        },
      });
      assert.equal(failingReportRes.status, 201, JSON.stringify(failingReportRes.json));

      return {
        harness,
        tenantId,
        privacyReportId: String(privacyReportRes.json.id),
      };
    } catch (error) {
      await harness.close();
      throw error;
    }
  }

  it("auto-notifies Slack only for newly created alerts meeting minSeverity and skips existing alerts on re-sync", async () => {
    const { harness, tenantId } = await setupSyncHarness();
    try {
      await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId,
          botToken: "xoxb-sync-auto-token-1234",
          targetType: "channel",
          target: "C01AUTONOTIFY",
          autoNotify: true,
          minSeverity: "High",
        },
      });

      const nowIso = new Date().toISOString();
      harness.setHttpHandler((call) => {
        if (call.url.includes("/oauth2/")) {
          return {
            status: 200,
            body: JSON.stringify({ access_token: "wd-access-token", expires_in: 3600 }),
          };
        }
        if (call.url.includes("/activityLogging")) {
          return {
            status: 200,
            body: JSON.stringify({
              data: [
                {
                  requestTime: nowIso,
                  systemAccount: "j.admin@northstar.example",
                  ipAddress: "198.51.100.44",
                  taskDisplayName: "Edit Domain Security Policy",
                  activityAction: "WRITE",
                  sessionId: "sess-1",
                },
              ],
            }),
          };
        }
        if (call.url.includes("/customreport2/")) {
          return { status: 500, body: "Workday RaaS unavailable" };
        }
        if (call.url === "https://slack.com/api/chat.postMessage") {
          return {
            status: 200,
            body: JSON.stringify({ ok: true, channel: "C01AUTONOTIFY", ts: "1733999500.000100" }),
          };
        }
        throw new Error(`Unexpected URL: ${call.url}`);
      });

      // First sync creates 2 alerts:
      // 1) Critical: security_policy_activity (meets minSeverity "High" -> SHOULD notify Slack)
      // 2) Medium: sync_source_errors from Failing Custom RaaS (below "High" -> should NOT notify Slack)
      const sync1 = await harness.request(`/api/sentinel/tenants/${tenantId}/sync`, {
        method: "POST",
        userId: "analyst-1",
      });
      assert.equal(sync1.status, 200);
      assert.equal(sync1.json.sourcesSucceeded, 1);
      assert.equal(sync1.json.sourcesFailed, 1);
      assert.equal(sync1.json.alertsGenerated, 2);

      const slackPostsAfterFirst = harness.httpCalls.filter((c) => c.url === "https://slack.com/api/chat.postMessage");
      assert.equal(slackPostsAfterFirst.length, 1);
      const postedPayload = JSON.parse(slackPostsAfterFirst[0].body ?? "{}") as { channel: string; text: string };
      assert.equal(postedPayload.channel, "C01AUTONOTIFY");
      assert.match(postedPayload.text, /\[CRITICAL\]/);

      // Second sync with the same events updates existing alerts but creates ZERO new alerts -> ZERO new Slack posts
      const sync2 = await harness.request(`/api/sentinel/tenants/${tenantId}/sync`, {
        method: "POST",
        userId: "analyst-1",
      });
      assert.equal(sync2.status, 200);
      assert.equal(sync2.json.alertsGenerated, 2);

      const slackPostsAfterSecond = harness.httpCalls.filter((c) => c.url === "https://slack.com/api/chat.postMessage");
      assert.equal(slackPostsAfterSecond.length, 1);
    } finally {
      await harness.close();
    }
  });

  it("does not trigger automatic Slack notifications when autoNotify is disabled", async () => {
    const { harness, tenantId } = await setupSyncHarness();
    try {
      await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId,
          botToken: "xoxb-sync-disabled-1234",
          targetType: "channel",
          target: "C01AUTONOTIFY",
          autoNotify: false,
          minSeverity: "Info",
        },
      });

      const nowIso = new Date().toISOString();
      harness.setHttpHandler((call) => {
        if (call.url.includes("/oauth2/")) {
          return { status: 200, body: JSON.stringify({ access_token: "wd-access-token", expires_in: 3600 }) };
        }
        if (call.url.includes("/activityLogging")) {
          return {
            status: 200,
            body: JSON.stringify({
              data: [
                {
                  requestTime: nowIso,
                  systemAccount: "j.admin@northstar.example",
                  ipAddress: "198.51.100.44",
                  taskDisplayName: "Activate Pending Security Policy Changes",
                  activityAction: "WRITE",
                  sessionId: "sess-2",
                },
              ],
            }),
          };
        }
        if (call.url.includes("/customreport2/")) {
          return { status: 500, body: "Fail" };
        }
        throw new Error(`Unexpected URL: ${call.url}`);
      });

      const syncRes = await harness.request(`/api/sentinel/tenants/${tenantId}/sync`, {
        method: "POST",
        userId: "admin-1",
      });
      assert.equal(syncRes.status, 200);
      assert.ok(Number(syncRes.json.alertsGenerated) >= 1);

      const slackPosts = harness.httpCalls.filter((c) => c.url.startsWith("https://slack.com/api/"));
      assert.equal(slackPosts.length, 0);
    } finally {
      await harness.close();
    }
  });

  it("never fails tenant sync or single-report sync when Slack is unreachable", async () => {
    const { harness, tenantId, privacyReportId } = await setupSyncHarness();
    try {
      await harness.request("/api/sentinel/integrations/slack", {
        method: "PUT",
        userId: "admin-1",
        body: {
          tenantId,
          botToken: "xoxb-unreachable-slack-1",
          targetType: "channel",
          target: "C01OUTAGE",
          autoNotify: true,
          minSeverity: "Medium",
        },
      });

      const nowIso = new Date().toISOString();
      harness.setHttpHandler(async (call) => {
        if (call.url.includes("/oauth2/")) {
          return { status: 200, body: JSON.stringify({ access_token: "wd-access-token", expires_in: 3600 }) };
        }
        if (call.url.includes("/activityLogging")) {
          return {
            status: 200,
            body: JSON.stringify({
              data: [
                {
                  requestTime: nowIso,
                  systemAccount: "outage.admin@northstar.example",
                  ipAddress: "198.51.100.77",
                  taskDisplayName: "Edit Domain Security Policy",
                  activityAction: "WRITE",
                  sessionId: "sess-outage-1",
                },
              ],
            }),
          };
        }
        if (call.url.includes("/customreport2/")) {
          return { status: 500, body: "Fail" };
        }
        if (call.url.startsWith("https://slack.com/api/")) {
          throw new Error("Remote request timed out");
        }
        throw new Error(`Unexpected URL: ${call.url}`);
      });

      // Tenant sync still succeeds even though every Slack call throws
      const tenantSync = await harness.request(`/api/sentinel/tenants/${tenantId}/sync`, {
        method: "POST",
        userId: "admin-1",
      });
      assert.equal(tenantSync.status, 200);
      assert.equal(tenantSync.json.sourcesSucceeded, 1);
      assert.equal(tenantSync.json.ingestedEvents, 1);
      assert.equal(tenantSync.json.alertsGenerated, 2);

      // Verify Slack was attempted and failed audit summary was recorded
      const slackAttempts = harness.httpCalls.filter((c) => c.url === "https://slack.com/api/chat.postMessage");
      assert.equal(slackAttempts.length, 2);

      const events = await harness.store.readRecords("event", tenantId);
      assert.ok(
        events.some((e) => String(e.action).includes("Auto-notified Slack (0 sent, 2 failed)")),
        "Expected audit event recording failed best-effort Slack auto-notifications",
      );

      // Also verify single-report sync succeeds when Slack returns HTTP 503
      harness.setHttpHandler(async (call) => {
        if (call.url.includes("/oauth2/")) {
          return { status: 200, body: JSON.stringify({ access_token: "wd-access-token", expires_in: 3600 }) };
        }
        if (call.url.includes("/activityLogging")) {
          return {
            status: 200,
            body: JSON.stringify({
              data: [
                {
                  requestTime: nowIso,
                  systemAccount: "second.admin@northstar.example",
                  ipAddress: "198.51.100.88",
                  taskDisplayName: "Assign User-Based Security Group",
                  activityAction: "WRITE",
                  sessionId: "sess-outage-2",
                },
              ],
            }),
          };
        }
        if (call.url.startsWith("https://slack.com/api/")) {
          return { status: 503, body: "Slack Down" };
        }
        throw new Error(`Unexpected URL: ${call.url}`);
      });

      const reportSync = await harness.request(`/api/sentinel/reports/${privacyReportId}/sync`, {
        method: "POST",
        userId: "analyst-1",
      });
      assert.equal(reportSync.status, 200);
      assert.equal(reportSync.json.status, "Success");
      assert.equal(reportSync.json.ingestedEvents, 1);
      assert.ok(Number(reportSync.json.alertsGenerated) >= 2);
    } finally {
      await harness.close();
    }
  });
});
