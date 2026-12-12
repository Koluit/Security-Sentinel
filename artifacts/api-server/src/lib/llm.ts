import type { SafeRequestFn } from "./slack";

export type LlmProvider = "openai" | "anthropic" | "gemini";

export const LLM_PROVIDERS: readonly LlmProvider[] = ["openai", "anthropic", "gemini"] as const;

export const DEFAULT_LLM_MODELS: Record<LlmProvider, string> = {
  openai: "gpt-6.1-sol",
  anthropic: "claude-sonnet-5-5",
  gemini: "gemini-4-neon",
};

export const LLM_PROVIDER_LABELS: Record<LlmProvider, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
};

export type LlmTestOutcome = {
  ok: boolean;
  provider: LlmProvider;
  model: string;
  message: string;
  error: string | null;
};

export function isLlmProvider(value: unknown): value is LlmProvider {
  return value === "openai" || value === "anthropic" || value === "gemini";
}

export function validateLlmApiKeyFormat(provider: LlmProvider, apiKey: string): string | null {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return `${LLM_PROVIDER_LABELS[provider]} API key is required.`;
  }
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return "API key must not contain spaces or line breaks.";
  }
  if (trimmed.length < 12) {
    return `${LLM_PROVIDER_LABELS[provider]} API key appears too short.`;
  }

  switch (provider) {
    case "openai":
      if (trimmed.startsWith("sk-ant-")) {
        return "This looks like an Anthropic API key (sk-ant-...). Select Anthropic or enter an OpenAI API key.";
      }
      if (!trimmed.startsWith("sk-")) {
        return "OpenAI API keys must start with sk-.";
      }
      return null;
    case "anthropic":
      if (!trimmed.startsWith("sk-ant-")) {
        return "Anthropic API keys must start with sk-ant-.";
      }
      return null;
    case "gemini":
      if (!trimmed.startsWith("AIza")) {
        return "Google Gemini API keys must start with AIza.";
      }
      return null;
  }
}

function sanitizeErrorMessage(raw: string, apiKey: string): string {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) return raw;
  return raw.split(trimmedKey).join("[redacted]");
}

function extractProviderErrorMessage(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: unknown; status?: unknown; type?: unknown };
      message?: unknown;
    };
    if (typeof parsed.error?.message === "string" && parsed.error.message.trim()) {
      return parsed.error.message.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim();
    }
    return null;
  } catch {
    return null;
  }
}

function describeProviderHttpError(provider: LlmProvider, status: number, body: string): string {
  const label = LLM_PROVIDER_LABELS[provider];
  const detail = extractProviderErrorMessage(body);
  const lowerBody = body.toLowerCase();

  if (status === 401) {
    return `Invalid ${label} API key. Verify the key and try again.`;
  }
  if (status === 400 && (lowerBody.includes("api_key_invalid") || lowerBody.includes("api key not valid") || lowerBody.includes("invalid api key"))) {
    return `Invalid ${label} API key. Verify the key and try again.`;
  }
  if (status === 403) {
    return `${label} rejected this API key (permission denied or restricted key).`;
  }
  if (status === 429) {
    return `${label} rate limit or quota exceeded. Check your billing and usage limits.`;
  }
  if (status >= 500) {
    return `${label} API is temporarily unavailable (HTTP ${status}). Try again shortly.`;
  }
  if (detail) {
    const shortDetail = detail.length > 200 ? `${detail.slice(0, 199)}…` : detail;
    return `${label} API returned HTTP ${status}: ${shortDetail}`;
  }
  return `${label} API returned HTTP ${status}.`;
}

export async function testLlmConnection(
  requestFn: SafeRequestFn,
  params: {
    provider: LlmProvider;
    model: string;
    apiKey: string;
  },
): Promise<LlmTestOutcome> {
  const { provider } = params;
  const label = LLM_PROVIDER_LABELS[provider];
  const cleanModel = params.model.trim() || DEFAULT_LLM_MODELS[provider];
  const cleanKey = params.apiKey.trim();

  const formatError = validateLlmApiKeyFormat(provider, cleanKey);
  if (formatError) {
    return {
      ok: false,
      provider,
      model: cleanModel,
      message: formatError,
      error: formatError,
    };
  }

  let url: string;
  let headers: Record<string, string>;

  switch (provider) {
    case "openai":
      url = "https://api.openai.com/v1/models";
      headers = {
        authorization: `Bearer ${cleanKey}`,
        accept: "application/json",
      };
      break;
    case "anthropic":
      url = "https://api.anthropic.com/v1/models?limit=1";
      headers = {
        "x-api-key": cleanKey,
        "anthropic-version": "2023-06-01",
        accept: "application/json",
      };
      break;
    case "gemini":
      url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1";
      headers = {
        "x-goog-api-key": cleanKey,
        accept: "application/json",
      };
      break;
  }

  try {
    const response = await requestFn(url, { method: "GET", headers });
    if (response.status >= 200 && response.status < 300) {
      return {
        ok: true,
        provider,
        model: cleanModel,
        message: `Connected to ${label}. API key verified for model ${cleanModel}.`,
        error: null,
      };
    }

    const message = sanitizeErrorMessage(
      describeProviderHttpError(provider, response.status, response.body),
      cleanKey,
    );
    return {
      ok: false,
      provider,
      model: cleanModel,
      message,
      error: message,
    };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : "Network request failed";
    const safeReason = sanitizeErrorMessage(rawMessage, cleanKey);
    const message = `Could not reach ${label} API: ${safeReason}`;
    return {
      ok: false,
      provider,
      model: cleanModel,
      message,
      error: message,
    };
  }
}
