import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Columns2,
  Columns3,
  Maximize2,
  Minimize2,
  Pin,
  RotateCcw,
  Rows3,
  X,
} from 'lucide-react';
import {
  cx,
  DEFAULT_OVERVIEW_PREFERENCES,
  KPI_META,
  LAYOUT_PRESET_META,
  WIDGET_META,
  type DataSourceOutputSummary,
  type DetailDensity,
  type LayoutPreset,
  type OverviewKpiId,
  type OverviewPreferences,
  type OverviewWidgetId,
} from './types';

const ROW_LIMIT_OPTIONS = [3, 6, 10, 15, 25] as const;
const DENSITY_OPTIONS: Array<{ id: DetailDensity; label: string }> = [
  { id: 'compact', label: 'Compact' },
  { id: 'standard', label: 'Standard' },
  { id: 'detailed', label: 'Detailed' },
];

const KPI_ORDER: OverviewKpiId[] = [
  'openAlerts',
  'dataSources',
  'eventsCollected',
  'uniqueUsers',
  'criticalHighAlerts',
  'syncedRows',
];

export default function CustomizeOverviewDrawer({
  open,
  preferences,
  sources,
  saving,
  error,
  onClose,
  onSave,
}: {
  open: boolean;
  preferences: OverviewPreferences;
  sources: DataSourceOutputSummary[];
  saving: boolean;
  error?: string;
  onClose: () => void;
  onSave: (next: OverviewPreferences) => void;
}) {
  const [draft, setDraft] = useState<OverviewPreferences>(preferences);

  useEffect(() => {
    if (open) {
      setDraft({
        ...preferences,
        visibleKpis: [...preferences.visibleKpis],
        widgets: preferences.widgets.map((w) => ({ ...w })),
        pinnedSourceIds: [...preferences.pinnedSourceIds],
      });
    }
  }, [open, preferences]);

  if (!open) return null;

  function setLayoutPreset(preset: LayoutPreset) {
    setDraft((prev) => ({ ...prev, layoutPreset: preset }));
  }

  function toggleKpi(id: OverviewKpiId) {
    setDraft((prev) => {
      const exists = prev.visibleKpis.includes(id);
      if (exists && prev.visibleKpis.length <= 1) return prev;
      const next = exists
        ? prev.visibleKpis.filter((k) => k !== id)
        : [...prev.visibleKpis, id];
      return { ...prev, visibleKpis: next };
    });
  }

  function togglePinnedSource(sourceId: string) {
    setDraft((prev) => {
      const exists = prev.pinnedSourceIds.includes(sourceId);
      return {
        ...prev,
        pinnedSourceIds: exists
          ? prev.pinnedSourceIds.filter((s) => s !== sourceId)
          : [...prev.pinnedSourceIds, sourceId],
      };
    });
  }

  function toggleWidget(id: OverviewWidgetId) {
    setDraft((prev) => ({
      ...prev,
      widgets: prev.widgets.map((w) => (w.id === id ? { ...w, enabled: !w.enabled } : w)),
    }));
  }

  function toggleWidgetSpan(id: OverviewWidgetId) {
    setDraft((prev) => ({
      ...prev,
      widgets: prev.widgets.map((w) =>
        w.id === id ? { ...w, span: w.span === 'full' ? 'auto' : 'full' } : w,
      ),
    }));
  }

  function moveWidget(index: number, delta: -1 | 1) {
    setDraft((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.widgets.length) return prev;
      const copy = [...prev.widgets];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, moved);
      return { ...prev, widgets: copy };
    });
  }

  function handleReset() {
    setDraft({
      ...DEFAULT_OVERVIEW_PREFERENCES,
      visibleKpis: [...DEFAULT_OVERVIEW_PREFERENCES.visibleKpis],
      widgets: DEFAULT_OVERVIEW_PREFERENCES.widgets.map((w) => ({ ...w })),
      pinnedSourceIds: [],
    });
  }

  const presetIcon = (id: LayoutPreset) =>
    id === 'executive' ? <Columns2 size={16} /> : id === 'operations' ? <Columns3 size={16} /> : <Rows3 size={16} />;

  return (
    <div className="drawer-scrim" onClick={onClose} role="dialog" aria-modal="true" aria-label="Customize Overview">
      <div className="detail-drawer customize-drawer" onClick={(e) => e.stopPropagation()} data-testid="drawer-customize-overview">
        <div className="drawer-top">
          <div>
            <div className="eyebrow">PERSONALIZE WORKSPACE</div>
            <h2 className="drawer-title display">Customize Overview</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close customization drawer">
            <X size={18} />
          </button>
        </div>

        <p className="drawer-subtitle">
          Saved per user and tenant. Choose your layout, featured data sources, KPI tiles, and widget order.
        </p>

        <div className="drawer-section">
          <div className="eyebrow">LAYOUT PRESET</div>
          <div className="preset-grid">
            {LAYOUT_PRESET_META.map((preset) => (
              <button
                type="button"
                key={preset.id}
                className={cx('preset-card', draft.layoutPreset === preset.id && 'preset-card-active')}
                onClick={() => setLayoutPreset(preset.id)}
                data-testid={`preset-${preset.id}`}
              >
                <div className="preset-card-top">
                  <span className="preset-icon">{presetIcon(preset.id)}</span>
                  {draft.layoutPreset === preset.id && <Check size={14} className="preset-check" />}
                </div>
                <strong>{preset.label}</strong>
                <span>{preset.description}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="drawer-section">
          <div className="eyebrow">DETAIL DENSITY &amp; ROW LIMIT</div>
          <div className="density-controls">
            <div className="segmented-control segmented-three">
              {DENSITY_OPTIONS.map((opt) => (
                <button
                  type="button"
                  key={opt.id}
                  className={cx('segmented-option', draft.density === opt.id && 'segmented-active')}
                  onClick={() => setDraft((prev) => ({ ...prev, density: opt.id }))}
                  data-testid={`density-${opt.id}`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <label className="row-limit-field">
              <span>Rows per table &amp; list</span>
              <select
                className="select-control"
                value={draft.rowLimit}
                onChange={(e) => setDraft((prev) => ({ ...prev, rowLimit: Number(e.target.value) }))}
                data-testid="select-row-limit"
              >
                {ROW_LIMIT_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n} rows
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="customize-toggle-row">
            <div>
              <strong>Security posture summary band</strong>
              <span>Display the posture score, KPI tiles, and tenant sync status at the top.</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.showPostureBand}
              className={cx('toggle', draft.showPostureBand && 'toggle-on')}
              onClick={() => setDraft((prev) => ({ ...prev, showPostureBand: !prev.showPostureBand }))}
            >
              <i />
            </button>
          </div>
        </div>

        <div className="drawer-section">
          <div className="eyebrow">SUMMARY KPI METRICS</div>
          <div className="kpi-chip-grid">
            {KPI_ORDER.map((id) => {
              const active = draft.visibleKpis.includes(id);
              return (
                <button
                  type="button"
                  key={id}
                  className={cx('kpi-toggle-chip', active && 'kpi-toggle-active')}
                  onClick={() => toggleKpi(id)}
                  data-testid={`kpi-toggle-${id}`}
                >
                  <span className="kpi-chip-check">{active && <Check size={11} />}</span>
                  <div>
                    <strong>{KPI_META[id].label}</strong>
                    <span>{KPI_META[id].description}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="drawer-section">
          <div className="section-row-head">
            <div className="eyebrow">FEATURED DATA SOURCES</div>
            {draft.pinnedSourceIds.length > 0 && (
              <button
                type="button"
                className="text-action-btn"
                onClick={() => setDraft((prev) => ({ ...prev, pinnedSourceIds: [] }))}
              >
                Show all sources
              </button>
            )}
          </div>
          {sources.length === 0 ? (
            <p className="field-help">No data sources available yet for this tenant.</p>
          ) : (
            <div className="source-pin-list">
              {sources.map((src) => {
                const pinned = draft.pinnedSourceIds.includes(src.id);
                return (
                  <button
                    type="button"
                    key={src.id}
                    className={cx('source-pin-row', pinned && 'source-pin-active')}
                    onClick={() => togglePinnedSource(src.id)}
                  >
                    <Pin size={13} />
                    <div className="source-pin-copy">
                      <strong>{src.name}</strong>
                      <span>
                        {src.eventCount} events · {src.rowCount} rows · {src.category}
                      </span>
                    </div>
                    <span className="mono source-pin-state">{pinned ? 'PINNED' : 'AUTO'}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="drawer-section">
          <div className="eyebrow">WIDGETS &amp; ORDER</div>
          <div className="widget-order-list">
            {draft.widgets.map((w, index) => {
              const meta = WIDGET_META[w.id];
              return (
                <div className={cx('widget-order-row', !w.enabled && 'widget-order-disabled')} key={w.id}>
                  <div className="widget-order-arrows">
                    <button
                      type="button"
                      className="icon-button mini-icon-btn"
                      disabled={index === 0}
                      onClick={() => moveWidget(index, -1)}
                      aria-label={`Move ${meta.label} up`}
                    >
                      <ArrowUp size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-button mini-icon-btn"
                      disabled={index === draft.widgets.length - 1}
                      onClick={() => moveWidget(index, 1)}
                      aria-label={`Move ${meta.label} down`}
                    >
                      <ArrowDown size={13} />
                    </button>
                  </div>
                  <div className="widget-order-copy">
                    <strong>{meta.label}</strong>
                    <span>{meta.description}</span>
                  </div>
                  {draft.layoutPreset !== 'focused' && (
                    <button
                      type="button"
                      className={cx('icon-button mini-icon-btn', w.span === 'full' && 'span-full-active')}
                      onClick={() => toggleWidgetSpan(w.id)}
                      title={w.span === 'full' ? 'Full width (click for auto)' : 'Auto width (click for full width)'}
                      aria-label={`Toggle width for ${meta.label}`}
                    >
                      {w.span === 'full' ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                    </button>
                  )}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={w.enabled}
                    className={cx('toggle', w.enabled && 'toggle-on')}
                    onClick={() => toggleWidget(w.id)}
                    aria-label={`Toggle ${meta.label}`}
                    data-testid={`widget-toggle-${w.id}`}
                  >
                    <i />
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {error && <div className="form-error">{error}</div>}

        <div className="drawer-actions customize-drawer-actions">
          <button
            type="button"
            className="button button-secondary"
            onClick={handleReset}
            disabled={saving}
            data-testid="button-reset-overview"
          >
            <RotateCcw size={14} /> Reset default
          </button>
          <div className="customize-actions-right">
            <button type="button" className="button button-secondary" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button
              type="button"
              className="button button-primary"
              onClick={() => onSave(draft)}
              disabled={saving}
              data-testid="button-save-overview"
            >
              {saving ? 'Saving…' : 'Save layout'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
