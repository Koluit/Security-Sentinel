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
}

type TestHarness = {
  store: InMemorySentinelStore;
  httpCalls: RecordedHttpCall[];
  setHttpHandler: (
    handler: (call: RecordedHttpCall) => Promise<{ status: number; body: string }> | { status: number; body: string },
  ) => void;
  request: (
    path: string,
    options?: { method?: string; userId?: string | null; body?: unknown },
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
  let httpHandler: (call: RecordedHttpCall) => Promise<{ status: number; body: string }> | { status: number; body: string } =
    () => ({
      status: 200,
      body: JSON.stringify({ choices: [{ message: { content: "Assistant test reply" } }] }),
    });

  const requestFn: SafeRequestFn = async (url, options) => {
    const call: RecordedHttpCall = {
      url,
      method: options?.method,
      headers: options?.headers,
      body: options?.body,
    };
    httpCalls.push(call);
    const res = await httpHandler(call);
    return { status: res.status, body: res.body, headers: {} };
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
  const { port } = server.address() as AddressInfo;
  const host = `127.0.0.1:${port}`;
  const baseUrl = `http://${host}`;

  return {
    store,
    httpCalls,
    setHttpHandler(handler) {
      httpHandler = handler;
    },
    async request(path, options = {}) {
      const method = options.method ?? "GET";
      const headers: Record<string, string> = {};
      if (options.userId !== null) {
        headers["x-test-user"] = options.userId ?? "admin-1";
      }
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        headers.origin = baseUrl;
        headers["content-type"] = "application/json";
      }
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
      const json = (await res.json()) as Json;
      return { status: res.status, json };
    },
    async close() {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

describe("POST /api/sentinel/assistant/chat", () => {
  let harness: TestHarness;

  before(async () => {
    if (!process.env.SENTINEL_ENCRYPTION_KEY && !process.env.SESSION_SECRET) {
      process.env.SENTINEL_ENCRYPTION_KEY = "test-sentinel-encryption-key-for-assistant-tests";
    }
    harness = await createTestHarness({
      "admin-1": { role: "Admin", tenantIds: ["demo", "other-tenant"] },
      "analyst-1": { role: "Analyst", tenantIds: ["demo"] },
      "viewer-1": { role: "Viewer", tenantIds: ["demo"] },
    });
  });

  beforeEach(async () => {
    harness.httpCalls.length = 0;
    await harness.store.deleteRecord("llm_integration", "llm-demo");
    await harness.store.deleteRecord("llm_integration", "llm-other-tenant");
  });

  after(async () => {
    await harness.close();
  });

  it("rejects unauthenticated requests and Viewer role", async () => {
    const unauth = await harness.request("/api/sentinel/assistant/chat", {
      method: "POST",
      userId: null,
      body: { tenantId: "demo", message: "Summarize alerts" },
    });
    assert.equal(unauth.status, 401);

    const viewer = await harness.request("/api/sentinel/assistant/chat", {
      method: "POST",
      userId: "viewer-1",
      body: { tenantId: "demo", message: "Summarize alerts" },
    });
    assert.equal(viewer.status, 403);
    assert.equal(harness.httpCalls.length, 0);
  });

  it("returns 409 when no LLM integration is configured for the tenant", async () => {
    const res = await harness.request("/api/sentinel/assistant/chat", {
      method: "POST",
      userId: "analyst-1",
      body: { tenantId: "demo", message: "What alerts are open?" },
    });
    assert.equal(res.status, 409);
    assert.match(String(res.json.error), /No LLM provider is configured/i);
    assert.equal(harness.httpCalls.length, 0);
  });

  it("returns 403 and NEVER decrypts stored key when aiEnabled is false", async () => {
    // Store an invalid ciphertext with aiEnabled: false — if decrypt() were called, it would throw 503.
    await harness.store.saveRecord("llm_integration", "llm-demo", "demo", {
      id: "llm-demo",
      tenantId: "demo",
      provider: "openai",
      model: "gpt-6.1-sol",
      apiKeyCipher: "not-valid-ciphertext",
      aiEnabled: false,
    });

    const res = await harness.request("/api/sentinel/assistant/chat", {
      method: "POST",
      userId: "admin-1",
      body: { tenantId: "demo", message: "What alerts are open?" },
    });
    assert.equal(res.status, 403);
    assert.match(String(res.json.error), /AI features are disabled/i);
    assert.equal(harness.httpCalls.length, 0);
  });

  it("decrypts key and grounds reply strictly in the active tenant's data when aiEnabled is true", async () => {
    // Save a second tenant with distinct secret alert data to ensure zero cross-tenant leakage
    await harness.store.saveRecord("tenant", "tenant-other-tenant", null, {
      id: "other-tenant",
      name: "Other Secret Corp",
      tenantId: "other-wd",
      demo: false,
    });
    await harness.store.saveRecord("alert", "alert-other-secret", "other-tenant", {
      id: "alert-other-secret",
      tenantId: "other-tenant",
      severity: "Critical",
      rule: "TOP_SECRET_OTHER_TENANT_RULE",
      user: "other-ceo@secret.example",
      status: "Open",
      count: 1,
      firstSeen: "2026-12-12T00:00:00.000Z",
      lastSeen: "2026-12-12T00:00:00.000Z",
      evidence: ["Should never appear in demo prompt"],
    });

    const saveRes = await harness.request("/api/sentinel/integrations/llm", {
      method: "PUT",
      userId: "admin-1",
      body: {
        tenantId: "demo",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        apiKey: "sk-ant-api03-live-tenant-key-1234567890",
        aiEnabled: true,
      },
    });
    assert.equal(saveRes.status, 200);

    harness.setHttpHandler(() => ({
      status: 200,
      body: JSON.stringify({
        content: [{ type: "text", text: "Based on demo alerts, prioritize the Critical open detections." }],
      }),
    }));

    const chatRes = await harness.request("/api/sentinel/assistant/chat", {
      method: "POST",
      userId: "analyst-1",
      body: {
        tenantId: "demo",
        message: "Summarize our open alerts",
      },
    });

    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.json.provider, "anthropic");
    assert.equal(chatRes.json.model, "claude-sonnet-5-5");
    assert.match(String(chatRes.json.reply), /prioritize the Critical open detections/);
    assert.equal(harness.httpCalls.length, 1);
    assert.equal(harness.httpCalls[0].url, "https://api.anthropic.com/v1/messages");
    assert.equal(harness.httpCalls[0].headers?.["x-api-key"], "sk-ant-api03-live-tenant-key-1234567890");

    const sentBody = JSON.parse(harness.httpCalls[0].body ?? "{}") as { system: string };
    assert.match(sentBody.system, /demo/);
    assert.ok(
      !sentBody.system.includes("TOP_SECRET_OTHER_TENANT_RULE"),
      "Prompt must never include alerts from another tenant",
    );
    assert.ok(
      !JSON.stringify(chatRes.json).includes("sk-ant-api03-live-tenant-key-1234567890"),
      "Response must never expose the decrypted API key",
    );
  });

  it("returns 502 with sanitized error when upstream provider fails", async () => {
    const key = "sk-proj-upstream-fail-key-1234567890";
    await harness.request("/api/sentinel/integrations/llm", {
      method: "PUT",
      userId: "admin-1",
      body: {
        tenantId: "demo",
        provider: "openai",
        model: "gpt-6.1-sol",
        apiKey: key,
        aiEnabled: true,
      },
    });

    harness.setHttpHandler(() => ({
      status: 429,
      body: JSON.stringify({ error: { message: `Quota exceeded for ${key}` } }),
    }));

    const res = await harness.request("/api/sentinel/assistant/chat", {
      method: "POST",
      userId: "admin-1",
      body: { tenantId: "demo", message: "Any new events?" },
    });

    assert.equal(res.status, 502);
    assert.match(String(res.json.error), /rate limit or quota exceeded/i);
    assert.ok(!String(res.json.error).includes(key));
  });
});
