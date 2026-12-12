import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListSentinelRulesQueryKey,
  useListSentinelRules,
  useUpdateSentinelRule,
} from "@workspace/api-client-react";
import { Check, ListFilter, SlidersHorizontal } from "lucide-react";

type RuleSeverity = "Critical" | "High" | "Medium" | "Low" | "Info";

type SentinelRule = {
  id: string;
  tenantId: string;
  key: string;
  name: string;
  description: string;
  severity: RuleSeverity;
  source: string;
  enabled: boolean;
  threshold: number;
  windowHours: number;
};

function severityClass(value: string) {
  const s = value.toLowerCase();
  return s === "critical" ? "sev-critical" : s === "high" ? "sev-high" : s === "medium" ? "sev-medium" : "sev-low";
}

export default function RulesPage({ tenantId }: { tenantId: string }) {
  const qc = useQueryClient();
  const rulesQuery = useListSentinelRules(
    { tenantId },
    { query: { enabled: !!tenantId, queryKey: getListSentinelRulesQueryKey({ tenantId }) } },
  );
  const rules = (rulesQuery.data ?? []) as SentinelRule[];

  if (!tenantId) {
    return (
      <div className="panel settings-panel">
        <div className="empty-state">
          <div className="empty-icon"><SlidersHorizontal size={20} /></div>
          <strong>Select a tenant first</strong>
          <span>Choose a Workday tenant to configure persistent detection rules.</span>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="rules-note">
        <div className="rules-note-icon"><ListFilter size={17} /></div>
        <div>
          <strong>Live detection rules</strong>
          <span>Rules are saved per tenant and evaluated automatically after every data source sync to generate deduplicated alerts.</span>
        </div>
      </div>
      <div className="panel rules-panel">
        {rulesQuery.isLoading && <div className="loading-note" style={{ padding: "20px 0" }}>Loading detection rules…</div>}
        {rulesQuery.isError && <div className="form-error" style={{ padding: "16px 0" }}>Could not load detection rules for this tenant.</div>}
        {rules.map((rule, i) => (
          <RuleRow
            key={rule.id}
            rule={rule}
            index={i}
            onUpdated={() => void qc.invalidateQueries({ queryKey: getListSentinelRulesQueryKey({ tenantId }) })}
          />
        ))}
      </div>
    </>
  );
}

function RuleRow({ rule, index, onUpdated }: { rule: SentinelRule; index: number; onUpdated: () => void }) {
  const update = useUpdateSentinelRule();
  const [threshold, setThreshold] = useState(rule.threshold);
  const [windowHours, setWindowHours] = useState(rule.windowHours);
  const [severity, setSeverity] = useState<RuleSeverity>(rule.severity);
  const [saved, setSaved] = useState(false);

  const dirty = threshold !== rule.threshold || windowHours !== rule.windowHours || severity !== rule.severity;

  function toggleEnabled() {
    update.mutate(
      { id: rule.id, data: { enabled: !rule.enabled } },
      { onSuccess: onUpdated },
    );
  }

  function saveTuning() {
    update.mutate(
      { id: rule.id, data: { severity, threshold: Math.max(1, threshold), windowHours: Math.max(1, windowHours) } },
      {
        onSuccess: () => {
          setSaved(true);
          onUpdated();
          setTimeout(() => setSaved(false), 2000);
        },
      },
    );
  }

  return (
    <div className="rule-row rule-row-tunable">
      <span className="rule-number mono">{String(index + 1).padStart(2, "0")}</span>
      <div className="rule-copy">
        <strong>{rule.name}</strong>
        <span>{rule.description}</span>
        <small>{rule.source}</small>
      </div>
      <div className="rule-tuning">
        <select
          className="form-input rule-mini-select"
          aria-label={`Severity for ${rule.name}`}
          value={severity}
          onChange={(e) => setSeverity(e.target.value as RuleSeverity)}
        >
          <option>Critical</option>
          <option>High</option>
          <option>Medium</option>
          <option>Low</option>
          <option>Info</option>
        </select>
        <label className="rule-mini-field">
          <span>Threshold</span>
          <input
            type="number"
            min={1}
            className="form-input mono rule-mini-input"
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value) || 1)}
          />
        </label>
        <label className="rule-mini-field">
          <span>Window (h)</span>
          <input
            type="number"
            min={1}
            max={168}
            className="form-input mono rule-mini-input"
            value={windowHours}
            onChange={(e) => setWindowHours(Number(e.target.value) || 1)}
          />
        </label>
        {dirty && (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={update.isPending}
            onClick={saveTuning}
          >
            {update.isPending ? "Saving…" : "Save"}
          </button>
        )}
        {saved && <span className="save-status"><Check size={13} /></span>}
      </div>
      <span className={`severity-label ${severityClass(severity)}`}><i className="severity-dot" />{severity}</span>
      <button
        type="button"
        className={`toggle ${rule.enabled ? "toggle-on" : ""}`}
        aria-pressed={rule.enabled}
        aria-label={`${rule.enabled ? "Disable" : "Enable"} ${rule.name}`}
        disabled={update.isPending}
        onClick={toggleEnabled}
      >
        <i />
      </button>
    </div>
  );
}
