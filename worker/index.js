/**
 * CloudRunner 9: Sky Reflex - Cloudflare Worker.
 *
 * Serves the static game from the ASSETS binding and three small JSON routes:
 * GET /health, GET and POST /api/leaderboard, POST /api/coach-recap.
 * The leaderboard lives in the memory of this isolate only (see ./state.js).
 * This module exports only the default fetch handler.
 */
import {
  LEADERBOARD_TOP,
  buildCoachFallback,
  buildCoachMessages,
  cleanCoachText,
  coachCacheKey,
  sanitizeCoachStats,
  validateSubmission,
} from "../public/js/leaderboard-core.js";
import { state } from "./state.js";

const SERVICE = "cloudrunner-c9";
const GAME = "CloudRunner 9: Sky Reflex";
const AI_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_BODY_BYTES = 2048;
const AI_BUDGET_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;
const AI_CACHE_LIMIT = 200;
/** Accepted leaderboard rows per address inside one SUBMIT_WINDOW_MS. */
const SUBMIT_LIMIT = 8;
const SUBMIT_WINDOW_MS = 60 * 1000;
const SUBMIT_ADDRESS_LIMIT = 2000;
const TIMED_OUT = Symbol("timed-out");
const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'";

function jsonResp(data, status = 200, extraHeaders = {}) {
  const body = status === 204 ? null : JSON.stringify(data, null, 2);
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function methodNotAllowed(req, allow) {
  if (req.method === "OPTIONS") return jsonResp(null, 204, { Allow: allow });
  return jsonResp({ ok: false, error: "Method not allowed" }, 405, { Allow: allow });
}

/** Reads at most `limit` bytes of the request body. Never throws. */
async function readLimitedText(req, limit) {
  try {
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > limit) return { tooLarge: true, text: "" };
    if (!req.body) return { tooLarge: false, text: "" };
    const reader = req.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        try {
          await reader.cancel();
        } catch {
          // the stream is already closed
        }
        return { tooLarge: true, text: "" };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { tooLarge: false, text: new TextDecoder().decode(bytes) };
  } catch {
    return { tooLarge: false, text: "" };
  }
}

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, value: null };
  }
}

function leaderboardPayload() {
  return { leaderboard: state.store.top(LEADERBOARD_TOP), total: state.store.size() };
}

/**
 * Per-address throttle for leaderboard rows, counted in this isolate. Books
 * the row and returns 0 when it may be stored, otherwise returns the seconds
 * to wait. The address is the CF-Connecting-IP header that Cloudflare sets on
 * every request. A request without it (only possible outside Cloudflare, as
 * in the unit tests) is not throttled.
 */
function submitWaitSeconds(req, now) {
  const address = req.headers.get("cf-connecting-ip");
  if (!address) return 0;
  const recent = (state.submitTimes.get(address) || []).filter((time) => now - time < SUBMIT_WINDOW_MS);
  state.submitTimes.delete(address);
  if (recent.length >= SUBMIT_LIMIT) {
    state.submitTimes.set(address, recent);
    return Math.max(1, Math.ceil((recent[0] + SUBMIT_WINDOW_MS - now) / 1000));
  }
  recent.push(now);
  if (state.submitTimes.size >= SUBMIT_ADDRESS_LIMIT) state.submitTimes.delete(state.submitTimes.keys().next().value);
  state.submitTimes.set(address, recent);
  return 0;
}

async function handleLeaderboard(req) {
  if (req.method === "GET" || req.method === "HEAD") {
    return jsonResp({ ok: true, ...leaderboardPayload() });
  }
  if (req.method !== "POST") return methodNotAllowed(req, "GET, HEAD, POST, OPTIONS");
  const body = await readLimitedText(req, MAX_BODY_BYTES);
  if (body.tooLarge) return jsonResp({ ok: false, error: "Payload too large" }, 413);
  const parsed = parseJson(body.text);
  if (!parsed.ok) return jsonResp({ ok: false, error: "Invalid JSON" }, 400);
  const result = validateSubmission(parsed.value);
  if (!result.ok) return jsonResp({ ok: false, error: "Invalid submission", reason: result.error }, 400);
  const now = Date.now();
  const waitSeconds = submitWaitSeconds(req, now);
  if (waitSeconds > 0) {
    return jsonResp({ ok: false, error: "Too many submissions", retryAfterSeconds: waitSeconds }, 429, { "Retry-After": String(waitSeconds) });
  }
  const placed = state.store.submit(result.entry, now);
  return jsonResp({ ok: true, rank: placed.rank, total: placed.total, entry: result.entry, leaderboard: state.store.top(LEADERBOARD_TOP) });
}

async function askModel(env, stats) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), state.aiTimeoutMs);
  });
  const call = Promise.resolve().then(() =>
    env.AI.run(AI_MODEL, { messages: buildCoachMessages(stats), max_tokens: 90, temperature: 0.4 }),
  );
  call.catch(() => {});
  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function handleCoach(req, env) {
  if (req.method !== "POST") return methodNotAllowed(req, "POST, OPTIONS");
  const body = await readLimitedText(req, MAX_BODY_BYTES);
  const parsed = body.tooLarge ? { ok: false, value: null } : parseJson(body.text);
  const stats = sanitizeCoachStats(parsed.ok ? parsed.value : null);
  const fallback = (fallbackReason) =>
    jsonResp({ ok: true, tip: buildCoachFallback(stats), source: "coach-fallback", fallbackReason, stats });

  if (!env || !env.AI || typeof env.AI.run !== "function") return fallback("no_binding");

  const key = coachCacheKey(stats);
  const cached = state.coachCache.get(key);
  if (cached) return jsonResp({ ok: true, tip: cached, source: "workers-ai", cached: true, stats });

  const now = Date.now();
  state.aiCallTimes = state.aiCallTimes.filter((time) => now - time < HOUR_MS);
  if (state.aiCallTimes.length >= AI_BUDGET_PER_HOUR) return fallback("ai_budget");
  state.aiCallTimes.push(now);

  let result;
  try {
    result = await askModel(env, stats);
  } catch (error) {
    // The cause goes to the Worker log only. The response never carries upstream error text.
    console.warn("coach-recap: Workers AI call failed:", String(error && error.message ? error.message : error).slice(0, 300));
    return fallback("ai_error");
  }
  if (result === TIMED_OUT) return fallback("ai_timeout");
  const tip = cleanCoachText(result?.choices?.[0]?.message?.content || result?.response);
  if (!tip) return fallback("ai_empty");

  if (state.coachCache.size >= AI_CACHE_LIMIT) state.coachCache.delete(state.coachCache.keys().next().value);
  state.coachCache.set(key, tip);
  return jsonResp({ ok: true, tip, source: "workers-ai", cached: false, stats });
}

async function serveAsset(req, env, url) {
  if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") {
    return jsonResp({ ok: false, error: "Not found" }, 404);
  }
  const assetUrl = new URL(req.url);
  if (url.pathname === "/") assetUrl.pathname = "/index.html";
  const res = await env.ASSETS.fetch(new Request(assetUrl.toString(), req));
  const type = res.headers.get("content-type") || "";
  if (!type.toLowerCase().includes("text/html")) return res;
  const html = new Response(res.body, res);
  html.headers.set("Content-Security-Policy", HTML_CSP);
  html.headers.set("X-Content-Type-Options", "nosniff");
  return html;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      if (path === "/health") {
        if (req.method !== "GET" && req.method !== "HEAD") return methodNotAllowed(req, "GET, HEAD, OPTIONS");
        return jsonResp({ ok: true, service: SERVICE, game: GAME, leaderboardSize: state.store.size() });
      }
      if (path === "/api/leaderboard") return await handleLeaderboard(req);
      if (path === "/api/coach-recap") return await handleCoach(req, env);
      if (path === "/api" || path.startsWith("/api/")) return jsonResp({ ok: false, error: "Not found" }, 404);
      return await serveAsset(req, env, url);
    } catch {
      if (path === "/api/coach-recap" && req.method === "POST") {
        const stats = sanitizeCoachStats(null);
        return jsonResp({ ok: true, tip: buildCoachFallback(stats), source: "coach-fallback", fallbackReason: "ai_error", stats });
      }
      return jsonResp({ ok: false, error: "Internal error" }, 500);
    }
  },
};
