import { Fragment, useMemo, useState } from 'react';
import { Link } from 'wouter';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  FileText,
  Fingerprint,
  Gauge,
  Globe2,
  Pin,
  PinOff,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import {
  cx,
  dateLabel,
  severityClass,
  type DataSourceOutputSummary,
  type DetailDensity,
  type OverviewAlert,
  type OverviewEvent,
  type OverviewKpiId,
  type OverviewPayload,
  type OverviewRecommendation,
  type OverviewReport,
  type OverviewTenant,
  type RiskyUserSummary,
} from './types';

const SEVERITY_COLORS: Record<string, string> = {
  Critical: '#b74a3c',
  High: '#cf7c46',
  Medium: '#cfa241',
  Low: '#538264',
  Info: '#6b8594',
};

const SEVERITY_ORDER = ['Critical', 'High', 'Medium', 'Low', 'Info'] as const;

function PanelHeading({
  eyebrow,
  title,
  action,
}: {
  eyebrow: string;
  title: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="panel-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h2 className="display">{title}</h2>
      </div>
      {action}
    </div>
  );
}

function EmptyState({
  icon,
  title,
  text,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon}</div>
      <strong>{title}</strong>
      <span>{text}</span>
    </div>
  );
}

function Metric({
  label,
  value,
  detail,
  icon,
  accent,
  loading,
}: {
  label: string;
  value: React.ReactNode;
  detail: string;
  icon: React.ReactNode;
  accent: string;
  loading?: boolean;
}) {
  return (
    <div className={`metric-card metric-${accent}`}>
      <div className="metric-top">
        <span>{label}</span>
        <span className="metric-icon">{icon}</span>
      </div>
      {loading ? (
        <div className="skeleton metric-skeleton" />
      ) : (
        <>
          <strong className="metric-value display">{value}</strong>
          <span className="metric-detail">{detail}</span>
        </>
      )}
    </div>
  );
}

export function OverviewSummaryBand({
  overview,
  loading,
  activeAlerts,
  reports,
  events,
  dataSourceOutputs,
  riskyUsers,
  tenant,
  visibleKpis,
}: {
  overview?: OverviewPayload;
  loading: boolean;
  activeAlerts: OverviewAlert[];
  reports: OverviewReport[];
  events: OverviewEvent[];
  dataSourceOutputs: DataSourceOutputSummary[];
  riskyUsers: RiskyUserSummary[];
  tenant?: OverviewTenant;
  visibleKpis: OverviewKpiId[];
}) {
  const score = overview?.postureScore ?? 0;
  const urgent = activeAlerts.filter((a) => ['critical', 'high'].includes(a.severity.toLowerCase())).length;
  const totalEvents = overview?.totalEvents ?? events.filter((e) => e.source !== 'Internal audit trail').length;
  const healthyCount = reports.filter((r) => r.lastRunStatus.toLowerCase() === 'success').length;
  const failedCount = reports.filter((r) => ['error', 'failed'].includes(r.lastRunStatus.toLowerCase())).length;
  const totalSyncedRows = dataSourceOutputs.reduce((sum, s) => sum + (s.rowCount || 0), 0);
  const distinctUsers = useMemo(() => {
    const set = new Set<string>();
    for (const e of events) {
      if (e.source === 'Internal audit trail') continue;
      const u = e.user.trim();
      if (u && !/^(unknown|unknown user|unknown account|—|-)$/i.test(u)) set.add(u.toLowerCase());
    }
    return set.size;
  }, [events]);

  const kpiCards: Record<OverviewKpiId, React.ReactNode> = {
    openAlerts: (
      <Metric
        key="openAlerts"
        label="Open alerts"
        value={overview?.openAlerts ?? activeAlerts.length}
        detail={`${urgent} require priority`}
        icon={<ShieldAlert size={17} />}
        accent="ochre"
        loading={loading}
      />
    ),
    dataSources: (
      <Metric
        key="dataSources"
        label="Data sources"
        value={`${healthyCount} / ${reports.length}`}
        detail={overview?.dataSourceHealth ?? 'Collector status'}
        icon={<Activity size={17} />}
        accent="teal"
        loading={loading}
      />
    ),
    eventsCollected: (
      <Metric
        key="eventsCollected"
        label="Events collected"
        value={totalEvents.toLocaleString()}
        detail={riskyUsers.length > 0 ? `${riskyUsers.length} active accounts tracked` : 'Across monitored activity'}
        icon={<Fingerprint size={17} />}
        accent="slate"
        loading={loading}
      />
    ),
    uniqueUsers: (
      <Metric
        key="uniqueUsers"
        label="Active accounts"
        value={distinctUsers.toLocaleString()}
        detail={`${riskyUsers.length} flagged with signals`}
        icon={<Users size={17} />}
        accent="teal"
        loading={loading}
      />
    ),
    criticalHighAlerts: (
      <Metric
        key="criticalHighAlerts"
        label="Critical & High"
        value={urgent}
        detail={`${overview?.alertsBySeverity?.Critical ?? 0} critical · ${overview?.alertsBySeverity?.High ?? 0} high`}
        icon={<AlertTriangle size={17} />}
        accent="ochre"
        loading={loading}
      />
    ),
    syncedRows: (
      <Metric
        key="syncedRows"
        label="Synced rows"
        value={totalSyncedRows.toLocaleString()}
        detail={`Across ${dataSourceOutputs.length} source${dataSourceOutputs.length === 1 ? '' : 's'}`}
        icon={<Database size={17} />}
        accent="slate"
        loading={loading}
      />
    ),
  };

  const activeKpis = visibleKpis.length > 0 ? visibleKpis : (['openAlerts', 'dataSources', 'eventsCollected'] as OverviewKpiId[]);
  const statCols = Math.min(activeKpis.length, 3);

  return (
    <section className="overview-band" data-testid="overview-summary-band">
      <div className="score-panel">
        {loading ? (
          <div className="skeleton score-skeleton" />
        ) : (
          <>
            <div className="score-label">
              <Gauge size={15} /> SECURITY POSTURE
            </div>
            <div className="score-number display">
              {score}
              <span>/100</span>
            </div>
            <div className="score-note">
              {overview?.postureTrend ? (
                <>
                  <span className="trend-up">
                    <ArrowUpRight size={14} /> {overview.postureTrend > 0 ? '+' : ''}
                    {overview.postureTrend}%
                  </span>{' '}
                  versus previous 30 days
                </>
              ) : (
                <span>
                  {activeAlerts.length === 0
                    ? 'No open alerts detected'
                    : `Calculated from ${activeAlerts.length} open alert${activeAlerts.length === 1 ? '' : 's'}`}
                </span>
              )}
            </div>
            <div className="score-track">
              <i style={{ width: `${Math.min(score, 100)}%` }} />
            </div>
          </>
        )}
      </div>

      <div
        className={cx('overview-stats', activeKpis.length > 3 && 'overview-stats-multi')}
        style={{ gridTemplateColumns: `repeat(${statCols}, minmax(0, 1fr))` }}
      >
        {activeKpis.map((id) => kpiCards[id])}
      </div>

      <div className="overview-meta">
        <div className="meta-label">MONITORING</div>
        <div className="live-status">
          <span className={cx('health-dot', failedCount > 0 && 'health-warn')} />
          {tenant?.connectionConfigured
            ? 'Connected'
            : tenant?.demo
              ? 'Demo environment'
              : 'Connection needs setup'}
        </div>
        <div className="meta-divider" />
        <div className="meta-label">TENANT</div>
        <div className="meta-tenant">{tenant?.tenantId ?? '—'}</div>
        <div className="meta-time">
          {overview?.lastSyncAt ? `Last synced ${dateLabel(overview.lastSyncAt)}` : 'Click Sync now to collect'}
        </div>
      </div>
    </section>
  );
}

export function SourceOutputsWidget({
  sources,
  pinnedSourceIds,
  density,
  onTogglePin,
  onInspectSource,
  onOpenCustomize,
}: {
  sources: DataSourceOutputSummary[];
  pinnedSourceIds: string[];
  density: DetailDensity;
  onTogglePin: (sourceId: string) => void;
  onInspectSource: (sourceName: string) => void;
  onOpenCustomize: () => void;
}) {
  const pinnedSet = useMemo(() => new Set(pinnedSourceIds), [pinnedSourceIds]);
  const visibleSources = useMemo(() => {
    if (pinnedSet.size === 0) return sources;
    const filtered = sources.filter((s) => pinnedSet.has(s.id));
    return filtered.length > 0 ? filtered : sources;
  }, [sources, pinnedSet]);

  return (
    <section className="panel widget-panel" data-testid="widget-source-outputs">
      <PanelHeading
        eyebrow="DATA SOURCE OUTPUTS"
        title={pinnedSet.size > 0 ? `Pinned source outputs (${visibleSources.length})` : 'Data source output summaries'}
        action={
          <div className="widget-heading-actions">
            {pinnedSet.size > 0 && (
              <button type="button" className="text-action-btn" onClick={onOpenCustomize}>
                Change pinned
              </button>
            )}
            <Link href="/data-sources" className="text-action">
              Manage sources <ArrowUpRight size={14} />
            </Link>
          </div>
        }
      />

      {visibleSources.length === 0 ? (
        <EmptyState
          icon={<Database size={20} />}
          title="No data source output yet"
          text="Configure Workday data sources and run a sync to inspect per-source metrics and captured rows here."
        />
      ) : (
        <div className={cx('source-output-grid', `density-${density}`)}>
          {visibleSources.map((src) => {
            const isPinned = pinnedSet.has(src.id);
            const statusTone =
              src.lastRunStatus.toLowerCase() === 'success'
                ? 'low'
                : src.lastRunStatus.toLowerCase() === 'failed'
                  ? 'critical'
                  : 'medium';
            const totalSev = SEVERITY_ORDER.reduce((sum, sev) => sum + (src.severityCounts[sev] ?? 0), 0);

            return (
              <article
                className={cx('source-output-card', isPinned && 'source-output-pinned')}
                key={src.id}
                data-testid={`source-output-card-${src.id}`}
              >
                <div className="source-output-top">
                  <div className="source-output-title">
                    <span className="source-output-icon">
                      <FileText size={14} />
                    </span>
                    <div>
                      <h3 title={src.name}>{src.name}</h3>
                      <span className="source-output-sub">
                        {src.category} · {src.format} · {src.schedule}
                      </span>
                    </div>
                  </div>
                  <div className="source-output-controls">
                    <span className={cx('severity-label', severityClass(statusTone))}>
                      {src.lastRunStatus}
                    </span>
                    <button
                      type="button"
                      className={cx('icon-button pin-button', isPinned && 'pin-active')}
                      onClick={() => onTogglePin(src.id)}
                      title={isPinned ? 'Unpin from Overview' : 'Pin to Overview'}
                      aria-label={isPinned ? `Unpin ${src.name}` : `Pin ${src.name}`}
                    >
                      {isPinned ? <PinOff size={13} /> : <Pin size={13} />}
                    </button>
                  </div>
                </div>

                <div className="source-output-kpis">
                  <div>
                    <span className="mono">EVENTS</span>
                    <strong className="display">{src.eventCount.toLocaleString()}</strong>
                  </div>
                  <div>
                    <span className="mono">ROWS</span>
                    <strong className="display">{src.rowCount.toLocaleString()}</strong>
                  </div>
                  <div>
                    <span className="mono">USERS</span>
                    <strong className="display">{src.uniqueUsers}</strong>
                  </div>
                  <div>
                    <span className="mono">UNIQUE IPS</span>
                    <strong className="display">{src.uniqueIps}</strong>
                  </div>
                </div>

                <div className="source-sev-strip">
                  <div className="source-sev-bar" aria-label="Severity distribution">
                    {totalSev > 0 ? (
                      SEVERITY_ORDER.map((sev) => {
                        const count = src.severityCounts[sev] ?? 0;
                        if (count <= 0) return null;
                        return (
                          <span
                            key={sev}
                            style={{
                              width: `${(count / totalSev) * 100}%`,
                              background: SEVERITY_COLORS[sev],
                            }}
                            title={`${sev}: ${count}`}
                          />
                        );
                      })
                    ) : (
                      <span className="source-sev-empty" />
                    )}
                  </div>
                  <div className="source-sev-pills">
                    {SEVERITY_ORDER.filter((sev) => (src.severityCounts[sev] ?? 0) > 0).map((sev) => (
                      <span key={sev} className={cx('mini-sev-pill', severityClass(sev))}>
                        {sev[0]} {src.severityCounts[sev]}
                      </span>
                    ))}
                    {totalSev === 0 && <span className="table-muted">No events captured</span>}
                  </div>
                </div>

                {density !== 'compact' && src.sampleEvents.length > 0 && (
                  <div className="source-sample-list">
                    {src.sampleEvents.slice(0, density === 'detailed' ? 3 : 1).map((evt) => (
                      <div className="source-sample-item" key={evt.id}>
                        <span className={cx('sample-dot', severityClass(evt.severity))} />
                        <div className="source-sample-copy">
                          <strong>{evt.action || evt.type}</strong>
                          <span>
                            {evt.user}
                            {density === 'detailed' && evt.ip && evt.ip !== 'Unavailable' ? ` · ${evt.ip}` : ''} ·{' '}
                            {dateLabel(evt.timestamp)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {src.lastError && (
                  <div className="source-output-error">
                    <AlertTriangle size={12} />
                    <span>{src.lastError}</span>
                  </div>
                )}

                <div className="source-output-foot">
                  <span className="mono">
                    {src.latestEventAt
                      ? `LATEST ${dateLabel(src.latestEventAt)}`
                      : src.lastRunAt
                        ? `SYNCED ${dateLabel(src.lastRunAt)}`
                        : 'NOT SYNCED YET'}
                  </span>
                  <button
                    type="button"
                    className="text-action-btn"
                    onClick={() => onInspectSource(src.name)}
                  >
                    Inspect rows <ArrowUpRight size={13} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function ActivityBySourceWidget({
  sources,
  pinnedSourceIds,
}: {
  sources: DataSourceOutputSummary[];
  pinnedSourceIds: string[];
}) {
  const pinnedSet = useMemo(() => new Set(pinnedSourceIds), [pinnedSourceIds]);
  const chartData = useMemo(() => {
    const filtered = pinnedSet.size > 0 ? sources.filter((s) => pinnedSet.has(s.id)) : sources;
    const list = filtered.length > 0 ? filtered : sources;
    return list.slice(0, 8).map((src) => ({
      name: src.name.length > 20 ? `${src.name.slice(0, 19)}…` : src.name,
      fullName: src.name,
      Critical: src.severityCounts.Critical ?? 0,
      High: src.severityCounts.High ?? 0,
      Medium: src.severityCounts.Medium ?? 0,
      Low: src.severityCounts.Low ?? 0,
      Info: src.severityCounts.Info ?? 0,
      total: src.eventCount,
    }));
  }, [sources, pinnedSet]);

  return (
    <section className="panel widget-panel" data-testid="widget-activity-by-source">
      <PanelHeading
        eyebrow="SOURCE TELEMETRY"
        title="Activity volume by data source"
        action={
          <Link href="/audit" className="text-action">
            Audit trail <ArrowUpRight size={14} />
          </Link>
        }
      />
      {chartData.length === 0 || chartData.every((d) => d.total === 0) ? (
        <EmptyState
          icon={<Activity size={20} />}
          title="No source volume to chart"
          text="Sync your configured Workday reports to compare event volumes across sources."
        />
      ) : (
        <div className="overview-chart-wrap">
          <div className="overview-chart-box">
            <ResponsiveContainer width="100%" height={235}>
              <BarChart data={chartData} layout="vertical" margin={{ top: 6, right: 16, left: 6, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(130, 142, 132, 0.18)" horizontal={false} />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 10, fill: '#889189' }} axisLine={false} tickLine={false} />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={126}
                  tick={{ fontSize: 10, fill: '#6c776f' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(82, 115, 101, 0.08)' }}
                  contentStyle={{
                    borderRadius: 8,
                    border: '1px solid #d8d5c8',
                    background: '#fdfcf8',
                    color: '#2d3f35',
                    fontSize: 11,
                  }}
                />
                {SEVERITY_ORDER.map((sev) => (
                  <Bar key={sev} dataKey={sev} stackId="events" fill={SEVERITY_COLORS[sev]} radius={[0, 2, 2, 0]} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="chart-legend-row">
            {SEVERITY_ORDER.map((sev) => (
              <span key={sev} className="chart-legend-item">
                <i style={{ background: SEVERITY_COLORS[sev] }} />
                {sev}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export function AlertSeverityWidget({
  alertsBySeverity,
  openAlerts,
}: {
  alertsBySeverity: Record<string, number>;
  openAlerts: number;
}) {
  const data = useMemo(
    () =>
      SEVERITY_ORDER.map((sev) => ({
        name: sev,
        value: alertsBySeverity[sev] ?? 0,
        color: SEVERITY_COLORS[sev],
      })),
    [alertsBySeverity],
  );
  const nonZero = data.filter((d) => d.value > 0);
  const total = nonZero.reduce((sum, d) => sum + d.value, 0);

  return (
    <section className="panel widget-panel" data-testid="widget-alert-severity">
      <PanelHeading
        eyebrow="SIGNAL MIX"
        title="Alert severity distribution"
        action={
          <Link href="/alerts" className="text-action">
            Review alerts <ArrowUpRight size={14} />
          </Link>
        }
      />
      {total === 0 ? (
        <EmptyState
          icon={<ShieldCheck size={20} />}
          title="No open alerts"
          text="All detected alerts have been resolved or dismissed for this tenant."
        />
      ) : (
        <div className="severity-dist-layout">
          <div className="severity-donut-wrap">
            <ResponsiveContainer width="100%" height={190}>
              <PieChart>
                <Pie
                  data={nonZero}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={52}
                  outerRadius={78}
                  paddingAngle={2}
                  stroke="none"
                >
                  {nonZero.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    borderRadius: 8,
                    border: '1px solid #d8d5c8',
                    background: '#fdfcf8',
                    color: '#2d3f35',
                    fontSize: 11,
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="donut-center">
              <strong className="display">{openAlerts}</strong>
              <span className="mono">OPEN</span>
            </div>
          </div>

          <div className="severity-breakdown-list">
            {data.map((row) => {
              const pct = total > 0 ? Math.round((row.value / total) * 100) : 0;
              return (
                <div className="severity-breakdown-row" key={row.name}>
                  <span className="severity-breakdown-name">
                    <i style={{ background: row.color }} />
                    {row.name}
                  </span>
                  <div className="severity-breakdown-bar">
                    <span style={{ width: `${pct}%`, background: row.color }} />
                  </div>
                  <strong className="mono">{row.value}</strong>
                  <span className="severity-breakdown-pct mono">{pct}%</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

export function RiskyAccountsWidget({
  riskyUsers,
  rowLimit,
  density,
}: {
  riskyUsers: RiskyUserSummary[];
  rowLimit: number;
  density: DetailDensity;
}) {
  const shown = riskyUsers.slice(0, Math.max(3, Math.min(rowLimit, 10)));
  const maxWeight = Math.max(
    1,
    ...shown.map((u) => u.alertCount * 10 + u.eventCount),
  );

  return (
    <section className="panel widget-panel" data-testid="widget-risky-accounts">
      <PanelHeading
        eyebrow="IDENTITY EXPOSURE"
        title="Top risky accounts"
        action={
          <Link href="/alerts" className="text-action">
            Investigate <ArrowUpRight size={14} />
          </Link>
        }
      />
      {shown.length === 0 ? (
        <EmptyState
          icon={<Users size={20} />}
          title="No elevated account risk"
          text="Accounts associated with open alerts or high-severity events will appear here."
        />
      ) : (
        <div className={cx('risky-user-list', `density-${density}`)}>
          {shown.map((item) => {
            const weight = item.alertCount * 10 + item.eventCount;
            const pct = Math.max(12, Math.round((weight / maxWeight) * 100));
            return (
              <div className="risky-user-row" key={item.user}>
                <div className="risky-user-main">
                  <div className="risky-user-top">
                    <strong title={item.user}>{item.user}</strong>
                    <span className={cx('severity-label', severityClass(item.highestSeverity))}>
                      {item.highestSeverity}
                    </span>
                  </div>
                  <div className="risky-user-meta">
                    <span>
                      {item.alertCount} open alert{item.alertCount === 1 ? '' : 's'}
                    </span>
                    <i>·</i>
                    <span>
                      {item.eventCount} event{item.eventCount === 1 ? '' : 's'}
                    </span>
                  </div>
                  {density !== 'compact' && (
                    <div className="risky-bar-track">
                      <span
                        className={severityClass(item.highestSeverity)}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function SourceOutputTableWidget({
  events,
  sources,
  pinnedSourceIds,
  selectedSource,
  onSelectSource,
  rowLimit,
  density,
}: {
  events: OverviewEvent[];
  sources: DataSourceOutputSummary[];
  pinnedSourceIds: string[];
  selectedSource: string;
  onSelectSource: (sourceName: string) => void;
  rowLimit: number;
  density: DetailDensity;
}) {
  const [severityFilter, setSeverityFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const pinnedNames = useMemo(() => {
    const idSet = new Set(pinnedSourceIds);
    return new Set(sources.filter((s) => idSet.has(s.id)).map((s) => s.name));
  }, [sources, pinnedSourceIds]);

  const sourceNames = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const s of sources) {
      if (pinnedNames.has(s.name) && !seen.has(s.name)) {
        ordered.push(s.name);
        seen.add(s.name);
      }
    }
    for (const s of sources) {
      if (!seen.has(s.name)) {
        ordered.push(s.name);
        seen.add(s.name);
      }
    }
    return ordered;
  }, [sources, pinnedNames]);

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events
      .filter((e) => e.source !== 'Internal audit trail')
      .filter((e) => {
        if (selectedSource === 'PINNED') {
          return pinnedNames.size === 0 || pinnedNames.has(e.source);
        }
        if (selectedSource !== 'ALL') {
          return e.source === selectedSource;
        }
        return true;
      })
      .filter((e) => severityFilter === 'All' || e.severity.toLowerCase() === severityFilter.toLowerCase())
      .filter((e) => {
        if (!q) return true;
        return (
          e.user.toLowerCase().includes(q) ||
          e.action.toLowerCase().includes(q) ||
          e.source.toLowerCase().includes(q) ||
          e.type.toLowerCase().includes(q) ||
          e.ip.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }, [events, selectedSource, pinnedNames, severityFilter, search]);

  const shown = filteredEvents.slice(0, rowLimit);
  const colSpan = density === 'compact' ? 5 : density === 'detailed' ? 7 : 6;

  function copyPayload(evt: OverviewEvent) {
    void navigator.clipboard?.writeText(JSON.stringify(evt.rawPayload ?? {}, null, 2));
    setCopiedId(evt.id);
    window.setTimeout(() => setCopiedId((curr) => (curr === evt.id ? null : curr)), 1800);
  }

  return (
    <section className="panel widget-panel output-table-panel" id="overview-output-explorer" data-testid="widget-source-output-table">
      <PanelHeading
        eyebrow="CAPTURED RECORDS"
        title="Data source output explorer"
        action={
          <span className="table-count-badge mono">
            SHOWING {shown.length} OF {filteredEvents.length}
          </span>
        }
      />

      <div className="output-table-controls">
        <div className="output-source-pills" role="tablist" aria-label="Filter by data source">
          <button
            type="button"
            className={cx('filter-tab', selectedSource === 'ALL' && 'filter-active')}
            onClick={() => onSelectSource('ALL')}
          >
            All sources
          </button>
          {pinnedNames.size > 0 && (
            <button
              type="button"
              className={cx('filter-tab', selectedSource === 'PINNED' && 'filter-active')}
              onClick={() => onSelectSource('PINNED')}
            >
              <Pin size={11} /> Pinned ({pinnedNames.size})
            </button>
          )}
          {sourceNames.slice(0, 5).map((name) => (
            <button
              type="button"
              key={name}
              className={cx('filter-tab', selectedSource === name && 'filter-active')}
              onClick={() => onSelectSource(name)}
            >
              {name}
            </button>
          ))}
        </div>

        <div className="output-table-filters">
          <select
            className="select-control"
            aria-label="Filter by source"
            value={selectedSource}
            onChange={(e) => onSelectSource(e.target.value)}
          >
            <option value="ALL">All data sources</option>
            {pinnedNames.size > 0 && <option value="PINNED">Pinned sources only</option>}
            {sourceNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>

          <select
            className="select-control"
            aria-label="Filter by severity"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
          >
            <option value="All">All severities</option>
            {SEVERITY_ORDER.map((sev) => (
              <option key={sev} value={sev}>
                {sev}
              </option>
            ))}
          </select>

          <label className="search-field output-search-field">
            <Search size={14} />
            <input
              type="search"
              placeholder="Search user, action, IP…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState
          icon={<FileText size={20} />}
          title="No matching records"
          text="Adjust your source, severity, or search filters — or run a sync to ingest fresh records."
        />
      ) : (
        <div className={cx('table-scroll output-table-scroll', `density-${density}`)}>
          <table>
            <thead>
              <tr>
                <th style={{ width: 32 }} />
                <th>SOURCE</th>
                <th>ACTION / EVENT</th>
                <th>USER</th>
                {density !== 'compact' && <th>SEVERITY</th>}
                {density === 'detailed' && <th>IP ADDRESS</th>}
                <th>TIMESTAMP</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((evt) => {
                const isOpen = expandedId === evt.id;
                const payloadEntries = Object.entries(evt.rawPayload ?? {});
                return (
                  <Fragment key={evt.id}>
                    <tr
                      className={cx('click-row', isOpen && 'row-expanded')}
                      onClick={() => setExpandedId(isOpen ? null : evt.id)}
                      data-testid={`output-row-${evt.id}`}
                    >
                      <td className="expand-cell">
                        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </td>
                      <td>
                        <span className="source-tag">{evt.source}</span>
                      </td>
                      <td className="table-primary output-action-cell" title={evt.action || evt.type}>
                        <div>{evt.action || evt.type}</div>
                        {density === 'detailed' && <span className="table-muted">{evt.type}</span>}
                      </td>
                      <td>{evt.user}</td>
                      {density !== 'compact' && (
                        <td>
                          <span className={cx('severity-label', severityClass(evt.severity))}>
                            <span className="severity-dot" />
                            {evt.severity}
                          </span>
                        </td>
                      )}
                      {density === 'detailed' && (
                        <td className="mono table-muted">
                          <span className="ip-cell">
                            <Globe2 size={12} /> {evt.ip || 'Unavailable'}
                          </span>
                        </td>
                      )}
                      <td className="mono table-muted">{dateLabel(evt.timestamp)}</td>
                    </tr>
                    {isOpen && (
                      <tr className="payload-row">
                        <td colSpan={colSpan}>
                          <div className="payload-heading">
                            <span>RAW RECORD PAYLOAD · {evt.source.toUpperCase()}</span>
                            <button type="button" onClick={() => copyPayload(evt)}>
                              {copiedId === evt.id ? (
                                <>
                                  <Check size={12} /> Copied
                                </>
                              ) : (
                                <>
                                  <Copy size={12} /> Copy JSON
                                </>
                              )}
                            </button>
                          </div>
                          {payloadEntries.length > 0 && (
                            <div className="payload-chips">
                              {payloadEntries.slice(0, 8).map(([key, val]) => (
                                <span className="payload-chip" key={key}>
                                  <em className="mono">{key}</em>
                                  <strong>{typeof val === 'object' ? JSON.stringify(val) : String(val)}</strong>
                                </span>
                              ))}
                            </div>
                          )}
                          <pre>{JSON.stringify(evt.rawPayload ?? {}, null, 2)}</pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function RecentActivityWidget({
  events,
  rowLimit,
  density,
}: {
  events: OverviewEvent[];
  rowLimit: number;
  density: DetailDensity;
}) {
  return (
    <section className="panel activity-panel" data-testid="widget-recent-activity">
      <PanelHeading
        eyebrow="LIVE FEED"
        title="Recent activity"
        action={
          <Link href="/audit" className="text-action">
            View audit trail <ArrowUpRight size={14} />
          </Link>
        }
      />
      <div className={cx('activity-list', `density-${density}`)}>
        {events.slice(0, rowLimit).map((e) => (
          <div className="event-row" key={e.id}>
            <div className={cx('event-type-icon', severityClass(e.severity))}>
              <Activity size={15} />
            </div>
            <div className="event-copy">
              <strong>{e.action || e.type}</strong>
              <span>
                {e.user} <i>·</i> {e.source}
                {density === 'detailed' && e.ip && e.ip !== 'Unavailable' ? (
                  <>
                    {' '}
                    <i>·</i> {e.ip}
                  </>
                ) : null}
              </span>
            </div>
            <span className={cx('severity-label', severityClass(e.severity))}>{e.severity}</span>
            <span className="event-date mono">{dateLabel(e.timestamp)}</span>
          </div>
        ))}
        {events.length === 0 && (
          <EmptyState
            icon={<Activity size={20} />}
            title="Nothing in the feed yet"
            text="Click Sync now above to pull live events from your configured Workday data sources."
          />
        )}
      </div>
    </section>
  );
}

export function PriorityAlertsWidget({
  activeAlerts,
  rowLimit,
  density,
}: {
  activeAlerts: OverviewAlert[];
  rowLimit: number;
  density: DetailDensity;
}) {
  const urgent = activeAlerts.filter((a) => ['critical', 'high'].includes(a.severity.toLowerCase())).length;
  return (
    <section className="panel alert-panel" data-testid="widget-priority-alerts">
      <PanelHeading
        eyebrow="NEEDS ATTENTION"
        title="Priority alerts"
        action={
          <Link href="/alerts" className="text-action">
            All alerts <ArrowUpRight size={14} />
          </Link>
        }
      />
      <div className={cx('priority-list', `density-${density}`)}>
        {activeAlerts.slice(0, rowLimit).map((a) => (
          <Link href="/alerts" className="priority-row" key={a.id}>
            <span className={cx('priority-marker', severityClass(a.severity))} />
            <div className="priority-copy">
              <strong>{a.rule}</strong>
              <span>
                {a.user} <i>·</i> {a.count} event{a.count === 1 ? '' : 's'}
                {density === 'detailed' ? (
                  <>
                    {' '}
                    <i>·</i> {a.status}
                  </>
                ) : null}
              </span>
            </div>
            <span className={cx('severity-label', severityClass(a.severity))}>{a.severity}</span>
          </Link>
        ))}
        {activeAlerts.length === 0 && (
          <EmptyState
            icon={<ShieldCheck size={20} />}
            title="All clear"
            text="No open alerts for this tenant."
          />
        )}
      </div>
      <div className="alert-panel-foot">
        <span>
          <span className="alert-dot" /> {urgent} high-priority signal{urgent === 1 ? '' : 's'}
        </span>
        <Link href="/alerts">
          Review queue <ArrowUpRight size={13} />
        </Link>
      </div>
    </section>
  );
}

export function RecommendationsWidget({
  recommendations,
  rowLimit,
  density,
}: {
  recommendations: OverviewRecommendation[];
  rowLimit: number;
  density: DetailDensity;
}) {
  return (
    <section className="panel recommendation-panel" data-testid="widget-recommendations">
      <PanelHeading
        eyebrow="NEXT BEST ACTION"
        title="Recommended improvements"
        action={
          <Link href="/recommendations" className="text-action">
            See all <ArrowUpRight size={14} />
          </Link>
        }
      />
      <div className={cx('recommendation-list', `density-${density}`)}>
        {recommendations.slice(0, Math.max(3, Math.min(rowLimit, 6))).map((r, i) => (
          <div className="recommendation-row" key={r.id}>
            <span className="recommend-index">{String(i + 1).padStart(2, '0')}</span>
            <div>
              <strong>{r.title}</strong>
              {density !== 'compact' && <span>{r.why}</span>}
            </div>
            <span className="impact-pill">{r.impact}</span>
          </div>
        ))}
        {recommendations.length === 0 && (
          <EmptyState
            icon={<Sparkles size={20} />}
            title="No recommendations yet"
            text="Run a sync to analyze your Workday data sources and generate recommendations."
          />
        )}
      </div>
    </section>
  );
}

export function SourceHealthWidget({
  reports,
  rowLimit,
}: {
  reports: OverviewReport[];
  rowLimit: number;
}) {
  const healthyCount = reports.filter((r) => r.lastRunStatus.toLowerCase() === 'success').length;
  const failedCount = reports.filter((r) => ['error', 'failed'].includes(r.lastRunStatus.toLowerCase())).length;

  return (
    <section className="panel source-health-panel" data-testid="widget-source-health">
      <PanelHeading
        eyebrow="COLLECTION STATUS"
        title="Data source health"
        action={
          <Link href="/data-sources" className="text-action">
            Manage sources <ArrowUpRight size={14} />
          </Link>
        }
      />
      <div className="source-health-summary">
        <span className="source-count display">{reports.length.toString().padStart(2, '0')}</span>
        <span className="source-caption">
          configured
          <br />
          collectors
        </span>
        <span className="source-divider" />
        <div className="health-stack">
          <span>
            <i className="status-square healthy" />
            {healthyCount} synced
          </span>
          <span>
            <i className="status-square warning" />
            {failedCount} needs review
          </span>
        </div>
      </div>
      <div className="source-mini-list">
        {reports.slice(0, Math.max(4, rowLimit)).map((r) => (
          <div key={r.id}>
            <span>{r.name}</span>
            <span
              className={cx(
                'source-status',
                severityClass(
                  r.lastRunStatus === 'Success'
                    ? 'low'
                    : r.lastRunStatus === 'Failed'
                      ? 'high'
                      : 'medium',
                ),
              )}
            >
              {r.lastRunStatus}
            </span>
          </div>
        ))}
        {reports.length === 0 && (
          <div className="table-muted">No collectors configured yet</div>
        )}
      </div>
    </section>
  );
}
