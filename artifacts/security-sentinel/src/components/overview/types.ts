export type LayoutPreset = 'executive' | 'operations' | 'focused';
export type DetailDensity = 'compact' | 'standard' | 'detailed';

export type OverviewKpiId =
  | 'openAlerts'
  | 'dataSources'
  | 'eventsCollected'
  | 'uniqueUsers'
  | 'criticalHighAlerts'
  | 'syncedRows';

export type OverviewWidgetId =
  | 'sourceOutputs'
  | 'sourceOutputTable'
  | 'activityBySource'
  | 'alertSeverity'
  | 'riskyAccounts'
  | 'recentActivity'
  | 'priorityAlerts'
  | 'recommendations'
  | 'sourceHealth';

export type OverviewWidgetConfig = {
  id: OverviewWidgetId;
  enabled: boolean;
  span?: 'auto' | 'full';
};

export type OverviewPreferences = {
  layoutPreset: LayoutPreset;
  density: DetailDensity;
  rowLimit: number;
  visibleKpis: OverviewKpiId[];
  widgets: OverviewWidgetConfig[];
  pinnedSourceIds: string[];
  showPostureBand: boolean;
  updatedAt?: string | null;
};

export type OverviewEvent = {
  id: string;
  tenantId: string;
  timestamp: string;
  user: string;
  type: string;
  source: string;
  ip: string;
  severity: string;
  action: string;
  rawPayload: Record<string, unknown>;
};

export type OverviewAlert = {
  id: string;
  tenantId: string;
  severity: string;
  rule: string;
  user: string;
  firstSeen: string;
  lastSeen: string;
  count: number;
  status: string;
  assignee?: string | null;
  notes?: string;
  evidence: string[];
};

export type OverviewReport = {
  id: string;
  tenantId: string;
  name: string;
  sourceType?: 'prebuilt' | 'report';
  endpointKey?: string | null;
  endpointUrl: string;
  wsdlUrl: string;
  format: string;
  category: string;
  schedule: string;
  lastRunStatus: string;
  lastRunAt?: string | null;
  lastError?: string | null;
  rowCount: number;
};

export type OverviewRecommendation = {
  id: string;
  tenantId: string;
  title: string;
  why: string;
  evidence: string;
  remediation: string[];
  effort: string;
  impact: string;
  status: string;
};

export type OverviewTenant = {
  id: string;
  name: string;
  tenantId: string;
  host?: string | null;
  restBaseUrl?: string | null;
  demo: boolean;
  connectionConfigured: boolean;
};

export type DataSourceOutputSummary = {
  id: string;
  reportId?: string | null;
  name: string;
  category: string;
  sourceType: 'prebuilt' | 'report' | 'stream';
  format: string;
  schedule: string;
  lastRunStatus: string;
  lastRunAt?: string | null;
  lastError?: string | null;
  rowCount: number;
  eventCount: number;
  uniqueUsers: number;
  uniqueIps: number;
  severityCounts: Record<string, number>;
  latestEventAt?: string | null;
  sampleEvents: OverviewEvent[];
};

export type RiskyUserSummary = {
  user: string;
  alertCount: number;
  eventCount: number;
  highestSeverity: string;
};

export type OverviewPayload = {
  postureScore: number;
  postureTrend: number;
  openAlerts: number;
  alertsBySeverity: Record<string, number>;
  recentEvents: OverviewEvent[];
  recommendations: OverviewRecommendation[];
  dataSourceHealth: string;
  lastSyncAt?: string | null;
  totalEvents?: number;
  riskyUsers?: RiskyUserSummary[];
  dataSourceOutputs?: DataSourceOutputSummary[];
};

export const DEFAULT_OVERVIEW_WIDGETS: OverviewWidgetConfig[] = [
  { id: 'sourceOutputs', enabled: true, span: 'full' },
  { id: 'activityBySource', enabled: true, span: 'auto' },
  { id: 'alertSeverity', enabled: true, span: 'auto' },
  { id: 'sourceOutputTable', enabled: true, span: 'full' },
  { id: 'recentActivity', enabled: true, span: 'auto' },
  { id: 'priorityAlerts', enabled: true, span: 'auto' },
  { id: 'riskyAccounts', enabled: true, span: 'auto' },
  { id: 'recommendations', enabled: true, span: 'auto' },
  { id: 'sourceHealth', enabled: true, span: 'auto' },
];

export const DEFAULT_VISIBLE_KPIS: OverviewKpiId[] = [
  'openAlerts',
  'dataSources',
  'eventsCollected',
];

export const DEFAULT_OVERVIEW_PREFERENCES: OverviewPreferences = {
  layoutPreset: 'executive',
  density: 'standard',
  rowLimit: 6,
  visibleKpis: [...DEFAULT_VISIBLE_KPIS],
  widgets: DEFAULT_OVERVIEW_WIDGETS.map((w) => ({ ...w })),
  pinnedSourceIds: [],
  showPostureBand: true,
  updatedAt: null,
};

export const LAYOUT_PRESET_META: Array<{
  id: LayoutPreset;
  label: string;
  description: string;
}> = [
  {
    id: 'executive',
    label: 'Executive',
    description: 'Balanced two-column layout for posture & output summaries.',
  },
  {
    id: 'operations',
    label: 'Operations',
    description: 'Multi-column SOC grid for high-density signal triage.',
  },
  {
    id: 'focused',
    label: 'Focused',
    description: 'Single-column deep dive with full-width tables and charts.',
  },
];

export const KPI_META: Record<OverviewKpiId, { label: string; description: string }> = {
  openAlerts: { label: 'Open alerts', description: 'Unresolved alerts requiring triage' },
  dataSources: { label: 'Data sources', description: 'Healthy vs. configured collectors' },
  eventsCollected: { label: 'Events collected', description: 'Total ingested activity events' },
  uniqueUsers: { label: 'Active accounts', description: 'Distinct users across data sources' },
  criticalHighAlerts: { label: 'Critical & High', description: 'Urgent open security signals' },
  syncedRows: { label: 'Synced rows', description: 'Total rows retrieved from Workday' },
};

export const WIDGET_META: Record<OverviewWidgetId, { label: string; description: string; defaultSpan: 'auto' | 'full' }> = {
  sourceOutputs: {
    label: 'Data source outputs',
    description: 'Per-source summary cards with counts, severities, users, and recent records',
    defaultSpan: 'full',
  },
  activityBySource: {
    label: 'Activity by data source',
    description: 'Volume chart comparing captured events across configured sources',
    defaultSpan: 'auto',
  },
  alertSeverity: {
    label: 'Alert severity distribution',
    description: 'Breakdown of open alerts across Critical, High, Medium, Low, and Info',
    defaultSpan: 'auto',
  },
  sourceOutputTable: {
    label: 'Data source output explorer',
    description: 'Filterable table of captured data source records with expandable raw payloads',
    defaultSpan: 'full',
  },
  riskyAccounts: {
    label: 'Top risky accounts',
    description: 'Accounts ranked by open alerts, highest severity, and event volume',
    defaultSpan: 'auto',
  },
  recentActivity: {
    label: 'Recent activity feed',
    description: 'Chronological stream of the latest ingested Workday events',
    defaultSpan: 'auto',
  },
  priorityAlerts: {
    label: 'Priority alerts',
    description: 'Active open alert queue with direct links to investigate',
    defaultSpan: 'auto',
  },
  recommendations: {
    label: 'Recommended improvements',
    description: 'Actionable security hardening items ranked by impact',
    defaultSpan: 'auto',
  },
  sourceHealth: {
    label: 'Data source health',
    description: 'Collector sync statuses and error overview',
    defaultSpan: 'auto',
  },
};

export function cx(...values: Array<string | false | undefined | null>) {
  return values.filter(Boolean).join(' ');
}

export function dateLabel(value?: string | null) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function severityClass(value: string) {
  const s = value.toLowerCase();
  return s === 'critical'
    ? 'sev-critical'
    : s === 'high'
      ? 'sev-high'
      : s === 'medium'
        ? 'sev-medium'
        : 'sev-low';
}

export function normalizeClientPreferences(raw?: Partial<OverviewPreferences> | null): OverviewPreferences {
  if (!raw) {
    return {
      ...DEFAULT_OVERVIEW_PREFERENCES,
      visibleKpis: [...DEFAULT_VISIBLE_KPIS],
      widgets: DEFAULT_OVERVIEW_WIDGETS.map((w) => ({ ...w })),
      pinnedSourceIds: [],
    };
  }
  const seen = new Set<OverviewWidgetId>();
  const widgets: OverviewWidgetConfig[] = [];
  for (const w of raw.widgets ?? []) {
    if (!w || !(w.id in WIDGET_META) || seen.has(w.id)) continue;
    seen.add(w.id);
    widgets.push({
      id: w.id,
      enabled: w.enabled !== false,
      span: w.span === 'full' || w.span === 'auto' ? w.span : WIDGET_META[w.id].defaultSpan,
    });
  }
  for (const def of DEFAULT_OVERVIEW_WIDGETS) {
    if (!seen.has(def.id)) widgets.push({ ...def });
  }
  return {
    layoutPreset: raw.layoutPreset ?? 'executive',
    density: raw.density ?? 'standard',
    rowLimit: typeof raw.rowLimit === 'number' ? Math.min(25, Math.max(3, raw.rowLimit)) : 6,
    visibleKpis: Array.isArray(raw.visibleKpis) ? raw.visibleKpis : [...DEFAULT_VISIBLE_KPIS],
    widgets,
    pinnedSourceIds: Array.isArray(raw.pinnedSourceIds) ? raw.pinnedSourceIds : [],
    showPostureBand: raw.showPostureBand !== false,
    updatedAt: raw.updatedAt ?? null,
  };
}
