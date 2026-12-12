import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import {
  getGetSentinelLlmIntegrationQueryKey,
  useChatWithSentinelAssistant,
  useGetSentinelLlmIntegration,
} from "@workspace/api-client-react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  LockKeyhole,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";

type ChatEntry = {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  model?: string;
  provider?: string;
};

const PROVIDER_LABELS: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
};

const STARTER_PROMPTS = [
  "Summarize our open Critical and High alerts and who should be investigated first.",
  "Which users triggered the most suspicious audit events recently?",
  "What are the highest-impact posture recommendations to prioritize next?",
  "Are there any recurring patterns linking recent alerts and audit events?",
];

function extractApiError(err: unknown): string {
  if (err && typeof err === "object") {
    const data = (err as { data?: { error?: unknown } }).data;
    if (typeof data?.error === "string" && data.error.trim()) {
      return data.error.trim();
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return "The AI security assistant could not complete this request.";
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function renderInlineFormatting(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code className="assistant-inline-code mono" key={key++}>
          {token.slice(1, -1)}
        </code>,
      );
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function AssistantMessageBody({ content }: { content: string }) {
  const blocks = content.split(/\n{2,}/).filter((b) => b.trim().length > 0);
  return (
    <div className="assistant-message-body">
      {blocks.map((block, idx) => {
        const lines = block.split("\n").map((line) => line.trimEnd());
        const isBulletList = lines.every((line) => /^\s*[-*•]\s+/.test(line));
        const isNumberedList = lines.every((line) => /^\s*\d+\.\s+/.test(line));

        if (isBulletList) {
          return (
            <ul key={idx} className="assistant-list">
              {lines.map((line, i) => (
                <li key={i}>{renderInlineFormatting(line.replace(/^\s*[-*•]\s+/, ""))}</li>
              ))}
            </ul>
          );
        }
        if (isNumberedList) {
          return (
            <ol key={idx} className="assistant-list assistant-list-ordered">
              {lines.map((line, i) => (
                <li key={i}>{renderInlineFormatting(line.replace(/^\s*\d+\.\s+/, ""))}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={idx}>
            {lines.map((line, i) => (
              <span key={i}>
                {i > 0 && <br />}
                {renderInlineFormatting(line)}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}

export default function SecurityAssistantDrawer({
  open,
  onClose,
  tenantId,
  tenantName,
  role,
  alertsCount,
  openAlertsCount,
  eventsCount,
  recommendationsCount,
}: {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  tenantName?: string;
  role?: "Admin" | "Analyst" | "Viewer";
  alertsCount: number;
  openAlertsCount: number;
  eventsCount: number;
  recommendationsCount: number;
}) {
  const [threadsByTenant, setThreadsByTenant] = useState<Record<string, ChatEntry[]>>({});
  const [draft, setDraft] = useState("");
  const [chatError, setChatError] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const canUseAssistant = role === "Admin" || role === "Analyst";
  const llmQuery = useGetSentinelLlmIntegration(
    { tenantId },
    {
      query: {
        enabled: open && !!tenantId,
        queryKey: getGetSentinelLlmIntegrationQueryKey({ tenantId }),
      },
    },
  );
  const chatMutation = useChatWithSentinelAssistant();

  const llmConfig = llmQuery.data;
  const isReady = Boolean(llmConfig?.configured && llmConfig?.aiEnabled && canUseAssistant);
  const messages = threadsByTenant[tenantId] ?? [];

  useEffect(() => {
    setChatError("");
  }, [tenantId]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (open && isReady) {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    }
  }, [open, isReady, messages.length, chatMutation.isPending]);

  if (!open) return null;

  function sendPrompt(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed || !tenantId || !isReady || chatMutation.isPending) return;

    const targetTenantId = tenantId;
    const priorHistory = (threadsByTenant[targetTenantId] ?? [])
      .slice(-16)
      .map((item) => ({ role: item.role, content: item.content }));

    const userEntry: ChatEntry = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: "user",
      content: trimmed,
      timestamp: new Date().toISOString(),
    };

    setChatError("");
    setDraft("");
    setThreadsByTenant((prev) => ({
      ...prev,
      [targetTenantId]: [...(prev[targetTenantId] ?? []), userEntry],
    }));

    chatMutation.mutate(
      {
        data: {
          tenantId: targetTenantId,
          message: trimmed,
          history: priorHistory,
        },
      },
      {
        onSuccess: (res) => {
          const assistantEntry: ChatEntry = {
            id: `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            role: "assistant",
            content: res.reply,
            timestamp: res.generatedAt,
            provider: res.provider,
            model: res.model,
          };
          setThreadsByTenant((prev) => ({
            ...prev,
            [targetTenantId]: [...(prev[targetTenantId] ?? []), assistantEntry],
          }));
        },
        onError: (err) => {
          setChatError(extractApiError(err));
        },
      },
    );
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    sendPrompt(draft);
  }

  function handleClear() {
    setChatError("");
    setThreadsByTenant((prev) => ({
      ...prev,
      [tenantId]: [],
    }));
    inputRef.current?.focus();
  }

  const providerLabel = llmConfig?.provider ? PROVIDER_LABELS[llmConfig.provider] ?? llmConfig.provider : "LLM";

  return (
    <div className="drawer-scrim" onMouseDown={onClose}>
      <aside
        className="detail-drawer assistant-drawer"
        aria-label="AI security assistant"
        data-testid="drawer-security-assistant"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="assistant-drawer-header">
          <div className="drawer-top assistant-top-row">
            <div className="assistant-title-wrap">
              <div className="assistant-badge-icon">
                <Sparkles size={16} />
              </div>
              <div>
                <span className="eyebrow">AI SECURITY ASSISTANT</span>
                <h2 className="display assistant-heading">
                  {tenantName ? `Ask about ${tenantName}` : "Security assistant"}
                </h2>
              </div>
            </div>
            <div className="assistant-header-actions">
              {messages.length > 0 && (
                <button
                  type="button"
                  className="icon-button"
                  onClick={handleClear}
                  title="Clear conversation"
                  aria-label="Clear conversation"
                  data-testid="button-assistant-clear"
                >
                  <RotateCcw size={15} />
                </button>
              )}
              <button
                type="button"
                className="icon-button"
                onClick={onClose}
                aria-label="Close AI security assistant"
                data-testid="button-assistant-close"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {tenantId && llmConfig?.configured && (
            <div className="assistant-meta-strip">
              <span className={`status-pill ${llmConfig.aiEnabled ? "status-success" : "status-neutral"}`}>
                {llmConfig.aiEnabled ? `${providerLabel} · ${llmConfig.model}` : "AI features paused"}
              </span>
              <span className="assistant-context-counts mono">
                {openAlertsCount}/{alertsCount} open alerts · {eventsCount} events · {recommendationsCount} recs
              </span>
            </div>
          )}
        </div>

        <div className="assistant-drawer-body scrollbar" ref={scrollRef}>
          {!tenantId ? (
            <div className="assistant-gate-card" data-testid="assistant-no-tenant">
              <div className="assistant-gate-icon">
                <ShieldAlert size={20} />
              </div>
              <h3 className="display">Select a Workday tenant first</h3>
              <p>
                Connect or select an active Workday tenant so the security assistant can ground its answers in your alerts, audit events, and recommendations.
              </p>
              <Link
                href="/connections"
                className="button button-primary"
                onClick={onClose}
              >
                Go to Connections <ArrowUpRight size={14} />
              </Link>
            </div>
          ) : llmQuery.isLoading ? (
            <div className="loading-note">Checking tenant LLM configuration…</div>
          ) : llmQuery.isError ? (
            <div className="form-error" role="alert">
              Could not load LLM integration status for this tenant.
            </div>
          ) : !llmConfig?.configured ? (
            <div className="assistant-gate-card" data-testid="assistant-setup-prompt">
              <div className="assistant-gate-icon">
                <Sparkles size={20} />
              </div>
              <span className="eyebrow">LLM PROVIDER REQUIRED</span>
              <h3 className="display">Connect an LLM provider to start chatting</h3>
              <p>
                Store an encrypted OpenAI, Anthropic, or Google Gemini API key for <strong>{tenantName || tenantId}</strong> and opt in to AI features to ask natural-language questions about Workday alerts, audit events, and posture recommendations.
              </p>
              <Link
                href="/integrations?tab=llm"
                className="button button-primary"
                onClick={onClose}
                data-testid="link-assistant-integrations"
              >
                Configure LLM in Integrations <ArrowUpRight size={14} />
              </Link>
            </div>
          ) : !llmConfig.aiEnabled ? (
            <div className="assistant-gate-card" data-testid="assistant-opt-in-prompt">
              <div className="assistant-gate-icon">
                <LockKeyhole size={20} />
              </div>
              <span className="eyebrow">AI FEATURES PAUSED</span>
              <h3 className="display">Enable AI features for this tenant</h3>
              <p>
                <strong>{providerLabel}</strong> (<code className="mono">{llmConfig.model}</code>) is connected for{" "}
                <strong>{tenantName || tenantId}</strong>, but AI security reporting and assistant features are currently turned off. Stored keys are only used when opted in.
              </p>
              <Link
                href="/integrations?tab=llm"
                className="button button-primary"
                onClick={onClose}
                data-testid="link-assistant-integrations"
              >
                Enable AI in Integrations <ArrowUpRight size={14} />
              </Link>
            </div>
          ) : !canUseAssistant ? (
            <div className="assistant-gate-card" data-testid="assistant-role-notice">
              <div className="assistant-gate-icon">
                <LockKeyhole size={20} />
              </div>
              <span className="eyebrow">ACCESS RESTRICTED</span>
              <h3 className="display">Admin or Analyst role required</h3>
              <p>
                Your current role is <strong>{role ?? "Viewer"}</strong>. Querying the AI security assistant uses the tenant’s configured LLM API key and is available to workspace Admins and Analysts.
              </p>
            </div>
          ) : (
            <>
              {messages.length === 0 ? (
                <div className="assistant-welcome">
                  <div className="assistant-welcome-copy">
                    <div className="assistant-gate-icon">
                      <Bot size={20} />
                    </div>
                    <h3 className="display">Grounded in {tenantName || "this tenant"}</h3>
                    <p>
                      Ask questions about active Workday alerts, recent audit events, suspicious user activity, or posture recommendations.
                    </p>
                  </div>
                  <div className="assistant-starters">
                    <span className="eyebrow">SUGGESTED QUESTIONS</span>
                    {STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        className="assistant-starter-chip"
                        onClick={() => sendPrompt(prompt)}
                        disabled={chatMutation.isPending}
                      >
                        <span>{prompt}</span>
                        <ArrowUpRight size={13} />
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="assistant-thread" data-testid="assistant-thread">
                  {messages.map((entry) => (
                    <div
                      key={entry.id}
                      className={`assistant-bubble assistant-bubble-${entry.role}`}
                      data-testid={`assistant-message-${entry.role}`}
                    >
                      <div className="assistant-bubble-meta">
                        <span>{entry.role === "user" ? "You" : "Sentinel AI"}</span>
                        <span className="mono">{formatTime(entry.timestamp)}</span>
                      </div>
                      {entry.role === "assistant" ? (
                        <AssistantMessageBody content={entry.content} />
                      ) : (
                        <p className="assistant-user-text">{entry.content}</p>
                      )}
                    </div>
                  ))}
                  {chatMutation.isPending && (
                    <div className="assistant-bubble assistant-bubble-assistant assistant-thinking" role="status">
                      <div className="assistant-bubble-meta">
                        <span>Sentinel AI</span>
                        <span className="mono">Analyzing tenant data…</span>
                      </div>
                      <div className="assistant-dots" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {chatError && (
                <div className="assistant-error" role="alert" data-testid="assistant-error">
                  <AlertTriangle size={15} />
                  <span>{chatError}</span>
                </div>
              )}
            </>
          )}
        </div>

        {isReady && (
          <form className="assistant-composer" onSubmit={handleSubmit}>
            <textarea
              ref={inputRef}
              className="form-input assistant-input"
              rows={2}
              value={draft}
              disabled={chatMutation.isPending}
              data-testid="input-assistant-message"
              placeholder={`Ask about ${tenantName || "this tenant"} alerts, events, or recommendations…`}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  sendPrompt(draft);
                }
              }}
            />
            <div className="assistant-composer-footer">
              <span className="assistant-composer-hint">
                Press Enter to send · Shift+Enter for new line
              </span>
              <button
                type="submit"
                className="button button-primary button-small"
                disabled={chatMutation.isPending || !draft.trim()}
                data-testid="button-assistant-send"
              >
                <Send size={13} /> {chatMutation.isPending ? "Thinking…" : "Ask"}
              </button>
            </div>
          </form>
        )}
      </aside>
    </div>
  );
}
