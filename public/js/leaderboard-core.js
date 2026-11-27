/**
 * CloudRunner 9: Sky Reflex - shared leaderboard and coach logic.
 *
 * Pure ES module used by the Worker, the browser and the unit tests, so the
 * validation bounds, the tier ladder and the coach fallback have one source.
 * The checks are plausibility bounds on numbers reported by the client; they
 * reject values no engine run can produce, they are not proof of a real run.
 */
import {
  MAX_BASE_POINTS,
  MAX_PLAUSIBLE_COMBO,
  MAX_PLAUSIBLE_SCORE,
  MAX_ZERO_ACCURACY_COMBO,
  MAX_ZERO_ACCURACY_SCORE,
  MIN_REACTION_MS,
  classifyTier,
  comboMultiplier,
} from "./game-engine.js";

export const MAX_TAG_LENGTH = 16;
export const DEFAULT_TAG = "PILOT";
export const MAX_REACTION_MS = 5000;
export const LEADERBOARD_TOP = 15;
export const DEFAULT_MAX_ENTRIES = 200;
export const MAX_TIP_LENGTH = 320;

function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isInteger(value) {
  return isNumber(value) && Number.isInteger(value);
}

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

function roundTenth(value) {
  return Math.round(value * 10) / 10;
}

// ---------------------------------------------------------------------------
// Player tag
// ---------------------------------------------------------------------------
/**
 * Booth callsign: NFKC normalised, only A-Z a-z 0-9 space underscore dot
 * hyphen kept, whitespace collapsed, upper-cased, at most 16 characters.
 * Anything that leaves nothing behind becomes PILOT.
 */
export function sanitizePlayerTag(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return DEFAULT_TAG;
  let text = String(raw).slice(0, 512);
  try {
    text = text.normalize("NFKC");
  } catch {
    return DEFAULT_TAG;
  }
  text = text
    .replace(/\s+/g, " ")
    .replace(/[^A-Za-z0-9 _.\-]/g, "")
    .replace(/ +/g, " ")
    .trim()
    .toUpperCase()
    .slice(0, MAX_TAG_LENGTH)
    .trim();
  return text || DEFAULT_TAG;
}

// ---------------------------------------------------------------------------
// Score submission
// ---------------------------------------------------------------------------
function reject(error) {
  return { ok: false, error };
}

/**
 * Validates a leaderboard submission. Returns { ok: true, entry } with a
 * clean entry, or { ok: false, error } with a fixed message. Unknown fields
 * are dropped; numbers given as strings are rejected.
 */
export function validateSubmission(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return reject("body must be a JSON object");
  const { score, accuracyPct, avgReactionMs, maxCombo, tier } = body;
  if (!isInteger(score) || score < 0 || score > MAX_PLAUSIBLE_SCORE) return reject("score out of range");
  if (!isNumber(accuracyPct) || accuracyPct < 0 || accuracyPct > 100) return reject("accuracyPct out of range");
  if (!isNumber(avgReactionMs)) return reject("avgReactionMs out of range");
  if (avgReactionMs === 0) {
    if (accuracyPct !== 0) return reject("avgReactionMs missing for a run with hits");
  } else if (avgReactionMs < MIN_REACTION_MS || avgReactionMs > MAX_REACTION_MS) {
    return reject("avgReactionMs out of range");
  }
  if (!isInteger(maxCombo) || maxCombo < 0 || maxCombo > MAX_PLAUSIBLE_COMBO) return reject("maxCombo out of range");
  if (typeof tier !== "string" || tier !== classifyTier(score)) return reject("tier does not match score");
  // Cross-field rule 1: every award is multiplied by at most comboMultiplier(maxCombo).
  if (score > MAX_BASE_POINTS * comboMultiplier(maxCombo)) return reject("score not reachable with that combo");
  // Cross-field rule 2: without hits only shards and shockwave clears pay out.
  if (accuracyPct === 0 && (score > MAX_ZERO_ACCURACY_SCORE || maxCombo > MAX_ZERO_ACCURACY_COMBO)) {
    return reject("score not reachable without hits");
  }
  return {
    ok: true,
    entry: {
      playerTag: sanitizePlayerTag(body.playerTag),
      score: score + 0,
      accuracyPct: roundTenth(accuracyPct) + 0,
      avgReactionMs: Math.round(avgReactionMs) + 0,
      maxCombo: maxCombo + 0,
      tier,
      benchmark: false,
    },
  };
}

// ---------------------------------------------------------------------------
// Benchmark rows
// ---------------------------------------------------------------------------
function benchmark(playerTag, score, accuracyPct, avgReactionMs, maxCombo) {
  return Object.freeze({ playerTag, score, accuracyPct, avgReactionMs, maxCombo, tier: classifyTier(score), benchmark: true });
}

/**
 * Booth benchmark rows with fictional callsigns (not real players). The AI
 * Demo Pilot typically scores about 71,000, so four rows sit above it and
 * eight below. The reaction figures are on the engine's scale (time from
 * target spawn to hit): each one is interpolated by score between the median
 * runs of the scripted reference pilots behind COACH_LADDER, so a row quotes
 * about what the engine reports for a run of that score.
 */
export const SEED_LEADERBOARD = Object.freeze([
  benchmark("MACH TEN", 108650, 96.4, 352, 142),
  benchmark("ZEPHYR-9", 93820, 94.1, 418, 118),
  benchmark("NIMBUS", 84310, 92.7, 472, 96),
  benchmark("ALTO-7", 76540, 91.2, 516, 88),
  benchmark("JETSTREAM", 68925, 89.5, 567, 74),
  benchmark("HALO-3", 59480, 88.3, 658, 61),
  benchmark("SKYHOOK", 51260, 86, 773, 52),
  benchmark("CONTRAIL", 43715, 83.4, 892, 44),
  benchmark("UPDRAFT", 35890, 80.9, 1018, 37),
  benchmark("STRATA", 27340, 77.6, 1165, 29),
  benchmark("VAPORTRAIL", 18805, 73.2, 1290, 21),
  benchmark("CLOUD CADET", 9620, 64.8, 1420, 12),
]);

// ---------------------------------------------------------------------------
// In-memory store
// ---------------------------------------------------------------------------
function compareRows(a, b) {
  if (a.score !== b.score) return b.score - a.score;
  if (a.accuracyPct !== b.accuracyPct) return b.accuracyPct - a.accuracyPct;
  if (a.avgReactionMs !== b.avgReactionMs) return a.avgReactionMs - b.avgReactionMs;
  if (a.submittedAt !== b.submittedAt) return a.submittedAt - b.submittedAt;
  return a.sequence - b.sequence;
}

/**
 * Sorted score table: score descending, then higher accuracy, then lower
 * average reaction, then earlier submission. Rows beyond maxEntries are
 * dropped from the bottom.
 */
export function createLeaderboardStore({ seedEntries = [], maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
  const limit = Math.max(1, Math.floor(isNumber(maxEntries) ? maxEntries : DEFAULT_MAX_ENTRIES));
  const rows = [];
  let sequence = 0;

  function insert(entry, submittedAt) {
    const row = {
      playerTag: entry.playerTag,
      score: entry.score,
      accuracyPct: entry.accuracyPct,
      avgReactionMs: entry.avgReactionMs,
      maxCombo: entry.maxCombo,
      tier: entry.tier,
      benchmark: entry.benchmark === true,
      submittedAt,
      sequence: sequence++,
    };
    rows.push(row);
    rows.sort(compareRows);
    if (rows.length > limit) rows.length = limit;
    return row;
  }

  for (const entry of seedEntries) insert(entry, 0);

  return {
    /** Stores an entry. rank is 1-based, or null when the entry fell off the bottom of a full table. */
    submit(entry, nowMs) {
      const row = insert(entry, isNumber(nowMs) ? nowMs : 0);
      const index = rows.indexOf(row);
      return { rank: index >= 0 ? index + 1 : null, total: rows.length };
    },
    top(n = LEADERBOARD_TOP) {
      const count = Math.max(0, Math.floor(isNumber(n) ? n : LEADERBOARD_TOP));
      return rows.slice(0, count).map((row, index) => ({
        rank: index + 1,
        playerTag: row.playerTag,
        score: row.score,
        accuracyPct: row.accuracyPct,
        avgReactionMs: row.avgReactionMs,
        maxCombo: row.maxCombo,
        tier: row.tier,
        benchmark: row.benchmark,
      }));
    },
    size() {
      return rows.length;
    },
  };
}

// ---------------------------------------------------------------------------
// Coach
// ---------------------------------------------------------------------------
export const COACH_DEFAULTS = Object.freeze({ accuracyPct: 50, avgReactionMs: 500, maxCombo: 0, score: 0 });

/**
 * Clamps coach stats to the leaderboard bounds, substitutes neutral defaults
 * for missing or invalid values and derives the tier from the score. Any tier
 * text or other string sent by the client is ignored.
 */
export function sanitizeCoachStats(body) {
  const src = body !== null && typeof body === "object" && !Array.isArray(body) ? body : {};
  const hasAccuracy = isNumber(src.accuracyPct);
  const accuracyPct = roundTenth(clamp(hasAccuracy ? src.accuracyPct : COACH_DEFAULTS.accuracyPct, 0, 100)) + 0;
  let avgReactionMs;
  if (isNumber(src.avgReactionMs)) {
    if (src.avgReactionMs <= 0) avgReactionMs = accuracyPct === 0 ? 0 : MIN_REACTION_MS;
    else avgReactionMs = Math.round(clamp(src.avgReactionMs, MIN_REACTION_MS, MAX_REACTION_MS));
  } else {
    avgReactionMs = hasAccuracy && accuracyPct === 0 ? 0 : COACH_DEFAULTS.avgReactionMs;
  }
  const maxCombo = Math.round(clamp(isNumber(src.maxCombo) ? src.maxCombo : COACH_DEFAULTS.maxCombo, 0, MAX_PLAUSIBLE_COMBO));
  const score = Math.round(clamp(isNumber(src.score) ? src.score : COACH_DEFAULTS.score, 0, MAX_PLAUSIBLE_SCORE));
  return { accuracyPct, avgReactionMs, maxCombo, score, tier: classifyTier(score) };
}

/**
 * Reference ladder for the coach. Above the floor rung, each rung holds the
 * median accuracy, average reaction and peak combo of one scripted reference
 * pilot over 40 simulated gauntlets (seeds 1 to 40), from a first-time
 * visitor (0.2) through a casual player, a regular player and the AI Demo
 * Pilot to an elite pilot (1.0). The figures are engine telemetry, where
 * reaction is the time from target spawn to hit, so they sit well above a
 * bare reflex time. They come from simulation, not from human runs.
 */
export const COACH_LADDER = Object.freeze([
  Object.freeze({ grade: 0, accuracyPct: 50, avgReactionMs: 1800, maxCombo: 10 }),
  Object.freeze({ grade: 0.2, accuracyPct: 79, avgReactionMs: 1240, maxCombo: 28 }),
  Object.freeze({ grade: 0.4, accuracyPct: 86, avgReactionMs: 1000, maxCombo: 36 }),
  Object.freeze({ grade: 0.6, accuracyPct: 92, avgReactionMs: 680, maxCombo: 46 }),
  Object.freeze({ grade: 0.8, accuracyPct: 95, avgReactionMs: 550, maxCombo: 58 }),
  Object.freeze({ grade: 1, accuracyPct: 99, avgReactionMs: 360, maxCombo: 110 }),
]);

/**
 * Places one stat on COACH_LADDER: 0 at or below the floor rung, 1 at or
 * beyond the top rung, linear between neighbouring rungs. key is accuracyPct
 * or maxCombo (higher is better) or avgReactionMs (lower is better).
 */
export function coachGrade(key, value) {
  const floor = COACH_LADDER[0];
  const rising = COACH_LADDER[1][key] > floor[key];
  const reaches = (rung) => (rising ? value >= rung[key] : value <= rung[key]);
  if (!reaches(floor)) return floor.grade;
  for (let i = 1; i < COACH_LADDER.length; i += 1) {
    const upper = COACH_LADDER[i];
    if (reaches(upper)) continue;
    const lower = COACH_LADDER[i - 1];
    return lower.grade + ((value - lower[key]) / (upper[key] - lower[key])) * (upper.grade - lower.grade);
  }
  return 1;
}

/**
 * Which of the three stats sits lowest on COACH_LADDER: accuracy, reaction or
 * combo. Ties go to the first of that order. A run at the top of the ladder
 * in all three is pointed at the combo, the one stat with no ceiling.
 */
export function weakestStat(stats) {
  const s = sanitizeCoachStats(stats);
  const grades = [
    ["accuracy", coachGrade("accuracyPct", s.accuracyPct)],
    ["reaction", s.avgReactionMs === 0 ? 0 : coachGrade("avgReactionMs", s.avgReactionMs)],
    ["combo", coachGrade("maxCombo", s.maxCombo)],
  ];
  let weakest = grades[0];
  for (const grade of grades) {
    if (grade[1] < weakest[1]) weakest = grade;
  }
  return weakest[1] >= 1 ? "combo" : weakest[0];
}

const FALLBACK_ADVICE = Object.freeze({
  accuracy:
    "Accuracy is the stat to fix first, so let the timing ring settle on each cyan orb before you click and leave the red decoys alone.",
  reaction:
    "Reaction time is the stat to fix first, so park the cursor mid-arena between shots and commit the instant a ring appears.",
  combo:
    "Combo is the stat to fix first, so keep the chain alive with a Surge Shard or a core hit every three seconds and save the Dash Shield for shockwaves until the gauge reads 8x OVERDRIVE.",
});

/** Built-in coach: exactly two sentences quoting accuracy, reaction and peak combo. */
export function buildCoachFallback(stats) {
  const s = sanitizeCoachStats(stats);
  const recap = `${s.tier} flight: ${s.accuracyPct}% accuracy, ${s.avgReactionMs} ms average reaction and a peak combo of ${s.maxCombo}.`;
  return `${recap} ${FALLBACK_ADVICE[weakestStat(s)]}`;
}

/**
 * Stats as the model sees them: whole-percent accuracy and reaction rounded to
 * 10 ms. The cache is keyed on the same rounded numbers, so a cached tip
 * always quotes the numbers it was written for.
 */
export function bucketCoachStats(stats) {
  const s = sanitizeCoachStats(stats);
  return {
    accuracyPct: Math.round(s.accuracyPct),
    avgReactionMs: Math.round(s.avgReactionMs / 10) * 10,
    maxCombo: s.maxCombo,
    multiplier: comboMultiplier(s.maxCombo),
    tier: s.tier,
    focus: weakestStat(s),
  };
}

export function coachCacheKey(stats) {
  const b = bucketCoachStats(stats);
  return `${b.accuracyPct}|${b.avgReactionMs}|${b.maxCombo}|${b.tier}`;
}

/** Chat messages for the model. Built only from clamped numbers and the derived tier name. */
export function buildCoachMessages(stats) {
  const b = bucketCoachStats(stats);
  return [
    {
      role: "system",
      content:
        "You are the booth reflex coach for CloudRunner 9: Sky Reflex, a 60-second arcade gauntlet (aim at cyan orbs, dodge crimson beams, break the core). " +
        "Reply with exactly two short sentences of plain text: first recap the run by quoting the accuracy percent, the reaction time in ms and the peak combo, then give one concrete tip for the named focus stat. " +
        "No lists, no emojis, no markdown, no questions.",
    },
    {
      role: "user",
      content:
        `Run stats: accuracy ${b.accuracyPct}%, average reaction ${b.avgReactionMs} ms, peak combo ${b.maxCombo} ` +
        `(multiplier ${b.multiplier}x of 8x), rank tier ${b.tier}. Focus stat: ${b.focus}.`,
    },
  ];
}

function firstSentences(text, count) {
  let seen = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    let end = i + 1;
    while (end < text.length && (text[end] === '"' || text[end] === "'" || text[end] === ")")) end += 1;
    if (end < text.length && text[end] !== " ") continue;
    seen += 1;
    if (seen === count) return text.slice(0, end);
    i = end - 1;
  }
  return text;
}

/**
 * Cleans model output for display: strings only, control characters and
 * markup characters removed, whitespace collapsed, at most the first two
 * sentences, at most 320 characters. Returns "" when nothing usable is left.
 */
export function cleanCoachText(raw) {
  if (typeof raw !== "string") return "";
  let text = raw
    .slice(0, 4000)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/[<>*#`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  text = firstSentences(text, 2);
  if (text.length > MAX_TIP_LENGTH) text = text.slice(0, MAX_TIP_LENGTH).trim();
  return text.length >= 12 ? text : "";
}
