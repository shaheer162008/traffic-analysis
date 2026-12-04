import {
  buildGeminiSystemPrompt,
  GEMINI_FILTER_RESPONSE_SCHEMA,
  type CameraRef,
  type RawAiFilter,
} from "./ai-search-core";
import {
  shouldRetryGeminiFailure,
  type GeminiFailureReason,
} from "./gemini-error";
import { extractGeminiFilterJson } from "./gemini-response";

const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
const GEMINI_TIMEOUT_MS = 30_000;

export interface GeminiExtractRequest {
  question: string;
  now: Date;
  cameras: readonly CameraRef[];
  history: readonly RawAiFilter[];
}

export interface GeminiFilterClient {
  extractFilters(req: GeminiExtractRequest): Promise<unknown>;
}

export class GeminiUnavailableError extends Error {
  constructor(
    message = "AI search unavailable",
    readonly statusCode?: number,
    readonly reason?: GeminiFailureReason,
  ) {
    super(message);
    this.name = "GeminiUnavailableError";
  }
}

async function callGeminiOnce(
  apiKey: string,
  model: string,
  systemInstruction: string,
  question: string,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: "user", parts: [{ text: question }] }],
          generationConfig: {
            maxOutputTokens: 400,
            responseMimeType: "application/json",
            responseSchema: GEMINI_FILTER_RESPONSE_SCHEMA,
            thinkingConfig: { thinkingLevel: "low" },
          },
        }),
        signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      },
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new GeminiUnavailableError("Gemini request timed out", undefined, "timeout");
    }
    throw new GeminiUnavailableError("Could not connect to Gemini", undefined, "network");
  }

  if (!response.ok) {
    throw new GeminiUnavailableError(`Gemini HTTP ${response.status}`, response.status);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new GeminiUnavailableError("Gemini returned invalid JSON", undefined, "empty_response");
  }
  try {
    return extractGeminiFilterJson(payload);
  } catch {
    throw new GeminiUnavailableError("Gemini returned invalid filter JSON", undefined, "empty_response");
  }
}

function readEnvCaseInsensitive(name: string): string | undefined {
  const direct = process.env[name]?.trim();
  if (direct) return direct;
  const target = name.toUpperCase();
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase() === target && value?.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

export const httpGeminiClient: GeminiFilterClient = {
  async extractFilters({ question, now, cameras, history }) {
    const apiKey = readEnvCaseInsensitive("GEMINI_API_KEY");
    if (!apiKey) {
      throw new GeminiUnavailableError("GEMINI_API_KEY not configured", undefined, "missing_key");
    }
    const model = (readEnvCaseInsensitive("GEMINI_MODEL") || DEFAULT_GEMINI_MODEL).replace(
      /[^a-zA-Z0-9._-]/g,
      "",
    );
    const systemPrompt = buildGeminiSystemPrompt(now, cameras, history);

    // Retry once for transient network, timeout, server, or malformed-response failures.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await callGeminiOnce(apiKey, model, systemPrompt, question);
      } catch (error) {
        const failure =
          error instanceof GeminiUnavailableError
            ? error
            : new GeminiUnavailableError("Unexpected Gemini response failure", undefined, "empty_response");
        if (attempt === 1 || !shouldRetryGeminiFailure(failure.statusCode, failure.reason)) {
          throw failure;
        }
      }
    }
    throw new GeminiUnavailableError("Gemini request failed");
  },
};
