import assert from "node:assert/strict";
import test from "node:test";
import { extractGeminiFilterJson } from "../src/lib/gemini-response.ts";

const FILTERS = {
  intent: "search",
  language: "en",
  follow_up: false,
  vehicle_type: ["car"],
};

test("Gemini structured response parser ignores thought parts", () => {
  const output = extractGeminiFilterJson({
    candidates: [{
      content: {
        parts: [
          { text: "Internal reasoning that is not JSON", thought: true },
          { text: JSON.stringify(FILTERS) },
        ],
      },
    }],
  });
  assert.deepEqual(output, FILTERS);
});

test("Gemini structured response parser tolerates fenced JSON", () => {
  const output = extractGeminiFilterJson({
    candidates: [{ content: { parts: [{ text: `\`\`\`json\n${JSON.stringify(FILTERS)}\n\`\`\`` }] } }],
  });
  assert.deepEqual(output, FILTERS);
});

test("Gemini structured response parser rejects empty or malformed output", () => {
  assert.throws(() => extractGeminiFilterJson({ candidates: [] }), /no structured text/);
  assert.throws(
    () => extractGeminiFilterJson({ candidates: [{ content: { parts: [{ text: "not JSON" }] } }] }),
    /invalid filter JSON/,
  );
});
