type Json = Record<string, unknown>;

const SEVERITY_NAMES = ["Critical", "High", "Medium", "Low", "Info"] as const;

export const OVERVIEW_WIDGET_IDS = [
  "sourceOutputs",
  "sourceOutputTable",
  "activityBySource",
  "alertSeverity",
  "riskyAccounts",
  "recentActivity",
  "priorityAlerts",
  "recommendations",
  "sourceHealth",
] as const;

export type OverviewWidgetId = (typeof OVERVIEW_WIDGET_IDS)[number];

export const OVERVIEW_KPI_IDS = [
  "openAlerts",
  "dataSources",
  "eventsCollected",
  "uniqueUsers",
  "criticalHighAlerts",
  "syncedRows",
] as const;

export type OverviewKpiId = (typeof OVERVIEW_KPI_IDS)[number];

export type OverviewWidgetPreference = {
  id: OverviewWidgetId;
  enabled: boolean;
  span: "auto" | "full";
};

export type OverviewPreferences = {
  layoutPreset: "executive" | "operations" | "focused";
  density: "compact" | "standard" | "detailed";
  rowLimit: number;
  visibleKpis: OverviewKpiId[];
  widgets: OverviewWidgetPreference[];
  pinnedSourceIds: string[];
  showPostureBand: boolean;
  updatedAt: string | null;
};

export const DEFAULT_OVERVIEW_WIDGETS: OverviewWidgetPreference[] = [
  { id: "sourceOutputs", enabled: true, span: "full" },
  { id: "activityBySource", enabled: true, span: "auto" },
  { id: "alertSeverity", enabled: true, span: "auto" },
  { id: "sourceOutputTable", enabled: true, span: "full" },
  { id: "recentActivity", enabled: true, span: "auto" },
  { id: "priorityAlerts", enabled: true, span: "auto" },
  { id: "riskyAccounts", enabled: true, span: "auto" },
  { id: "recommendations", enabled: true, span: "auto" },
  { id: "sourceHealth", enabled: true, span: "auto" },
];

export const DEFAULT_VISIBLE_KPIS: OverviewKpiId[] = [
  "openAlerts",
  "dataSources",
  "eventsCollected",
];

export function getDefaultOverviewPreferences(): OverviewPreferences {
  return {
    layoutPreset: "executive",
    density: "standard",
    rowLimit: 6,
    visibleKpis: [...DEFAULT_VISIBLE_KPIS],
    widgets: DEFAULT_OVERVIEW_WIDGETS.map((w) => ({ ...w })),
    pinnedSourceIds: [],
    showPostureBand: true,
    updatedAt: null,
  };
}

export function normalizeOverviewPreferences(raw: unknown): OverviewPreferences {
  const defaults = getDefaultOverviewPreferences();
  if (!raw || typeof raw !== "object") return defaults;
  const obj = raw as Record<string, unknown>;

  const layoutPreset =
    obj.layoutPreset === "executive" || obj.layoutPreset === "operations" || obj.layoutPreset === "focused"
      ? obj.layoutPreset
      : defaults.layoutPreset;

  const density =
    obj.density === "compact" || obj.density === "standard" || obj.density === "detailed"
      ? obj.density
      : defaults.density;

  const rowLimit =
    typeof obj.rowLimit === "number" && Number.isFinite(obj.rowLimit)
      ? Math.min(25, Math.max(3, Math.round(obj.rowLimit)))
      : defaults.rowLimit;

  const validKpis = new Set<string>(OVERVIEW_KPI_IDS);
  const rawKpis = Array.isArray(obj.visibleKpis)
    ? Array.from(new Set(obj.visibleKpis.filter((k): k is OverviewKpiId => typeof k === "string" && validKpis.has(k))))
    : defaults.visibleKpis;

  const validWidgets = new Set<string>(OVERVIEW_WIDGET_IDS);
  const defaultSpanById = new Map<OverviewWidgetId, "auto" | "full">(
    DEFAULT_OVERVIEW_WIDGETS.map((w) => [w.id, w.span]),
  );
  const seenWidgets = new Set<OverviewWidgetId>();
  const widgets: OverviewWidgetPreference[] = [];

  if (Array.isArray(obj.widgets)) {
    for (const item of obj.widgets) {
      if (!item || typeof item !== "object") continue;
      const w = item as Record<string, unknown>;
      if (typeof w.id !== "string" || !validWidgets.has(w.id)) continue;
      const id = w.id as OverviewWidgetId;
      if (seenWidgets.has(id)) continue;
      seenWidgets.add(id);
      const span = w.span === "full" || w.span === "auto" ? w.span : (defaultSpanById.get(id) ?? "auto");
      widgets.push({
        id,
        enabled: typeof w.enabled === "boolean" ? w.enabled : true,
        span,
      });
    }
  }

  for (const def of DEFAULT_OVERVIEW_WIDGETS) {
    if (!seenWidgets.has(def.id)) {
      widgets.push({ ...def });
    }
  }

  const pinnedSourceIds = Array.isArray(obj.pinnedSourceIds)
    ? Array.from(new Set(obj.pinnedSourceIds.filter((s): s is string => typeof s === "string" && s.trim().length > 0)))
    : [];

  const showPostureBand = typeof obj.showPostureBand === "boolean" ? obj.showPostureBand : defaults.showPostureBand;
  const updatedAt = typeof obj.updatedAt === "string" ? obj.updatedAt : null;

  return {
    layoutPreset,
    density,
    rowLimit,
    visibleKpis: rawKpis,
    widgets,
    pinnedSourceIds,
    showPostureBand,
    updatedAt,
  };
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "source";
}

function summarizeEvents(matchedEvents: Json[]) {
  const sorted = [...matchedEvents].sort((a, b) =>
    str(b.timestamp).localeCompare(str(a.timestamp)),
  );
  const severityCounts: Record<string, number> = {};
  for (const sev of SEVERITY_NAMES) severityCounts[sev] = 0;

  const users = new Set<string>();
  const ips = new Set<string>();

  for (const evt of sorted) {
    const sev = str(evt.severity, "Info");
    if (sev in severityCounts) {
      severityCounts[sev] += 1;
    } else {
      severityCounts.Info += 1;
    }

    const user = str(evt.user).trim();
    if (user && !/^(unknown|unknown user|unknown account|—|-)$/i.test(user)) {
      users.add(user.toLowerCase());
    }

    const ip = str(evt.ip).trim();
    if (ip && !/^(unavailable|n\/a|unknown|—|-)$/i.test(ip)) {
      ips.add(ip);
    }
  }

  return {
    eventCount: sorted.length,
    uniqueUsers: users.size,
    uniqueIps: ips.size,
    severityCounts,
    latestEventAt: sorted.length > 0 ? str(sorted[0].timestamp) || null : null,
    sampleEvents: sorted.slice(0, 10),
  };
}

export function buildDataSourceOutputs(reports: Json[], realEvents: Json[]) {
  const eventsBySourceKey = new Map<string, { displayName: string; events: Json[] }>();

  for (const evt of realEvents) {
    const displayName = str(evt.source, "Workday Source").trim() || "Workday Source";
    const key = displayName.toLowerCase();
    const bucket = eventsBySourceKey.get(key) ?? { displayName, events: [] };
    bucket.events.push(evt);
    eventsBySourceKey.set(key, bucket);
  }

  const consumedKeys = new Set<string>();
  const outputs: Json[] = [];

  for (const report of reports) {
    const name = str(report.name, "Data source").trim() || "Data source";
    const key = name.toLowerCase();
    const matched = eventsBySourceKey.get(key)?.events ?? [];
    if (matched.length > 0) consumedKeys.add(key);

    const stats = summarizeEvents(matched);
    const rowCount = typeof report.rowCount === "number" && Number.isFinite(report.rowCount)
      ? report.rowCount
      : stats.eventCount;

    outputs.push({
      id: str(report.id, `rpt-${slugify(name)}`),
      reportId: str(report.id) || null,
      name,
      category: str(report.category, "Security activity"),
      sourceType: report.sourceType === "prebuilt" ? "prebuilt" : "report",
      format: str(report.format, "SOAP"),
      schedule: str(report.schedule, "Daily"),
      lastRunStatus: str(report.lastRunStatus, "Ready"),
      lastRunAt: typeof report.lastRunAt === "string" ? report.lastRunAt : stats.latestEventAt,
      lastError: typeof report.lastError === "string" ? report.lastError : null,
      rowCount,
      ...stats,
    });
  }

  for (const [key, bucket] of eventsBySourceKey.entries()) {
    if (consumedKeys.has(key)) continue;
    const stats = summarizeEvents(bucket.events);
    const primaryCategory = str(bucket.events[0]?.type, "Security activity");
    outputs.push({
      id: `stream-${slugify(bucket.displayName)}`,
      reportId: null,
      name: bucket.displayName,
      category: primaryCategory,
      sourceType: "stream",
      format: "Events",
      schedule: "Observed",
      lastRunStatus: "Success",
      lastRunAt: stats.latestEventAt,
      lastError: null,
      rowCount: stats.eventCount,
      ...stats,
    });
  }

  outputs.sort((a, b) => {
    const eventDiff = Number(b.eventCount ?? 0) - Number(a.eventCount ?? 0);
    if (eventDiff !== 0) return eventDiff;
    const rowDiff = Number(b.rowCount ?? 0) - Number(a.rowCount ?? 0);
    if (rowDiff !== 0) return rowDiff;
    return str(a.name).localeCompare(str(b.name));
  });

  return outputs;
}
