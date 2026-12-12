import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SafeRequestFn } from "./slack";
import {
  buildSecurityAssistantSystemPrompt,
  runLlmChatCompletion,
} from "./llm";

describe("runLlmChatCompletion", () => {
  it("calls OpenAI chat completions with system prompt and extracts reply", async () => {
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }> = [];
    const requestFn: SafeRequestFn = async (url, options) => {
      calls.push({ url, ...options });
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          choices: [{ message: { content: "Two Critical alerts require attention." } }],
        }),
      };
    };

    const result = await runLlmChatCompletion(requestFn, {
      provider: "openai",
      model: "gpt-6.1-sol",
      apiKey: "sk-proj-test-key-1234567890",
      systemPrompt: "Tenant context prompt",
      history: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }],
      message: "Summarize alerts",
    });

    assert.equal(result.ok, true);
    assert.equal(result.reply, "Two Critical alerts require attention.");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions");
    assert.equal(calls[0].headers?.authorization, "Bearer sk-proj-test-key-1234567890");
    assert.equal(calls[0].timeoutMs, 45_000);
    const parsedBody = JSON.parse(calls[0].body ?? "{}") as {
      model: string;
      messages: Array<{ role: string; content: string }>;
      max_completion_tokens?: number;
      temperature?: number;
    };
    assert.equal(parsedBody.model, "gpt-6.1-sol");
    assert.equal(parsedBody.max_completion_tokens, 1200);
    assert.equal(parsedBody.temperature, undefined);
    assert.equal(parsedBody.messages[0].role, "system");
    assert.equal(parsedBody.messages[parsedBody.messages.length - 1].content, "Summarize alerts");
  });

  it("calls Anthropic messages API without temperature/top_p/top_k and normalizes roles", async () => {
    const calls: Array<{ url: string; headers?: Record<string, string>; body?: string }> = [];
    const requestFn: SafeRequestFn = async (url, options) => {
      calls.push({ url, headers: options?.headers, body: options?.body });
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          content: [{ type: "text", text: "Privilege escalation detected for j.smith." }],
        }),
      };
    };

    const result = await runLlmChatCompletion(requestFn, {
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      apiKey: "sk-ant-api03-test-key-1234567890",
      systemPrompt: "Tenant context prompt",
      history: [
        { role: "assistant", content: "Leading greeting" },
        { role: "user", content: "First question" },
      ],
      message: "Follow-up question",
    });

    assert.equal(result.ok, true);
    assert.equal(result.reply, "Privilege escalation detected for j.smith.");
    assert.equal(calls[0].url, "https://api.anthropic.com/v1/messages");
    assert.equal(calls[0].headers?.["x-api-key"], "sk-ant-api03-test-key-1234567890");
    const parsedBody = JSON.parse(calls[0].body ?? "{}") as Record<string, unknown>;
    assert.equal(parsedBody.temperature, undefined);
    assert.equal(parsedBody.top_p, undefined);
    assert.equal(parsedBody.top_k, undefined);
    assert.equal(parsedBody.system, "Tenant context prompt");
    const msgs = parsedBody.messages as Array<{ role: string; content: string }>;
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].role, "user");
    assert.match(msgs[0].content, /First question[\s\S]*Follow-up question/);
  });

  it("calls Google Gemini generateContent with systemInstruction and model role mapping", async () => {
    const calls: Array<{ url: string; headers?: Record<string, string>; body?: string }> = [];
    const requestFn: SafeRequestFn = async (url, options) => {
      calls.push({ url, headers: options?.headers, body: options?.body });
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Prioritize ISU key rotation." }] } }],
        }),
      };
    };

    const result = await runLlmChatCompletion(requestFn, {
      provider: "gemini",
      model: "gemini-4-neon",
      apiKey: "AIzaSyTestKey1234567890",
      systemPrompt: "Tenant context prompt",
      history: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there" },
      ],
      message: "Top recommendation?",
    });

    assert.equal(result.ok, true);
    assert.equal(result.reply, "Prioritize ISU key rotation.");
    assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent");
    assert.equal(calls[0].headers?.["x-goog-api-key"], "AIzaSyTestKey1234567890");
    const parsedBody = JSON.parse(calls[0].body ?? "{}") as {
      contents: Array<{ role: string; parts: Array<{ text: string }> }>;
    };
    assert.deepEqual(
      parsedBody.contents.map((c) => c.role),
      ["user", "model", "user"],
    );
  });

  it("redacts API keys if echoed in provider error responses", async () => {
    const secretKey = "sk-proj-super-secret-value-999999";
    const requestFn: SafeRequestFn = async () => ({
      status: 400,
      headers: {},
      body: JSON.stringify({
        error: { message: `Rejected credential ${secretKey} for model` },
      }),
    });

    const result = await runLlmChatCompletion(requestFn, {
      provider: "openai",
      model: "gpt-6.1-sol",
      apiKey: secretKey,
      systemPrompt: "Context",
      message: "Check alerts",
    });

    assert.equal(result.ok, false);
    assert.ok(result.error);
    assert.ok(!result.error.includes(secretKey), "API key must never appear in error message");
    assert.match(result.error, /\[redacted\]/);
  });
});

describe("buildSecurityAssistantSystemPrompt", () => {
  it("grounds the prompt in tenant alerts, events, and recommendations", () => {
    const prompt = buildSecurityAssistantSystemPrompt({
      tenantId: "acme-prod",
      tenantName: "Acme Production",
      demo: false,
      alerts: [
        {
          id: "al-1",
          severity: "Critical",
          rule: "Security Group Privilege Escalation",
          user: "m.chen@acme.com",
          status: "Open",
          count: 3,
          firstSeen: "2026-12-12T10:00:00.000Z",
          lastSeen: "2026-12-12T11:00:00.000Z",
          evidence: ["Added to Security Administrator group"],
        },
      ],
      events: [
        {
          id: "ev-1",
          timestamp: "2026-12-12T10:30:00.000Z",
          user: "m.chen@acme.com",
          type: "SecurityGroupChange",
          source: "Workday Audit",
          ip: "198.51.100.42",
          severity: "High",
          action: "Assign Security Group",
        },
      ],
      recommendations: [
        {
          id: "rec-1",
          title: "Enforce MFA for privileged Workday admins",
          why: "Reduces account takeover risk",
          evidence: "2 admin accounts without hardware MFA",
          remediation: ["Enable FIDO2 MFA policy"],
          effort: "Low",
          impact: "High",
          status: "Open",
        },
      ],
    });

    assert.match(prompt, /Acme Production/);
    assert.match(prompt, /Security Group Privilege Escalation/);
    assert.match(prompt, /198\.51\.100\.42/);
    assert.match(prompt, /Enforce MFA for privileged Workday admins/);
  });
});
