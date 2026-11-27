/**
 * CloudRunner 9: Sky Reflex - mutable state of one Worker isolate.
 *
 * The leaderboard, the coach tip cache, the model call budget and the
 * submission throttle live in the memory of the isolate that runs the Worker. They sit in this module so that
 * worker/index.js exports nothing but its default fetch handler, and so that
 * the unit tests can restore a clean state between cases.
 */
import { SEED_LEADERBOARD, createLeaderboardStore } from "../public/js/leaderboard-core.js";

export const DEFAULT_AI_TIMEOUT_MS = 4000;

function freshState(aiTimeoutMs = DEFAULT_AI_TIMEOUT_MS) {
  return {
    store: createLeaderboardStore({ seedEntries: SEED_LEADERBOARD }),
    coachCache: new Map(),
    aiCallTimes: [],
    submitTimes: new Map(),
    aiTimeoutMs,
  };
}

/** The one state object of this isolate. worker/index.js reads and mutates its fields. */
export const state = freshState();

/** Test-only: restores the seeded leaderboard and clears the coach cache, the model budget and the throttle. */
export function resetForTests({ aiTimeoutMs } = {}) {
  const timeout = typeof aiTimeoutMs === "number" && aiTimeoutMs > 0 ? aiTimeoutMs : DEFAULT_AI_TIMEOUT_MS;
  Object.assign(state, freshState(timeout));
}
