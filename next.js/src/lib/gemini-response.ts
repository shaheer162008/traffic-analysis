interface GeminiResponsePayload {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
  }>;
}

export function extractGeminiFilterJson(payload: unknown): unknown {
  const response =
    typeof payload === "object" && payload !== null
      ? (payload as GeminiResponsePayload)
      : {};
  const rawText = response.candidates?.[0]?.content?.parts
    ?.filter((part) => typeof part.text === "string" && !part.thought)
    .map((part) => part.text)
    .join("")
    .trim() ?? "";
  if (!rawText) {
    throw new Error("Gemini returned no structured text.");
  }
  const jsonText = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(jsonText) as unknown;
  } catch {
    throw new Error("Gemini returned invalid filter JSON.");
  }
}
