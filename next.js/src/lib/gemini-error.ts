export type GeminiFailureReason = "missing_key" | "timeout" | "network" | "empty_response";

export function shouldRetryGeminiFailure(
  statusCode?: number,
  reason?: GeminiFailureReason,
): boolean {
  if (statusCode !== undefined) return statusCode === 408 || statusCode >= 500;
  return reason === "network" || reason === "empty_response" || reason === "timeout";
}

export function getGeminiUnavailableMessage(
  urdu: boolean,
  statusCode?: number,
  reason?: GeminiFailureReason,
): string {
  if (reason === "missing_key") {
    return urdu
      ? "Server par GEMINI_API_KEY missing hai. Workspace ke parent .env ya Next.js .env.local mein set karke server restart karein."
      : "GEMINI_API_KEY is missing on the server. Set it in the workspace parent .env or Next.js .env.local, then restart the server.";
  }
  if (statusCode === 401) {
    return urdu
      ? "Gemini ne API key reject ki (HTTP 401). GEMINI_API_KEY active hai ya nahi check karein."
      : "Gemini rejected the API key (HTTP 401). Check that GEMINI_API_KEY is active.";
  }
  if (statusCode === 403) {
    return urdu
      ? "Gemini access band hai (HTTP 403). Google AI Studio mein API access aur key restrictions check karein."
      : "Gemini access is forbidden (HTTP 403). Check API access and key restrictions in Google AI Studio.";
  }
  if (statusCode === 404) {
    return urdu
      ? "Configured Gemini model nahi mila (HTTP 404). GEMINI_MODEL=gemini-3.8-flash set karein."
      : "The configured Gemini model was not found (HTTP 404). Set GEMINI_MODEL=gemini-3.8-flash.";
  }
  if (statusCode === 429) {
    return urdu
      ? "Gemini quota ya rate limit khatam hai (HTTP 429). Google AI Studio quota check karein."
      : "Gemini quota or rate limit reached (HTTP 429). Check the Google AI Studio project quota.";
  }
  if (statusCode === 400) {
    return urdu
      ? "Gemini ne request reject ki (HTTP 400). Model name aur structured-output settings check karein."
      : "Gemini rejected the request (HTTP 400). Check the model name and structured-output settings.";
  }
  if (statusCode !== undefined && statusCode >= 500) {
    return urdu
      ? "Gemini filhaal available nahi. Thori dair baad dobara try karein."
      : "Gemini is temporarily unavailable. Please try again shortly.";
  }
  if (reason === "timeout") {
    return urdu
      ? "Gemini response mein zyada waqt le raha hai. Dobara try karein."
      : "Gemini took too long to respond. Please try again.";
  }
  if (reason === "network") {
    return urdu
      ? "Next.js server Gemini se connect nahi kar pa raha. Server ka internet check karein."
      : "The Next.js server cannot connect to Gemini. Check its internet access.";
  }
  if (reason === "empty_response") {
    return urdu
      ? "Gemini ne usable search filters nahi diye. Sawal ko dobara likh kar try karein."
      : "Gemini returned no usable search filters. Try rephrasing the question.";
  }
  return urdu
    ? "Gemini search fail hui. Next.js server logs check karke dobara try karein."
    : "Gemini search failed. Check the Next.js server logs and try again.";
}
