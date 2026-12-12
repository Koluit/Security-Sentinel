import { useState } from "react";
import { Link } from "wouter";
import {
  getGetSentinelSlackIntegrationQueryKey,
  useGetSentinelSlackIntegration,
  useSendSentinelAlertToSlack,
} from "@workspace/api-client-react";
import {
  ArrowUpRight,
  CheckCircle2,
  Hash,
  MessageSquare,
  Send,
  User,
  XCircle,
} from "lucide-react";

type SlackTargetType = "channel" | "user";

export default function AlertSlackSection({
  alertId,
  tenantId,
  canSend,
}: {
  alertId: string;
  tenantId: string;
  canSend: boolean;
}) {
  const slackQuery = useGetSentinelSlackIntegration(
    { tenantId },
    {
      query: {
        enabled: !!tenantId && canSend,
        queryKey: getGetSentinelSlackIntegrationQueryKey({ tenantId }),
      },
    },
  );
  const dispatch = useSendSentinelAlertToSlack();

  const [expanded, setExpanded] = useState(false);
  const [useOverride, setUseOverride] = useState(false);
  const [overrideType, setOverrideType] = useState<SlackTargetType>("channel");
  const [overrideTarget, setOverrideTarget] = useState("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  if (!canSend) return null;

  const config = slackQuery.data;
  const configured = Boolean(config?.configured);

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
        },
        onError: (err: unknown) => {
          setResult({
            ok: false,
            message: err instanceof Error && err.message ? err.message : "Could not send alert to Slack.",
          });
        },
      },
    );
  }

  return (
    <div className="drawer-section slack-drawer-section">
      <div className="slack-drawer-header">
        <span className="eyebrow">SLACK DISPATCH</span>
        {configured && (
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

      {slackQuery.isLoading && (
        <div className="slack-drawer-hint">Checking Slack integration…</div>
      )}

      {!slackQuery.isLoading && !configured && (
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

      {configured && expanded && (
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

          <div className="slack-dispatch-actions">
            <button
              type="button"
              className="button button-primary button-small"
              data-testid="button-confirm-send-to-slack"
              disabled={dispatch.isPending}
              onClick={handleSend}
            >
              <Send size={13} /> {dispatch.isPending ? "Sending…" : "Send to Slack"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
