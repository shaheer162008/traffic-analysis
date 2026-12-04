import type { RawAiFilter, CameraRef } from "@/lib/ai-search-core";

const DAY_MS = 24 * 60 * 60 * 1000;
const KARACHI_OFFSET_MS = 5 * 60 * 60 * 1000;

const VEHICLE_TERMS = {
  car: ["car", "cars", "sedan", "hatchback", "gaari", "gari", "gaadi", "gadi", "gaariyan", "gariyan"],
  rickshaw: ["rickshaw", "rickshaws", "rikshaw", "riksha", "chingchi", "auto rickshaw", "tuk tuk"],
  htv: ["htv", "heavy vehicle", "heavy vehicles"],
  van: ["van", "vans", "hiace", "bolan", "carry"],
  pickup: ["pickup", "pickups", "dala", "shahzor"],
  bike: ["bike", "bikes", "motorcycle", "motorcycles", "motorbike", "cd70", "cg125"],
  bus: ["bus", "buses", "coaster"],
  truck: ["truck", "trucks", "lorry", "lorries", "trailer", "trala", "dumper"],
} as const;

const COLOUR_TERMS = {
  white: ["white", "safed", "safaid"],
  black: ["black", "kala", "kaala", "kali"],
  red: ["red", "laal", "surkh"],
  blue: ["blue", "neela", "nila"],
  green: ["green", "hara", "sabz"],
  yellow: ["yellow", "peela"],
  brown: ["brown", "bhura"],
  grey: ["grey", "gray", "surmai", "slati"],
  silver: ["silver", "chandi"],
  beige: ["beige", "tan"],
  gold: ["gold", "golden"],
  orange: ["orange"],
  pink: ["pink"],
  purple: ["purple"],
} as const;

const MAKES = [
  "suzuki", "toyota", "honda", "hino", "mazda", "kia", "hyundai", "isuzu",
  "nissan", "daihatsu", "faw", "changan", "proton", "mercedes", "bmw", "audi",
];
const MODELS = [
  "alto", "cultus", "swift", "wagonr", "wagon r", "mehran", "bolan", "ravi",
  "corolla", "civic", "city", "fortuner", "hilux", "hiace", "prado", "vitz",
];
const ROMAN_URDU_HINTS = [
  "aaj", "kal", "gaari", "gari", "gaadi", "gadi", "safed", "safaid", "kala",
  "kaala", "kali", "neela", "nila", "laal", "surkh", "kitni", "kitne", "dikhao",
  "dikhayein", "bina", "wali", "unmein", "pichle", "pichlay", "ghante", "haftay",
];

function hasTerm(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, "i").test(text);
}

function findTerms<T extends string>(
  text: string,
  mapping: Record<T, readonly string[]>,
): T[] {
  return (Object.entries(mapping) as [T, readonly string[]][])
    .filter(([, terms]) => terms.some((term) => hasTerm(text, term)))
    .map(([value]) => value);
}

function karachiDate(now: Date, dayOffset = 0): string {
  return new Date(now.getTime() + KARACHI_OFFSET_MS + dayOffset * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function detectPlate(
  text: string,
  cameraIds: readonly string[],
): { plate?: string; plate_mode?: "exact" | "contains" | "fuzzy" } {
  const normalized = text.toUpperCase()
    .replace(/([A-Z]+)\s+(\d)/g, "$1-$2");
  const cameraTokens = new Set(cameraIds.map((id) => id.replace(/[^A-Z0-9]/gi, "").toUpperCase()));
  const mixedPlate = normalized.match(
    /\b(?=[A-Z0-9-]{5,15}\b)(?=[A-Z0-9-]*[A-Z])(?=[A-Z0-9-]*\d)[A-Z0-9-]+\b/g,
  )?.find((candidate) => {
    const canonical = candidate.replace(/[^A-Z0-9]/g, "");
    return !/^(?:CD70|CG125)$/.test(canonical) && !cameraTokens.has(canonical);
  });
  const partialPlate =
    text.match(/\b(?:plate|number|digits?)\D{0,16}(\d{2,8})\b/i)?.[1] ??
    text.match(/\b(\d{2,8})\s*(?:wali|ending|digits?)\b/i)?.[1];
  const plate = mixedPlate ?? partialPlate;
  if (!plate) return {};
  const mode = /\b(exact|full plate)\b/i.test(text)
    ? "exact"
    : partialPlate || /\b(contains|partial|similar|approx|uncertain|fuzzy|last digits?)\b/i.test(text)
      ? "contains"
      : "fuzzy";
  return { plate, plate_mode: mode };
}

function detectDateRange(text: string, now: Date): Pick<RawAiFilter, "from" | "to"> {
  const today = karachiDate(now);
  if (/\b(last night|kal raat|pichli raat)\b/i.test(text)) {
    const yesterday = karachiDate(now, -1);
    return {
      from: `${yesterday}T20:00:00+05:00`,
      to: `${today}T06:00:00+05:00`,
    };
  }
  if (/\b(yesterday|kal)\b/i.test(text)) {
    const yesterday = karachiDate(now, -1);
    return { from: yesterday, to: yesterday };
  }
  if (/\b(today|aaj)\b/i.test(text)) {
    return { from: today, to: today };
  }

  const mins = text.match(/\b(?:last|past|pichle|pichlay)\s+(\d{1,3})\s*(?:minutes?|mins?)\b/i);
  if (mins) {
    const durationMs = Number(mins[1]) * 60 * 1000;
    if (durationMs > 0 && durationMs <= DAY_MS) {
      return {
        from: new Date(now.getTime() - durationMs).toISOString(),
        to: now.toISOString(),
      };
    }
  }
  if (/\b(?:last|past|pichle|pichlay)\s+(?:1\s+)?(?:hour|ghanta|ghante|ghantay)\b/i.test(text)) {
    return {
      from: new Date(now.getTime() - 60 * 60 * 1000).toISOString(),
      to: now.toISOString(),
    };
  }
  const hours = text.match(/\b(?:last|past|pichle|pichlay)\s+(\d{1,3})\s*(?:hours?|ghante|ghantay)\b/i);
  if (hours) {
    const durationMs = Number(hours[1]) * 60 * 60 * 1000;
    if (durationMs > 0 && durationMs <= 366 * DAY_MS) {
      return {
        from: new Date(now.getTime() - durationMs).toISOString(),
        to: now.toISOString(),
      };
    }
  }
  if (/\b(this week|last week|last 7 days|pichle hafte|pichlay hafte)\b/i.test(text)) {
    return {
      from: new Date(now.getTime() - 7 * DAY_MS).toISOString(),
      to: now.toISOString(),
    };
  }
  const days = text.match(/\b(?:last|past|pichle|pichlay)\s+(\d{1,3})\s*(?:days?|din)\b/i);
  if (days) {
    const durationMs = Number(days[1]) * DAY_MS;
    if (durationMs > 0 && durationMs <= 366 * DAY_MS) {
      return {
        from: new Date(now.getTime() - durationMs).toISOString(),
        to: now.toISOString(),
      };
    }
  }
  if (/\b(this month)\b/i.test(text)) {
    return { from: `${today.slice(0, 7)}-01`, to: today };
  }
  const explicitDate = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  return explicitDate ? { from: explicitDate[1], to: explicitDate[1] } : {};
}

function detectIntent(text: string): RawAiFilter["intent"] {
  if (/\b(by camera|which camera|what camera|kis camera|camera par|camera ke hisab)\b/i.test(text)) {
    return "group_by_camera";
  }
  if (/\b(by type|by vehicle type|breakdown|type wise|type ke hisab)\b/i.test(text)) {
    return "group_by_type";
  }
  if (/\b(top plates|top \d+ plates|most frequent plates|sab se zyada.*plates)\b/i.test(text)) {
    return "top_plates";
  }
  if (/\b(timeline|sightings|kahan kahan)\b/i.test(text)) return "timeline_of_plate";
  if (/\b(summary|overall report|overall summary|kaisa raha)\b/i.test(text)) return "summary";
  if (/\b(how many|count|total|kitni|kitne|kul)\b/i.test(text)) return "count";
  return "search";
}

export function extractLocalAssistantFilters(
  question: string,
  now: Date,
  cameras: readonly CameraRef[],
): RawAiFilter | null {
  const text = question.normalize("NFKC").toLowerCase().trim();
  if (!text) return null;

  const cameraMatches = cameras.filter((camera) =>
    [camera.id, camera.name, camera.location]
      .filter(Boolean)
      .some((value) =>
        hasTerm(text, value.toLowerCase()) ||
        value
          .toLowerCase()
          .split(/[\s,-]+/)
          .filter((term) => term.length >= 4)
          .some((term) => hasTerm(text, term)),
      ),
  );
  if (cameraMatches.length > 1) return null;
  const camera = cameraMatches.length === 1 ? cameraMatches[0].id : undefined;
  const detectedPlate = detectPlate(text, cameras.map((camera) => camera.id));
  const make = MAKES.find((value) => hasTerm(text, value));
  const model = MODELS.find((value) => hasTerm(text, value));
  const noPlate = /\b(without|no|missing|bina)\s+(?:(?:the|a)\s+)?(?:number\s+)?plate\b/i.test(text);
  const withPlate = /\b(with|has|having|readable)\s+(?:a\s+)?plate\b/i.test(text);
  const countLimit = text.match(/\b(?:top|show|first)\s+(\d{1,2})\b/i)?.[1];
  const minConfidence = text.match(/\b(?:confidence|conf)\s*(?:above|over|at least|>=?)\s*(\d{1,3})\b/i)?.[1];
  const followUp = /\b(unmein|unme|those|them|same results|same ones|in those|out of those)\b/i.test(text);
  const language = ROMAN_URDU_HINTS.some((term) => hasTerm(text, term)) ? "roman_urdu" : "en";
  const dateRange = detectDateRange(text, now);
  const mentionsUnsupportedDate =
    /\b(today|aaj|yesterday|kal|tomorrow|last|past|this week|this month|week|month|year|since|between|raat|night)\b/i
      .test(text) &&
    !dateRange.from;
  if (mentionsUnsupportedDate) return null;

  const filters: RawAiFilter = {
    intent: detectIntent(text),
    language,
    follow_up: followUp,
    sort: /\b(oldest|earliest|chronological|pehle)\b/i.test(text)
      ? "detected_at_asc"
      : "detected_at_desc",
    limit: countLimit ? Math.min(50, Math.max(1, Number(countLimit))) : undefined,
    vehicle_type: findTerms(text, VEHICLE_TERMS),
    colour: findTerms(text, COLOUR_TERMS),
    ...detectedPlate,
    ...dateRange,
  };

  if (camera) filters.camera = camera;
  if (make) filters.make = make;
  if (model) filters.model = model;
  if (noPlate) filters.has_plate = false;
  else if (withPlate) filters.has_plate = true;
  if (minConfidence) filters.min_confidence = Math.min(100, Number(minConfidence));

  return filters;
}

const KNOWN_CONNECTORS = new Set([
  "a", "an", "the", "in", "on", "at", "of", "for", "with", "without", "from", "by", "to",
  "me", "mein", "se", "par", "pe", "ka", "ki", "ke", "ko", "wali", "wala", "walay",
  "aayin", "aayi", "aaye", "dikhi", "dikhe", "dikhao", "dikhayein", "batao", "batayein",
  "show", "find", "search", "list", "get", "records", "detections", "detection", "vehicle", "vehicles",
  "all", "only", "total", "count", "how", "many", "kitni", "kitne", "kul",
  "today", "aaj", "yesterday", "kal", "last", "past", "pichle", "pichlay",
  "hour", "hours", "ghanta", "ghante", "ghantay", "minute", "minutes", "min", "mins", "day", "days", "din",
  "night", "raat", "pichli", "week", "hafta", "hafte", "month",
  "no", "missing", "bina", "has", "having", "readable", "plate", "plates", "number", "numbers",
  "exact", "full", "partial", "contains", "fuzzy", "similar", "digits", "ending",
  "timeline", "sightings", "kahan", "summary", "overall", "report", "breakdown",
  "camera", "cameras", "kis", "hisab", "type", "types", "wise", "top", "most", "frequent", "zyada", "sab",
  "confidence", "conf", "above", "over", "least", "oldest", "earliest", "latest", "newest", "first", "pehle",
]);

/**
 * Returns deterministic filters immediately without calling Gemini when the query is simple,
 * single-turn, and every token is covered by known local vocabulary (plates, vehicles, colours,
 * makes/models, camera IDs/names, and common time windows). Complex natural-language queries
 * return `null` so Gemini handles them.
 */
export function canHandleDeterministically(
  question: string,
  now: Date,
  cameras: readonly CameraRef[],
  hasHistory = false,
): RawAiFilter | null {
  if (hasHistory) return null;
  const trimmed = question.normalize("NFKC").trim();
  if (!trimmed || trimmed.length > 160) return null;

  // Bare plate or partial digits query (e.g. "ABC-123", "LEA 456", "2847") -> instant plate search
  const compact = trimmed.toUpperCase().replace(/\s+/g, "-");
  if (/^[A-Z0-9-]{2,15}$/.test(compact) && /\d/.test(compact)) {
    const isCamera = cameras.some(
      (cam) => cam.id.toUpperCase() === compact || cam.name.toUpperCase() === trimmed.toUpperCase(),
    );
    if (!isCamera) {
      return {
        intent: "search",
        language: "en",
        follow_up: false,
        sort: "detected_at_desc",
        plate: compact.replace(/^-+|-+$/g, ""),
        plate_mode: /^[A-Z]+-\d+$|^[A-Z]{1,4}\d{2,4}$/.test(compact) ? "fuzzy" : "contains",
      };
    }
  }

  const parsed = extractLocalAssistantFilters(trimmed, now, cameras);
  if (!parsed || parsed.follow_up) return null;

  const hasFilter = Boolean(
    parsed.plate ||
      parsed.camera ||
      parsed.make ||
      parsed.model ||
      parsed.from ||
      parsed.to ||
      parsed.has_plate !== undefined ||
      parsed.min_confidence !== undefined ||
      (parsed.vehicle_type && parsed.vehicle_type.length > 0) ||
      (parsed.colour && parsed.colour.length > 0),
  );
  if (!hasFilter && parsed.intent === "search") return null;

  // Build vocabulary of known tokens from matches + cameras + dictionaries.
  const allowedTokens = new Set<string>(KNOWN_CONNECTORS);
  for (const list of Object.values(VEHICLE_TERMS)) {
    for (const phrase of list) {
      for (const word of phrase.split(/\s+/)) allowedTokens.add(word.toLowerCase());
    }
  }
  for (const list of Object.values(COLOUR_TERMS)) {
    for (const phrase of list) {
      for (const word of phrase.split(/\s+/)) allowedTokens.add(word.toLowerCase());
    }
  }
  for (const m of MAKES) allowedTokens.add(m.toLowerCase());
  for (const m of MODELS) {
    for (const word of m.split(/\s+/)) allowedTokens.add(word.toLowerCase());
  }
  for (const cam of cameras) {
    for (const field of [cam.id, cam.name, cam.location]) {
      if (!field) continue;
      for (const word of field.toLowerCase().split(/[^a-z0-9-]+/)) {
        if (word) allowedTokens.add(word);
      }
    }
  }
  if (parsed.plate) {
    for (const part of parsed.plate.toLowerCase().split(/[^a-z0-9]+/)) {
      if (part) allowedTokens.add(part);
    }
  }

  const words = trimmed
    .toLowerCase()
    .replace(/[?!.,'"]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  for (const word of words) {
    if (/^\d{1,6}$/.test(word)) continue;
    if (allowedTokens.has(word)) continue;
    // Allow dashed plate token like abc-1234
    if (parsed.plate && word.replace(/-/g, "") === parsed.plate.toLowerCase().replace(/-/g, "")) continue;
    return null;
  }

  return parsed;
}
