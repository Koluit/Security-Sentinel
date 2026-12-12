import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import {
  createSentinelRouter,
  type ClerkUserIdentity,
  type SentinelRecordStore,
  type SentinelRole,
} from "./sentinel";

type Json = Record<string, unknown>;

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

async function createHarness(options: {
  users: Record<string, { role: SentinelRole; tenantIds: string[] }>;
  getClerkUser: (userId: string) => Promise<ClerkUserIdentity | null>;
}) {
  const store = new InMemorySentinelStore();
  for (const [userId, config] of Object.entries(options.users)) {
    await store.saveRecord("member", `member-${userId}`, null, {
      id: `member-${userId}`,
      userId,
      role: config.role,
      tenantIds: config.tenantIds,
    });
  }

  const router = createSentinelRouter({
    store,
    getAuth: (req) => {
      const header = req.header("x-test-user");
      return { userId: header && header !== "none" ? header : null };
    },
    ensureUserRole: async (userId) => options.users[userId]?.role ?? "Viewer",
    getClerkUser: options.getClerkUser,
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
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    store,
    request: async (
      path: string,
      reqOptions: { method?: string; userId?: string | null; body?: unknown } = {},
    ) => {
      const method = reqOptions.method ?? "GET";
      const headers: Record<string, string> = {};
      if (reqOptions.userId !== null) {
        headers["x-test-user"] = reqOptions.userId ?? "user_admin123";
      }
      if (reqOptions.body !== undefined) {
        headers["content-type"] = "application/json";
      }
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        headers["origin"] = baseUrl;
      }
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: reqOptions.body !== undefined ? JSON.stringify(reqOptions.body) : undefined,
      });
      const json = (await res.json()) as unknown;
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

describe("Analyst display names in user management and audit events", () => {
  it("resolves displayName and email for GET /sentinel/users and PATCH /sentinel/users", async () => {
    const clerkDirectory: Record<string, ClerkUserIdentity> = {
      user_admin123: {
        firstName: "Maya",
        lastName: "Lin",
        primaryEmailAddress: { emailAddress: "maya.lin@northstar.example" },
      },
      user_analyst456: {
        emailAddresses: [{ id: "em_1", emailAddress: "alex.rivera@northstar.example" }],
        primaryEmailAddressId: "em_1",
      },
      user_viewer789: {
        username: "sam_secops",
      },
    };

    const harness = await createHarness({
      users: {
        user_admin123: { role: "Admin", tenantIds: ["demo"] },
        user_analyst456: { role: "Analyst", tenantIds: ["demo"] },
        user_viewer789: { role: "Viewer", tenantIds: ["demo"] },
      },
      getClerkUser: async (uid) => clerkDirectory[uid] ?? null,
    });

    try {
      await harness.store.saveRecord("tenant", "tenant-demo", "demo", {
        id: "demo",
        name: "Demo Tenant",
        tenantId: "demo_tenant",
        demo: true,
        connectionConfigured: false,
      });

      const listRes = await harness.request("/api/sentinel/users", { userId: "user_admin123" });
      assert.equal(listRes.status, 200);
      const users = listRes.json as Array<{
        userId: string;
        displayName?: string | null;
        email?: string | null;
        role: string;
      }>;
      const byId = new Map(users.map((u) => [u.userId, u]));

      assert.equal(byId.get("user_admin123")?.displayName, "Maya Lin");
      assert.equal(byId.get("user_admin123")?.email, "maya.lin@northstar.example");

      assert.equal(byId.get("user_analyst456")?.displayName, "alex.rivera@northstar.example");
      assert.equal(byId.get("user_analyst456")?.email, "alex.rivera@northstar.example");

      assert.equal(byId.get("user_viewer789")?.displayName, "sam_secops");
      assert.equal(byId.get("user_viewer789")?.email, null);

      const patchRes = await harness.request("/api/sentinel/users?userId=user_viewer789", {
        method: "PATCH",
        userId: "user_admin123",
        body: { role: "Analyst", tenantIds: ["demo"] },
      });
      assert.equal(patchRes.status, 200);
      const patched = patchRes.json as { userId: string; displayName?: string | null; email?: string | null; role: string };
      assert.equal(patched.userId, "user_viewer789");
      assert.equal(patched.displayName, "sam_secops");
      assert.equal(patched.email, null);
      assert.equal(patched.role, "Analyst");

      // Audit event recorded for role change uses actor display name and target label
      const eventsRes = await harness.request("/api/sentinel/events?tenantId=demo", { userId: "user_admin123" });
      assert.equal(eventsRes.status, 200);
      const events = eventsRes.json as Array<{ user: string; action: string; source: string; rawPayload: Json }>;
      const roleAudit = events.find((e) => e.action === "Changed app role to Analyst");
      assert.ok(roleAudit, "Expected audit event for role change");
      assert.equal(roleAudit.user, "Maya Lin");
      assert.equal(roleAudit.rawPayload.actorId, "user_admin123");
      assert.equal(roleAudit.rawPayload.target, "sam_secops");
    } finally {
      await harness.close();
    }
  });

  it("enriches existing legacy audit records on read without calling Clerk for Workday or system events", async () => {
    const clerkLookups: string[] = [];
    const harness = await createHarness({
      users: {
        user_admin123: { role: "Admin", tenantIds: ["demo", "tenant-live"] },
        user_legacy999: { role: "Analyst", tenantIds: ["demo", "tenant-live"] },
      },
      getClerkUser: async (uid) => {
        clerkLookups.push(uid);
        if (uid === "user_legacy999") {
          return {
            fullName: "Jordan Patel",
            primaryEmailAddress: { emailAddress: "jordan.patel@northstar.example" },
          };
        }
        return null;
      },
    });

    try {
      await harness.store.saveRecord("tenant", "tenant-tenant-live", "tenant-live", {
        id: "tenant-live",
        name: "Live Tenant",
        tenantId: "live_prod",
        demo: false,
        connectionConfigured: true,
      });

      // Legacy internal audit record with raw Clerk ID
      await harness.store.saveRecord("event", "evt-legacy-1", "tenant-live", {
        id: "evt-legacy-1",
        tenantId: "tenant-live",
        timestamp: "2026-12-11T10:00:00.000Z",
        user: "user_legacy999",
        type: "Security Sentinel audit",
        source: "Internal audit trail",
        ip: "Unavailable",
        severity: "Info",
        action: "Updated detection rule (enabled)",
        rawPayload: { target: "Privileged group change", actorId: "user_legacy999" },
      });

      // System internal audit record (should NOT trigger Clerk lookup)
      await harness.store.saveRecord("event", "evt-system-1", "tenant-live", {
        id: "evt-system-1",
        tenantId: "tenant-live",
        timestamp: "2026-12-11T09:00:00.000Z",
        user: "system",
        type: "Security Sentinel audit",
        source: "Internal audit trail",
        ip: "Unavailable",
        severity: "Info",
        action: "Auto-notified Slack (1 sent)",
        rawPayload: { target: "Channel: C01", actorId: "system" },
      });

      // Workday event (should NOT trigger Clerk lookup)
      await harness.store.saveRecord("event", "evt-wd-1", "tenant-live", {
        id: "evt-wd-1",
        tenantId: "tenant-live",
        timestamp: "2026-12-11T08:00:00.000Z",
        user: "user_workday123",
        type: "Sign-on",
        source: "Workday Signon Activity",
        ip: "198.51.100.10",
        severity: "Low",
        action: "Signed in",
        rawPayload: {},
      });

      const eventsRes = await harness.request("/api/sentinel/events?tenantId=tenant-live", { userId: "user_admin123" });
      assert.equal(eventsRes.status, 200);
      const events = eventsRes.json as Array<{ id: string; user: string }>;
      const byId = new Map(events.map((e) => [e.id, e]));

      assert.equal(byId.get("evt-legacy-1")?.user, "Jordan Patel");
      assert.equal(byId.get("evt-system-1")?.user, "system");
      assert.equal(byId.get("evt-wd-1")?.user, "user_workday123");
      assert.deepEqual(clerkLookups, ["user_legacy999"]);
    } finally {
      await harness.close();
    }
  });

  it("gracefully falls back when Clerk is unreachable for member rows and audit events", async () => {
    const harness = await createHarness({
      users: {
        user_admin123: { role: "Admin", tenantIds: ["demo", "tenant-outage"] },
        user_offline555: { role: "Viewer", tenantIds: ["demo"] },
      },
      getClerkUser: async () => {
        throw new Error("Clerk API unavailable");
      },
    });

    try {
      await harness.store.saveRecord("tenant", "tenant-tenant-outage", "tenant-outage", {
        id: "tenant-outage",
        name: "Outage Tenant",
        tenantId: "outage_prod",
        demo: false,
        connectionConfigured: true,
      });
      await harness.store.saveRecord("alert", "alt-outage-1", "tenant-outage", {
        id: "alt-outage-1",
        tenantId: "tenant-outage",
        severity: "High",
        rule: "Suspicious sign-on",
        user: "worker@outage.example",
        firstSeen: "2026-12-11T09:00:00.000Z",
        lastSeen: "2026-12-11T09:05:00.000Z",
        count: 1,
        status: "Open",
        assignee: null,
        notes: "",
        evidence: ["New country"],
      });
      await harness.store.saveRecord("event", "evt-legacy-outage", "tenant-outage", {
        id: "evt-legacy-outage",
        tenantId: "tenant-outage",
        timestamp: "2026-12-11T08:00:00.000Z",
        user: "user_offline555",
        type: "Security Sentinel audit",
        source: "Internal audit trail",
        ip: "Unavailable",
        severity: "Info",
        action: "Legacy action",
        rawPayload: { target: "Rule A", actorId: "user_offline555" },
      });

      // GET /sentinel/users still returns 200 with null displayName/email
      const usersRes = await harness.request("/api/sentinel/users", { userId: "user_admin123" });
      assert.equal(usersRes.status, 200);
      const users = usersRes.json as Array<{ userId: string; displayName?: string | null; email?: string | null }>;
      const offline = users.find((u) => u.userId === "user_offline555");
      assert.ok(offline);
      assert.equal(offline.displayName, null);
      assert.equal(offline.email, null);

      // Mutating alert writes an audit record falling back to userId
      const alertPatch = await harness.request("/api/sentinel/alerts/alt-outage-1", {
        method: "PATCH",
        userId: "user_admin123",
        body: { status: "Investigating" },
      });
      assert.equal(alertPatch.status, 200);

      // GET /sentinel/events and GET /sentinel/overview both succeed and preserve raw userIds on fallback
      const eventsRes = await harness.request("/api/sentinel/events?tenantId=tenant-outage", { userId: "user_admin123" });
      assert.equal(eventsRes.status, 200);
      const events = eventsRes.json as Array<{ id: string; user: string; action: string }>;
      assert.equal(events.find((e) => e.id === "evt-legacy-outage")?.user, "user_offline555");
      assert.equal(events.find((e) => e.action.includes("Updated alert status"))?.user, "user_admin123");

      const overviewRes = await harness.request("/api/sentinel/overview?tenantId=tenant-outage", { userId: "user_admin123" });
      assert.equal(overviewRes.status, 200);
      const overview = overviewRes.json as { recentEvents: Array<{ user: string }> };
      assert.ok(overview.recentEvents.length >= 2);
    } finally {
      await harness.close();
    }
  });

  it("lists assignable team members for Admins and Analysts, blocks Viewers, and records alert assignment cleanly", async () => {
    const clerkDirectory: Record<string, ClerkUserIdentity> = {
      user_admin123: {
        firstName: "Maya",
        lastName: "Lin",
        primaryEmailAddress: { emailAddress: "maya.lin@northstar.example" },
      },
      user_analyst456: {
        firstName: "Alex",
        lastName: "Rivera",
        primaryEmailAddress: { emailAddress: "alex.rivera@northstar.example" },
      },
      user_viewer789: {
        firstName: "Sam",
        lastName: "Observer",
        primaryEmailAddress: { emailAddress: "sam.observer@northstar.example" },
      },
    };

    const harness = await createHarness({
      users: {
        user_admin123: { role: "Admin", tenantIds: ["demo"] },
        user_analyst456: { role: "Analyst", tenantIds: ["demo"] },
        user_viewer789: { role: "Viewer", tenantIds: ["demo"] },
      },
      getClerkUser: async (uid) => clerkDirectory[uid] ?? null,
    });

    try {
      await harness.store.saveRecord("tenant", "tenant-demo", "demo", {
        id: "demo",
        name: "Demo Tenant",
        tenantId: "demo_tenant",
        demo: true,
        connectionConfigured: false,
      });
      await harness.store.saveRecord("alert", "alt-assign-1", "demo", {
        id: "alt-assign-1",
        tenantId: "demo",
        severity: "Critical",
        rule: "Privileged role granted",
        user: "worker@demo.example",
        firstSeen: "2026-12-12T08:00:00.000Z",
        lastSeen: "2026-12-12T08:15:00.000Z",
        count: 1,
        status: "Open",
        assignee: "legacy-oncall@demo.example",
        notes: "",
        evidence: ["Added to Security Admin"],
      });

      // Analyst can fetch assignable team members (only Admin + Analyst, sorted alphabetically)
      const analystRes = await harness.request("/api/sentinel/assignees", { userId: "user_analyst456" });
      assert.equal(analystRes.status, 200);
      const assignees = analystRes.json as Array<{
        userId: string;
        displayName: string | null;
        email: string | null;
        label: string;
        role: string;
      }>;
      assert.deepEqual(assignees, [
        {
          userId: "user_analyst456",
          displayName: "Alex Rivera",
          email: "alex.rivera@northstar.example",
          label: "Alex Rivera",
          role: "Analyst",
        },
        {
          userId: "user_admin123",
          displayName: "Maya Lin",
          email: "maya.lin@northstar.example",
          label: "Maya Lin",
          role: "Admin",
        },
      ]);

      // Admin can also fetch assignable team members
      const adminRes = await harness.request("/api/sentinel/assignees", { userId: "user_admin123" });
      assert.equal(adminRes.status, 200);
      assert.equal((adminRes.json as unknown[]).length, 2);

      // Viewer is blocked from listing assignable team members
      const viewerRes = await harness.request("/api/sentinel/assignees", { userId: "user_viewer789" });
      assert.equal(viewerRes.status, 403);

      // Assigning an alert records the chosen analyst label cleanly
      const assignRes = await harness.request("/api/sentinel/alerts/alt-assign-1", {
        method: "PATCH",
        userId: "user_analyst456",
        body: { status: "Investigating", assignee: "  Maya Lin  ", notes: "Escalating to Maya" },
      });
      assert.equal(assignRes.status, 200);
      const assigned = assignRes.json as { status: string; assignee: string | null; notes: string };
      assert.equal(assigned.status, "Investigating");
      assert.equal(assigned.assignee, "Maya Lin");
      assert.equal(assigned.notes, "Escalating to Maya");

      // Unassigning an alert clears assignee to null cleanly
      const unassignRes = await harness.request("/api/sentinel/alerts/alt-assign-1", {
        method: "PATCH",
        userId: "user_admin123",
        body: { status: "Resolved", assignee: null },
      });
      assert.equal(unassignRes.status, 200);
      const unassigned = unassignRes.json as { status: string; assignee: string | null };
      assert.equal(unassigned.status, "Resolved");
      assert.equal(unassigned.assignee, null);

      // Audit trail records both assignment and unassignment cleanly
      const eventsRes = await harness.request("/api/sentinel/events?tenantId=demo", { userId: "user_admin123" });
      assert.equal(eventsRes.status, 200);
      const events = eventsRes.json as Array<{ user: string; action: string }>;
      assert.ok(events.some((e) => e.user === "Alex Rivera" && e.action.includes("assigned to Maya Lin")));
      assert.ok(events.some((e) => e.user === "Maya Lin" && e.action.includes("unassigned")));
    } finally {
      await harness.close();
    }
  });
});
