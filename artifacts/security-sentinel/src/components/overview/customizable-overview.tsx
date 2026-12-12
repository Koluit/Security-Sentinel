import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, SlidersHorizontal } from 'lucide-react';
import {
  useGetSentinelOverviewPreferences,
  useUpdateSentinelOverviewPreferences,
} from '@workspace/api-client-react';
import CustomizeOverviewDrawer from './customize-drawer';
import {
  ActivityBySourceWidget,
  AlertSeverityWidget,
  OverviewSummaryBand,
  PriorityAlertsWidget,
  RecentActivityWidget,
  RecommendationsWidget,
  RiskyAccountsWidget,
  SourceHealthWidget,
  SourceOutputTableWidget,
  SourceOutputsWidget,
} from './widgets';
import {
  cx,
  normalizeClientPreferences,
  type DataSourceOutputSummary,
  type OverviewAlert,
  type OverviewEvent,
  type OverviewPayload,
  type OverviewPreferences,
  type OverviewRecommendation,
  type OverviewReport,
  type OverviewTenant,
  type OverviewWidgetConfig,
} from './types';

export default function CustomizableOverview({
  tenantId,
  overview,
  loading,
  alerts,
  events,
  reports,
  recommendations,
  tenant,
  customizeOpen,
  onCustomizeOpenChange,
}: {
  tenantId: string;
  overview?: OverviewPayload;
  loading: boolean;
  alerts: OverviewAlert[];
  events: OverviewEvent[];
  reports: OverviewReport[];
  recommendations: OverviewRecommendation[];
  tenant?: OverviewTenant;
  customizeOpen: boolean;
  onCustomizeOpenChange: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const [selectedTableSource, setSelectedTableSource] = useState<string>('ALL');
  const [saveError, setSaveError] = useState('');

  const prefsQueryKey = ['/api/sentinel/overview/preferences', { tenantId }];
  const prefsQuery = useGetSentinelOverviewPreferences(
    { tenantId },
    { query: { enabled: !!tenantId, queryKey: prefsQueryKey } },
  );
  const savePrefsMutation = useUpdateSentinelOverviewPreferences();

  const preferences = useMemo(
    () => normalizeClientPreferences(prefsQuery.data as Partial<OverviewPreferences> | undefined),
    [prefsQuery.data],
  );

  const activeAlerts = useMemo(
    () => alerts.filter((a) => !['resolved', 'false positive', 'closed'].includes(a.status.toLowerCase())),
    [alerts],
  );

  const feedEvents = useMemo(
    () => (overview?.recentEvents?.length ? overview.recentEvents : events),
    [overview?.recentEvents, events],
  );

  const dataSourceOutputs = useMemo<DataSourceOutputSummary[]>(
    () => (overview?.dataSourceOutputs ?? []) as DataSourceOutputSummary[],
    [overview?.dataSourceOutputs],
  );

  const riskyUsers = useMemo(() => overview?.riskyUsers ?? [], [overview?.riskyUsers]);

  function persistPreferences(next: OverviewPreferences, closeOnSuccess: boolean) {
    if (!tenantId) return;
    setSaveError('');
    savePrefsMutation.mutate(
      {
        params: { tenantId },
        data: {
          layoutPreset: next.layoutPreset,
          density: next.density,
          rowLimit: next.rowLimit,
          visibleKpis: next.visibleKpis,
          widgets: next.widgets.map((w) => ({
            id: w.id,
            enabled: w.enabled,
            span: w.span ?? 'auto',
          })),
          pinnedSourceIds: next.pinnedSourceIds,
          showPostureBand: next.showPostureBand,
        },
      },
      {
        onSuccess: (saved) => {
          qc.setQueryData(prefsQueryKey, saved);
          if (closeOnSuccess) onCustomizeOpenChange(false);
        },
        onError: () => {
          setSaveError('Could not save your Overview preferences. Please try again.');
        },
      },
    );
  }

  function handleTogglePin(sourceId: string) {
    const exists = preferences.pinnedSourceIds.includes(sourceId);
    const nextPinned = exists
      ? preferences.pinnedSourceIds.filter((s) => s !== sourceId)
      : [...preferences.pinnedSourceIds, sourceId];
    persistPreferences({ ...preferences, pinnedSourceIds: nextPinned }, false);
  }

  function handleInspectSource(sourceName: string) {
    setSelectedTableSource(sourceName);
    const tableWidget = preferences.widgets.find((w) => w.id === 'sourceOutputTable');
    if (tableWidget && !tableWidget.enabled) {
      const nextWidgets = preferences.widgets.map((w) =>
        w.id === 'sourceOutputTable' ? { ...w, enabled: true } : w,
      );
      persistPreferences({ ...preferences, widgets: nextWidgets }, false);
    }
    window.setTimeout(() => {
      document.getElementById('overview-output-explorer')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }

  const enabledWidgets = preferences.widgets.filter((w) => w.enabled);

  function renderWidget(widget: OverviewWidgetConfig) {
    const fullSpan = preferences.layoutPreset === 'focused' || widget.span === 'full';
    const wrapperClass = cx('overview-widget-slot', fullSpan && 'overview-widget-full');

    let content: React.ReactNode = null;
    switch (widget.id) {
      case 'sourceOutputs':
        content = (
          <SourceOutputsWidget
            sources={dataSourceOutputs}
            pinnedSourceIds={preferences.pinnedSourceIds}
            density={preferences.density}
            onTogglePin={handleTogglePin}
            onInspectSource={handleInspectSource}
            onOpenCustomize={() => onCustomizeOpenChange(true)}
          />
        );
        break;
      case 'activityBySource':
        content = (
          <ActivityBySourceWidget
            sources={dataSourceOutputs}
            pinnedSourceIds={preferences.pinnedSourceIds}
          />
        );
        break;
      case 'alertSeverity':
        content = (
          <AlertSeverityWidget
            alertsBySeverity={overview?.alertsBySeverity ?? {}}
            openAlerts={overview?.openAlerts ?? activeAlerts.length}
          />
        );
        break;
      case 'sourceOutputTable':
        content = (
          <SourceOutputTableWidget
            events={events}
            sources={dataSourceOutputs}
            pinnedSourceIds={preferences.pinnedSourceIds}
            selectedSource={selectedTableSource}
            onSelectSource={setSelectedTableSource}
            rowLimit={preferences.rowLimit}
            density={preferences.density}
          />
        );
        break;
      case 'riskyAccounts':
        content = (
          <RiskyAccountsWidget
            riskyUsers={riskyUsers}
            rowLimit={preferences.rowLimit}
            density={preferences.density}
          />
        );
        break;
      case 'recentActivity':
        content = (
          <RecentActivityWidget
            events={feedEvents}
            rowLimit={preferences.rowLimit}
            density={preferences.density}
          />
        );
        break;
      case 'priorityAlerts':
        content = (
          <PriorityAlertsWidget
            activeAlerts={activeAlerts}
            rowLimit={preferences.rowLimit}
            density={preferences.density}
          />
        );
        break;
      case 'recommendations':
        content = (
          <RecommendationsWidget
            recommendations={recommendations}
            rowLimit={preferences.rowLimit}
            density={preferences.density}
          />
        );
        break;
      case 'sourceHealth':
        content = <SourceHealthWidget reports={reports} rowLimit={preferences.rowLimit} />;
        break;
      default:
        return null;
    }

    return (
      <div className={wrapperClass} key={widget.id}>
        {content}
      </div>
    );
  }

  return (
    <>
      <div
        className={cx(
          'dashboard-grid',
          `layout-${preferences.layoutPreset}`,
          `density-${preferences.density}`,
        )}
        data-testid="customizable-overview"
      >
        {preferences.showPostureBand && (
          <OverviewSummaryBand
            overview={overview}
            loading={loading}
            activeAlerts={activeAlerts}
            reports={reports}
            events={events}
            dataSourceOutputs={dataSourceOutputs}
            riskyUsers={riskyUsers}
            tenant={tenant}
            visibleKpis={preferences.visibleKpis}
          />
        )}

        {enabledWidgets.map((widget) => renderWidget(widget))}

        {enabledWidgets.length === 0 && (
          <section className="panel widget-panel overview-widget-full">
            <div className="empty-state">
              <div className="empty-icon">
                <SlidersHorizontal size={20} />
              </div>
              <strong>All Overview widgets are hidden</strong>
              <span>Open Customize to turn widgets back on or reset to the default layout.</span>
              <button
                type="button"
                className="button button-primary button-small"
                style={{ marginTop: 12 }}
                onClick={() => onCustomizeOpenChange(true)}
              >
                Customize Overview
              </button>
            </div>
          </section>
        )}

        <section className="bottom-note">
          <div className="note-mark">
            <ShieldCheck size={18} />
          </div>
          <div>
            <strong>Tenant visibility, without the noise.</strong>
            <span>
              {tenant?.demo
                ? 'You are viewing clearly labeled sample activity in the demo tenant.'
                : 'Live security signals collected from your configured Workday APIs and custom reports.'}
            </span>
          </div>
          <span className="note-code mono">SENTINEL / 01</span>
        </section>
      </div>

      <CustomizeOverviewDrawer
        open={customizeOpen}
        preferences={preferences}
        sources={dataSourceOutputs}
        saving={savePrefsMutation.isPending}
        error={saveError}
        onClose={() => onCustomizeOpenChange(false)}
        onSave={(next) => persistPreferences(next, true)}
      />
    </>
  );
}
