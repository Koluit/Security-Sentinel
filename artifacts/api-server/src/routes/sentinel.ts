import { randomUUID, createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import type { IncomingHttpHeaders } from "node:http";
import { isIP } from "node:net";
import https from "node:https";
import { and, eq } from "drizzle-orm";
import { clerkClient, getAuth } from "@clerk/express";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, sentinelRecordsTable } from "@workspace/db";
import {
  buildPrebuiltSoapEnvelope,
  buildPrivacyQueryUrl,
  isPrebuiltEndpointKey,
  parseSoapResponseRows,
  PREBUILT_ENDPOINTS,
  resolvePrebuiltUrls,
} from "../lib/prebuilt-endpoints";
import {
  buildDefaultRules,
  buildRecommendationsForTenant,
  evaluateRulesForTenant,
  normalizeRowToEvent,
  type SentinelRuleRecord,
} from "../lib/sync-engine";
import {
  buildDataSourceOutputs,
  getDefaultOverviewPreferences,
  normalizeOverviewPreferences,
} from "../lib/overview-helpers";
import {
  isValidBotTokenFormat,
  meetsMinSeverity,
  sendSlackAlertMessage,
  sendSlackTestMessage,
  type SafeRequestFn,
  type SlackAlertPayload,
  type SlackTargetType,
} from "../lib/slack";
import {
  DEFAULT_LLM_MODELS,
  isLlmProvider,
  LLM_PROVIDER_LABELS,
  testLlmConnection,
  validateLlmApiKeyFormat,
  type LlmProvider,
  buildSecurityAssistantSystemPrompt,
  runLlmChatCompletion,
} from "../lib/llm";
import {
  CreateSentinelReportBody,
  CreateSentinelReportResponse,
  CreateSentinelTenantBody,
  CreateSentinelTenantResponse,
  DeleteSentinelLlmIntegrationQueryParams,
  DeleteSentinelLlmIntegrationResponse,
  DeleteSentinelReportResponse,
  DeleteSentinelSlackIntegrationQueryParams,
  DeleteSentinelSlackIntegrationResponse,
  GetSentinelLlmIntegrationQueryParams,
  GetSentinelLlmIntegrationResponse,
  GetSentinelSessionResponse,
  GetSentinelSlackIntegrationQueryParams,
  GetSentinelSlackIntegrationResponse,
  ListSentinelAssigneesResponse,
  ListSentinelUsersResponse,
  UpdateSentinelUserBody,
  UpdateSentinelUserQueryParams,
  UpdateSentinelUserResponse,
  ListSentinelAlertsResponse,
  ListSentinelAlertSlackDeliveriesResponse,
  ListSentinelEventsResponse,
  ListSentinelRecommendationsResponse,
  ListSentinelReportsResponse,
  ListSentinelRulesResponse,
  ListSentinelTenantsResponse,
  GetSentinelOverviewResponse,
  GetSentinelOverviewPreferencesResponse,
  UpdateSentinelOverviewPreferencesBody,
  UpdateSentinelOverviewPreferencesResponse,
  SendSentinelAlertToSlackBody,
  SendSentinelAlertToSlackResponse,
  SyncSentinelReportResponse,
  SyncSentinelTenantResponse,
  TestSentinelLlmIntegrationBody,
  TestSentinelLlmIntegrationResponse,
  TestSentinelSlackIntegrationBody,
  TestSentinelSlackIntegrationResponse,
  TestSentinelTenantConnectionResponse,
  UpdateSentinelAlertBody,
  UpdateSentinelAlertResponse,
  UpdateSentinelRecommendationBody,
  UpdateSentinelRecommendationResponse,
  UpdateSentinelRuleBody,
  UpdateSentinelRuleResponse,
  UpdateSentinelTenantBody,
  UpdateSentinelTenantResponse,
  UpsertSentinelLlmIntegrationBody,
  UpsertSentinelLlmIntegrationResponse,
  UpsertSentinelSlackIntegrationBody,
  UpsertSentinelSlackIntegrationResponse,
  PreviewSentinelReportResponse,
  ChatWithSentinelAssistantBody,
  ChatWithSentinelAssistantResponse,
} from "@workspace/api-zod";

type Json = Record<string, unknown>;
export type SentinelRole = "Admin" | "Analyst" | "Viewer";
type SafeRequestOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
};

export interface SentinelRecordStore {
  saveRecord(kind: string, id: string, tenantId: string | null, data: Json): Promise<void>;
  readRecords(kind: string, tenantId?: string): Promise<Json[]>;
  readRecord(kind: string, id: string): Promise<Json | undefined>;
  deleteRecord(kind: string, id: string): Promise<void>;
  listReportRows?(tenantId: string): Promise<Array<{ id: string; data: Json }>>;
}

export type ClerkUserIdentity = {
  fullName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
  primaryEmailAddress?: { emailAddress?: string | null } | null;
  emailAddresses?: Array<{ id?: string; emailAddress?: string | null }>;
  primaryEmailAddressId?: string | null;
};

export interface SentinelRouterDeps {
  store?: SentinelRecordStore;
  requestFn?: SafeRequestFn;
  getAuth?: (req: Request) => { userId: string | null };
  ensureUserRole?: (userId: string) => Promise<SentinelRole>;
  getClerkUser?: (userId: string) => Promise<ClerkUserIdentity | null>;
}

const demoTenantId = "demo";
const severityNames = ["Critical", "High", "Medium", "Low", "Info"] as const;

const defaultStore: SentinelRecordStore = {
  async saveRecord(kind: string, id: string, tenantId: string | null, data: Json): Promise<void> {
    await db
      .insert(sentinelRecordsTable)
      .values({ id, kind, tenantId, data })
      .onConflictDoUpdate({
        target: sentinelRecordsTable.id,
        set: { kind, tenantId, data, updatedAt: new Date() },
      });
  },
  async readRecords(kind: string, tenantId?: string): Promise<Json[]> {
    const conditions = tenantId
      ? and(eq(sentinelRecordsTable.kind, kind), eq(sentinelRecordsTable.tenantId, tenantId))
      : eq(sentinelRecordsTable.kind, kind);
    const rows = await db.select({ data: sentinelRecordsTable.data }).from(sentinelRecordsTable).where(conditions);
    return rows.map((row) => row.data);
  },
  async readRecord(kind: string, id: string): Promise<Json | undefined> {
    const [row] = await db
      .select({ data: sentinelRecordsTable.data })
      .from(sentinelRecordsTable)
      .where(and(eq(sentinelRecordsTable.kind, kind), eq(sentinelRecordsTable.id, id)))
      .limit(1);
    return row?.data;
  },
  async deleteRecord(kind: string, id: string): Promise<void> {
    await db
      .delete(sentinelRecordsTable)
      .where(and(eq(sentinelRecordsTable.kind, kind), eq(sentinelRecordsTable.id, id)));
  },
  async listReportRows(tenantId: string): Promise<Array<{ id: string; data: Json }>> {
    return await db
      .select({ id: sentinelRecordsTable.id, data: sentinelRecordsTable.data })
      .from(sentinelRecordsTable)
      .where(and(eq(sentinelRecordsTable.kind, "report"), eq(sentinelRecordsTable.tenantId, tenantId)));
  },
};

export function createSentinelRouter(deps: SentinelRouterDeps = {}): IRouter {
const router: IRouter = Router();
const tokenCache = new Map<string, { value: string; expiresAt: number }>();
const requestWindows = new Map<string, { startedAt: number; count: number }>();
const userProfileCache = new Map<string, { displayName: string | null; email: string | null; expiresAt: number }>();
const store = deps.store ?? defaultStore;
const saveRecord = store.saveRecord.bind(store);
const readRecords = store.readRecords.bind(store);
const readRecord = store.readRecord.bind(store);
const deleteRecord = store.deleteRecord.bind(store);
const listReportRows = store.listReportRows
  ? store.listReportRows.bind(store)
  : async (tenantId: string) => {
      const reports = await readRecords("report", tenantId);
      return reports.map((data) => ({ id: `report-${stringValue(data.id)}`, data }));
    };
const httpRequest: SafeRequestFn = deps.requestFn ?? safeRequest;
const getAuthFn = deps.getAuth ?? ((req: Request) => getAuth(req));
const getClerkUserFn = deps.getClerkUser ?? ((userId: string) => clerkClient.users.getUser(userId));

function nowMinus(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function isHttpsUrl(value: string | undefined): boolean {
  if (!value) return true;
  try {
    return new URL(value).protocol === "https:" && !new URL(value).username && !new URL(value).password;
  } catch {
    return false;
  }
}

async function ensureDemoData(): Promise<void> {
  const existing = await readRecord("tenant", "tenant-demo");
  if (existing) return;
  const tenant: Json = {
    id: demoTenantId,
    name: "Demo Tenant",
    tenantId: "demo",
    host: "demo.workday.example",
    restBaseUrl: null,
    demo: true,
    connectionConfigured: false,
    connectionCipher: null,
  };
  await saveRecord("tenant", "tenant-demo", demoTenantId, tenant);

  const eventRows: Json[] = [
    { id: "evt-001", tenantId: demoTenantId, timestamp: nowMinus(0.4), user: "jules.morgan@northstar-demo.example", type: "Failed sign-on", source: "Workday Privacy API", ip: "203.0.113.42", severity: "High", action: "Four failed sign-ons followed by a successful login", rawPayload: { task: "Signon", session: "demo-session-492", userAgent: "Chrome on macOS", result: "Success after 4 failures" } },
    { id: "evt-002", tenantId: demoTenantId, timestamp: nowMinus(1.1), user: "s.chen@northstar-demo.example", type: "Privileged sign-on", source: "Sign-on History RaaS", ip: "198.51.100.18", severity: "Medium", action: "Privileged account signed in outside business hours", rawPayload: { securityGroup: "Tenant Security Administrator", localTime: "02:14", country: "US" } },
    { id: "evt-003", tenantId: demoTenantId, timestamp: nowMinus(2.6), user: "a.patel@northstar-demo.example", type: "Security group change", source: "Group Membership Audit RaaS", ip: "198.51.100.22", severity: "Critical", action: "User added to Tenant Security Administrator", rawPayload: { securityGroup: "Tenant Security Administrator", operation: "Add", initiatedBy: "m.roberts@northstar-demo.example" } },
    { id: "evt-004", tenantId: demoTenantId, timestamp: nowMinus(5), user: "m.roberts@northstar-demo.example", type: "Policy change", source: "Policy Changes RaaS", ip: "198.51.100.18", severity: "High", action: "MFA requirement changed for integration administrators", rawPayload: { policy: "Integration Administrator MFA", previousValue: "Required", newValue: "Exempt", activation: "Pending" } },
    { id: "evt-005", tenantId: demoTenantId, timestamp: nowMinus(11), user: "svc-payroll-demo", type: "Integration system user", source: "ISU Inventory RaaS", ip: "192.0.2.80", severity: "Medium", action: "Integration system user has UI sign-on enabled", rawPayload: { accountType: "Integration System User", uiSignOn: true, passwordExpiry: "Never" } },
    { id: "evt-006", tenantId: demoTenantId, timestamp: nowMinus(19), user: "d.williams@northstar-demo.example", type: "Proxy / impersonation", source: "Proxy Audit RaaS", ip: "203.0.113.88", severity: "Low", action: "Proxy session started in production tenant", rawPayload: { proxyUser: "d.williams@northstar-demo.example", targetUser: "c.brown@northstar-demo.example", environment: "Production" } },
    { id: "evt-007", tenantId: demoTenantId, timestamp: nowMinus(26), user: "r.kim@northstar-demo.example", type: "Bulk data access", source: "Privacy Activity Report", ip: "203.0.113.114", severity: "High", action: "Unusual volume of compensation records viewed", rawPayload: { recordsViewed: 486, domain: "Compensation", windowMinutes: 12 } },
    { id: "evt-008", tenantId: demoTenantId, timestamp: nowMinus(31), user: "e.jones@northstar-demo.example", type: "Sign-on", source: "Workday Privacy API", ip: "198.51.100.5", severity: "Info", action: "Successful sign-on from a new country", rawPayload: { country: "GB", device: "Safari on iPhone", session: "demo-session-119" } },
  ];
  for (const event of eventRows) await saveRecord("event", stringValue(event.id), demoTenantId, event);

  const alertRows: Json[] = [
    { id: "alt-001", tenantId: demoTenantId, severity: "Critical", rule: "Privileged group membership changed", user: "a.patel@northstar-demo.example", firstSeen: nowMinus(2.6), lastSeen: nowMinus(2.5), count: 1, status: "New", assignee: null, notes: "", evidence: ["Added to Tenant Security Administrator", "Initiated by m.roberts@northstar-demo.example", "Production tenant"] },
    { id: "alt-002", tenantId: demoTenantId, severity: "High", rule: "Repeated failed sign-ons followed by success", user: "jules.morgan@northstar-demo.example", firstSeen: nowMinus(0.5), lastSeen: nowMinus(0.4), count: 5, status: "Investigating", assignee: "Security Operations", notes: "Review source IP and MFA challenge.", evidence: ["4 failed sign-ons in 6 minutes", "Successful sign-on from 203.0.113.42", "New device fingerprint"] },
    { id: "alt-003", tenantId: demoTenantId, severity: "High", rule: "MFA policy weakened", user: "m.roberts@northstar-demo.example", firstSeen: nowMinus(5), lastSeen: nowMinus(5), count: 1, status: "Acknowledged", assignee: "A. Security", notes: "", evidence: ["MFA changed from Required to Exempt", "Change is pending activation"] },
    { id: "alt-004", tenantId: demoTenantId, severity: "Medium", rule: "Integration user has interactive sign-on", user: "svc-payroll-demo", firstSeen: nowMinus(11), lastSeen: nowMinus(11), count: 1, status: "New", assignee: null, notes: "", evidence: ["UI sign-on enabled", "Password does not expire"] },
    { id: "alt-005", tenantId: demoTenantId, severity: "Medium", rule: "Privileged account signed in off-hours", user: "s.chen@northstar-demo.example", firstSeen: nowMinus(1.2), lastSeen: nowMinus(1.1), count: 1, status: "New", assignee: null, notes: "", evidence: ["Sign-on at 02:14 local time", "Security group: Tenant Security Administrator"] },
  ];
  for (const alert of alertRows) await saveRecord("alert", stringValue(alert.id), demoTenantId, alert);

  const recommendationRows: Json[] = [
    { id: "rec-001", tenantId: demoTenantId, title: "Review the new privileged group assignment", why: "A new administrator-level membership can grant broad access to tenant configuration.", evidence: "a.patel@northstar-demo.example was added to Tenant Security Administrator 2 hours ago.", remediation: ["Confirm the request with the change owner.", "Remove the assignment if it is not approved.", "Require a second approver for future privileged group changes."], effort: "Low", impact: "High", status: "Accepted" },
    { id: "rec-002", tenantId: demoTenantId, title: "Restore the MFA requirement for integration administrators", why: "The policy change would exempt a sensitive administrator group from MFA.", evidence: "MFA changed from Required to Exempt; the activation is pending.", remediation: ["Review the pending policy change.", "Restore the required MFA setting.", "Add a rule to alert on future MFA exemptions."], effort: "Low", impact: "High", status: "Planned" },
    { id: "rec-003", tenantId: demoTenantId, title: "Restrict interactive sign-on for service accounts", why: "Integration system users generally should not be used for interactive sessions.", evidence: "svc-payroll-demo has UI sign-on enabled and a non-expiring password.", remediation: ["Disable UI sign-on for the integration user.", "Rotate its credential.", "Apply an IP allowlist and review password expiry controls."], effort: "Medium", impact: "High", status: "Accepted" },
    { id: "rec-004", tenantId: demoTenantId, title: "Add a report for dormant privileged accounts", why: "Current data does not show a reliable last-used date for every privileged account.", evidence: "Visibility gap: no configured report covers dormant administrator accounts.", remediation: ["Create a RaaS report for privileged users and last sign-on date.", "Map user, group, and last activity fields.", "Schedule the report daily."], effort: "Medium", impact: "Medium", status: "Planned" },
  ];
  for (const recommendation of recommendationRows) await saveRecord("recommendation", stringValue(recommendation.id), demoTenantId, recommendation);

  const report: Json = {
    id: "rpt-demo-signons",
    tenantId: demoTenantId,
    name: "Sign-on history (demo)",
    endpointUrl: "https://example.invalid/ccx/service/customreport2",
    wsdlUrl: "https://example.invalid/ccx/service/customreport2?wsdl",
    format: "SOAP",
    category: "Sign-ons",
    schedule: "Daily",
    lastRunStatus: "Success",
    rowCount: 184,
    parameters: { startDate: "last_24_hours" },
    fieldMapping: { user: "User", timestamp: "Sign-on Moment", ip: "Source IP", action: "Result" },
  };
  await saveRecord("report", stringValue(report.id), demoTenantId, report);
}

function encryptionKey(): Buffer {
  const configured = process.env.SENTINEL_ENCRYPTION_KEY;
  if (!configured) throw new Error("SENTINEL_ENCRYPTION_KEY is not configured");
  return createHash("sha256").update(configured).digest();
}

function encrypt(value: Json): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${encrypted.toString("base64")}`;
}

function decrypt(value: unknown): Json {
  if (typeof value !== "string") return {};
  const [ivText, tagText, cipherText] = value.split(".");
  if (!ivText || !tagText || !cipherText) throw new Error("Stored connection secret is unreadable");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivText, "base64"));
  decipher.setAuthTag(Buffer.from(tagText, "base64"));
  const clear = Buffer.concat([decipher.update(Buffer.from(cipherText, "base64")), decipher.final()]);
  return JSON.parse(clear.toString("utf8")) as Json;
}

function ipv4IsPrivate(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) return ipv4IsPrivate(address);
  const normalized = address.toLowerCase();
  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice(7);
    return isIP(mapped) === 4 ? ipv4IsPrivate(mapped) : true;
  }
  return normalized === "::" || normalized === "::1" ||
    normalized.startsWith("fc") || normalized.startsWith("fd") ||
    normalized.startsWith("fe8") || normalized.startsWith("fe9") ||
    normalized.startsWith("fea") || normalized.startsWith("feb");
}

async function resolvePublicHost(hostname: string): Promise<Array<{ address: string; family: number }>> {
  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) throw new Error("Private or reserved network addresses are not allowed");
    return [{ address: hostname, family: isIP(hostname) }];
  }
  const results = await lookup(hostname, { all: true, verbatim: true });
  if (results.length === 0 || results.some((item) => isPrivateAddress(item.address))) {
    throw new Error("Host resolves to a private or reserved network address");
  }
  return results.map((item) => ({ address: item.address, family: item.family }));
}

async function safeRequest(urlText: string, options: SafeRequestOptions = {}): Promise<{ status: number; body: string; headers: IncomingHttpHeaders }> {
  const url = new URL(urlText);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Only HTTPS endpoints without embedded credentials are allowed");
  }
  if (url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".local")) {
    throw new Error("Private or local endpoints are not allowed");
  }
  const resolved = await resolvePublicHost(url.hostname);
  return await new Promise((resolve, reject) => {
    const request = https.request(
      {
        protocol: "https:",
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: options.method ?? "GET",
        headers: options.headers,
        servername: url.hostname,
        timeout: options.timeoutMs ?? 10_000,
        lookup: (_hostname, lookupOptions, callback) => {
          if (lookupOptions.all) {
            callback(null, resolved);
          } else {
            callback(null, resolved[0].address, resolved[0].family);
          }
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 2_000_000) {
            request.destroy(new Error("Remote response exceeded the 2 MB limit"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve({
          status: response.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
          headers: response.headers,
        }));
      },
    );
    request.on("timeout", () => request.destroy(new Error("Remote request timed out")));
    request.on("error", reject);
    if (options.body) request.write(options.body);
    request.end();
  });
}

async function requestAccessToken(tenant: Json, tenantRecordId: string): Promise<string> {
  const cached = tokenCache.get(tenantRecordId);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value;
  const connection = decrypt(tenant.connectionCipher);
  const endpoint = stringValue(connection.tokenEndpoint);
  const clientId = stringValue(connection.clientId);
  const clientSecret = stringValue(connection.clientSecret);
  const refreshToken = stringValue(connection.refreshToken);
  if (!endpoint || !clientId || !clientSecret || !refreshToken) {
    throw new Error("OAuth token endpoint, client ID, client secret, and refresh token are required");
  }
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
  }).toString();
  const result = await httpRequest(endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
  });
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`OAuth token request returned HTTP ${result.status}`);
  }
  const tokenData = JSON.parse(result.body) as Json;
  const token = stringValue(tokenData.access_token);
  if (!token) throw new Error("OAuth response did not contain an access token");
  const expires = Number(tokenData.expires_in) || 3600;
  tokenCache.set(tenantRecordId, { value: token, expiresAt: Date.now() + expires * 1000 });
  return token;
}

async function authenticatedRequest(
  tenant: Json,
  tenantRecordId: string,
  url: string,
  options: SafeRequestOptions = {},
): Promise<{ status: number; body: string; headers: IncomingHttpHeaders }> {
  const token = await requestAccessToken(tenant, tenantRecordId);
  const headers = { ...options.headers, authorization: `Bearer ${token}` };
  let result = await httpRequest(url, { ...options, headers });
  if (result.status === 401) {
    tokenCache.delete(tenantRecordId);
    const refreshed = await requestAccessToken(tenant, tenantRecordId);
    result = await httpRequest(url, {
      ...options,
      headers: { ...options.headers, authorization: `Bearer ${refreshed}` },
    });
  }
  return result;
}

function publicTenant(data: Json): Json {
  const { connectionCipher: _neverReturn, ...safe } = data;
  return safe;
}

async function addAudit(userId: string, tenantId: string, action: string, target: string): Promise<void> {
  const id = `evt-${randomUUID()}`;
  const trimmedActorId = userId.trim();
  const isSystem = trimmedActorId.toLowerCase() === "system";
  const actorLabel = isSystem ? "System" : await resolveUserDisplayLabel(trimmedActorId);
  await saveRecord("event", id, tenantId, {
    id,
    tenantId,
    timestamp: new Date().toISOString(),
    user: actorLabel ?? userId,
    type: "Security Sentinel audit",
    source: "Internal audit trail",
    ip: "Unavailable",
    severity: "Info",
    action,
    rawPayload: {
      target,
      actorId: userId,
      ...(actorLabel ? { actorLabel } : {}),
    },
  });
}

async function ensureUserRole(userId: string): Promise<SentinelRole> {
  const id = `member-${userId}`;
  const grants = (await readRecords("admin-bootstrap-grant")).filter((grant) => grant.status === "pending");
  if (grants.length > 0) {
    const identity = await clerkClient.users.getUser(userId);
    const verifiedEmails = identity.emailAddresses
      .filter((email) => email.verification?.status === "verified")
      .map((email) => email.emailAddress.toLowerCase());
    const grant = grants.find((candidate) => verifiedEmails.includes(stringValue(candidate.email).toLowerCase()));
    if (grant) {
      await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(sentinelRecordsTable)
          .where(eq(sentinelRecordsTable.id, stringValue(grant.id))).for("update");
        if (!locked || locked.data.status !== "pending") return;
        const [member] = await tx.select().from(sentinelRecordsTable).where(eq(sentinelRecordsTable.id, id));
        const data = { ...member?.data, id, userId, role: "Admin", tenantIds: member?.data.tenantIds ?? [demoTenantId] };
        await tx.insert(sentinelRecordsTable).values({ id, kind: "member", tenantId: null, data })
          .onConflictDoUpdate({ target: sentinelRecordsTable.id, set: { data, updatedAt: new Date() } });
        await tx.update(sentinelRecordsTable).set({
          data: { ...locked.data, status: "consumed", consumedBy: userId, consumedAt: new Date().toISOString() },
          updatedAt: new Date(),
        }).where(eq(sentinelRecordsTable.id, locked.id));
      });
    }
  }
  const current = await readRecord("member", id);
  if (current && ["Admin", "Analyst", "Viewer"].includes(stringValue(current.role))) {
    return current.role as SentinelRole;
  }
  await db.insert(sentinelRecordsTable).values({
    id, kind: "member", tenantId: null, data: { id, userId, role: "Viewer", tenantIds: [demoTenantId] },
  }).onConflictDoNothing();
  const member = await readRecord("member", id);
  return stringValue(member?.role, "Viewer") as SentinelRole;
}

async function requireSentinelAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const auth = getAuthFn(req);
    if (!auth.userId) {
      res.status(401).json({ error: "Sign in to access Security Sentinel." });
      return;
    }
    const role = deps.ensureUserRole
      ? await deps.ensureUserRole(auth.userId)
      : await ensureUserRole(auth.userId);
    res.locals.sentinelUser = { id: auth.userId, role };
    next();
  } catch (error) {
    req.log.error({ err: error }, "Could not establish Security Sentinel access");
    res.status(500).json({ error: "Could not establish app access." });
  }
}

function requireRole(res: Response, roles: SentinelRole[]): boolean {
  const user = res.locals.sentinelUser as { id: string; role: SentinelRole } | undefined;
  if (!user || !roles.includes(user.role)) {
    res.status(403).json({ error: "Your app role does not allow this action." });
    return false;
  }
  return true;
}

async function canAccessTenant(res: Response, tenantId: string): Promise<boolean> {
  const user = res.locals.sentinelUser as { id: string; role: SentinelRole } | undefined;
  if (!user) return false;
  if (user.role === "Admin" || user.role === "Analyst") return true;
  const member = await readRecord("member", `member-${user.id}`);
  const assigned = Array.isArray(member?.tenantIds) ? member.tenantIds : [demoTenantId];
  return assigned.includes(tenantId);
}

async function getTenantByPublicId(id: string): Promise<{ recordId: string; data: Json } | undefined> {
  const tenants = await readRecords("tenant");
  const match = tenants.find((tenant) => tenant.id === id);
  return match ? { recordId: `tenant-${id}`, data: match } : undefined;
}

function parseXmlNames(xml: string, tag: string): string[] {
  const names = new Set<string>();
  const regex = new RegExp(`<(?:(?:[\\w.-]+):)?${tag}\\b[^>]*\\bname=["']([^"']+)["'][^>]*>`, "gi");
  for (const match of xml.matchAll(regex)) names.add(match[1]);
  return [...names].slice(0, 80);
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function parseResponseRows(body: string, contentType: string): Json[] {
  if (contentType.includes("json") || body.trim().startsWith("{") || body.trim().startsWith("[")) {
    const parsed = JSON.parse(body) as unknown;
    if (Array.isArray(parsed)) return parsed.filter((row): row is Json => typeof row === "object" && row !== null).slice(0, 25);
    if (typeof parsed === "object" && parsed !== null) {
      const record = parsed as Json;
      const collection = record.data ?? record.results ?? record.Report_Entry ?? record.report;
      if (Array.isArray(collection)) return collection.filter((row): row is Json => typeof row === "object" && row !== null).slice(0, 25);
      return [record];
    }
    return [];
  }
  const rowBlocks = [...body.matchAll(/<(?:[\w.-]+:)?Report_Entry\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?Report_Entry>/gi)];
  return rowBlocks.slice(0, 25).map((match) => {
    const row: Json = {};
    for (const field of match[1].matchAll(/<(?:[\w.-]+:)?([\w.-]+)\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?\1>/gi)) {
      row[field[1]] = field[2].replace(/<[^>]+>/g, "").trim();
    }
    return row;
  });
}

router.use(requireSentinelAuth);
router.use((req, res, next) => {
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(req.method)) {
    next();
    return;
  }
  const origin = req.get("origin") ?? req.get("referer");
  const forwardedHost = req.get("x-forwarded-host")?.split(",")[0]?.trim();
  const expectedHost = forwardedHost ?? req.get("host");
  try {
    if (!origin || !expectedHost || new URL(origin).host !== expectedHost) {
      res.status(403).json({ error: "Request origin was not accepted." });
      return;
    }
  } catch {
    res.status(403).json({ error: "Request origin was not accepted." });
    return;
  }
  const key = `${req.ip}:${Math.floor(Date.now() / 60_000)}`;
  const window = requestWindows.get(key) ?? { startedAt: Date.now(), count: 0 };
  window.count += 1;
  requestWindows.set(key, window);
  if (window.count > 30) {
    res.status(429).json({ error: "Too many changes or connection checks. Try again shortly." });
    return;
  }
  next();
});

router.get("/sentinel/session", async (_req, res): Promise<void> => {
  const user = res.locals.sentinelUser as { id: string; role: SentinelRole };
  res.json(GetSentinelSessionResponse.parse({ userId: user.id, role: user.role }));
});

router.get("/sentinel/users", async (_req, res): Promise<void> => {
  if (!requireRole(res, ["Admin"])) return;
  const members = await readRecords("member");
  const uniqueUserIds = [...new Set(members.map((member) => stringValue(member.userId)).filter(Boolean))];
  const resolvedProfiles = new Map<string, { displayName: string | null; email: string | null }>();
  if (uniqueUserIds.length > 0) {
    await Promise.all(
      uniqueUserIds.map(async (uid) => {
        resolvedProfiles.set(uid, await resolveUserProfile(uid));
      }),
    );
  }
  const users = members.map((member) => {
    const userId = stringValue(member.userId);
    const profile = resolvedProfiles.get(userId);
    return {
      userId,
      displayName: profile?.displayName ?? null,
      email: profile?.email ?? null,
      role: stringValue(member.role, "Viewer"),
      tenantIds: Array.isArray(member.tenantIds) ? member.tenantIds.filter((id): id is string => typeof id === "string") : [demoTenantId],
    };
  });
  res.json(ListSentinelUsersResponse.parse(users));
});

router.patch("/sentinel/users", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin"])) return;
  const params = UpdateSentinelUserQueryParams.safeParse(req.query);
  const input = UpdateSentinelUserBody.safeParse(req.body);
  if (!params.success || !input.success) {
    res.status(400).json({ error: "A valid user ID, role, and tenant assignment list are required." });
    return;
  }
  const recordId = `member-${params.data.userId}`;
  const member = await readRecord("member", recordId);
  if (!member) {
    res.status(404).json({ error: "App member not found." });
    return;
  }
  const knownTenants = (await readRecords("tenant")).map((tenant) => stringValue(tenant.id));
  if (input.data.tenantIds.some((id) => !knownTenants.includes(id))) {
    res.status(400).json({ error: "Tenant assignment includes an unknown tenant." });
    return;
  }
  const updated = {
    ...member,
    role: input.data.role,
    tenantIds: [...new Set([demoTenantId, ...input.data.tenantIds])],
  };
  await saveRecord("member", recordId, null, updated);
  const targetProfile = await resolveUserProfile(params.data.userId);
  const actor = res.locals.sentinelUser as { id: string };
  await addAudit(
    actor.id,
    demoTenantId,
    `Changed app role to ${input.data.role}`,
    targetProfile.displayName ?? targetProfile.email ?? params.data.userId,
  );
  res.json(UpdateSentinelUserResponse.parse({
    userId: params.data.userId,
    displayName: targetProfile.displayName,
    email: targetProfile.email,
    role: stringValue(updated.role),
    tenantIds: updated.tenantIds,
  }));
});

router.get("/sentinel/assignees", async (_req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  const members = await readRecords("member");
  const assignableMembers = members.filter((member) => {
    const role = stringValue(member.role, "Viewer");
    return role === "Admin" || role === "Analyst";
  });
  const uniqueUserIds = [...new Set(assignableMembers.map((member) => stringValue(member.userId)).filter(Boolean))];
  const resolvedProfiles = new Map<string, { displayName: string | null; email: string | null }>();
  if (uniqueUserIds.length > 0) {
    await Promise.all(
      uniqueUserIds.map(async (uid) => {
        resolvedProfiles.set(uid, await resolveUserProfile(uid));
      }),
    );
  }
  const assignees = assignableMembers
    .map((member) => {
      const userId = stringValue(member.userId);
      const profile = resolvedProfiles.get(userId);
      const displayName = profile?.displayName ?? null;
      const email = profile?.email ?? null;
      return {
        userId,
        displayName,
        email,
        label: displayName ?? email ?? userId,
        role: stringValue(member.role, "Analyst") as "Admin" | "Analyst",
      };
    })
    .filter((member) => Boolean(member.userId))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) || a.userId.localeCompare(b.userId));
  res.json(ListSentinelAssigneesResponse.parse(assignees));
});

router.get("/sentinel/tenants", async (_req, res): Promise<void> => {
  await ensureDemoData();
  const tenants = [];
  for (const tenant of await readRecords("tenant")) {
    if (await canAccessTenant(res, stringValue(tenant.id))) tenants.push(publicTenant(tenant));
  }
  tenants.sort((a, b) => Number(Boolean(a.demo)) - Number(Boolean(b.demo)));
  res.json(ListSentinelTenantsResponse.parse(tenants));
});

router.post("/sentinel/tenants", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin"])) return;
  const parsed = CreateSentinelTenantBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const input = parsed.data;
  if (![input.restBaseUrl, input.tokenEndpoint, input.authorizationEndpoint].every((url) => isHttpsUrl(url))) {
    res.status(400).json({ error: "Connection endpoints must use HTTPS and must not contain embedded credentials." });
    return;
  }
  const id = randomUUID();
  const credentials: Json = {
    tokenEndpoint: input.tokenEndpoint ?? "",
    authorizationEndpoint: input.authorizationEndpoint ?? "",
    clientId: input.clientId ?? "",
    clientSecret: input.clientSecret ?? "",
    refreshToken: input.refreshToken ?? "",
    isuUsername: input.isuUsername ?? "",
    isuPassword: input.isuPassword ?? "",
  };
  let connectionCipher: string;
  try {
    connectionCipher = encrypt(credentials);
  } catch (error) {
    req.log.error({ err: error }, "Unable to encrypt tenant credentials");
    res.status(503).json({ error: "Credential encryption is not available. Check project secret configuration." });
    return;
  }
  const data: Json = {
    id, name: input.name, tenantId: input.tenantId, host: input.host ?? null,
    restBaseUrl: input.restBaseUrl ?? null, demo: false,
    connectionConfigured: Boolean((credentials.clientId && credentials.clientSecret && credentials.refreshToken) || (credentials.isuUsername && credentials.isuPassword)),
    connectionCipher,
  };
  await saveRecord("tenant", `tenant-${id}`, id, data);
  const user = res.locals.sentinelUser as { id: string };
  await saveRecord("member", `member-${user.id}`, null, {
    id: `member-${user.id}`, userId: user.id, role: "Admin", tenantIds: [demoTenantId, id],
  });
  await addAudit(user.id, id, "Created a tenant connection", stringValue(input.name));
  res.status(201).json(CreateSentinelTenantResponse.parse(publicTenant(data)));
});

router.patch("/sentinel/tenants/:id", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin"])) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const parsed = UpdateSentinelTenantBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const existing = await getTenantByPublicId(id);
  if (!existing || existing.data.demo === true) {
    res.status(404).json({ error: "Tenant not found." });
    return;
  }
  const priorCredentials = decrypt(existing.data.connectionCipher);
  const input = parsed.data;
  if (![input.restBaseUrl, input.tokenEndpoint, input.authorizationEndpoint].every((url) => isHttpsUrl(url))) {
    res.status(400).json({ error: "Connection endpoints must use HTTPS and must not contain embedded credentials." });
    return;
  }
  const clean = (val?: string | null) => (typeof val === "string" ? val.trim() : "");
  const nextCredentials: Json = {
    tokenEndpoint: clean(input.tokenEndpoint) || priorCredentials.tokenEndpoint || "",
    authorizationEndpoint: clean(input.authorizationEndpoint) || priorCredentials.authorizationEndpoint || "",
    clientId: clean(input.clientId) || priorCredentials.clientId || "",
    clientSecret: clean(input.clientSecret) || priorCredentials.clientSecret || "",
    refreshToken: clean(input.refreshToken) || priorCredentials.refreshToken || "",
    isuUsername: clean(input.isuUsername) || priorCredentials.isuUsername || "",
    isuPassword: clean(input.isuPassword) || priorCredentials.isuPassword || "",
  };
  const data: Json = {
    ...existing.data, name: input.name.trim(), tenantId: input.tenantId.trim(), host: clean(input.host) || null,
    restBaseUrl: clean(input.restBaseUrl) || null,
    connectionConfigured: Boolean((nextCredentials.clientId && nextCredentials.clientSecret && nextCredentials.refreshToken) || (nextCredentials.isuUsername && nextCredentials.isuPassword)),
    connectionCipher: encrypt(nextCredentials),
  };
  await saveRecord("tenant", existing.recordId, id, data);
  tokenCache.delete(existing.recordId);
  const user = res.locals.sentinelUser as { id: string };
  await addAudit(user.id, id, "Updated tenant connection settings", stringValue(input.name));
  res.json(UpdateSentinelTenantResponse.parse(publicTenant(data)));
});

router.post("/sentinel/tenants/:id/test-connection", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin"])) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const tenant = await getTenantByPublicId(id);
  if (!tenant || tenant.data.demo === true) {
    res.status(404).json({ error: "A live tenant connection was not found." });
    return;
  }
  let oauthStatus = "Failed";
  let restStatus = "Not tested";
  let soapStatus = "Not configured — add a report with a WSDL URL";
  let accessToken = "";
  try {
    accessToken = await requestAccessToken(tenant.data, tenant.recordId);
    oauthStatus = "Passed — OAuth access token received";
  } catch (error) {
    const message = error instanceof Error ? error.message : "Connection request failed";
    oauthStatus = `Failed — ${message}`;
  }
  const restBase = stringValue(tenant.data.restBaseUrl);
  if (!restBase) {
    restStatus = "Failed — REST base URL is missing";
  } else if (!accessToken) {
    restStatus = "Not tested — OAuth access token unavailable";
  } else {
    try {
      const to = new Date().toISOString();
      const from = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const query = new URLSearchParams({ from, to, limit: "1" }).toString();
      const cleanBase = restBase.replace(/\/+$/, "");
      const restUrl = cleanBase.includes("/ccx/api/privacy/")
        ? `${cleanBase.replace(/\/activityLogging$/, "")}/activityLogging?${query}`
        : `${cleanBase}/ccx/api/privacy/v1/${encodeURIComponent(stringValue(tenant.data.tenantId))}/activityLogging?${query}`;
      const result = await authenticatedRequest(tenant.data, tenant.recordId, restUrl, { headers: { accept: "application/json" } });
      restStatus = result.status >= 200 && result.status < 300
        ? `Passed — HTTP ${result.status}`
        : `Failed — HTTP ${result.status}`;
    } catch (error) {
      restStatus = `Failed — ${error instanceof Error ? error.message : "REST request failed"}`;
    }
  }
  const reports = await readRecords("report", id);
  const wsdl = reports.find((report) => report.format === "SOAP" || report.wsdlUrl);
  if (wsdl) {
    try {
      const credentials = decrypt(tenant.data.connectionCipher);
      const auth: Record<string, string> = accessToken
        ? { authorization: `Bearer ${accessToken}` }
        : credentials.isuUsername && credentials.isuPassword
          ? { authorization: `Basic ${Buffer.from(`${credentials.isuUsername}:${credentials.isuPassword}`).toString("base64")}` }
          : {};
      const result = await httpRequest(stringValue(wsdl.wsdlUrl), { headers: { ...auth, accept: "text/xml, application/xml" } });
      soapStatus = result.status >= 200 && result.status < 300
        ? `Passed — WSDL reachable (HTTP ${result.status})`
        : `Failed — WSDL returned HTTP ${result.status}`;
    } catch (error) {
      soapStatus = `Failed — ${error instanceof Error ? error.message : "WSDL request failed"}`;
    }
  }
  const user = res.locals.sentinelUser as { id: string };
  await addAudit(user.id, id, "Tested a Workday tenant connection", stringValue(tenant.data.name));
  res.json(TestSentinelTenantConnectionResponse.parse({ oauth: oauthStatus, rest: restStatus, soap: soapStatus }));
});

async function ensureTenantRules(tenantId: string): Promise<SentinelRuleRecord[]> {
  const existing = await readRecords("rule", tenantId);
  if (existing.length > 0) {
    return existing as unknown as SentinelRuleRecord[];
  }
  const defaults = buildDefaultRules(tenantId);
  for (const rule of defaults) {
    await saveRecord("rule", rule.id, tenantId, rule as unknown as Json);
  }
  return defaults;
}

async function fetchLiveRowsForSource(
  tenant: { recordId: string; data: Json },
  report: Json,
  maxRows: number,
): Promise<Json[]> {
  const tenantId = stringValue(report.tenantId);
  const credentials = decrypt(tenant.data.connectionCipher);
  let token: string | undefined;
  try {
    token = await requestAccessToken(tenant.data, tenant.recordId);
  } catch {
    // ISU WS-Security / Basic auth fallback when OAuth is unavailable
  }
  const params = typeof report.parameters === "object" && report.parameters !== null ? report.parameters as Json : {};

  if (report.sourceType === "prebuilt" && report.endpointKey === "privacy_activity_logging") {
    if (!token) throw new Error("OAuth credentials are required for Privacy v1 Activity Logging.");
    const queryUrl = buildPrivacyQueryUrl(stringValue(report.endpointUrl), params, maxRows);
    const result = await authenticatedRequest(tenant.data, tenant.recordId, queryUrl, {
      headers: { accept: "application/json" },
    });
    if (result.status < 200 || result.status >= 300) {
      throw new Error(`Privacy API returned HTTP ${result.status}`);
    }
    const parsed = JSON.parse(result.body) as Json;
    const rows = Array.isArray(parsed.data)
      ? parsed.data.filter((item): item is Json => typeof item === "object" && item !== null)
      : [];
    return rows.slice(0, maxRows);
  }

  if (report.sourceType === "prebuilt" && isPrebuiltEndpointKey(report.endpointKey)) {
    const spec = PREBUILT_ENDPOINTS[report.endpointKey];
    const hasIsu = Boolean(credentials.isuUsername && credentials.isuPassword);
    if (!token && !hasIsu) {
      throw new Error("Configure OAuth or Integration System User credentials before syncing SOAP endpoints.");
    }
    const soapEndpoint = stringValue(report.endpointUrl);
    let result: { status: number; body: string; headers: IncomingHttpHeaders } | undefined;
    let firstFault = "";
    if (token) {
      const envelope = buildPrebuiltSoapEnvelope(report.endpointKey, params);
      result = await authenticatedRequest(tenant.data, tenant.recordId, soapEndpoint, {
        method: "POST",
        headers: { "content-type": "text/xml; charset=utf-8", soapaction: spec.operation },
        body: envelope,
      });
      if (result.status >= 400) {
        const m = result.body.match(/<faultstring[^>]*>([\s\S]*?)<\/faultstring>/i);
        firstFault = m ? m[1].trim().slice(0, 180) : `HTTP ${result.status}`;
      }
    }
    if ((!result || result.status >= 400) && hasIsu) {
      const wsseEnvelope = buildPrebuiltSoapEnvelope(report.endpointKey, params, {
        username: stringValue(credentials.isuUsername),
        password: stringValue(credentials.isuPassword),
        tenantId: stringValue(tenant.data.tenantId),
      });
      const isuResult = await httpRequest(soapEndpoint, {
        method: "POST",
        headers: { "content-type": "text/xml; charset=utf-8", soapaction: spec.operation },
        body: wsseEnvelope,
      });
      if (isuResult.status >= 200 && isuResult.status < 300) {
        result = isuResult;
      } else if (!firstFault) {
        const m = isuResult.body.match(/<faultstring[^>]*>([\s\S]*?)<\/faultstring>/i);
        firstFault = m ? m[1].trim().slice(0, 180) : `HTTP ${isuResult.status}`;
        result = isuResult;
      }
    }
    if (!result || result.status < 200 || result.status >= 300) {
      throw new Error(firstFault || `SOAP request returned HTTP ${result?.status ?? 0}`);
    }
    return parseSoapResponseRows(result.body, spec.responseItemTag).slice(0, maxRows);
  }

  // Custom RaaS report
  const headers: Record<string, string> = { accept: "application/json, application/xml, text/xml" };
  if (token) headers.authorization = `Bearer ${token}`;
  else if (credentials.isuUsername && credentials.isuPassword) {
    headers.authorization = `Basic ${Buffer.from(`${credentials.isuUsername}:${credentials.isuPassword}`).toString("base64")}`;
  } else {
    throw new Error("Configure OAuth or Integration System User credentials before syncing.");
  }
  const endpoint = new URL(stringValue(report.endpointUrl));
  for (const [key, value] of Object.entries(params)) {
    const resolvedValue = value === "last_24_hours" ? new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() : String(value);
    endpoint.searchParams.set(key, resolvedValue);
  }
  const result = token
    ? await authenticatedRequest(tenant.data, tenant.recordId, endpoint.toString(), { headers: { accept: "application/json, application/xml, text/xml" } })
    : await httpRequest(endpoint.toString(), { headers });
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Report request returned HTTP ${result.status}`);
  }
  return parseResponseRows(result.body, String(result.headers["content-type"] ?? "")).slice(0, maxRows);
}

function publicSlackIntegration(tenantId: string, record?: Json) {
  if (!record) {
    return {
      tenantId,
      configured: false,
      hasBotToken: false,
      targetType: "channel" as SlackTargetType,
      target: "",
      autoNotify: false,
      minSeverity: "High" as (typeof severityNames)[number],
      workspaceName: null,
      botUser: null,
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestError: null,
      updatedAt: null,
    };
  }
  const hasBotToken = typeof record.tokenCipher === "string" && record.tokenCipher.length > 0;
  const target = stringValue(record.target);
  const rawMin = stringValue(record.minSeverity, "High");
  const minSeverity = (severityNames.includes(rawMin as (typeof severityNames)[number])
    ? rawMin
    : "High") as (typeof severityNames)[number];
  return {
    tenantId,
    configured: hasBotToken && target.length > 0,
    hasBotToken,
    targetType: (record.targetType === "user" ? "user" : "channel") as SlackTargetType,
    target,
    autoNotify: Boolean(record.autoNotify),
    minSeverity,
    workspaceName: typeof record.workspaceName === "string" ? record.workspaceName : null,
    botUser: typeof record.botUser === "string" ? record.botUser : null,
    lastTestedAt: typeof record.lastTestedAt === "string" ? record.lastTestedAt : null,
    lastTestStatus: typeof record.lastTestStatus === "string" ? record.lastTestStatus : null,
    lastTestError: typeof record.lastTestError === "string" ? record.lastTestError : null,
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : null,
  };
}

function publicLlmIntegration(tenantId: string, record?: Json) {
  if (!record) {
    return {
      tenantId,
      configured: false,
      hasApiKey: false,
      provider: "openai" as LlmProvider,
      model: DEFAULT_LLM_MODELS.openai,
      aiEnabled: false,
      lastTestedAt: null,
      lastTestStatus: null,
      lastTestError: null,
      updatedAt: null,
    };
  }
  const hasApiKey = typeof record.apiKeyCipher === "string" && record.apiKeyCipher.length > 0;
  const provider: LlmProvider = isLlmProvider(record.provider) ? record.provider : "openai";
  const model = stringValue(record.model, DEFAULT_LLM_MODELS[provider]).trim() || DEFAULT_LLM_MODELS[provider];
  return {
    tenantId,
    configured: hasApiKey && model.length > 0,
    hasApiKey,
    provider,
    model,
    aiEnabled: Boolean(record.aiEnabled),
    lastTestedAt: typeof record.lastTestedAt === "string" ? record.lastTestedAt : null,
    lastTestStatus: typeof record.lastTestStatus === "string" ? record.lastTestStatus : null,
    lastTestError: typeof record.lastTestError === "string" ? record.lastTestError : null,
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : null,
  };
}

function toSlackAlertPayload(alert: Json): SlackAlertPayload {
  return {
    id: stringValue(alert.id),
    severity: stringValue(alert.severity, "Medium"),
    rule: stringValue(alert.rule, "Security Alert"),
    user: stringValue(alert.user, "Unknown"),
    status: stringValue(alert.status, "New"),
    count: typeof alert.count === "number" ? alert.count : 1,
    firstSeen: stringValue(alert.firstSeen),
    lastSeen: stringValue(alert.lastSeen),
    evidence: Array.isArray(alert.evidence)
      ? alert.evidence.filter((item): item is string => typeof item === "string")
      : [],
    notes: typeof alert.notes === "string" ? alert.notes : "",
    assignee: typeof alert.assignee === "string" ? alert.assignee : null,
  };
}

type SlackDeliveryTrigger = "automatic" | "manual";

function extractClerkPrimaryEmail(identity: ClerkUserIdentity): string | null {
  const primaryEmail =
    identity.primaryEmailAddress?.emailAddress?.trim()
    || identity.emailAddresses?.find((e) => e.id && e.id === identity.primaryEmailAddressId)?.emailAddress?.trim()
    || identity.emailAddresses?.[0]?.emailAddress?.trim();
  return primaryEmail || null;
}

function formatClerkUserLabel(identity: ClerkUserIdentity): string | null {
  const fullName = identity.fullName?.trim();
  if (fullName) return fullName;
  const nameParts = [identity.firstName?.trim(), identity.lastName?.trim()].filter(Boolean);
  if (nameParts.length > 0) return nameParts.join(" ");
  const primaryEmail = extractClerkPrimaryEmail(identity);
  if (primaryEmail) return primaryEmail;
  const username = identity.username?.trim();
  if (username) return username;
  return null;
}

async function resolveUserProfile(userId: string): Promise<{ displayName: string | null; email: string | null }> {
  const trimmedId = userId.trim();
  if (!trimmedId || trimmedId.toLowerCase() === "system") {
    return { displayName: null, email: null };
  }
  const cached = userProfileCache.get(trimmedId);
  if (cached && cached.expiresAt > Date.now()) {
    return { displayName: cached.displayName, email: cached.email };
  }
  try {
    const identity = await getClerkUserFn(trimmedId);
    const displayName = identity ? formatClerkUserLabel(identity) : null;
    const email = identity ? extractClerkPrimaryEmail(identity) : null;
    userProfileCache.set(trimmedId, {
      displayName,
      email,
      expiresAt: Date.now() + (displayName || email ? 5 * 60_000 : 60_000),
    });
    return { displayName, email };
  } catch {
    userProfileCache.set(trimmedId, { displayName: null, email: null, expiresAt: Date.now() + 60_000 });
    return { displayName: null, email: null };
  }
}

async function resolveUserDisplayLabel(userId: string): Promise<string | null> {
  const profile = await resolveUserProfile(userId);
  return profile.displayName ?? profile.email;
}

function isInternalAuditEvent(event: Json): boolean {
  return (
    stringValue(event.source) === "Internal audit trail"
    || stringValue(event.type) === "Security Sentinel audit"
  );
}

function getUnresolvedAuditActorId(event: Json): string | null {
  if (!isInternalAuditEvent(event)) return null;
  const currentUser = stringValue(event.user).trim();
  if (!currentUser || currentUser.toLowerCase() === "system") return null;
  const rawPayload = typeof event.rawPayload === "object" && event.rawPayload !== null
    ? (event.rawPayload as Json)
    : null;
  const actorId = rawPayload && typeof rawPayload.actorId === "string" ? rawPayload.actorId.trim() : "";
  if (actorId && actorId.toLowerCase() === "system") return null;
  if (actorId && currentUser === actorId) return actorId;
  if (/^user_[a-zA-Z0-9]+$/.test(currentUser)) return currentUser;
  return null;
}

async function enrichAuditEvents(events: Json[]): Promise<Json[]> {
  const idsToResolve = new Set<string>();
  for (const event of events) {
    const unresolvedId = getUnresolvedAuditActorId(event);
    if (unresolvedId) idsToResolve.add(unresolvedId);
  }
  if (idsToResolve.size === 0) return events;
  const resolvedLabels = new Map<string, string | null>();
  await Promise.all(
    [...idsToResolve].map(async (uid) => {
      resolvedLabels.set(uid, await resolveUserDisplayLabel(uid));
    }),
  );
  return events.map((event) => {
    const unresolvedId = getUnresolvedAuditActorId(event);
    if (!unresolvedId) return event;
    const label = resolvedLabels.get(unresolvedId);
    return label ? { ...event, user: label } : event;
  });
}

async function recordSlackDelivery(entry: {
  alertId: string;
  tenantId: string;
  trigger: SlackDeliveryTrigger;
  targetType: SlackTargetType;
  target: string;
  resolvedChannel: string | null;
  status: "sent" | "failed";
  sentBy: string | null;
  sentByLabel: string | null;
  note: string | null;
  messageTs: string | null;
  error: string | null;
}): Promise<void> {
  const id = `sdel-${randomUUID()}`;
  const sentAt = new Date().toISOString();
  await saveRecord("slack_delivery", id, entry.tenantId, {
    id,
    alertId: entry.alertId,
    tenantId: entry.tenantId,
    trigger: entry.trigger,
    targetType: entry.targetType,
    target: entry.target,
    resolvedChannel: entry.resolvedChannel,
    status: entry.status,
    sentBy: entry.sentBy,
    sentByLabel: entry.sentByLabel,
    note: entry.note,
    messageTs: entry.messageTs,
    error: entry.error,
    sentAt,
  });
}

function publicSlackDelivery(record: Json) {
  return {
    id: stringValue(record.id),
    alertId: stringValue(record.alertId),
    tenantId: stringValue(record.tenantId),
    trigger: (record.trigger === "automatic" ? "automatic" : "manual") as SlackDeliveryTrigger,
    targetType: (record.targetType === "user" ? "user" : "channel") as SlackTargetType,
    target: stringValue(record.target),
    resolvedChannel: typeof record.resolvedChannel === "string" ? record.resolvedChannel : null,
    status: (record.status === "sent" ? "sent" : "failed") as "sent" | "failed",
    sentBy: typeof record.sentBy === "string" ? record.sentBy : null,
    sentByLabel: typeof record.sentByLabel === "string" && record.sentByLabel.trim().length > 0 ? record.sentByLabel.trim() : null,
    note: typeof record.note === "string" && record.note.trim().length > 0 ? record.note : null,
    messageTs: typeof record.messageTs === "string" ? record.messageTs : null,
    error: typeof record.error === "string" ? record.error : null,
    sentAt: stringValue(record.sentAt),
  };
}

async function notifySlackForNewAlerts(tenantId: string, newAlerts: Json[]): Promise<void> {
  if (newAlerts.length === 0) return;
  try {
    const record = await readRecord("slack_integration", `slack-${tenantId}`);
    if (!record || !record.autoNotify || !record.tokenCipher) return;
    const target = stringValue(record.target).trim();
    if (!target) return;
    const minSeverity = stringValue(record.minSeverity, "High");
    const eligible = newAlerts.filter((alert) => meetsMinSeverity(stringValue(alert.severity), minSeverity));
    if (eligible.length === 0) return;

    const secret = decrypt(record.tokenCipher);
    const botToken = stringValue(secret.botToken).trim();
    if (!botToken) return;

    const tenant = await getTenantByPublicId(tenantId);
    const tenantName = stringValue(tenant?.data.name, tenantId);
    const targetType: SlackTargetType = record.targetType === "user" ? "user" : "channel";

    let sent = 0;
    let failed = 0;
    for (const alert of eligible.slice(0, 10)) {
      const outcome = await sendSlackAlertMessage(httpRequest, {
        botToken,
        tenantName,
        targetType,
        target,
        alert: toSlackAlertPayload(alert),
      });
      await recordSlackDelivery({
        alertId: stringValue(alert.id),
        tenantId,
        trigger: "automatic",
        targetType: outcome.targetType,
        target: outcome.target,
        resolvedChannel: outcome.resolvedChannel,
        status: outcome.ok ? "sent" : "failed",
        sentBy: null,
        sentByLabel: null,
        note: null,
        messageTs: outcome.messageTs,
        error: outcome.error,
      });
      if (outcome.ok) sent += 1;
      else failed += 1;
    }

    if (sent > 0 || failed > 0) {
      const summary = failed > 0
        ? `Auto-notified Slack (${sent} sent, ${failed} failed)`
        : `Auto-notified Slack (${sent} alert${sent === 1 ? "" : "s"} sent)`;
      await addAudit("system", tenantId, summary, `${targetType === "channel" ? "Channel" : "Individual"}: ${target}`);
    }
  } catch {
    // Best-effort delivery: never fail a tenant sync if Slack is unreachable or misconfigured
  }
}

async function recomputeTenantSecurityState(tenantId: string): Promise<number> {
  const [rules, events, reports, existingAlerts, existingRecs] = await Promise.all([
    ensureTenantRules(tenantId),
    readRecords("event", tenantId),
    readRecords("report", tenantId),
    readRecords("alert", tenantId),
    readRecords("recommendation", tenantId),
  ]);
  const existingAlertIds = new Set(existingAlerts.map((alert) => stringValue(alert.id)));
  const generatedAlerts = evaluateRulesForTenant(tenantId, rules, events, reports, existingAlerts);
  const newlyCreatedAlerts: Json[] = [];
  for (const alert of generatedAlerts) {
    const alertId = stringValue(alert.id);
    await saveRecord("alert", alertId, tenantId, alert);
    if (!existingAlertIds.has(alertId)) {
      newlyCreatedAlerts.push(alert);
    }
  }
  const allAlerts = await readRecords("alert", tenantId);
  const generatedRecs = buildRecommendationsForTenant(tenantId, reports, events, allAlerts, existingRecs);
  for (const rec of generatedRecs) {
    await saveRecord("recommendation", stringValue(rec.id), tenantId, rec);
  }
  await notifySlackForNewAlerts(tenantId, newlyCreatedAlerts);
  return generatedAlerts.length;
}

async function runSingleSourceSync(
  tenant: { recordId: string; data: Json },
  reportRecordId: string,
  report: Json,
): Promise<{ reportId: string; reportName: string; status: string; fetchedRows: number; ingestedEvents: number; error: string | null }> {
  const tenantId = stringValue(report.tenantId);
  const reportId = stringValue(report.id);
  const reportName = stringValue(report.name);
  const nowIso = new Date().toISOString();

  if (tenant.data.demo === true) {
    return { reportId, reportName, status: "Demo", fetchedRows: 0, ingestedEvents: 0, error: null };
  }

  try {
    const rows = await fetchLiveRowsForSource(tenant, report, 200);
    let ingested = 0;
    for (const row of rows) {
      const normalized = normalizeRowToEvent(tenantId, report, row);
      await saveRecord("event", stringValue(normalized.id), tenantId, normalized);
      ingested += 1;
    }
    await saveRecord("report", reportRecordId, tenantId, {
      ...report,
      lastRunStatus: "Success",
      lastRunAt: nowIso,
      lastError: null,
      rowCount: rows.length,
    });
    return { reportId, reportName, status: "Success", fetchedRows: rows.length, ingestedEvents: ingested, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Sync failed";
    await saveRecord("report", reportRecordId, tenantId, {
      ...report,
      lastRunStatus: "Failed",
      lastRunAt: nowIso,
      lastError: message,
    });
    return { reportId, reportName, status: "Failed", fetchedRows: 0, ingestedEvents: 0, error: message };
  }
}

router.post("/sentinel/tenants/:id/sync", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!(await canAccessTenant(res, id))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const tenant = await getTenantByPublicId(id);
  if (!tenant) {
    res.status(404).json({ error: "Tenant not found." });
    return;
  }
  const reportRows = await listReportRows(id);

  const results = [];
  for (const row of reportRows) {
    const run = await runSingleSourceSync(tenant, row.id, row.data);
    results.push({ ...run, alertsGenerated: 0 });
  }
  const alertsGenerated = tenant.data.demo === true ? 0 : await recomputeTenantSecurityState(id);
  const syncedAt = new Date().toISOString();
  await saveRecord("tenant", tenant.recordId, id, { ...tenant.data, lastSyncAt: syncedAt });
  const user = res.locals.sentinelUser as { id: string };
  await addAudit(user.id, id, `Synced ${results.length} data source(s)`, stringValue(tenant.data.name));

  res.json(SyncSentinelTenantResponse.parse({
    tenantId: id,
    syncedAt,
    sourcesRun: results.length,
    sourcesSucceeded: results.filter((r) => r.status === "Success").length,
    sourcesFailed: results.filter((r) => r.status === "Failed").length,
    ingestedEvents: results.reduce((sum, r) => sum + r.ingestedEvents, 0),
    alertsGenerated,
    results,
  }));
});

router.post("/sentinel/reports/:id/sync", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const reportRecordId = (await readRecord("report", `report-${id}`)) ? `report-${id}` : id;
  const report = await readRecord("report", reportRecordId);
  if (!report) {
    res.status(404).json({ error: "Data source not found." });
    return;
  }
  const tenantId = stringValue(report.tenantId);
  if (!(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const tenant = await getTenantByPublicId(tenantId);
  if (!tenant) {
    res.status(404).json({ error: "Tenant not found." });
    return;
  }
  const run = await runSingleSourceSync(tenant, reportRecordId, report);
  const alertsGenerated = tenant.data.demo === true ? 0 : await recomputeTenantSecurityState(tenantId);
  await saveRecord("tenant", tenant.recordId, tenantId, { ...tenant.data, lastSyncAt: new Date().toISOString() });
  const user = res.locals.sentinelUser as { id: string };
  await addAudit(user.id, tenantId, `Synced data source (${run.status})`, run.reportName);
  res.json(SyncSentinelReportResponse.parse({ ...run, alertsGenerated }));
});

router.delete("/sentinel/reports/:id", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  await ensureDemoData();
  const prefixedId = `report-${id}`;
  const prefixedReport = await readRecord("report", prefixedId);
  const reportRecordId = prefixedReport ? prefixedId : id;
  const report = prefixedReport ?? await readRecord("report", id);
  if (!report) {
    res.status(404).json({ error: "Data source not found." });
    return;
  }
  const tenantId = stringValue(report.tenantId);
  if (!(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  await deleteRecord("report", reportRecordId);
  const user = res.locals.sentinelUser as { id: string };
  await addAudit(user.id, tenantId, "Deleted a data source", stringValue(report.name));
  res.json(DeleteSentinelReportResponse.parse({ deleted: true }));
});

router.get("/sentinel/rules", async (req, res): Promise<void> => {
  await ensureDemoData();
  const tenantId = typeof req.query.tenantId === "string" ? req.query.tenantId : "";
  if (!tenantId || !(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const rules = await ensureTenantRules(tenantId);
  res.json(ListSentinelRulesResponse.parse(rules));
});

router.patch("/sentinel/rules/:id", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const parsed = UpdateSentinelRuleBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const rule = await readRecord("rule", id);
  if (!rule) {
    res.status(404).json({ error: "Detection rule not found." });
    return;
  }
  const tenantId = stringValue(rule.tenantId);
  if (!(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const updated: Json = { ...rule, ...parsed.data };
  await saveRecord("rule", id, tenantId, updated);
  const user = res.locals.sentinelUser as { id: string };
  await addAudit(user.id, tenantId, `Updated detection rule (${updated.enabled ? "enabled" : "disabled"})`, stringValue(updated.name));
  res.json(UpdateSentinelRuleResponse.parse(updated));
});

router.get("/sentinel/overview", async (req, res): Promise<void> => {
  await ensureDemoData();
  const tenantId = typeof req.query.tenantId === "string" ? req.query.tenantId : "";
  if (!tenantId || !(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const [alerts, events, recommendations, reports] = await Promise.all([
    readRecords("alert", tenantId),
    readRecords("event", tenantId),
    readRecords("recommendation", tenantId),
    readRecords("report", tenantId),
  ]);
  const open = alerts.filter((alert) => !["Resolved", "False Positive"].includes(stringValue(alert.status)));
  const severityCounts: Json = {};
  for (const severity of severityNames) severityCounts[severity] = open.filter((alert) => alert.severity === severity).length;
  const score = Math.max(0, 100 - (severityCounts.Critical as number) * 18 - (severityCounts.High as number) * 9 - (severityCounts.Medium as number) * 4);
  const tenant = await getTenantByPublicId(tenantId);

  const realEvents = events.filter((e) => stringValue(e.source) !== "Internal audit trail");
  const sortedEvents = [...(realEvents.length > 0 ? realEvents : events)]
    .sort((a, b) => stringValue(b.timestamp).localeCompare(stringValue(a.timestamp)));

  // Compute top risky users from open alerts + real events
  const sevRank: Record<string, number> = { Critical: 4, High: 3, Medium: 2, Low: 1, Info: 0 };
  const userMap = new Map<string, { alertCount: number; eventCount: number; highestSeverity: string }>();
  for (const a of open) {
    const u = stringValue(a.user, "Unknown");
    const entry = userMap.get(u) ?? { alertCount: 0, eventCount: 0, highestSeverity: "Info" };
    entry.alertCount += 1;
    const sev = stringValue(a.severity, "Info");
    if ((sevRank[sev] ?? 0) > (sevRank[entry.highestSeverity] ?? 0)) entry.highestSeverity = sev;
    userMap.set(u, entry);
  }
  for (const e of realEvents) {
    const u = stringValue(e.user, "Unknown");
    const entry = userMap.get(u) ?? { alertCount: 0, eventCount: 0, highestSeverity: "Info" };
    entry.eventCount += 1;
    const sev = stringValue(e.severity, "Info");
    if ((sevRank[sev] ?? 0) > (sevRank[entry.highestSeverity] ?? 0)) entry.highestSeverity = sev;
    userMap.set(u, entry);
  }
  const riskyUsers = [...userMap.entries()]
    .map(([user, stats]) => ({ user, ...stats }))
    .sort((a, b) => (b.alertCount * 100 + (sevRank[b.highestSeverity] ?? 0) * 10 + b.eventCount) - (a.alertCount * 100 + (sevRank[a.highestSeverity] ?? 0) * 10 + a.eventCount))
    .slice(0, 5);

  const succeededSources = reports.filter((r) => stringValue(r.lastRunStatus).toLowerCase() === "success").length;
  const failedSources = reports.filter((r) => stringValue(r.lastRunStatus).toLowerCase() === "failed").length;
  const dataSourceHealth = tenant?.data.demo
    ? "Demo data"
    : reports.length === 0
      ? "No data sources"
      : succeededSources === 0 && failedSources === 0
        ? "Ready to sync"
        : failedSources > 0
          ? `${succeededSources} synced · ${failedSources} need review`
          : `${succeededSources} of ${reports.length} synced`;

  const dataSourceOutputs = buildDataSourceOutputs(reports, realEvents);
  const recentEvents = await enrichAuditEvents(sortedEvents.slice(0, 6));
  const overview = {
    postureScore: score,
    postureTrend: 0,
    openAlerts: open.length,
    alertsBySeverity: severityCounts,
    recentEvents,
    recommendations: recommendations.slice(0, 3),
    dataSourceHealth,
    lastSyncAt: typeof tenant?.data.lastSyncAt === "string" ? tenant.data.lastSyncAt : null,
    totalEvents: realEvents.length,
    riskyUsers,
    dataSourceOutputs,
  };
  res.json(GetSentinelOverviewResponse.parse(overview));
});

function overviewPrefsRecordId(userId: string, tenantId: string): string {
  const digest = createHash("sha256").update(`${userId}:${tenantId}`).digest("hex").slice(0, 24);
  return `overview-prefs-${digest}`;
}

router.get("/sentinel/overview/preferences", async (req, res): Promise<void> => {
  await ensureDemoData();
  const tenantId = typeof req.query.tenantId === "string" ? req.query.tenantId : "";
  if (!tenantId || !(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const user = res.locals.sentinelUser as { id: string };
  const record = await readRecord("overview_prefs", overviewPrefsRecordId(user.id, tenantId));
  const prefs = record ? normalizeOverviewPreferences(record) : getDefaultOverviewPreferences();
  res.json(GetSentinelOverviewPreferencesResponse.parse(prefs));
});

router.put("/sentinel/overview/preferences", async (req, res): Promise<void> => {
  await ensureDemoData();
  const tenantId = typeof req.query.tenantId === "string" ? req.query.tenantId : "";
  if (!tenantId || !(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const parsed = UpdateSentinelOverviewPreferencesBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const user = res.locals.sentinelUser as { id: string };
  const normalized = normalizeOverviewPreferences({
    ...parsed.data,
    updatedAt: new Date().toISOString(),
  });
  await saveRecord("overview_prefs", overviewPrefsRecordId(user.id, tenantId), tenantId, normalized);
  res.json(UpdateSentinelOverviewPreferencesResponse.parse(normalized));
});

router.get("/sentinel/reports", async (req, res): Promise<void> => {
  await ensureDemoData();
  const tenantId = typeof req.query.tenantId === "string" ? req.query.tenantId : "";
  if (!tenantId || !(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  res.json(ListSentinelReportsResponse.parse(await readRecords("report", tenantId)));
});

router.post("/sentinel/reports", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  const parsed = CreateSentinelReportBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const input = parsed.data;
  if (!(await canAccessTenant(res, input.tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const tenant = await getTenantByPublicId(input.tenantId);
  if (!tenant) {
    res.status(404).json({ error: "Tenant not found." });
    return;
  }

  const sourceType = input.sourceType === "prebuilt" ? "prebuilt" : "report";
  const params = (input.parameters ?? {}) as Json;
  let endpointUrl = input.endpointUrl?.trim() ?? "";
  let wsdlUrl = input.wsdlUrl?.trim() ?? "";
  let format = input.format;
  let category = input.category;
  let endpointKey: string | null = null;

  if (sourceType === "prebuilt") {
    if (!isPrebuiltEndpointKey(input.endpointKey)) {
      res.status(400).json({ error: "Select a valid prebuilt Workday endpoint." });
      return;
    }
    endpointKey = input.endpointKey;
    try {
      const resolved = resolvePrebuiltUrls(input.endpointKey, tenant.data, params);
      endpointUrl = endpointUrl || resolved.endpointUrl;
      wsdlUrl = wsdlUrl || resolved.wsdlUrl;
      format = resolved.spec.format;
      category = input.category || resolved.spec.category;
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Could not derive endpoint URL for this tenant." });
      return;
    }
    if (!isHttpsUrl(endpointUrl) || (wsdlUrl && !isHttpsUrl(wsdlUrl))) {
      res.status(400).json({ error: "Prebuilt endpoint URLs must use HTTPS." });
      return;
    }
  } else {
    if (!endpointUrl || !wsdlUrl || !isHttpsUrl(endpointUrl) || !isHttpsUrl(wsdlUrl)) {
      res.status(400).json({ error: "Report endpoint and WSDL URLs are required and must use HTTPS." });
      return;
    }
  }

  const id = randomUUID();
  const data: Json = {
    id,
    tenantId: input.tenantId,
    name: input.name,
    sourceType,
    endpointKey,
    endpointUrl,
    wsdlUrl,
    format,
    category,
    schedule: input.schedule,
    lastRunStatus: "Not run",
    rowCount: 0,
    parameters: params,
    fieldMapping: input.fieldMapping ?? {},
  };
  await saveRecord("report", `report-${id}`, input.tenantId, data);
  const user = res.locals.sentinelUser as { id: string };
  await addAudit(user.id, input.tenantId, sourceType === "prebuilt" ? "Added a prebuilt data source" : "Added a custom report", input.name);
  res.status(201).json(CreateSentinelReportResponse.parse(data));
});

router.post("/sentinel/reports/:id/preview", async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  await ensureDemoData();
  const reportRecordId = (await readRecord("report", `report-${id}`)) ? `report-${id}` : id;
  const report = await readRecord("report", reportRecordId);
  if (!report) {
    res.status(404).json({ error: "Data source not found." });
    return;
  }
  const tenantId = stringValue(report.tenantId);
  if (!(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const tenant = await getTenantByPublicId(tenantId);
  if (!tenant) {
    res.status(404).json({ error: "Tenant not found." });
    return;
  }
  if (tenant.data.demo === true) {
    const events = await readRecords("event", tenantId);
    const rows = events.slice(0, 4).map((event) => ({
      User: event.user, Timestamp: event.timestamp, "Source IP": event.ip, Action: event.action,
    }));
    const demoOp = isPrebuiltEndpointKey(report.endpointKey)
      ? PREBUILT_ENDPOINTS[report.endpointKey].operation
      : "Get_Report_Data";
    res.json(PreviewSentinelReportResponse.parse({
      operations: [demoOp],
      fields: ["User", "Timestamp", "Source IP", "Action"],
      rows,
    }));
    return;
  }
  try {
    const credentials = decrypt(tenant.data.connectionCipher);
    let token: string | undefined;
    try {
      token = await requestAccessToken(tenant.data, `tenant-${tenantId}`);
    } catch {
      // Basic / WS-Security authentication is a supported fallback when OAuth is unavailable.
    }
    const params = typeof report.parameters === "object" && report.parameters !== null ? report.parameters as Json : {};
    const user = res.locals.sentinelUser as { id: string };

    // Prebuilt REST endpoint (Privacy v1 Activity Logging)
    if (report.sourceType === "prebuilt" && report.endpointKey === "privacy_activity_logging") {
      if (!token) {
        res.status(400).json({ error: "OAuth credentials are required to query the Workday Privacy REST API." });
        return;
      }
      const queryUrl = buildPrivacyQueryUrl(stringValue(report.endpointUrl), params, 25);
      const result = await authenticatedRequest(tenant.data, `tenant-${tenantId}`, queryUrl, {
        headers: { accept: "application/json" },
      });
      if (result.status < 200 || result.status >= 300) {
        res.status(502).json({ error: `Privacy API request returned HTTP ${result.status}` });
        return;
      }
      const rows = parseResponseRows(result.body, String(result.headers["content-type"] ?? ""));
      const fields = rows.length > 0 ? Object.keys(rows[0]) : ["activityAction", "requestTime", "systemAccount", "taskDisplayName"];
      await saveRecord("report", reportRecordId, tenantId, {
        ...report,
        lastRunStatus: "Success",
        rowCount: rows.length,
      });
      await addAudit(user.id, tenantId, "Previewed a prebuilt data source", stringValue(report.name));
      res.json(PreviewSentinelReportResponse.parse({
        operations: ["GET /activityLogging"],
        fields,
        rows,
      }));
      return;
    }

    // Prebuilt SOAP endpoints
    if (report.sourceType === "prebuilt" && isPrebuiltEndpointKey(report.endpointKey)) {
      const spec = PREBUILT_ENDPOINTS[report.endpointKey];
      const hasIsu = Boolean(credentials.isuUsername && credentials.isuPassword);
      if (!token && !hasIsu) {
        res.status(400).json({ error: "Configure OAuth or Integration System User credentials before previewing SOAP endpoints." });
        return;
      }
      const wsse = !token && hasIsu
        ? {
            username: stringValue(credentials.isuUsername),
            password: stringValue(credentials.isuPassword),
            tenantId: stringValue(tenant.data.tenantId),
          }
        : undefined;
      const envelope = buildPrebuiltSoapEnvelope(report.endpointKey, params, wsse);
      const soapEndpoint = stringValue(report.endpointUrl);
      const result = token
        ? await authenticatedRequest(tenant.data, `tenant-${tenantId}`, soapEndpoint, {
            method: "POST",
            headers: { "content-type": "text/xml; charset=utf-8", soapaction: spec.operation },
            body: envelope,
          })
        : await httpRequest(soapEndpoint, {
            method: "POST",
            headers: { "content-type": "text/xml; charset=utf-8", soapaction: spec.operation },
            body: envelope,
          });
      if (result.status < 200 || result.status >= 300) {
        const faultMatch = result.body.match(/<faultstring[^>]*>([\s\S]*?)<\/faultstring>/i);
        const faultDetail = faultMatch ? ` — ${faultMatch[1].trim().slice(0, 180)}` : "";
        res.status(502).json({ error: `SOAP request returned HTTP ${result.status}${faultDetail}` });
        return;
      }
      const rows = parseSoapResponseRows(result.body, spec.responseItemTag);
      const fields = rows.length > 0 ? [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(0, 40) : [];
      await saveRecord("report", reportRecordId, tenantId, {
        ...report,
        lastRunStatus: "Success",
        rowCount: rows.length,
      });
      await addAudit(user.id, tenantId, "Previewed a prebuilt data source", stringValue(report.name));
      res.json(PreviewSentinelReportResponse.parse({
        operations: [spec.operation],
        fields,
        rows,
      }));
      return;
    }

    // Custom RaaS Report
    const wsdlResult = await httpRequest(stringValue(report.wsdlUrl), { headers: { accept: "text/xml, application/xml" } });
    if (wsdlResult.status < 200 || wsdlResult.status >= 300) {
      res.status(502).json({ error: `WSDL request returned HTTP ${wsdlResult.status}` });
      return;
    }
    const operations = parseXmlNames(wsdlResult.body, "operation");
    const fields = parseXmlNames(wsdlResult.body, "element");
    const headers: Record<string, string> = { accept: "application/json, application/xml, text/xml" };
    if (token) headers.authorization = `Bearer ${token}`;
    else if (credentials.isuUsername && credentials.isuPassword) {
      headers.authorization = `Basic ${Buffer.from(`${credentials.isuUsername}:${credentials.isuPassword}`).toString("base64")}`;
    } else {
      res.status(400).json({ error: "Configure OAuth or the optional integration user before previewing live data." });
      return;
    }
    const endpoint = new URL(stringValue(report.endpointUrl));
    for (const [key, value] of Object.entries(params)) {
      const resolvedValue = value === "last_24_hours" ? new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() : String(value);
      endpoint.searchParams.set(key, resolvedValue);
    }
    let result: { status: number; body: string; headers: IncomingHttpHeaders };
    if (report.format === "SOAP") {
      const addressMatch = wsdlResult.body.match(/<(?:[\w.-]+:)?address\b[^>]*\blocation=["']([^"']+)["']/i);
      const soapEndpoint = addressMatch?.[1] ?? endpoint.toString();
      const operation = operations[0] ?? "Get_Report_Data";
      const soapParams = Object.entries(params).map(([key, value]) =>
        `<${key}>${escapeXml(String(value))}</${key}>`,
      ).join("");
      const envelope = `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><${operation}>${soapParams}</${operation}></soapenv:Body></soapenv:Envelope>`;
      if (token) {
        result = await authenticatedRequest(tenant.data, `tenant-${tenantId}`, soapEndpoint, {
          method: "POST",
          headers: { "content-type": "text/xml; charset=utf-8", soapaction: operation },
          body: envelope,
        });
      } else {
        result = await httpRequest(soapEndpoint, {
          method: "POST",
          headers: { ...headers, "content-type": "text/xml; charset=utf-8", soapaction: operation },
          body: envelope,
        });
      }
    } else {
      if (token) result = await authenticatedRequest(tenant.data, `tenant-${tenantId}`, endpoint.toString(), { headers: { accept: "application/json, application/xml, text/xml" } });
      else result = await httpRequest(endpoint.toString(), { headers });
    }
    if (result.status < 200 || result.status >= 300) {
      res.status(502).json({ error: `Report request returned HTTP ${result.status}` });
      return;
    }
    const rows = parseResponseRows(result.body, String(result.headers["content-type"] ?? ""));
    await saveRecord("report", reportRecordId, tenantId, {
      ...report,
      lastRunStatus: "Success",
      rowCount: rows.length,
    });
    await addAudit(user.id, tenantId, "Previewed a custom report", stringValue(report.name));
    res.json(PreviewSentinelReportResponse.parse({ operations, fields, rows }));
  } catch (error) {
    req.log.warn({ err: error }, "Data source preview failed");
    res.status(502).json({ error: error instanceof Error ? error.message : "Data source preview failed." });
  }
});

router.get("/sentinel/alerts", async (req, res): Promise<void> => {
  await ensureDemoData();
  const tenantId = typeof req.query.tenantId === "string" ? req.query.tenantId : "";
  if (!tenantId || !(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const alerts = await readRecords("alert", tenantId);
  alerts.sort((a, b) => {
    const order: Record<string, number> = { Critical: 0, High: 1, Medium: 2, Low: 3, Info: 4 };
    return (order[stringValue(a.severity)] ?? 5) - (order[stringValue(b.severity)] ?? 5);
  });
  res.json(ListSentinelAlertsResponse.parse(alerts));
});

router.patch("/sentinel/alerts/:id", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  const parsed = UpdateSentinelAlertBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const alert = await readRecord("alert", id) ?? await readRecord("alert", `alert-${id}`);
  if (!alert || !(await canAccessTenant(res, stringValue(alert.tenantId)))) {
    res.status(404).json({ error: "Alert not found." });
    return;
  }
  const nextAssignee = parsed.data.assignee === undefined
    ? undefined
    : (parsed.data.assignee === null ? null : (parsed.data.assignee.trim() || null));
  const updated = {
    ...alert,
    ...parsed.data,
    ...(nextAssignee !== undefined ? { assignee: nextAssignee } : {}),
  };
  await saveRecord("alert", id, stringValue(alert.tenantId), updated);
  const user = res.locals.sentinelUser as { id: string };
  const prevAssignee = typeof alert.assignee === "string" && alert.assignee.trim() ? alert.assignee.trim() : null;
  const statusLabel = stringValue(parsed.data.status) || "unchanged";
  const assigneeNote = nextAssignee !== undefined && nextAssignee !== prevAssignee
    ? (nextAssignee ? ` · assigned to ${nextAssignee}` : " · unassigned")
    : "";
  await addAudit(user.id, stringValue(alert.tenantId), `Updated alert status to ${statusLabel}${assigneeNote}`, stringValue(alert.rule));
  res.json(UpdateSentinelAlertResponse.parse(updated));
});

router.get("/sentinel/alerts/:id/slack", async (req, res): Promise<void> => {
  await ensureDemoData();
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const alert = await readRecord("alert", id) ?? await readRecord("alert", `alert-${id}`);
  if (!alert || !(await canAccessTenant(res, stringValue(alert.tenantId)))) {
    res.status(404).json({ error: "Alert not found." });
    return;
  }
  const tenantId = stringValue(alert.tenantId);
  const canonicalAlertId = stringValue(alert.id, id);
  const rawDeliveries = (await readRecords("slack_delivery", tenantId))
    .filter((entry) => {
      const entryAlertId = stringValue(entry.alertId);
      return entryAlertId === canonicalAlertId || entryAlertId === id;
    })
    .sort((a, b) => stringValue(b.sentAt).localeCompare(stringValue(a.sentAt)))
    .slice(0, 25)
    .map(publicSlackDelivery);

  const missingLabelUserIds = [
    ...new Set(
      rawDeliveries
        .filter((item) => item.trigger === "manual" && !item.sentByLabel && item.sentBy)
        .map((item) => item.sentBy as string),
    ),
  ];
  const resolvedLabels = new Map<string, string | null>();
  if (missingLabelUserIds.length > 0) {
    await Promise.all(
      missingLabelUserIds.map(async (uid) => {
        resolvedLabels.set(uid, await resolveUserDisplayLabel(uid));
      }),
    );
  }
  const deliveries = rawDeliveries.map((item) =>
    item.trigger === "manual" && !item.sentByLabel && item.sentBy
      ? { ...item, sentByLabel: resolvedLabels.get(item.sentBy) ?? null }
      : item,
  );
  res.json(ListSentinelAlertSlackDeliveriesResponse.parse(deliveries));
});

router.post("/sentinel/alerts/:id/slack", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  await ensureDemoData();
  const parsed = SendSentinelAlertToSlackBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const alert = await readRecord("alert", id) ?? await readRecord("alert", `alert-${id}`);
  if (!alert || !(await canAccessTenant(res, stringValue(alert.tenantId)))) {
    res.status(404).json({ error: "Alert not found." });
    return;
  }
  const tenantId = stringValue(alert.tenantId);
  const integration = await readRecord("slack_integration", `slack-${tenantId}`);
  if (!integration || !integration.tokenCipher) {
    res.status(400).json({ error: "Slack is not configured for this tenant. Configure it on the Integrations page." });
    return;
  }
  let botToken = "";
  try {
    botToken = stringValue(decrypt(integration.tokenCipher).botToken).trim();
  } catch (error) {
    req.log.error({ err: error }, "Unable to decrypt Slack bot token");
    res.status(503).json({ error: "Stored Slack bot token could not be decrypted." });
    return;
  }
  if (!botToken) {
    res.status(400).json({ error: "Slack Bot User OAuth Token is missing. Configure it on the Integrations page." });
    return;
  }

  const targetType: SlackTargetType = parsed.data.targetType
    ?? (integration.targetType === "user" ? "user" : "channel");
  const target = (parsed.data.target?.trim() || stringValue(integration.target).trim());
  if (!target) {
    res.status(400).json({ error: "Specify a target Slack channel or individual, or configure a default on Integrations." });
    return;
  }

  const tenant = await getTenantByPublicId(tenantId);
  const tenantName = stringValue(tenant?.data.name, tenantId);
  const user = res.locals.sentinelUser as { id: string };
  const sentByLabel = await resolveUserDisplayLabel(user.id);
  const outcome = await sendSlackAlertMessage(httpRequest, {
    botToken,
    tenantName,
    targetType,
    target,
    alert: toSlackAlertPayload(alert),
    note: parsed.data.note,
    sentBy: sentByLabel ?? user.id,
  });

  await recordSlackDelivery({
    alertId: stringValue(alert.id, id),
    tenantId,
    trigger: "manual",
    targetType: outcome.targetType,
    target: outcome.target,
    resolvedChannel: outcome.resolvedChannel,
    status: outcome.ok ? "sent" : "failed",
    sentBy: user.id,
    sentByLabel,
    note: parsed.data.note?.trim() || null,
    messageTs: outcome.messageTs,
    error: outcome.error,
  });

  await addAudit(
    user.id,
    tenantId,
    outcome.ok ? `Sent alert to Slack (${target})` : `Slack alert dispatch failed (${target})`,
    stringValue(alert.rule),
  );
  res.json(SendSentinelAlertToSlackResponse.parse(outcome));
});

router.get("/sentinel/integrations/slack", async (req, res): Promise<void> => {
  await ensureDemoData();
  const params = GetSentinelSlackIntegrationQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: "tenantId query parameter is required." });
    return;
  }
  const { tenantId } = params.data;
  if (!(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const record = await readRecord("slack_integration", `slack-${tenantId}`);
  res.json(GetSentinelSlackIntegrationResponse.parse(publicSlackIntegration(tenantId, record)));
});

router.put("/sentinel/integrations/slack", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin"])) return;
  await ensureDemoData();
  const parsed = UpsertSentinelSlackIntegrationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const input = parsed.data;
  if (!(await canAccessTenant(res, input.tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const tenant = await getTenantByPublicId(input.tenantId);
  if (!tenant) {
    res.status(404).json({ error: "Tenant not found." });
    return;
  }

  const recordId = `slack-${input.tenantId}`;
  const existing = await readRecord("slack_integration", recordId);
  const cleanToken = typeof input.botToken === "string" ? input.botToken.trim() : "";
  const cleanTarget = input.target.trim();
  if (!cleanTarget) {
    res.status(400).json({ error: "A target channel or individual is required." });
    return;
  }

  let tokenCipher = typeof existing?.tokenCipher === "string" ? existing.tokenCipher : "";
  if (cleanToken) {
    if (!isValidBotTokenFormat(cleanToken)) {
      res.status(400).json({ error: "Slack Bot User OAuth Token must start with xoxb-." });
      return;
    }
    try {
      tokenCipher = encrypt({ botToken: cleanToken });
    } catch (error) {
      req.log.error({ err: error }, "Unable to encrypt Slack bot token");
      res.status(503).json({ error: "Credential encryption is not available. Check project secret configuration." });
      return;
    }
  } else if (!tokenCipher) {
    res.status(400).json({ error: "Slack Bot User OAuth Token (xoxb-...) is required." });
    return;
  }

  const nowIso = new Date().toISOString();
  const data: Json = {
    ...(existing ?? {}),
    id: recordId,
    tenantId: input.tenantId,
    tokenCipher,
    targetType: input.targetType,
    target: cleanTarget,
    autoNotify: input.autoNotify,
    minSeverity: input.minSeverity,
    updatedAt: nowIso,
  };
  await saveRecord("slack_integration", recordId, input.tenantId, data);

  const user = res.locals.sentinelUser as { id: string };
  await addAudit(
    user.id,
    input.tenantId,
    existing ? "Updated Slack integration settings" : "Configured Slack integration",
    `${input.targetType === "channel" ? "Channel" : "Individual"}: ${cleanTarget} (auto-notify: ${input.autoNotify ? `on, >= ${input.minSeverity}` : "off"})`,
  );
  res.json(UpsertSentinelSlackIntegrationResponse.parse(publicSlackIntegration(input.tenantId, data)));
});

router.delete("/sentinel/integrations/slack", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin"])) return;
  await ensureDemoData();
  const params = DeleteSentinelSlackIntegrationQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: "tenantId query parameter is required." });
    return;
  }
  const { tenantId } = params.data;
  if (!(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  await deleteRecord("slack_integration", `slack-${tenantId}`);
  const user = res.locals.sentinelUser as { id: string };
  await addAudit(user.id, tenantId, "Disconnected Slack integration", "Slack");
  res.json(DeleteSentinelSlackIntegrationResponse.parse({ deleted: true }));
});

router.post("/sentinel/integrations/slack/test", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  await ensureDemoData();
  const parsed = TestSentinelSlackIntegrationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const input = parsed.data;
  if (!(await canAccessTenant(res, input.tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const tenant = await getTenantByPublicId(input.tenantId);
  if (!tenant) {
    res.status(404).json({ error: "Tenant not found." });
    return;
  }

  const recordId = `slack-${input.tenantId}`;
  const existing = await readRecord("slack_integration", recordId);
  const suppliedToken = typeof input.botToken === "string" ? input.botToken.trim() : "";
  if (suppliedToken && !requireRole(res, ["Admin"])) return;

  let botToken = suppliedToken;
  if (!botToken && existing?.tokenCipher) {
    try {
      botToken = stringValue(decrypt(existing.tokenCipher).botToken).trim();
    } catch (error) {
      req.log.error({ err: error }, "Unable to decrypt Slack bot token for test");
      res.status(503).json({ error: "Stored Slack bot token could not be decrypted." });
      return;
    }
  }
  if (!botToken) {
    res.status(400).json({ error: "Enter a Slack Bot User OAuth Token (xoxb-...) or save one first." });
    return;
  }

  const targetType: SlackTargetType = input.targetType
    ?? (existing?.targetType === "user" ? "user" : "channel");
  const target = (input.target?.trim() || stringValue(existing?.target).trim());
  if (!target) {
    res.status(400).json({ error: "Enter a target channel or individual before sending a test message." });
    return;
  }

  const outcome = await sendSlackTestMessage(httpRequest, {
    botToken,
    tenantName: stringValue(tenant.data.name, input.tenantId),
    targetType,
    target,
  });

  if (existing) {
    await saveRecord("slack_integration", recordId, input.tenantId, {
      ...existing,
      workspaceName: outcome.workspaceName ?? existing.workspaceName ?? null,
      botUser: outcome.botUser ?? existing.botUser ?? null,
      lastTestedAt: new Date().toISOString(),
      lastTestStatus: outcome.ok ? "Passed" : "Failed",
      lastTestError: outcome.error,
    });
  }

  const user = res.locals.sentinelUser as { id: string };
  await addAudit(
    user.id,
    input.tenantId,
    outcome.ok ? "Sent Slack test message" : "Slack test message failed",
    `${targetType === "channel" ? "Channel" : "Individual"}: ${target}`,
  );
  res.json(TestSentinelSlackIntegrationResponse.parse(outcome));
});

router.get("/sentinel/integrations/llm", async (req, res): Promise<void> => {
  await ensureDemoData();
  const params = GetSentinelLlmIntegrationQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: "tenantId query parameter is required." });
    return;
  }
  const { tenantId } = params.data;
  if (!(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const record = await readRecord("llm_integration", `llm-${tenantId}`);
  res.json(GetSentinelLlmIntegrationResponse.parse(publicLlmIntegration(tenantId, record)));
});

router.put("/sentinel/integrations/llm", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin"])) return;
  await ensureDemoData();
  const parsed = UpsertSentinelLlmIntegrationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const input = parsed.data;
  if (!(await canAccessTenant(res, input.tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const tenant = await getTenantByPublicId(input.tenantId);
  if (!tenant) {
    res.status(404).json({ error: "Tenant not found." });
    return;
  }

  const recordId = `llm-${input.tenantId}`;
  const existing = await readRecord("llm_integration", recordId);
  const existingProvider = existing && isLlmProvider(existing.provider) ? existing.provider : null;
  const providerChanged = Boolean(existingProvider && existingProvider !== input.provider);
  const cleanKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  const cleanModel = input.model.trim();
  if (!cleanModel) {
    res.status(400).json({ error: "A model identifier is required." });
    return;
  }

  let apiKeyCipher = typeof existing?.apiKeyCipher === "string" ? existing.apiKeyCipher : "";
  if (cleanKey) {
    const formatError = validateLlmApiKeyFormat(input.provider, cleanKey);
    if (formatError) {
      res.status(400).json({ error: formatError });
      return;
    }
    try {
      apiKeyCipher = encrypt({ apiKey: cleanKey });
    } catch (error) {
      req.log.error({ err: error }, "Unable to encrypt LLM API key");
      res.status(503).json({ error: "Credential encryption is not available. Check project secret configuration." });
      return;
    }
  } else if (!apiKeyCipher) {
    res.status(400).json({ error: `${LLM_PROVIDER_LABELS[input.provider]} API key is required for initial setup.` });
    return;
  } else if (providerChanged) {
    res.status(400).json({ error: `Enter a new ${LLM_PROVIDER_LABELS[input.provider]} API key when switching providers.` });
    return;
  }

  const nowIso = new Date().toISOString();
  const credentialsChanged = Boolean(cleanKey) || providerChanged;
  const data: Json = {
    ...(existing ?? {}),
    id: recordId,
    tenantId: input.tenantId,
    apiKeyCipher,
    provider: input.provider,
    model: cleanModel,
    aiEnabled: input.aiEnabled,
    ...(credentialsChanged ? { lastTestedAt: null, lastTestStatus: null, lastTestError: null } : {}),
    updatedAt: nowIso,
  };
  await saveRecord("llm_integration", recordId, input.tenantId, data);

  const user = res.locals.sentinelUser as { id: string };
  await addAudit(
    user.id,
    input.tenantId,
    existing ? "Updated LLM integration settings" : "Configured LLM integration",
    `${LLM_PROVIDER_LABELS[input.provider]} · ${cleanModel} (AI features: ${input.aiEnabled ? "enabled" : "disabled"})`,
  );
  res.json(UpsertSentinelLlmIntegrationResponse.parse(publicLlmIntegration(input.tenantId, data)));
});

router.delete("/sentinel/integrations/llm", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin"])) return;
  await ensureDemoData();
  const params = DeleteSentinelLlmIntegrationQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: "tenantId query parameter is required." });
    return;
  }
  const { tenantId } = params.data;
  if (!(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const recordId = `llm-${tenantId}`;
  const existing = await readRecord("llm_integration", recordId);
  const providerLabel = existing && isLlmProvider(existing.provider)
    ? LLM_PROVIDER_LABELS[existing.provider]
    : "LLM Provider";
  await deleteRecord("llm_integration", recordId);
  const user = res.locals.sentinelUser as { id: string };
  await addAudit(user.id, tenantId, "Disconnected LLM integration", providerLabel);
  res.json(DeleteSentinelLlmIntegrationResponse.parse({ deleted: true }));
});

router.post("/sentinel/integrations/llm/test", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  await ensureDemoData();
  const parsed = TestSentinelLlmIntegrationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const input = parsed.data;
  if (!(await canAccessTenant(res, input.tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const tenant = await getTenantByPublicId(input.tenantId);
  if (!tenant) {
    res.status(404).json({ error: "Tenant not found." });
    return;
  }

  const recordId = `llm-${input.tenantId}`;
  const existing = await readRecord("llm_integration", recordId);
  const existingProvider = existing && isLlmProvider(existing.provider) ? existing.provider : null;
  const provider: LlmProvider = input.provider ?? existingProvider ?? "openai";
  const suppliedKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (suppliedKey && !requireRole(res, ["Admin"])) return;

  let apiKey = suppliedKey;
  if (!apiKey && existing?.apiKeyCipher) {
    if (existingProvider !== provider) {
      res.status(400).json({
        error: `Enter a ${LLM_PROVIDER_LABELS[provider]} API key to test this provider.`,
      });
      return;
    }
    try {
      apiKey = stringValue(decrypt(existing.apiKeyCipher).apiKey).trim();
    } catch (error) {
      req.log.error({ err: error }, "Unable to decrypt LLM API key for test");
      res.status(503).json({ error: "Stored LLM API key could not be decrypted." });
      return;
    }
  }
  if (!apiKey) {
    res.status(400).json({ error: `Enter a ${LLM_PROVIDER_LABELS[provider]} API key or save one first.` });
    return;
  }

  const model = input.model?.trim()
    || (existingProvider === provider ? stringValue(existing?.model).trim() : "")
    || DEFAULT_LLM_MODELS[provider];

  const outcome = await testLlmConnection(httpRequest, {
    provider,
    model,
    apiKey,
  });

  const testingSavedConfig = Boolean(
    existing &&
    !suppliedKey &&
    existingProvider === provider &&
    model === stringValue(existing.model).trim(),
  );
  if (existing && testingSavedConfig) {
    await saveRecord("llm_integration", recordId, input.tenantId, {
      ...existing,
      lastTestedAt: new Date().toISOString(),
      lastTestStatus: outcome.ok ? "Passed" : "Failed",
      lastTestError: outcome.error,
    });
  }

  const user = res.locals.sentinelUser as { id: string };
  await addAudit(
    user.id,
    input.tenantId,
    outcome.ok ? "Verified LLM provider connection" : "LLM provider connection test failed",
    `${LLM_PROVIDER_LABELS[provider]} · ${model}`,
  );
  res.json(TestSentinelLlmIntegrationResponse.parse(outcome));
});

router.post("/sentinel/assistant/chat", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  await ensureDemoData();
  const parsed = ChatWithSentinelAssistantBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const input = parsed.data;
  const trimmedMessage = input.message.trim();
  if (!trimmedMessage) {
    res.status(400).json({ error: "Enter a question for the AI security assistant." });
    return;
  }
  if (!(await canAccessTenant(res, input.tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const tenant = await getTenantByPublicId(input.tenantId);
  if (!tenant) {
    res.status(404).json({ error: "Tenant not found." });
    return;
  }

  const recordId = `llm-${input.tenantId}`;
  const existing = await readRecord("llm_integration", recordId);
  const hasApiKey = typeof existing?.apiKeyCipher === "string" && existing.apiKeyCipher.length > 0;
  if (!existing || !hasApiKey) {
    res.status(409).json({
      error: "No LLM provider is configured for this tenant. Configure an API key in Integrations to use the AI security assistant.",
    });
    return;
  }
  if (!existing.aiEnabled) {
    res.status(403).json({
      error: "AI features are disabled for this tenant. Enable AI security reporting & assistant in Integrations.",
    });
    return;
  }

  const provider: LlmProvider = isLlmProvider(existing.provider) ? existing.provider : "openai";
  const model = stringValue(existing.model, DEFAULT_LLM_MODELS[provider]).trim() || DEFAULT_LLM_MODELS[provider];

  let apiKey = "";
  try {
    apiKey = stringValue(decrypt(existing.apiKeyCipher).apiKey).trim();
  } catch (error) {
    req.log.error({ err: error }, "Unable to decrypt LLM API key for assistant");
    res.status(503).json({ error: "Stored LLM API key could not be decrypted." });
    return;
  }
  if (!apiKey) {
    res.status(409).json({
      error: "No LLM API key is stored for this tenant. Configure an API key in Integrations.",
    });
    return;
  }

  const [alertRecords, eventRecords, recommendationRecords] = await Promise.all([
    readRecords("alert", input.tenantId),
    readRecords("event", input.tenantId),
    readRecords("recommendation", input.tenantId),
  ]);
  const enrichedEvents = await enrichAuditEvents(eventRecords);

  const alerts = alertRecords.map((a) => ({
    id: stringValue(a.id),
    severity: stringValue(a.severity, "Medium"),
    rule: stringValue(a.rule),
    user: stringValue(a.user),
    status: stringValue(a.status, "Open"),
    count: typeof a.count === "number" ? a.count : 1,
    firstSeen: stringValue(a.firstSeen),
    lastSeen: stringValue(a.lastSeen),
    assignee: typeof a.assignee === "string" ? a.assignee : null,
    notes: typeof a.notes === "string" ? a.notes : "",
    evidence: Array.isArray(a.evidence) ? a.evidence.map((item) => stringValue(item)).filter(Boolean) : [],
  }));
  const events = enrichedEvents.map((e) => ({
    id: stringValue(e.id),
    timestamp: stringValue(e.timestamp),
    user: stringValue(e.user),
    type: stringValue(e.type),
    source: stringValue(e.source),
    ip: stringValue(e.ip),
    severity: stringValue(e.severity, "Info"),
    action: stringValue(e.action),
  }));
  const recommendations = recommendationRecords.map((r) => ({
    id: stringValue(r.id),
    title: stringValue(r.title),
    why: stringValue(r.why),
    evidence: stringValue(r.evidence),
    remediation: Array.isArray(r.remediation) ? r.remediation.map((item) => stringValue(item)).filter(Boolean) : [],
    effort: stringValue(r.effort),
    impact: stringValue(r.impact),
    status: stringValue(r.status, "Open"),
  }));

  const openAlertsCount = alerts.filter((a) => !["resolved", "closed"].includes(a.status.toLowerCase())).length;
  const systemPrompt = buildSecurityAssistantSystemPrompt({
    tenantId: input.tenantId,
    tenantName: stringValue(tenant.data.name, input.tenantId),
    demo: Boolean(tenant.data.demo),
    alerts,
    events,
    recommendations,
  });

  const outcome = await runLlmChatCompletion(httpRequest, {
    provider,
    model,
    apiKey,
    systemPrompt,
    history: input.history,
    message: trimmedMessage,
  });

  const user = res.locals.sentinelUser as { id: string };
  await addAudit(
    user.id,
    input.tenantId,
    outcome.ok ? "Queried AI security assistant" : "AI security assistant request failed",
    `${LLM_PROVIDER_LABELS[provider]} · ${model}`,
  );

  if (!outcome.ok) {
    res.status(502).json({
      error: outcome.error ?? "The LLM provider could not complete this request.",
    });
    return;
  }

  res.json(
    ChatWithSentinelAssistantResponse.parse({
      reply: outcome.reply,
      provider: outcome.provider,
      model: outcome.model,
      contextSummary: {
        alertsCount: alerts.length,
        openAlertsCount,
        eventsCount: events.length,
        recommendationsCount: recommendations.length,
      },
      generatedAt: new Date().toISOString(),
    }),
  );
});

router.get("/sentinel/events", async (req, res): Promise<void> => {
  await ensureDemoData();
  const tenantId = typeof req.query.tenantId === "string" ? req.query.tenantId : "";
  if (!tenantId || !(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  const events = await readRecords("event", tenantId);
  events.sort((a, b) => stringValue(b.timestamp).localeCompare(stringValue(a.timestamp)));
  const enriched = await enrichAuditEvents(events);
  res.json(ListSentinelEventsResponse.parse(enriched));
});

router.get("/sentinel/recommendations", async (req, res): Promise<void> => {
  await ensureDemoData();
  const tenantId = typeof req.query.tenantId === "string" ? req.query.tenantId : "";
  if (!tenantId || !(await canAccessTenant(res, tenantId))) {
    res.status(403).json({ error: "Tenant access denied." });
    return;
  }
  res.json(ListSentinelRecommendationsResponse.parse(await readRecords("recommendation", tenantId)));
});

router.patch("/sentinel/recommendations/:id", async (req, res): Promise<void> => {
  if (!requireRole(res, ["Admin", "Analyst"])) return;
  const parsed = UpdateSentinelRecommendationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const recommendation = await readRecord("recommendation", id) ?? await readRecord("recommendation", `recommendation-${id}`);
  if (!recommendation || !(await canAccessTenant(res, stringValue(recommendation.tenantId)))) {
    res.status(404).json({ error: "Recommendation not found." });
    return;
  }
  const updated = { ...recommendation, ...parsed.data };
  await saveRecord("recommendation", id, stringValue(recommendation.tenantId), updated);
  const user = res.locals.sentinelUser as { id: string };
  await addAudit(user.id, stringValue(recommendation.tenantId), `Updated recommendation to ${parsed.data.status}`, stringValue(recommendation.title));
  res.json(UpdateSentinelRecommendationResponse.parse(updated));
});

  return router;
}

const router: IRouter = createSentinelRouter();
export default router;
