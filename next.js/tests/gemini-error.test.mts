import assert from "node:assert/strict";
import test from "node:test";
import { getGeminiUnavailableMessage, shouldRetryGeminiFailure } from "../src/lib/gemini-error.ts";

test("Gemini only retries transient failures", () => {
  assert.equal(shouldRetryGeminiFailure(408), true);
  assert.equal(shouldRetryGeminiFailure(503), true);
  assert.equal(shouldRetryGeminiFailure(undefined, "network"), true);
  assert.equal(shouldRetryGeminiFailure(undefined, "empty_response"), true);
  assert.equal(shouldRetryGeminiFailure(undefined, "timeout"), true);
  for (const status of [400, 401, 403, 404, 429]) {
    assert.equal(shouldRetryGeminiFailure(status), false, `HTTP ${status} should not retry`);
  }
});

test("Gemini failures give actionable key, model, and quota messages", () => {
  assert.match(
    getGeminiUnavailableMessage(false, undefined, "missing_key"),
    /GEMINI_API_KEY.*parent \.env.*\.env\.local/,
  );
  assert.match(getGeminiUnavailableMessage(false, 401), /API key/);
  assert.match(getGeminiUnavailableMessage(false, 404), /gemini-3\.8-flash/);
  assert.match(getGeminiUnavailableMessage(false, 429), /quota|rate limit/i);
});
