import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetSentinelLlmIntegrationQueryKey,
  getGetSentinelSlackIntegrationQueryKey,
  useDeleteSentinelSlackIntegration,
  useGetSentinelLlmIntegration,
  useGetSentinelSlackIntegration,
  useTestSentinelSlackIntegration,
  useUpsertSentinelSlackIntegration,
} from "@workspace/api-client-react";
import {
  AlertTriangle,
  BellRing,
  Check,
  CheckCircle2,
  Hash,
  LockKeyhole,
  MessageSquare,
  Send,
  Sparkles,
  Trash2,
  User,
  XCircle,
} from "lucide-react";
import LlmIntegrationSection from "./llm-integration-section";

type IntegrationTab = "slack" | "llm";

type SlackTargetType = "channel" | "user";
type SlackSeverity = "Critical" | "High" | "Medium" | "Low" | "Info";

const SEVERITY_OPTIONS: SlackSeverity[] = ["Critical", "High", "Medium", "Low", "Info"];

const REQUIRED_SCOPES = [
  { scope: "chat:write", detail: "Post formatted Block Kit alert messages" },
  { scope: "chat:write.public", detail: "Post to public channels without inviting the bot first" },
  { scope: "im:write", detail: "Open direct message conversations for individual alerts" },
  { scope: "users:read.email", detail: "Resolve Slack user IDs from email addresses" },
];

function formatDate(value?: string | null) {
  if (!value) return "Never";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function IntegrationsPage({
  tenantId,
  tenantName,
  role,
  onOpenAssistant,
}: {
  tenantId: string;
  tenantName?: string;
  role?: "Admin" | "Analyst" | "Viewer";
  onOpenAssistant?: () => void;
}) {
  const qc = useQueryClient();
  const isAdmin = role === "Admin";
  const canTest = role === "Admin" || role === "Analyst";
  const [activeTab, setActiveTab] = useState<IntegrationTab>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("tab") === "llm" ? "llm" : "slack";
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("tab") === "llm") {
      setActiveTab("llm");
    }
  }, []);

  const slackQuery = useGetSentinelSlackIntegration(
    { tenantId },
    {
      query: {
        enabled: !!tenantId,
        queryKey: getGetSentinelSlackIntegrationQueryKey({ tenantId }),
      },
    },
  );
  const llmQuery = useGetSentinelLlmIntegration(
    { tenantId },
    {
      query: {
        enabled: !!tenantId,
        queryKey: getGetSentinelLlmIntegrationQueryKey({ tenantId }),
      },
    },
  );
  const upsert = useUpsertSentinelSlackIntegration();
  const testSlack = useTestSentinelSlackIntegration();
  const disconnect = useDeleteSentinelSlackIntegration();

  const config = slackQuery.data;
  const llmConfig = llmQuery.data;

  const [botToken, setBotToken] = useState("");
  const [targetType, setTargetType] = useState<SlackTargetType>("channel");
  const [target, setTarget] = useState("");
  const [autoNotify, setAutoNotify] = useState(false);
  const [minSeverity, setMinSeverity] = useState<SlackSeverity>("High");

  const [saveMessage, setSaveMessage] = useState("");
  const [formError, setFormError] = useState("");
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  useEffect(() => {
    setBotToken("");
    setSaveMessage("");
    setFormError("");
    setTestResult(null);
    setConfirmDisconnect(false);
    if (config) {
      setTargetType(config.targetType);
      setTarget(config.target ?? "");
      setAutoNotify(Boolean(config.autoNotify));
      setMinSeverity(config.minSeverity ?? "High");
    } else {
      setTargetType("channel");
      setTarget("");
      setAutoNotify(false);
      setMinSeverity("High");
    }
  }, [tenantId, config?.updatedAt, config?.configured, config?.target, config?.targetType, config?.autoNotify, config?.minSeverity]);

  if (!tenantId) {
    return (
      <div className="panel settings-panel">
        <div className="empty-state">
          <div className="empty-icon"><MessageSquare size={20} /></div>
          <strong>Select a tenant first</strong>
          <span>Choose a Workday tenant to configure Slack alert delivery and AI / LLM provider integrations.</span>
        </div>
      </div>
    );
  }

  function invalidate() {
    void qc.invalidateQueries({ queryKey: getGetSentinelSlackIntegrationQueryKey({ tenantId }) });
  }

  function handleSave(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!isAdmin) return;
    setFormError("");
    setSaveMessage("");
    setTestResult(null);

    const trimmedToken = botToken.trim();
    const trimmedTarget = target.trim();

    if (!trimmedTarget) {
      setFormError(
        targetType === "channel"
          ? "Enter a Slack channel ID (e.g. C0123456789) or #channel-name."
          : "Enter a Slack User ID (e.g. U0123456789) or work email address.",
      );
      return;
    }
    if (!config?.hasBotToken && !trimmedToken) {
      setFormError("Bot User OAuth Token (xoxb-...) is required for initial setup.");
      return;
    }
    if (trimmedToken && !trimmedToken.startsWith("xoxb-")) {
      setFormError("Slack Bot User OAuth Token must start with xoxb-.");
      return;
    }

    upsert.mutate(
      {
        data: {
          tenantId,
          ...(trimmedToken ? { botToken: trimmedToken } : {}),
          targetType,
          target: trimmedTarget,
          autoNotify,
          minSeverity,
        },
      },
      {
        onSuccess: () => {
          setBotToken("");
          setSaveMessage("Slack settings saved");
          invalidate();
          setTimeout(() => setSaveMessage(""), 3000);
        },
        onError: (err: unknown) => {
          setFormError(err instanceof Error && err.message ? err.message : "Could not save Slack settings.");
        },
      },
    );
  }

  function handleTest() {
    if (!canTest) return;
    setFormError("");
    setTestResult(null);
    const trimmedToken = isAdmin ? botToken.trim() : "";
    const trimmedTarget = target.trim();

    if (!config?.hasBotToken && !trimmedToken) {
      setTestResult({ ok: false, message: "Enter a Bot User OAuth Token (xoxb-...) or save one before testing." });
      return;
    }
    if (!trimmedTarget && !config?.target) {
      setTestResult({ ok: false, message: "Enter a target channel or individual before sending a test message." });
      return;
    }

    testSlack.mutate(
      {
        data: {
          tenantId,
          ...(trimmedToken ? { botToken: trimmedToken } : {}),
          targetType,
          target: trimmedTarget || config?.target,
        },
      },
      {
        onSuccess: (res) => {
          setTestResult({ ok: res.ok, message: res.message });
          invalidate();
        },
        onError: (err: unknown) => {
          setTestResult({
            ok: false,
            message: err instanceof Error && err.message ? err.message : "Test message failed.",
          });
        },
      },
    );
  }

  function handleDisconnect() {
    if (!isAdmin) return;
    setFormError("");
    setSaveMessage("");
    setTestResult(null);
    disconnect.mutate(
      { params: { tenantId } },
      {
        onSuccess: () => {
          setConfirmDisconnect(false);
          setBotToken("");
          setTarget("");
          setAutoNotify(false);
          setTargetType("channel");
          setMinSeverity("High");
          invalidate();
        },
        onError: (err: unknown) => {
          setFormError(err instanceof Error && err.message ? err.message : "Could not disconnect Slack.");
        },
      },
    );
  }

  return (
    <>
      <div className="integrations-switcher">
        <div className="filter-tabs" role="tablist" aria-label="Tenant integrations">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "slack"}
            data-testid="tab-integration-slack"
            className={`filter-tab ${activeTab === "slack" ? "filter-active" : ""}`}
            onClick={() => setActiveTab("slack")}
          >
            <MessageSquare size={13} />
            Slack Alert Delivery
            <span className={`integrations-tab-pill ${config?.configured ? "integrations-tab-pill-on" : "integrations-tab-pill-off"}`}>
              {config?.configured ? "Connected" : "Off"}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "llm"}
            data-testid="tab-integration-llm"
            className={`filter-tab ${activeTab === "llm" ? "filter-active" : ""}`}
            onClick={() => setActiveTab("llm")}
          >
            <Sparkles size={13} />
            AI / LLM Provider
            <span className={`integrations-tab-pill ${llmConfig?.configured ? "integrations-tab-pill-on" : "integrations-tab-pill-off"}`}>
              {llmConfig?.configured ? (llmConfig.aiEnabled ? "Active" : "Paused") : "Off"}
            </span>
          </button>
        </div>
      </div>

      {activeTab === "llm" ? (
        <LlmIntegrationSection
          tenantId={tenantId}
          tenantName={tenantName}
          role={role}
          config={llmConfig}
          isLoading={llmQuery.isLoading}
          isError={llmQuery.isError}
          onOpenAssistant={onOpenAssistant}
        />
      ) : (
        <>
          <div className="connection-banner">
            <div className="connection-shield"><MessageSquare size={20} /></div>
            <div>
              <strong>Slack alert delivery for {tenantName || tenantId}</strong>
              <span>
                Route newly detected Workday security alerts automatically during sync, or dispatch individual alerts on demand from the Alerts drawer to a channel or direct message.
              </span>
            </div>
            <span className="connection-lock">
              {config?.configured ? "CONNECTED" : "NOT CONFIGURED"}
            </span>
          </div>

      {slackQuery.isLoading ? (
        <div className="panel settings-panel">
          <div className="loading-note">Loading Slack integration settings…</div>
        </div>
      ) : slackQuery.isError ? (
        <div className="panel settings-panel">
          <div className="form-error">Could not load Slack integration settings for this tenant.</div>
        </div>
      ) : (
        <div className="settings-layout">
          <form className="panel settings-panel" onSubmit={handleSave}>
            <div className="panel-heading">
              <div>
                <div className="eyebrow">SLACK BOT CONFIGURATION</div>
                <h2 className="display">Delivery credentials &amp; routing</h2>
              </div>
              <span className={`status-pill ${config?.configured ? "status-success" : "status-neutral"}`}>
                {config?.configured ? "Configured" : "Not configured"}
              </span>
            </div>
            <p className="settings-help">
              {isAdmin
                ? "Provide a Slack workspace Bot User OAuth Token (xoxb-...). Tokens are encrypted at rest and never displayed again after saving."
                : "Slack credentials are managed by workspace Admins. Analysts can verify delivery with a test message."}
            </p>

            <label className="field-label">
              Bot User OAuth Token {config?.hasBotToken && <span className="inline-hint">Saved — leave blank to retain</span>}
              <input
                className="form-input mono"
                type="password"
                autoComplete="new-password"
                disabled={!isAdmin}
                data-testid="input-slack-bot-token"
                value={botToken}
                onChange={(e) => setBotToken(e.target.value)}
                placeholder={config?.hasBotToken ? "•••••••••••••••• (leave blank to keep saved token)" : "xoxb-000000000000-000000000000-..."}
              />
            </label>

            <div className="field-label">
              Default destination type
              <div className="segmented-control" role="radiogroup" aria-label="Default destination type">
                <button
                  type="button"
                  role="radio"
                  aria-checked={targetType === "channel"}
                  disabled={!isAdmin}
                  data-testid="button-slack-target-channel"
                  className={`segmented-option ${targetType === "channel" ? "segmented-active" : ""}`}
                  onClick={() => setTargetType("channel")}
                >
                  <Hash size={14} /> Channel
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={targetType === "user"}
                  disabled={!isAdmin}
                  data-testid="button-slack-target-user"
                  className={`segmented-option ${targetType === "user" ? "segmented-active" : ""}`}
                  onClick={() => setTargetType("user")}
                >
                  <User size={14} /> Individual (DM)
                </button>
              </div>
            </div>

            <label className="field-label">
              {targetType === "channel" ? "Target Slack channel" : "Target Slack individual"}
              <input
                className="form-input mono"
                disabled={!isAdmin}
                data-testid="input-slack-target"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder={
                  targetType === "channel"
                    ? "C0123456789 or #security-alerts"
                    : "U0123456789 or analyst@company.com"
                }
              />
              <span className="field-help">
                {targetType === "channel"
                  ? "Use a Slack channel ID (recommended for private channels) or #channel-name."
                  : "Enter a Slack Member ID (U...) or email address. Sentinel opens a DM conversation automatically."}
              </span>
            </label>

            <div className="form-section-label">
              AUTOMATIC SYNC NOTIFICATIONS
              <span>Best-effort delivery during sync</span>
            </div>

            <div className="slack-toggle-row">
              <div>
                <strong>Auto-notify on newly generated alerts</strong>
                <span>Send a Slack alert whenever a sync triggers a new alert meeting the severity threshold below.</span>
              </div>
              <button
                type="button"
                className={`toggle ${autoNotify ? "toggle-on" : ""}`}
                aria-pressed={autoNotify}
                aria-label={autoNotify ? "Disable automatic Slack notifications" : "Enable automatic Slack notifications"}
                data-testid="toggle-slack-auto-notify"
                disabled={!isAdmin}
                onClick={() => setAutoNotify((v) => !v)}
              >
                <i />
              </button>
            </div>

            <label className="field-label">
              Minimum severity threshold
              <select
                className="form-input"
                disabled={!isAdmin || !autoNotify}
                data-testid="select-slack-min-severity"
                value={minSeverity}
                onChange={(e) => setMinSeverity(e.target.value as SlackSeverity)}
              >
                {SEVERITY_OPTIONS.map((sev) => (
                  <option key={sev} value={sev}>{sev} and above</option>
                ))}
              </select>
            </label>

            {formError && (
              <div className="form-error" role="alert">
                {formError}
              </div>
            )}

            {testResult && (
              <div
                className={`slack-feedback ${testResult.ok ? "slack-feedback-ok" : "slack-feedback-err"}`}
                role="status"
                data-testid="slack-test-feedback"
              >
                {testResult.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                <span>{testResult.message}</span>
              </div>
            )}

            <div className="settings-actions slack-actions-bar">
              {isAdmin && config?.configured && !confirmDisconnect && (
                <button
                  type="button"
                  className="button button-danger-ghost"
                  data-testid="button-disconnect-slack"
                  disabled={disconnect.isPending}
                  onClick={() => setConfirmDisconnect(true)}
                >
                  <Trash2 size={14} /> Disconnect
                </button>
              )}
              {isAdmin && confirmDisconnect && (
                <div className="slack-confirm-inline">
                  <span>Remove Slack config?</span>
                  <button
                    type="button"
                    className="button button-danger button-small"
                    data-testid="button-confirm-disconnect-slack"
                    disabled={disconnect.isPending}
                    onClick={handleDisconnect}
                  >
                    {disconnect.isPending ? "Removing…" : "Confirm"}
                  </button>
                  <button
                    type="button"
                    className="button button-quiet button-small"
                    disabled={disconnect.isPending}
                    onClick={() => setConfirmDisconnect(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}

              <div className="slack-actions-right">
                {saveMessage && (
                  <span className="save-status" role="status">
                    <Check size={14} /> {saveMessage}
                  </span>
                )}
                {canTest && (
                  <button
                    type="button"
                    className="button button-secondary"
                    data-testid="button-test-slack"
                    disabled={testSlack.isPending || (!config?.hasBotToken && !botToken.trim())}
                    onClick={handleTest}
                  >
                    <Send size={14} /> {testSlack.isPending ? "Sending test…" : "Send test message"}
                  </button>
                )}
                {isAdmin && (
                  <button
                    type="submit"
                    className="button button-primary"
                    data-testid="button-save-slack"
                    disabled={upsert.isPending}
                  >
                    {upsert.isPending ? "Saving…" : "Save settings"}
                  </button>
                )}
              </div>
            </div>
          </form>

          <div className="settings-side">
            <div className="panel settings-card">
              <div className="settings-card-icon"><BellRing size={17} /></div>
              <div className="eyebrow">CONNECTION STATUS</div>
              <h3 className="display">{config?.configured ? "Ready to deliver" : "Setup required"}</h3>
              <div className="setting-status-row">
                <span>Bot token</span>
                <strong>{config?.hasBotToken ? "Encrypted & stored" : "Not set"}</strong>
              </div>
              <div className="setting-status-row">
                <span>Workspace</span>
                <strong>{config?.workspaceName ?? "Verified on test"}</strong>
              </div>
              <div className="setting-status-row">
                <span>Bot user</span>
                <strong className="mono">{config?.botUser ? `@${config.botUser}` : "—"}</strong>
              </div>
              <div className="setting-status-row">
                <span>Last test</span>
                <strong>
                  {config?.lastTestStatus
                    ? `${config.lastTestStatus} · ${formatDate(config.lastTestedAt)}`
                    : "Not tested yet"}
                </strong>
              </div>
              {config?.lastTestError && (
                <div className="slack-side-error">
                  <AlertTriangle size={13} />
                  <span>{config.lastTestError}</span>
                </div>
              )}
            </div>

            <div className="panel settings-card">
              <div className="settings-card-icon"><LockKeyhole size={17} /></div>
              <div className="eyebrow">REQUIRED SLACK BOT SCOPES</div>
              <h3 className="display">Bot token permissions</h3>
              <p>Add these OAuth scopes under your Slack App’s Bot Token Scopes and install it to your workspace:</p>
              {REQUIRED_SCOPES.map((item) => (
                <div className="checklist-row slack-scope-row" key={item.scope}>
                  <Check size={14} />
                  <div>
                    <code className="mono">{item.scope}</code>
                    <span>{item.detail}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </>
  );
}
