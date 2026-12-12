import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  getGetSentinelSlackIntegrationQueryKey,
  getListSentinelAlertSlackDeliveriesQueryKey,
  useGetSentinelSlackIntegration,
  useListSentinelAlertSlackDeliveries,
  useSendSentinelAlertToSlack,
  type SentinelSlackDeliveryLog,
} from "@workspace/api-client-react";
import {
  ArrowUpRight,
  CheckCircle2,
  Hash,
  MessageSquare,
  RotateCcw,
  Send,
  User,
  XCircle,
} from "lucide-react";

type SlackTargetType = "channel" | "user";

function formatDeliveryTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || "Unknown";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDispatcherLabel(delivery: SentinelSlackDeliveryLog): string | null {
  if (delivery.trigger === "automatic") return null;
  const label = delivery.sentByLabel?.trim();
  if (label) return label;
  const raw = delivery.sentBy?.trim();
  if (!raw) return null;
  if (/^user_[a-zA-Z0-9]+$/.test(raw)) return "Team member";
  return raw;
}

export default function AlertSlackSection({
  alertId,
  tenantId,
  canSend,
}: {
  alertId: string;
  tenantId: string;
  canSend: boolean;
}) {
  const qc = useQueryClient();
  const slackQuery = useGetSentinelSlackIntegration(
    { tenantId },
    {
      query: {
        enabled: !!tenantId && canSend,
        queryKey: getGetSentinelSlackIntegrationQueryKey({ tenantId }),
      },
    },
  );
  const deliveriesQuery = useListSentinelAlertSlackDeliveries(alertId, {
    query: {
      enabled: !!alertId,
      queryKey: getListSentinelAlertSlackDeliveriesQueryKey(alertId),
    },
  });
  const dispatch = useSendSentinelAlertToSlack();

  const [expanded, setExpanded] = useState(false);
  const [useOverride, setUseOverride] = useState(false);
  const [overrideType, setOverrideType] = useState<SlackTargetType>("channel");
  const [overrideTarget, setOverrideTarget] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const config = slackQuery.data;
  const configured = Boolean(config?.configured);
  const deliveries = deliveriesQuery.data ?? [];

  if (!canSend && !deliveriesQuery.isLoading && deliveries.length === 0) {
    return null;
  }

  function invalidateDeliveries() {
    void qc.invalidateQueries({
      queryKey: getListSentinelAlertSlackDeliveriesQueryKey(alertId),
    });
  }

  function handleSend() {
    setResult(null);
    if (useOverride && !overrideTarget.trim()) {
      setResult({
        ok: false,
        message:
          overrideType === "channel"
            ? "Enter a Slack channel ID or #channel-name."
            : "Enter a Slack User ID or email address.",
      });
      return;
    }

    dispatch.mutate(
      {
        id: alertId,
        data: {
          ...(useOverride ? { targetType: overrideType, target: overrideTarget.trim() } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      },
      {
        onSuccess: (res) => {
          setResult({ ok: res.ok, message: res.message });
          if (res.ok) setNote("");
          invalidateDeliveries();
        },
        onError: (err: unknown) => {
          setResult({
            ok: false,
            message: err instanceof Error && err.message ? err.message : "Could not send alert to Slack.",
          });
          invalidateDeliveries();
        },
      },
    );
  }

  function handleRetry(delivery: SentinelSlackDeliveryLog) {
    setResult(null);
    setRetryingId(delivery.id);
    dispatch.mutate(
      {
        id: alertId,
        data: {
          targetType: delivery.targetType,
          target: delivery.target,
          ...(delivery.note ? { note: delivery.note } : {}),
        },
      },
      {
        onSuccess: (res) => {
          setResult({ ok: res.ok, message: res.message });
          setRetryingId(null);
          invalidateDeliveries();
        },
        onError: (err: unknown) => {
          setResult({
            ok: false,
            message: err instanceof Error && err.message ? err.message : "Could not retry Slack delivery.",
          });
          setRetryingId(null);
          invalidateDeliveries();
        },
      },
    );
  }

  return (
    <div className="drawer-section slack-drawer-section" data-testid="alert-slack-section">
      <div className="slack-drawer-header">
        <span className="eyebrow">SLACK DISPATCH</span>
        {canSend && configured && (
          <button
            type="button"
            className="button button-secondary button-small"
            data-testid="button-toggle-send-to-slack"
            onClick={() => {
              setExpanded((v) => !v);
              setResult(null);
            }}
          >
            <MessageSquare size={13} /> {expanded ? "Hide Slack" : "Send to Slack"}
          </button>
        )}
      </div>

      {canSend && slackQuery.isLoading && (
        <div className="slack-drawer-hint">Checking Slack integration…</div>
      )}

      {canSend && !slackQuery.isLoading && !configured && (
        <div className="slack-unconfigured-box" data-testid="slack-unconfigured-prompt">
          <div>
            <strong>Slack is not configured for this tenant</strong>
            <span>Connect a Slack Bot Token to dispatch alerts to a channel or individual DM.</span>
          </div>
          <Link href="/integrations" className="text-action">
            Configure Slack <ArrowUpRight size={13} />
          </Link>
        </div>
      )}

      {canSend && configured && expanded && (
        <div className="slack-dispatch-box">
          <div className="slack-destination-choice">
            <label className="slack-radio-row">
              <input
                type="radio"
                name={`slack-dest-${alertId}`}
                checked={!useOverride}
                onChange={() => setUseOverride(false)}
              />
              <span>
                Default ({config?.targetType === "user" ? "Individual" : "Channel"}:{" "}
                <strong className="mono">{config?.target}</strong>)
              </span>
            </label>
            <label className="slack-radio-row">
              <input
                type="radio"
                name={`slack-dest-${alertId}`}
                checked={useOverride}
                onChange={() => setUseOverride(true)}
              />
              <span>Override destination</span>
            </label>
          </div>

          {useOverride && (
            <div className="slack-override-fields">
              <div className="segmented-control segmented-compact" role="radiogroup" aria-label="Override destination type">
                <button
                  type="button"
                  role="radio"
                  aria-checked={overrideType === "channel"}
                  className={`segmented-option ${overrideType === "channel" ? "segmented-active" : ""}`}
                  onClick={() => setOverrideType("channel")}
                >
                  <Hash size={13} /> Channel
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={overrideType === "user"}
                  className={`segmented-option ${overrideType === "user" ? "segmented-active" : ""}`}
                  onClick={() => setOverrideType("user")}
                >
                  <User size={13} /> Individual
                </button>
              </div>
              <input
                className="form-input mono"
                data-testid="input-slack-override-target"
                value={overrideTarget}
                onChange={(e) => setOverrideTarget(e.target.value)}
                placeholder={
                  overrideType === "channel"
                    ? "C0123456789 or #incident-room"
                    : "U0123456789 or analyst@company.com"
                }
              />
            </div>
          )}

          <label className="field-label slack-note-label">
            Optional note
            <textarea
              className="form-input"
              rows={2}
              data-testid="input-slack-dispatch-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Add context or escalation instructions…"
            />
          </label>

          <div className="slack-dispatch-actions">
            <button
              type="button"
              className="button button-primary button-small"
              data-testid="button-confirm-send-to-slack"
              disabled={dispatch.isPending}
              onClick={handleSend}
            >
              <Send size={13} /> {dispatch.isPending && !retryingId ? "Sending…" : "Send to Slack"}
            </button>
          </div>
        </div>
      )}

      {result && (
        <div
          className={`slack-feedback ${result.ok ? "slack-feedback-ok" : "slack-feedback-err"}`}
          role="status"
          data-testid="slack-dispatch-feedback"
        >
          {result.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
          <span>{result.message}</span>
        </div>
      )}

      {(deliveriesQuery.isLoading || deliveries.length > 0 || (canSend && configured)) && (
        <div className="slack-history-block" data-testid="slack-delivery-history">
          <div className="slack-history-heading">
            <span>RECENT DELIVERIES</span>
            {deliveries.length > 0 && (
              <span className="mono slack-history-count">{deliveries.length}</span>
            )}
          </div>

          {deliveriesQuery.isLoading && (
            <div className="slack-drawer-hint">Loading delivery history…</div>
          )}

          {!deliveriesQuery.isLoading && deliveries.length === 0 && (
            <div className="slack-drawer-hint" data-testid="slack-delivery-empty">
              No Slack deliveries recorded for this alert yet.
            </div>
          )}

          {!deliveriesQuery.isLoading && deliveries.length > 0 && (
            <ul className="slack-history-list">
              {deliveries.map((delivery) => {
                const isSent = delivery.status === "sent";
                const isRetrying = retryingId === delivery.id && dispatch.isPending;
                const dispatcher = formatDispatcherLabel(delivery);
                return (
                  <li
                    key={delivery.id}
                    className={`slack-history-item ${isSent ? "slack-history-sent" : "slack-history-failed"}`}
                    data-testid={`slack-delivery-item-${delivery.id}`}
                  >
                    <div className="slack-history-row">
                      <span
                        className={`slack-history-status ${isSent ? "slack-status-sent" : "slack-status-failed"}`}
                      >
                        {isSent ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                        {isSent ? "Sent" : "Failed"}
                      </span>
                      <span
                        className="slack-history-trigger"
                        title={
                          delivery.trigger === "automatic"
                            ? "System-triggered automatic dispatch"
                            : "Manually dispatched by an analyst"
                        }
                      >
                        {delivery.trigger === "automatic" ? "Auto" : "Manual"}
                      </span>
                      <span className="slack-history-target mono" title={delivery.target}>
                        {delivery.targetType === "user" ? <User size={11} /> : <Hash size={11} />}
                        {delivery.target}
                      </span>
                      <span className="slack-history-time mono" title={delivery.sentAt}>
                        {formatDeliveryTime(delivery.sentAt)}
                      </span>
                    </div>

                    {dispatcher && (
                      <div className="slack-history-meta" data-testid="slack-delivery-sender">
                        <span>Sent by</span>{" "}
                        <strong title={delivery.sentBy ?? dispatcher}>{dispatcher}</strong>
                      </div>
                    )}

                    {!isSent && (
                      <div className="slack-history-error-row">
                        <span className="slack-history-error" data-testid="slack-delivery-error">
                          {delivery.error || "Slack delivery failed."}
                        </span>
                        {canSend && configured && (
                          <button
                            type="button"
                            className="button button-secondary button-small slack-retry-button"
                            data-testid={`button-retry-slack-delivery-${delivery.id}`}
                            disabled={dispatch.isPending}
                            onClick={() => handleRetry(delivery)}
                          >
                            <RotateCcw size={11} /> {isRetrying ? "Retrying…" : "Retry"}
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
