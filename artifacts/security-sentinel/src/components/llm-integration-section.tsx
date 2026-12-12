import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetSentinelLlmIntegrationQueryKey,
  useDeleteSentinelLlmIntegration,
  useTestSentinelLlmIntegration,
  useUpsertSentinelLlmIntegration,
  type SentinelLlmIntegration,
} from "@workspace/api-client-react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Cpu,
  LockKeyhole,
  PlugZap,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";

type LlmProvider = "openai" | "anthropic" | "gemini";

const PROVIDER_META: Record<
  LlmProvider,
  {
    label: string;
    defaultModel: string;
    presets: string[];
    keyPrefix: string;
    placeholder: string;
    keyHint: string;
  }
> = {
  openai: {
    label: "OpenAI",
    defaultModel: "gpt-6.1-sol",
    presets: ["gpt-6.1-sol", "gpt-5.4", "gpt-5.4-mini"],
    keyPrefix: "sk-",
    placeholder: "sk-proj-...",
    keyHint: "OpenAI API keys start with sk-.",
  },
  anthropic: {
    label: "Anthropic",
    defaultModel: "claude-sonnet-5-5",
    presets: ["claude-sonnet-5-5", "claude-opus-4-6", "claude-haiku-4-5"],
    keyPrefix: "sk-ant-",
    placeholder: "sk-ant-api03-...",
    keyHint: "Anthropic API keys start with sk-ant-.",
  },
  gemini: {
    label: "Google Gemini",
    defaultModel: "gemini-4-neon",
    presets: ["gemini-4-neon", "gemini-3.1-pro", "gemini-3-flash"],
    keyPrefix: "AIza",
    placeholder: "AIzaSy...",
    keyHint: "Google Gemini API keys start with AIza.",
  },
};

const ALL_PRESET_MODELS = new Set(
  Object.values(PROVIDER_META).flatMap((meta) => meta.presets),
);

const SECURITY_GUARANTEES = [
  {
    title: "AES-256-GCM encryption",
    detail: "API keys are encrypted at rest and never returned or displayed again after saving.",
  },
  {
    title: "Tenant-scoped opt-in",
    detail: "Credentials apply only to this Workday tenant and stay dormant unless AI features are enabled.",
  },
  {
    title: "Audited changes & tests",
    detail: "Saving, testing, or disconnecting records an audit trail entry without exposing key material.",
  },
];

function formatDate(value?: string | null) {
  if (!value) return "Never";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function LlmIntegrationSection({
  tenantId,
  tenantName,
  role,
  config,
  isLoading,
  isError,
}: {
  tenantId: string;
  tenantName?: string;
  role?: "Admin" | "Analyst" | "Viewer";
  config?: SentinelLlmIntegration;
  isLoading: boolean;
  isError: boolean;
}) {
  const qc = useQueryClient();
  const isAdmin = role === "Admin";
  const canTest = role === "Admin" || role === "Analyst";

  const upsert = useUpsertSentinelLlmIntegration();
  const testLlm = useTestSentinelLlmIntegration();
  const disconnect = useDeleteSentinelLlmIntegration();

  const [provider, setProvider] = useState<LlmProvider>("openai");
  const [model, setModel] = useState(PROVIDER_META.openai.defaultModel);
  const [apiKey, setApiKey] = useState("");
  const [aiEnabled, setAiEnabled] = useState(false);

  const [saveMessage, setSaveMessage] = useState("");
  const [formError, setFormError] = useState("");
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  useEffect(() => {
    setApiKey("");
    setSaveMessage("");
    setFormError("");
    setTestResult(null);
    setConfirmDisconnect(false);
    if (config) {
      const nextProvider: LlmProvider = config.provider ?? "openai";
      setProvider(nextProvider);
      setModel(config.model || PROVIDER_META[nextProvider].defaultModel);
      setAiEnabled(Boolean(config.aiEnabled));
    } else {
      setProvider("openai");
      setModel(PROVIDER_META.openai.defaultModel);
      setAiEnabled(false);
    }
  }, [tenantId, config?.updatedAt, config?.configured, config?.provider, config?.model, config?.aiEnabled]);

  function invalidate() {
    void qc.invalidateQueries({ queryKey: getGetSentinelLlmIntegrationQueryKey({ tenantId }) });
  }

  function handleProviderChange(nextProvider: LlmProvider) {
    setProvider(nextProvider);
    setFormError("");
    setTestResult(null);
    if (!model.trim() || ALL_PRESET_MODELS.has(model.trim())) {
      setModel(PROVIDER_META[nextProvider].defaultModel);
    }
  }

  const activeMeta = PROVIDER_META[provider];
  const hasKeyForSelectedProvider = Boolean(config?.hasApiKey && config.provider === provider);
  const savedProviderLabel = config?.configured ? PROVIDER_META[config.provider]?.label ?? config.provider : "—";

  function handleSave(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!isAdmin) return;
    setFormError("");
    setSaveMessage("");
    setTestResult(null);

    const trimmedKey = apiKey.trim();
    const trimmedModel = model.trim();
    const meta = PROVIDER_META[provider];

    if (!trimmedModel) {
      setFormError("Enter or select a model identifier before saving.");
      return;
    }
    if (!hasKeyForSelectedProvider && !trimmedKey) {
      setFormError(
        config?.hasApiKey
          ? `Enter a new ${meta.label} API key when switching providers.`
          : `${meta.label} API key is required for initial setup.`,
      );
      return;
    }
    if (trimmedKey && provider === "openai" && trimmedKey.startsWith("sk-ant-")) {
      setFormError("This looks like an Anthropic API key (sk-ant-...). Select Anthropic or enter an OpenAI API key.");
      return;
    }
    if (trimmedKey && !trimmedKey.startsWith(meta.keyPrefix)) {
      setFormError(meta.keyHint);
      return;
    }

    upsert.mutate(
      {
        data: {
          tenantId,
          provider,
          model: trimmedModel,
          ...(trimmedKey ? { apiKey: trimmedKey } : {}),
          aiEnabled,
        },
      },
      {
        onSuccess: () => {
          setApiKey("");
          setSaveMessage("LLM settings saved");
          invalidate();
          setTimeout(() => setSaveMessage(""), 3000);
        },
        onError: (err: unknown) => {
          setFormError(err instanceof Error && err.message ? err.message : "Could not save LLM settings.");
        },
      },
    );
  }

  function handleTest() {
    if (!canTest) return;
    setFormError("");
    setTestResult(null);
    const trimmedKey = isAdmin ? apiKey.trim() : "";
    const trimmedModel = model.trim() || (hasKeyForSelectedProvider ? config?.model : "") || PROVIDER_META[provider].defaultModel;
    const meta = PROVIDER_META[provider];

    if (!hasKeyForSelectedProvider && !trimmedKey) {
      setTestResult({
        ok: false,
        message: config?.hasApiKey
          ? `Enter a ${meta.label} API key to test this provider.`
          : `Enter a ${meta.label} API key or save one before testing.`,
      });
      return;
    }
    if (trimmedKey && provider === "openai" && trimmedKey.startsWith("sk-ant-")) {
      setTestResult({
        ok: false,
        message: "This looks like an Anthropic API key (sk-ant-...). Select Anthropic or enter an OpenAI API key.",
      });
      return;
    }
    if (trimmedKey && !trimmedKey.startsWith(meta.keyPrefix)) {
      setTestResult({ ok: false, message: meta.keyHint });
      return;
    }

    testLlm.mutate(
      {
        data: {
          tenantId,
          provider,
          model: trimmedModel,
          ...(trimmedKey ? { apiKey: trimmedKey } : {}),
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
            message: err instanceof Error && err.message ? err.message : "Connection test failed.",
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
          setApiKey("");
          setProvider("openai");
          setModel(PROVIDER_META.openai.defaultModel);
          setAiEnabled(false);
          invalidate();
        },
        onError: (err: unknown) => {
          setFormError(err instanceof Error && err.message ? err.message : "Could not disconnect LLM provider.");
        },
      },
    );
  }

  return (
    <>
      <div className="connection-banner">
        <div className="connection-shield"><Sparkles size={20} /></div>
        <div>
          <strong>AI / LLM provider for {tenantName || tenantId}</strong>
          <span>
            Store an encrypted API key for OpenAI, Anthropic, or Google Gemini and opt in to AI-assisted security reporting and assistant features for this tenant.
          </span>
        </div>
        <span className="connection-lock">
          {config?.configured
            ? config.aiEnabled
              ? "CONNECTED · AI ON"
              : "CONNECTED · AI OFF"
            : "NOT CONFIGURED"}
        </span>
      </div>

      {isLoading ? (
        <div className="panel settings-panel">
          <div className="loading-note">Loading LLM provider settings…</div>
        </div>
      ) : isError ? (
        <div className="panel settings-panel">
          <div className="form-error">Could not load LLM provider settings for this tenant.</div>
        </div>
      ) : (
        <div className="settings-layout">
          <form className="panel settings-panel" onSubmit={handleSave}>
            <div className="panel-heading">
              <div>
                <div className="eyebrow">AI / LLM PROVIDER CONFIGURATION</div>
                <h2 className="display">API credentials &amp; feature opt-in</h2>
              </div>
              <span className={`status-pill ${config?.configured ? "status-success" : "status-neutral"}`}>
                {config?.configured ? "Configured" : "Not configured"}
              </span>
            </div>
            <p className="settings-help">
              {isAdmin
                ? "Connect your organization’s OpenAI, Anthropic, or Google Gemini API key. Keys are encrypted at rest and never displayed again after saving."
                : "LLM API credentials are managed by workspace Admins. Analysts can verify provider connectivity with a connection test."}
            </p>

            <div className="field-label">
              LLM provider
              <div className="segmented-control segmented-three" role="radiogroup" aria-label="LLM provider">
                {(["openai", "anthropic", "gemini"] as LlmProvider[]).map((item) => (
                  <button
                    key={item}
                    type="button"
                    role="radio"
                    aria-checked={provider === item}
                    disabled={!isAdmin}
                    data-testid={`button-llm-provider-${item}`}
                    className={`segmented-option ${provider === item ? "segmented-active" : ""}`}
                    onClick={() => handleProviderChange(item)}
                  >
                    {PROVIDER_META[item].label}
                  </button>
                ))}
              </div>
            </div>

            <label className="field-label">
              Model identifier
              <input
                className="form-input mono"
                disabled={!isAdmin}
                data-testid="input-llm-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={activeMeta.defaultModel}
              />
              <div className="model-presets" role="group" aria-label="Recommended models">
                {activeMeta.presets.map((preset, idx) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={!isAdmin}
                    data-testid={`button-llm-model-preset-${preset}`}
                    className={`model-preset-chip ${model.trim() === preset ? "model-preset-active" : ""}`}
                    onClick={() => setModel(preset)}
                  >
                    {preset}{idx === 0 ? " · default" : ""}
                  </button>
                ))}
              </div>
              <span className="field-help">
                Choose a current {activeMeta.label} model above or enter any compatible model ID.
              </span>
            </label>

            <label className="field-label">
              {activeMeta.label} API key{" "}
              {hasKeyForSelectedProvider ? (
                <span className="inline-hint">Saved — leave blank to retain</span>
              ) : config?.hasApiKey ? (
                <span className="inline-hint">Required when switching providers</span>
              ) : null}
              <input
                className="form-input mono"
                type="password"
                autoComplete="new-password"
                disabled={!isAdmin}
                data-testid="input-llm-api-key"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={
                  hasKeyForSelectedProvider
                    ? "•••••••••••••••• (leave blank to keep saved key)"
                    : activeMeta.placeholder
                }
              />
              <span className="field-help">{activeMeta.keyHint}</span>
            </label>

            <div className="form-section-label">
              AI-ASSISTED FEATURES
              <span>Tenant opt-in</span>
            </div>

            <div className="slack-toggle-row">
              <div>
                <strong>Enable AI security reporting &amp; assistant</strong>
                <span>
                  Allow Sentinel to use this tenant’s LLM provider for AI-assisted security reporting, alert analysis, and chatbot features.
                </span>
              </div>
              <button
                type="button"
                className={`toggle ${aiEnabled ? "toggle-on" : ""}`}
                aria-pressed={aiEnabled}
                aria-label={aiEnabled ? "Disable AI security reporting and assistant" : "Enable AI security reporting and assistant"}
                data-testid="toggle-llm-ai-enabled"
                disabled={!isAdmin}
                onClick={() => setAiEnabled((v) => !v)}
              >
                <i />
              </button>
            </div>

            {formError && (
              <div className="form-error" role="alert">
                {formError}
              </div>
            )}

            {testResult && (
              <div
                className={`slack-feedback ${testResult.ok ? "slack-feedback-ok" : "slack-feedback-err"}`}
                role="status"
                data-testid="llm-test-feedback"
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
                  data-testid="button-disconnect-llm"
                  disabled={disconnect.isPending}
                  onClick={() => setConfirmDisconnect(true)}
                >
                  <Trash2 size={14} /> Disconnect
                </button>
              )}
              {isAdmin && confirmDisconnect && (
                <div className="slack-confirm-inline">
                  <span>Remove LLM config?</span>
                  <button
                    type="button"
                    className="button button-danger button-small"
                    data-testid="button-confirm-disconnect-llm"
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
                    data-testid="button-test-llm"
                    disabled={testLlm.isPending || (!hasKeyForSelectedProvider && !(isAdmin && apiKey.trim()))}
                    onClick={handleTest}
                  >
                    <PlugZap size={14} /> {testLlm.isPending ? "Testing connection…" : "Test connection"}
                  </button>
                )}
                {isAdmin && (
                  <button
                    type="submit"
                    className="button button-primary"
                    data-testid="button-save-llm"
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
              <div className="settings-card-icon"><Cpu size={17} /></div>
              <div className="eyebrow">CONNECTION STATUS</div>
              <h3 className="display">
                {config?.configured
                  ? config.aiEnabled
                    ? "Ready for AI features"
                    : "Connected · AI paused"
                  : "Setup required"}
              </h3>
              <div className="setting-status-row">
                <span>API key</span>
                <strong>{config?.hasApiKey ? "Encrypted & stored" : "Not set"}</strong>
              </div>
              <div className="setting-status-row">
                <span>Provider</span>
                <strong>{savedProviderLabel}</strong>
              </div>
              <div className="setting-status-row">
                <span>Model</span>
                <strong className="mono">{config?.configured ? config.model : "—"}</strong>
              </div>
              <div className="setting-status-row">
                <span>AI features</span>
                <strong>
                  {config?.configured
                    ? config.aiEnabled
                      ? "Enabled"
                      : "Opted out"
                    : "Disabled"}
                </strong>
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
                <div className="slack-side-error" data-testid="llm-side-error">
                  <AlertTriangle size={13} />
                  <span>{config.lastTestError}</span>
                </div>
              )}
            </div>

            <div className="panel settings-card">
              <div className="settings-card-icon"><LockKeyhole size={17} /></div>
              <div className="eyebrow">SECURITY &amp; GOVERNANCE</div>
              <h3 className="display">How credentials are handled</h3>
              <p>LLM keys are scoped to this Workday tenant and protected under the same encryption model as Slack and Workday tokens:</p>
              {SECURITY_GUARANTEES.map((item) => (
                <div className="checklist-row slack-scope-row" key={item.title}>
                  <Check size={14} />
                  <div>
                    <strong style={{ fontSize: 10 }}>{item.title}</strong>
                    <span>{item.detail}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
