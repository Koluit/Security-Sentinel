import type { IncomingHttpHeaders } from "node:http";

export type SlackTargetType = "channel" | "user";
export type SlackSeverity = "Critical" | "High" | "Medium" | "Low" | "Info";

export type SafeRequestFn = (
  urlText: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  },
) => Promise<{ status: number; body: string; headers: IncomingHttpHeaders }>;

export type SlackAlertPayload = {
  id: string;
  severity: string;
  rule: string;
  user: string;
  status: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  evidence: string[];
  notes?: string;
  assignee?: string | null;
};

export type SlackDeliveryOutcome = {
  ok: boolean;
  targetType: SlackTargetType;
  target: string;
  resolvedChannel: string | null;
  workspaceName: string | null;
  botUser: string | null;
  messageTs: string | null;
  message: string;
  error: string | null;
};

type SlackApiResponse = {
  ok?: boolean;
  error?: string;
  needed?: string;
  provided?: string;
  team?: string;
  user?: string | { id?: string; name?: string };
  channel?: string | { id?: string };
  ts?: string;
};

const SEVERITY_RANK: Record<string, number> = {
  Critical: 4,
  High: 3,
  Medium: 2,
  Low: 1,
  Info: 0,
};

const SEVERITY_EMOJI: Record<string, string> = {
  Critical: ":rotating_light:",
  High: ":warning:",
  Medium: ":large_orange_diamond:",
  Low: ":information_source:",
  Info: ":speech_balloon:",
};

export function meetsMinSeverity(alertSeverity: string, minSeverity: string): boolean {
  return (SEVERITY_RANK[alertSeverity] ?? 0) >= (SEVERITY_RANK[minSeverity] ?? 0);
}

export function isValidBotTokenFormat(token: string): boolean {
  const trimmed = token.trim();
  return trimmed.startsWith("xoxb-") && trimmed.length >= 12;
}

export function describeSlackError(code: string, needed?: string): string {
  switch (code) {
    case "invalid_auth":
    case "not_authed":
      return "Invalid Slack Bot Token. Verify the xoxb- token and try again.";
    case "token_revoked":
    case "account_inactive":
      return "This Slack Bot Token is inactive or has been revoked.";
    case "channel_not_found":
      return "Slack channel not found. Check the channel ID or name and confirm the bot has access.";
    case "not_in_channel":
      return "The Slack bot is not in that channel. Invite it to the channel or grant chat:write.public.";
    case "is_archived":
      return "The target Slack channel is archived.";
    case "users_not_found":
    case "user_not_found":
      return "No Slack user was found for that email address or user ID.";
    case "missing_scope":
      return needed
        ? `Slack bot token is missing required scope: ${needed}.`
        : "Slack bot token is missing a required OAuth scope (chat:write, im:write, users:read.email).";
    case "cant_dm_bot":
      return "Cannot open a direct message with a bot user.";
    case "invalid_arguments":
      return "Slack rejected the request arguments. Check the target channel or user format.";
    case "rate_limited":
      return "Slack rate-limited the request. Try again in a moment.";
    default:
      return `Slack API error: ${code}`;
  }
}

async function slackApiCall(
  requestFn: SafeRequestFn,
  botToken: string,
  method: string,
  params?: Record<string, unknown>,
  httpMethod: "GET" | "POST" = "POST",
): Promise<SlackApiResponse> {
  const baseUrl = `https://slack.com/api/${method}`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${botToken.trim()}`,
    accept: "application/json",
  };

  let url = baseUrl;
  let body: string | undefined;

  if (httpMethod === "GET" && params) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        query.set(key, String(value));
      }
    }
    const qs = query.toString();
    if (qs) url = `${baseUrl}?${qs}`;
  } else if (httpMethod === "POST") {
    headers["content-type"] = "application/json; charset=utf-8";
    body = JSON.stringify(params ?? {});
  }

  const response = await requestFn(url, { method: httpMethod, headers, body });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Slack API returned HTTP ${response.status}`);
  }

  let parsed: SlackApiResponse;
  try {
    parsed = JSON.parse(response.body) as SlackApiResponse;
  } catch {
    throw new Error("Slack API returned an unreadable response.");
  }

  if (!parsed.ok) {
    throw new Error(describeSlackError(parsed.error ?? "unknown_error", parsed.needed));
  }

  return parsed;
}

export async function validateSlackBotToken(
  requestFn: SafeRequestFn,
  botToken: string,
): Promise<{ workspaceName: string | null; botUser: string | null }> {
  if (!isValidBotTokenFormat(botToken)) {
    throw new Error("Bot User OAuth Token must start with xoxb-.");
  }
  const auth = await slackApiCall(requestFn, botToken, "auth.test", {}, "POST");
  return {
    workspaceName: typeof auth.team === "string" ? auth.team : null,
    botUser: typeof auth.user === "string" ? auth.user : null,
  };
}

export async function resolveSlackDestination(
  requestFn: SafeRequestFn,
  botToken: string,
  targetType: SlackTargetType,
  rawTarget: string,
): Promise<{ channelId: string; normalizedTarget: string }> {
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    throw new Error(
      targetType === "channel"
        ? "A Slack channel ID or #channel-name is required."
        : "A Slack User ID or email address is required.",
    );
  }

  if (targetType === "channel") {
    return { channelId: trimmed, normalizedTarget: trimmed };
  }

  // Individual DM destination: accept DM channel ID directly, email via users.lookupByEmail, or Slack User ID via conversations.open
  if (/^D[A-Z0-9]{6,}$/i.test(trimmed)) {
    return { channelId: trimmed, normalizedTarget: trimmed };
  }

  let userId = trimmed;
  if (trimmed.includes("@")) {
    const lookupRes = await slackApiCall(
      requestFn,
      botToken,
      "users.lookupByEmail",
      { email: trimmed },
      "GET",
    );
    const foundId =
      typeof lookupRes.user === "object" && lookupRes.user !== null && typeof lookupRes.user.id === "string"
        ? lookupRes.user.id
        : "";
    if (!foundId) {
      throw new Error("Slack did not return a user ID for that email address.");
    }
    userId = foundId;
  }

  const dmRes = await slackApiCall(
    requestFn,
    botToken,
    "conversations.open",
    { users: userId },
    "POST",
  );
  const channelId =
    typeof dmRes.channel === "object" && dmRes.channel !== null && typeof dmRes.channel.id === "string"
      ? dmRes.channel.id
      : typeof dmRes.channel === "string"
        ? dmRes.channel
        : "";
  if (!channelId) {
    throw new Error("Could not open a direct message channel with that Slack user.");
  }

  return { channelId, normalizedTarget: trimmed };
}

function truncateText(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, Math.max(0, maxLen - 1))}…`;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || "Unknown";
  return date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function buildAlertBlockKit(
  tenantName: string,
  alert: SlackAlertPayload,
  options?: { note?: string; sentBy?: string; isTest?: boolean },
): { text: string; blocks: Array<Record<string, unknown>> } {
  const emoji = SEVERITY_EMOJI[alert.severity] ?? ":bell:";
  const prefix = options?.isTest ? "TEST ALERT" : alert.severity.toUpperCase();
  const headerText = truncateText(`[${prefix}] ${alert.rule}`, 148);
  const fallbackText = `${headerText} — ${tenantName} (${alert.user})`;

  const blocks: Array<Record<string, unknown>> = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: headerText,
        emoji: true,
      },
    },
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Tenant*\n${tenantName}` },
        { type: "mrkdwn", text: `*Severity*\n${emoji} ${alert.severity}` },
        { type: "mrkdwn", text: `*Affected User*\n${alert.user}` },
        { type: "mrkdwn", text: `*Status*\n${alert.status}` },
        { type: "mrkdwn", text: `*Occurrences*\n${alert.count}` },
        { type: "mrkdwn", text: `*Last Seen*\n${formatTimestamp(alert.lastSeen)}` },
      ],
    },
  ];

  const evidenceLines = (alert.evidence ?? []).filter(Boolean).slice(0, 4);
  if (evidenceLines.length > 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Evidence*\n${evidenceLines.map((line) => `• ${truncateText(line, 240)}`).join("\n")}`,
      },
    });
  }

  const note = options?.note?.trim();
  if (note) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Analyst Note*\n${truncateText(note, 600)}`,
      },
    });
  }

  const contextParts = [
    `Security Sentinel`,
    `Alert ID: \`${alert.id}\``,
    options?.sentBy ? `Dispatched by ${options.sentBy}` : options?.isTest ? "Connection test" : "Automatic sync alert",
  ];
  blocks.push({
    type: "context",
    elements: [{ type: "mrkdwn", text: contextParts.join(" · ") }],
  });

  return { text: fallbackText, blocks };
}

export async function sendSlackTestMessage(
  requestFn: SafeRequestFn,
  params: {
    botToken: string;
    tenantName: string;
    targetType: SlackTargetType;
    target: string;
  },
): Promise<SlackDeliveryOutcome> {
  try {
    const { workspaceName, botUser } = await validateSlackBotToken(requestFn, params.botToken);
    const { channelId, normalizedTarget } = await resolveSlackDestination(
      requestFn,
      params.botToken,
      params.targetType,
      params.target,
    );

    const nowIso = new Date().toISOString();
    const { text, blocks } = buildAlertBlockKit(
      params.tenantName,
      {
        id: "test-alert",
        severity: "Medium",
        rule: "Slack Alert Integration Test",
        user: "security-sentinel",
        status: "Test",
        count: 1,
        firstSeen: nowIso,
        lastSeen: nowIso,
        evidence: [
          `Verified bot token for workspace ${workspaceName ?? "Slack"}`,
          `Target destination: ${params.targetType === "channel" ? "Channel" : "Individual DM"} (${normalizedTarget})`,
        ],
      },
      { isTest: true },
    );

    const postRes = await slackApiCall(
      requestFn,
      params.botToken,
      "chat.postMessage",
      {
        channel: channelId,
        text,
        blocks,
        unfurl_links: false,
        unfurl_media: false,
      },
      "POST",
    );

    return {
      ok: true,
      targetType: params.targetType,
      target: normalizedTarget,
      resolvedChannel: typeof postRes.channel === "string" ? postRes.channel : channelId,
      workspaceName,
      botUser,
      messageTs: typeof postRes.ts === "string" ? postRes.ts : null,
      message: `Test alert sent to ${params.targetType === "channel" ? "channel" : "individual"} ${normalizedTarget}${workspaceName ? ` in ${workspaceName}` : ""}.`,
      error: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to send Slack test message.";
    return {
      ok: false,
      targetType: params.targetType,
      target: params.target.trim(),
      resolvedChannel: null,
      workspaceName: null,
      botUser: null,
      messageTs: null,
      message,
      error: message,
    };
  }
}

export async function sendSlackAlertMessage(
  requestFn: SafeRequestFn,
  params: {
    botToken: string;
    tenantName: string;
    targetType: SlackTargetType;
    target: string;
    alert: SlackAlertPayload;
    note?: string;
    sentBy?: string;
  },
): Promise<SlackDeliveryOutcome> {
  try {
    if (!isValidBotTokenFormat(params.botToken)) {
      throw new Error("Stored Slack Bot Token is invalid. Reconfigure it on the Integrations page.");
    }
    const { channelId, normalizedTarget } = await resolveSlackDestination(
      requestFn,
      params.botToken,
      params.targetType,
      params.target,
    );

    const { text, blocks } = buildAlertBlockKit(params.tenantName, params.alert, {
      note: params.note,
      sentBy: params.sentBy,
    });

    const postRes = await slackApiCall(
      requestFn,
      params.botToken,
      "chat.postMessage",
      {
        channel: channelId,
        text,
        blocks,
        unfurl_links: false,
        unfurl_media: false,
      },
      "POST",
    );

    return {
      ok: true,
      targetType: params.targetType,
      target: normalizedTarget,
      resolvedChannel: typeof postRes.channel === "string" ? postRes.channel : channelId,
      workspaceName: null,
      botUser: null,
      messageTs: typeof postRes.ts === "string" ? postRes.ts : null,
      message: `Alert sent to ${params.targetType === "channel" ? "channel" : "individual"} ${normalizedTarget}.`,
      error: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to send alert to Slack.";
    return {
      ok: false,
      targetType: params.targetType,
      target: params.target.trim(),
      resolvedChannel: null,
      workspaceName: null,
      botUser: null,
      messageTs: null,
      message,
      error: message,
    };
  }
}
