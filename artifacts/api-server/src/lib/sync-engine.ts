import { createHash } from "node:crypto";
import { isPrebuiltEndpointKey, PREBUILT_ENDPOINTS } from "./prebuilt-endpoints";

type Json = Record<string, unknown>;

export interface SentinelRuleRecord {
  id: string;
  tenantId: string;
  key: string;
  name: string;
  description: string;
  severity: "Critical" | "High" | "Medium" | "Low" | "Info";
  source: string;
  enabled: boolean;
  threshold: number;
  windowHours: number;
}

export const DEFAULT_RULE_TEMPLATES: Omit<SentinelRuleRecord, "id" | "tenantId">[] = [
  {
    key: "security_policy_activity",
    name: "Security policy or privileged group activity",
    description: "Detects access or edits to security groups, domain policies, pending activations, proxy, MFA, or API clients.",
    severity: "Critical",
    source: "Privacy Activity Logging & Security Groups",
    enabled: true,
    threshold: 1,
    windowHours: 24,
  },
  {
    key: "sensitive_data_access",
    name: "Repeated sensitive data access",
    description: "Flags users accessing compensation, payroll, bank/payment elections, national ID, or tax tasks.",
    severity: "High",
    source: "Privacy Activity Logging",
    enabled: true,
    threshold: 3,
    windowHours: 24,
  },
  {
    key: "bulk_activity_volume",
    name: "High-volume user activity",
    description: "Detects a single user generating unusually high task volume within the rolling window.",
    severity: "High",
    source: "Privacy Activity Logging",
    enabled: true,
    threshold: 40,
    windowHours: 24,
  },
  {
    key: "multi_ip_session_anomaly",
    name: "Multiple source IPs for one user",
    description: "Flags a single account active across several distinct IP addresses in the same window.",
    severity: "High",
    source: "Privacy Activity Logging & Sign-ons",
    enabled: true,
    threshold: 3,
    windowHours: 24,
  },
  {
    key: "failed_signon_burst",
    name: "Repeated failed or unidentified sign-ons",
    description: "Detects repeated failed sign-on attempts or unidentified username probing.",
    severity: "High",
    source: "Identity Management Sign-ons",
    enabled: true,
    threshold: 3,
    windowHours: 24,
  },
  {
    key: "integration_failures",
    name: "Integration execution failures",
    description: "Flags failed or errored Workday integration runs.",
    severity: "High",
    source: "Integration Events",
    enabled: true,
    threshold: 1,
    windowHours: 24,
  },
  {
    key: "off_hours_activity",
    name: "Off-hours tenant activity",
    description: "Detects sustained activity outside standard business hours (06:00–20:00 UTC).",
    severity: "Medium",
    source: "Privacy Activity Logging & Sign-ons",
    enabled: true,
    threshold: 5,
    windowHours: 24,
  },
  {
    key: "sync_source_errors",
    name: "Data source sync failure or permission gap",
    description: "Alerts when a configured Workday collector fails to run or lacks required permissions.",
    severity: "Medium",
    source: "Data Source Health",
    enabled: true,
    threshold: 1,
    windowHours: 24,
  },
];

function shortHash(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 16);
}

function str(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value.trim() || fallback;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value) && value.length > 0) return str(value[0], fallback);
  return fallback;
}

const SECURITY_TASK_REGEX =
  /security|domain|policy|pending.*activ|proxy|impersonat|mfa|multi-factor|authentication|password|api client|integration system user|isu|signon|sign-on|role assign/i;

const SENSITIVE_TASK_REGEX =
  /compensation|payroll|bank|payment election|national id|ssn|social security|direct deposit|salary|bonus|tax|terminat|one-time payment|merit/i;

const PRIVILEGED_GROUP_REGEX =
  /security admin|system admin|implementer|workday admin|payroll admin|hr admin|integration admin|super/i;

export function normalizeRowToEvent(
  tenantId: string,
  report: Json,
  row: Json,
): Json {
  const sourceName = str(report.name, "Workday Source");
  const endpointKey = isPrebuiltEndpointKey(report.endpointKey) ? report.endpointKey : null;
  let timestamp = new Date().toISOString();
  let user = "Unknown user";
  let ip = "Unavailable";
  let type = str(report.category, "Security event");
  let action = "Recorded activity";
  let severity: "Critical" | "High" | "Medium" | "Low" | "Info" = "Info";

  if (endpointKey === "privacy_activity_logging") {
    timestamp = str(row.requestTime, timestamp);
    user = str(row.systemAccount, "Unknown account");
    ip = str(row.ipAddress, "Unavailable");
    const taskName = str(row.taskDisplayName, "Workday task");
    const act = str(row.activityAction, "READ").toUpperCase();
    action = `${act} · ${taskName}`;
    if (SECURITY_TASK_REGEX.test(taskName)) {
      type = "Security policy activity";
      severity = /activate pending|edit .*security|assign user-based|api client|proxy/i.test(taskName) || act !== "READ"
        ? "Critical"
        : "High";
    } else if (SENSITIVE_TASK_REGEX.test(taskName)) {
      type = "Sensitive data access";
      severity = act === "READ" ? "Medium" : "High";
    } else if (act !== "READ") {
      type = "Configuration / data change";
      severity = "Low";
    } else {
      type = "User activity";
      severity = "Info";
    }
  } else if (endpointKey === "workday_account_signons") {
    timestamp = str(row.Signon_DateTime, timestamp);
    user = str(row.User_Name, "Unknown account");
    ip = str(row.Signon_IP_Address, "Unavailable");
    const failed = str(row.Failed_Signon) === "1" || str(row.Failed_Signon).toLowerCase() === "true" || str(row.Invalid_Credentials) === "1";
    const authType = str(row.Authentication_Type || row.Authentication_Channel, "Standard");
    const location = str(row.Location);
    type = failed ? "Failed sign-on" : "Account sign-on";
    severity = failed ? "Medium" : "Info";
    action = `${failed ? "Failed" : "Successful"} sign-on (${authType})${location ? ` · ${location}` : ""}`;
  } else if (endpointKey === "unidentified_signons") {
    timestamp = str(row.Signon_DateTime, timestamp);
    user = str(row.User_Name, "Unidentified user");
    ip = str(row.Signon_IP_Address, "Unavailable");
    type = "Unidentified sign-on";
    severity = "Medium";
    action = str(row.Authentication_Failure_Message, "Unidentified username sign-on attempt");
  } else if (
    endpointKey === "security_group_members_by_group" ||
    endpointKey === "security_group_assignments_by_user"
  ) {
    const groupName = str(row["User-Based_Security_Group_Name"] || row.ID || row.Security_Group, "User-Based Security Group");
    user = str(row.Workday_Account || row.User_Name || row.ID, "Account assignment");
    type = "Security group membership";
    severity = PRIVILEGED_GROUP_REGEX.test(groupName) ? "High" : "Low";
    action = `Assigned to ${groupName}`;
  } else if (endpointKey === "integration_events") {
    timestamp = str(row.Launched_Date_and_Time || row.Completed_Date_and_Time || row.Updated_Date_and_Time, timestamp);
    user = str(row.Initiating_Person || row.System_User || row.Triggering_User, "Integration System");
    const sysName = str(row.Integration_System || row.Integration_System_Name, "Workday Integration");
    const status = str(row.Status || row.Background_Process_Runtime_Status, "Executed");
    type = "Integration event";
    severity = /fail|abort/i.test(status) ? "High" : /error|warn/i.test(status) ? "Medium" : "Info";
    action = `${sysName} · ${status}`;
  } else {
    const mapping = typeof report.fieldMapping === "object" && report.fieldMapping !== null
      ? (report.fieldMapping as Json)
      : {};
    const pick = (key: string, fallbacks: string[]): string => {
      const mappedCol = typeof mapping[key] === "string" ? mapping[key] as string : "";
      if (mappedCol && row[mappedCol] !== undefined) return str(row[mappedCol]);
      for (const candidate of fallbacks) {
        if (row[candidate] !== undefined) return str(row[candidate]);
      }
      return "";
    };
    timestamp = pick("timestamp", ["Timestamp", "Sign-on Moment", "DateTime", "requestTime"]) || timestamp;
    user = pick("user", ["User", "Workday Account", "Username", "systemAccount"]) || "Unknown user";
    ip = pick("ip", ["Source IP", "IP", "IP Address", "ipAddress"]) || "Unavailable";
    action = pick("action", ["Action", "Task", "Result", "Event"]) || `Collected from ${sourceName}`;
    type = str(report.category, "Custom report event");
    severity = SECURITY_TASK_REGEX.test(action) ? "High" : SENSITIVE_TASK_REGEX.test(action) ? "Medium" : "Info";
  }

  const dedupKey = `${tenantId}|${str(report.id)}|${timestamp}|${user}|${action}|${ip}|${str(row.sessionId || row.taskId)}`;
  const id = `evt-${shortHash(dedupKey)}`;

  return {
    id,
    tenantId,
    timestamp,
    user,
    type,
    source: sourceName,
    ip,
    severity,
    action,
    rawPayload: row,
  };
}

export function buildDefaultRules(tenantId: string): SentinelRuleRecord[] {
  return DEFAULT_RULE_TEMPLATES.map((tpl) => ({
    ...tpl,
    id: `rule-${tenantId}-${tpl.key}`,
    tenantId,
  }));
}

export function evaluateRulesForTenant(
  tenantId: string,
  rules: SentinelRuleRecord[],
  events: Json[],
  reports: Json[],
  existingAlerts: Json[],
): Json[] {
  const existingById = new Map<string, Json>();
  for (const alert of existingAlerts) existingById.set(str(alert.id), alert);

  const generated: Json[] = [];
  const nowMs = Date.now();

  const makeAlert = (
    rule: SentinelRuleRecord,
    subjectKey: string,
    userLabel: string,
    matchedEvents: Json[],
    evidenceLines: string[],
  ) => {
    const id = `alert-${shortHash(`${tenantId}|${rule.key}|${subjectKey}`)}`;
    const prior = existingById.get(id);
    const timestamps = matchedEvents.map((e) => str(e.timestamp)).filter(Boolean).sort();
    const firstSeen = prior ? str(prior.firstSeen, timestamps[0] ?? new Date().toISOString()) : (timestamps[0] ?? new Date().toISOString());
    const lastSeen = timestamps[timestamps.length - 1] ?? new Date().toISOString();
    generated.push({
      id,
      tenantId,
      severity: rule.severity,
      rule: rule.name,
      user: userLabel,
      firstSeen,
      lastSeen,
      count: Math.max(matchedEvents.length, 1),
      status: prior ? str(prior.status, "New") : "New",
      assignee: prior?.assignee ?? null,
      notes: prior ? str(prior.notes) : "",
      evidence: evidenceLines.slice(0, 6),
    });
  };

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const cutoffMs = nowMs - rule.windowHours * 60 * 60 * 1000;
    const windowed = events.filter((e) => {
      if (str(e.source) === "Internal audit trail") return false;
      const ts = Date.parse(str(e.timestamp));
      return Number.isNaN(ts) || ts >= cutoffMs;
    });

    if (rule.key === "security_policy_activity") {
      const byUser = new Map<string, Json[]>();
      for (const e of windowed) {
        if (str(e.type) === "Security policy activity" || (str(e.type) === "Security group membership" && str(e.severity) === "High")) {
          const u = str(e.user, "Unknown");
          byUser.set(u, [...(byUser.get(u) ?? []), e]);
        }
      }
      for (const [u, list] of byUser) {
        if (list.length >= rule.threshold) {
          makeAlert(rule, u, u, list, list.map((e) => `${str(e.action)} from ${str(e.ip)} (${str(e.timestamp)})`));
        }
      }
    } else if (rule.key === "sensitive_data_access") {
      const byUser = new Map<string, Json[]>();
      for (const e of windowed) {
        if (str(e.type) === "Sensitive data access") {
          const u = str(e.user, "Unknown");
          byUser.set(u, [...(byUser.get(u) ?? []), e]);
        }
      }
      for (const [u, list] of byUser) {
        if (list.length >= rule.threshold) {
          const uniqueTasks = [...new Set(list.map((e) => str(e.action)))].slice(0, 5);
          makeAlert(rule, u, u, list, [
            `${list.length} sensitive data tasks in the last ${rule.windowHours}h`,
            ...uniqueTasks,
          ]);
        }
      }
    } else if (rule.key === "bulk_activity_volume") {
      const byUser = new Map<string, Json[]>();
      for (const e of windowed) {
        const u = str(e.user, "Unknown");
        byUser.set(u, [...(byUser.get(u) ?? []), e]);
      }
      for (const [u, list] of byUser) {
        if (list.length >= rule.threshold) {
          const uniqueTasks = [...new Set(list.map((e) => str(e.action)))].slice(0, 4);
          makeAlert(rule, u, u, list, [
            `${list.length} tasks recorded within ${rule.windowHours}h (threshold: ${rule.threshold})`,
            ...uniqueTasks,
          ]);
        }
      }
    } else if (rule.key === "multi_ip_session_anomaly") {
      const byUser = new Map<string, { events: Json[]; ips: Set<string> }>();
      for (const e of windowed) {
        const ip = str(e.ip);
        if (!ip || ip === "Unavailable") continue;
        const u = str(e.user, "Unknown");
        const entry = byUser.get(u) ?? { events: [], ips: new Set<string>() };
        entry.events.push(e);
        entry.ips.add(ip);
        byUser.set(u, entry);
      }
      for (const [u, entry] of byUser) {
        if (entry.ips.size >= rule.threshold) {
          makeAlert(rule, u, u, entry.events, [
            `Active from ${entry.ips.size} distinct IP addresses in ${rule.windowHours}h`,
            `IPs: ${[...entry.ips].slice(0, 6).join(", ")}`,
          ]);
        }
      }
    } else if (rule.key === "failed_signon_burst") {
      const byUser = new Map<string, Json[]>();
      for (const e of windowed) {
        if (str(e.type) === "Failed sign-on" || str(e.type) === "Unidentified sign-on") {
          const u = str(e.user, "Unidentified");
          byUser.set(u, [...(byUser.get(u) ?? []), e]);
        }
      }
      for (const [u, list] of byUser) {
        if (list.length >= rule.threshold) {
          makeAlert(rule, u, u, list, list.map((e) => `${str(e.action)} from ${str(e.ip)}`));
        }
      }
    } else if (rule.key === "integration_failures") {
      const failed = windowed.filter((e) => str(e.type) === "Integration event" && (str(e.severity) === "High" || str(e.severity) === "Medium"));
      if (failed.length >= rule.threshold) {
        makeAlert(rule, "integrations", "Integration System", failed, failed.map((e) => `${str(e.action)} (${str(e.user)})`));
      }
    } else if (rule.key === "off_hours_activity") {
      const byUser = new Map<string, Json[]>();
      for (const e of windowed) {
        const d = new Date(str(e.timestamp));
        if (Number.isNaN(d.getTime())) continue;
        const hr = d.getUTCHours();
        if (hr < 6 || hr >= 20) {
          const u = str(e.user, "Unknown");
          byUser.set(u, [...(byUser.get(u) ?? []), e]);
        }
      }
      for (const [u, list] of byUser) {
        if (list.length >= rule.threshold) {
          makeAlert(rule, u, u, list, [
            `${list.length} off-hours events (outside 06:00–20:00 UTC)`,
            ...list.slice(0, 4).map((e) => `${str(e.action)} at ${str(e.timestamp)}`),
          ]);
        }
      }
    } else if (rule.key === "sync_source_errors") {
      const failedReports = reports.filter((r) => str(r.lastRunStatus).toLowerCase() === "failed");
      if (failedReports.length >= rule.threshold) {
        makeAlert(
          rule,
          "collector-health",
          "Data Source Collectors",
          [],
          failedReports.map((r) => `${str(r.name)}: ${str(r.lastError, "Sync failed")}`),
        );
      }
    }
  }

  return generated;
}

export function buildRecommendationsForTenant(
  tenantId: string,
  reports: Json[],
  events: Json[],
  alerts: Json[],
  existingRecommendations: Json[],
): Json[] {
  const existingById = new Map<string, Json>();
  for (const rec of existingRecommendations) existingById.set(str(rec.id), rec);

  const output: Json[] = [];
  const addRec = (
    key: string,
    title: string,
    why: string,
    evidence: string,
    remediation: string[],
    effort: string,
    impact: string,
  ) => {
    const id = `rec-${shortHash(`${tenantId}|${key}`)}`;
    const prior = existingById.get(id);
    output.push({
      id,
      tenantId,
      title,
      why,
      evidence,
      remediation,
      effort,
      impact,
      status: prior ? str(prior.status, "Accepted") : "Accepted",
    });
  };

  // 1. Authorization / permission gaps on failing prebuilt SOAP endpoints
  const authFailed = reports.filter((r) =>
    str(r.lastRunStatus).toLowerCase() === "failed" &&
    /not authorized|401|403|unauthorized/i.test(str(r.lastError)),
  );
  if (authFailed.length > 0) {
    const names = authFailed.map((r) => str(r.name)).join(", ");
    const services = [...new Set(authFailed.map((r) =>
      isPrebuiltEndpointKey(r.endpointKey) ? PREBUILT_ENDPOINTS[r.endpointKey].service.replace("_", " ") : "SOAP Web Service",
    ))].join(", ");
    addRec(
      "soap-api-permissions",
      "Grant missing Workday API scopes to unlock full security visibility",
      "Some configured prebuilt SOAP collectors returned an authorization error from Workday, leaving blind spots in sign-on or security group monitoring.",
      `Unauthorized collectors (${authFailed.length}): ${names}.`,
      [
        `In Workday, open Edit API Client for Integrations for this tenant and add functional area scopes: ${services}.`,
        "Confirm the linked Integration System User (ISU) belongs to a security group with Get permissions on the relevant domains (System Auditing, Security Administration, Identity Management).",
        "Run Activate Pending Security Policy Changes, then click Sync now in Security Sentinel.",
      ],
      "Low",
      "High",
    );
  }

  // 2. Visibility gaps for missing prebuilt sources
  const configuredKeys = new Set(reports.map((r) => str(r.endpointKey)));
  const missingCore: string[] = [];
  if (!configuredKeys.has("privacy_activity_logging")) missingCore.push("Privacy v1 Activity Logging");
  if (!configuredKeys.has("workday_account_signons")) missingCore.push("Workday Account Signons");
  if (!configuredKeys.has("security_group_members_by_group")) missingCore.push("Security Group Members by Group");
  if (missingCore.length > 0) {
    addRec(
      "visibility-gap-sources",
      "Add missing core Workday security data sources",
      "Key security domains are not yet connected for this tenant, limiting detection coverage.",
      `Missing recommended prebuilt sources: ${missingCore.join(", ")}.`,
      [
        "Open Data sources in Security Sentinel and click Add Data Source → Prebuilt Endpoint.",
        `Add and configure: ${missingCore.join(", ")}.`,
        "Run Sync now to populate live events and evaluate detection rules.",
      ],
      "Low",
      "High",
    );
  }

  // 3. Findings-based recommendations from real alerts
  const policyAlerts = alerts.filter((a) => /security policy|privileged group/i.test(str(a.rule)));
  if (policyAlerts.length > 0) {
    addRec(
      "review-policy-changes",
      "Enforce dual review on Workday security policy and group changes",
      "Live activity logs show security policy or privileged group tasks being accessed or modified.",
      `${policyAlerts.length} open alert(s) involving ${[...new Set(policyAlerts.map((a) => str(a.user)))].slice(0, 3).join(", ")}.`,
      [
        "Review each flagged security task in the Audit trail and confirm change-ticket approval.",
        "Configure an approval step on Assign User-Based Security Group and Domain Security Policy business processes.",
        "Restrict Activate Pending Security Policy Changes to a minimal break-glass group.",
      ],
      "Medium",
      "High",
    );
  }

  const sensitiveAlerts = alerts.filter((a) => /sensitive data|high-volume/i.test(str(a.rule)));
  if (sensitiveAlerts.length > 0) {
    addRec(
      "tighten-sensitive-access",
      "Audit high-volume and sensitive HR/payroll data access",
      "One or more accounts generated heavy task volume or repeated access to sensitive compensation, payroll, or national ID tasks.",
      `${sensitiveAlerts.length} alert(s) across ${[...new Set(sensitiveAlerts.map((a) => str(a.user)))].slice(0, 3).join(", ")}.`,
      [
        "Inspect the affected users in Audit trail to confirm whether the activity is expected reporting or batch automation.",
        "Move recurring bulk reads to dedicated Integration System Users with IP restrictions instead of interactive user accounts.",
        "Review domain permissions on Compensation, Payroll, and Personal Data.",
      ],
      "Medium",
      "High",
    );
  }

  const multiIpAlerts = alerts.filter((a) => /multiple source ips/i.test(str(a.rule)));
  if (multiIpAlerts.length > 0) {
    addRec(
      "enforce-ip-mfa-controls",
      "Review multi-IP accounts and enforce MFA / authentication policies",
      "Accounts appearing from multiple distinct IP addresses in a short window can indicate shared credentials or unmanaged remote sessions.",
      `${multiIpAlerts.length} account(s) observed across multiple IPs: ${[...new Set(multiIpAlerts.map((a) => str(a.user)))].slice(0, 3).join(", ")}.`,
      [
        "Verify whether the IP addresses belong to corporate VPN/proxy egress ranges.",
        "Enforce SSO + MFA via Workday Authentication Policies for all interactive accounts.",
        "Apply IP allowlists to Integration System Users and privileged admin groups.",
      ],
      "Medium",
      "Medium",
    );
  }

  // If tenant has synced cleanly with zero issues, give a constructive baseline recommendation
  if (output.length === 0 && events.length > 0) {
    addRec(
      "baseline-healthy",
      "Expand monitoring with custom RaaS security reports",
      "Your connected Workday APIs are syncing cleanly. Adding custom RaaS reports for ISU password policies and segregation-of-duties conflicts will deepen posture coverage.",
      `${events.length} real events ingested across ${reports.length} configured source(s).`,
      [
        "Create a custom RaaS report in Workday for Integration System Users (UI sign-on allowed, non-expiring passwords).",
        "Add it under Data sources → Add Data Source → Report with its endpoint and WSDL URL.",
      ],
      "Medium",
      "Medium",
    );
  }

  return output;
}
