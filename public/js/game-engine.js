/**
 * CloudRunner 9: Sky Reflex - deterministic arena engine.
 *
 * Pure ES module with no host dependencies. The simulation advances in whole
 * ticks (60 per second), every random choice comes from a seeded 32-bit
 * generator and time is always derived from the integer tick counter, so one
 * seed plus one input sequence always produces the same run. Cosmetic effects
 * (particles, shake, hit-stop, sound) live outside this file and read the
 * plain state fields and the event list returned by drainEvents().
 */

// ---------------------------------------------------------------------------
// Arena and clock
// ---------------------------------------------------------------------------
export const ARENA_WIDTH = 1280;
export const ARENA_HEIGHT = 720;
export const TICK_RATE = 60;
export const PHASE_TICKS = 1200;
export const GAUNTLET_TICKS = 3600;
/** advance() never runs more than this many ticks in one call. */
export const MAX_CATCHUP_TICKS = 15;

export const PHASES = Object.freeze([
  Object.freeze({ id: "flick", index: 0, name: "SKY-AIM FLICK", startTick: 0 }),
  Object.freeze({ id: "dodge", index: 1, name: "PULSE DODGE ARENA", startTick: PHASE_TICKS }),
  Object.freeze({ id: "finale", index: 2, name: "TACTICAL OVERDRIVE FINALE", startTick: PHASE_TICKS * 2 }),
]);

// ---------------------------------------------------------------------------
// Combo rules
// ---------------------------------------------------------------------------
/** Every COMBO_STEP streak points raise the multiplier by one. */
export const COMBO_STEP = 3;
export const OVERDRIVE_MULTIPLIER = 8;
/** Streak at which the multiplier reaches 8x OVERDRIVE (21). */
export const OVERDRIVE_STREAK = COMBO_STEP * (OVERDRIVE_MULTIPLIER - 1);
/**
 * Decay rule: when this many ticks pass with no streak-raising action (orb or
 * crit hit, shard pickup, core hit) the streak falls to the floor of the
 * multiplier tier below the current one (a 1x streak falls to 0), a comboDrop
 * event is emitted and the decay timer restarts.
 */
export const COMBO_DECAY_TICKS = 180;

/** Maps a streak to an integer multiplier 1..8; never decreases as streak grows. */
export function comboMultiplier(streak) {
  const s = Number.isFinite(streak) ? Math.max(0, Math.floor(streak)) : 0;
  return Math.min(OVERDRIVE_MULTIPLIER, 1 + Math.floor(s / COMBO_STEP));
}

// ---------------------------------------------------------------------------
// Targets (phase 1 and phase 3)
// ---------------------------------------------------------------------------
/** A target cannot be hit during its first ARM_TICKS ticks. */
export const ARM_TICKS = 6;
/** Smallest reaction the engine can record (ARM_TICKS at 60 ticks per second). */
export const MIN_REACTION_MS = Math.round((ARM_TICKS * 1000) / TICK_RATE);
export const ORB_POINTS = 100;
export const CRIT_MULTIPLIER = 2;
export const DECOY_PENALTY = 150;
/** Flat bonus added to the base when the hit lands in the first 40% of the ring. */
export const TIMING_BONUS_FAST = 25;
/** Flat bonus added to the base when the hit lands in the first 70% of the ring. */
export const TIMING_BONUS_GOOD = 10;
export const TARGET_RADIUS = Object.freeze({ orb: 38, crit: 28, decoy: 40 });
export const MAX_ACTIVE_TARGETS = 5;
export const DECOY_CHANCE = 0.18;
export const CRIT_CHANCE = 0.17;
/** No decoys during the opening ticks of the flick phase, so the first targets teach the rule. */
export const DECOY_FREE_TICKS = 120;

export const FLICK_SPAWN_INTERVAL_START = 40;
export const FLICK_SPAWN_INTERVAL_END = 24;
export const FINALE_SPAWN_INTERVAL_START = 46;
export const FINALE_SPAWN_INTERVAL_END = 30;
const SPAWN_RETRY_TICKS = 6;
const TARGET_LIFETIME = Object.freeze({
  flick: Object.freeze({ orb: [105, 75], crit: [80, 60], decoy: [90, 90] }),
  finale: Object.freeze({ orb: [100, 80], crit: [80, 65], decoy: [90, 90] }),
});
/** Where target centres may spawn and drift, per stage. */
export const TARGET_BOUNDS = Object.freeze({
  flick: Object.freeze({ left: 90, right: ARENA_WIDTH - 90, top: 130, bottom: ARENA_HEIGHT - 90 }),
  finale: Object.freeze({ left: 70, right: ARENA_WIDTH - 70, top: 250, bottom: ARENA_HEIGHT - 70 }),
});
const FINALE_TARGET_SPEED_MIN = 2.5;
const FINALE_TARGET_SPEED_MAX = 5;

// ---------------------------------------------------------------------------
// Cloud-Glider, hazards and shards (phase 2 and phase 3)
// ---------------------------------------------------------------------------
export const GLIDER_RADIUS = 18;
export const GLIDER_START_X = ARENA_WIDTH / 2;
export const GLIDER_START_Y = 520;
/** Per-tick speed when steering with moveX / moveY. */
export const GLIDER_KEY_SPEED = 8;
/** Per-tick speed cap when the glider follows the pointer. */
export const GLIDER_POINTER_SPEED = 11;
/** After a moveX / moveY input the glider ignores the pointer for this many ticks. */
export const KEYBOARD_HOLD_TICKS = 120;
export const GLIDER_HIT_PENALTY = 200;
export const HIT_GRACE_TICKS = 60;
export const DASH_INVULN_TICKS = 30;
export const DASH_COOLDOWN_TICKS = 90;
export const DASH_CLEAR_RADIUS = 240;
export const SHOCKWAVE_CLEAR_POINTS = 150;

export const BEAM_INTERVAL_START = 75;
export const BEAM_INTERVAL_END = 42;
export const BEAM_TELEGRAPH_TICKS = 48;
export const BEAM_ACTIVE_TICKS = 24;
export const BEAM_HALF_WIDTH = 22;
export const LANE_INTERVAL_START = 80;
export const LANE_INTERVAL_END = 52;
export const LANE_TELEGRAPH_TICKS = 50;
export const LANE_ACTIVE_TICKS = 22;
export const LANE_HALF_WIDTH = 26;
/** Clearance a pointer-following glider keeps from a lane it is holding at (see _holdAtLanes). */
export const LANE_HOLD_MARGIN = 2;

export const SHOCKWAVE_INTERVAL = 210;
export const SHOCKWAVE_FIRST_TICK = 150;
export const SHOCKWAVE_SPEED = 4.5;
export const SHOCKWAVE_THICKNESS = 16;
export const SHOCKWAVE_GAP_HALF_ANGLE = 0.55;
export const SHOCKWAVE_MAX_RADIUS = 1500;

export const SHARD_INTERVAL = 45;
export const SHARD_POINTS = 120;
export const SHARD_RADIUS = 16;
export const SHARD_LIFETIME = 330;
export const MAX_ACTIVE_SHARDS = 5;

// ---------------------------------------------------------------------------
// Boss core (phase 3)
// ---------------------------------------------------------------------------
export const CORE_RADIUS = 58;
export const CORE_Y = 140;
export const CORE_SWAY = 280;
export const CORE_SWAY_PERIOD_TICKS = 480;
export const CORE_HIT_POINTS = 20;
export const CORE_BREAK_BONUS = 600;
export const CORE_SHIELD_BASE = 10;
export const CORE_SHIELD_STEP = 5;
/** The core accepts one hit, then re-arms after this many ticks. */
export const CORE_REARM_TICKS = 10;

// ---------------------------------------------------------------------------
// Plausibility ceilings (used by the leaderboard validation)
// ---------------------------------------------------------------------------
function maxSpawns(minInterval) {
  return Math.floor(PHASE_TICKS / minInterval) + 1;
}

function maxCoreBreaks(hits) {
  let breaks = 0;
  let need = CORE_SHIELD_BASE;
  let left = hits;
  while (left >= need) {
    left -= need;
    need += CORE_SHIELD_STEP;
    breaks += 1;
  }
  return breaks;
}

const MAX_TARGET_BASE = CRIT_MULTIPLIER * (ORB_POINTS + TIMING_BONUS_FAST);
const MAX_FLICK_TARGETS = maxSpawns(FLICK_SPAWN_INTERVAL_END);
const MAX_FINALE_TARGETS = maxSpawns(FINALE_SPAWN_INTERVAL_END);
const MAX_SHARDS = maxSpawns(SHARD_INTERVAL);
const MAX_SHOCKWAVES = maxSpawns(SHOCKWAVE_INTERVAL);
const MAX_CORE_HITS = Math.floor(PHASE_TICKS / CORE_REARM_TICKS);

/**
 * Sum of every point award a gauntlet can hand out before the multiplier:
 * each spawn slot scored as a fast crit, every shard, every shockwave clear,
 * every core hit and every core break the tick budget allows.
 */
export const MAX_BASE_POINTS =
  (MAX_FLICK_TARGETS + MAX_FINALE_TARGETS) * MAX_TARGET_BASE +
  MAX_SHARDS * SHARD_POINTS +
  MAX_SHOCKWAVES * SHOCKWAVE_CLEAR_POINTS +
  MAX_CORE_HITS * CORE_HIT_POINTS +
  maxCoreBreaks(MAX_CORE_HITS) * CORE_BREAK_BONUS;

/** No legal run can score more: every award at the 8x multiplier. */
export const MAX_PLAUSIBLE_SCORE = MAX_BASE_POINTS * OVERDRIVE_MULTIPLIER;
/** No legal run can chain more: every streak-raising action the tick budget allows. */
export const MAX_PLAUSIBLE_COMBO = MAX_FLICK_TARGETS + MAX_FINALE_TARGETS + MAX_SHARDS + MAX_CORE_HITS;
/**
 * Ceilings for a run whose accuracy reads 0.0%: points can only come from
 * shards and shockwave clears, plus at most one hit lost to rounding.
 */
export const MAX_ZERO_ACCURACY_SCORE =
  (MAX_SHARDS * SHARD_POINTS + MAX_SHOCKWAVES * SHOCKWAVE_CLEAR_POINTS + MAX_TARGET_BASE) * OVERDRIVE_MULTIPLIER;
export const MAX_ZERO_ACCURACY_COMBO = MAX_SHARDS + 1;

// ---------------------------------------------------------------------------
// Rank tiers
// ---------------------------------------------------------------------------
export const RANK_TIERS = Object.freeze([
  Object.freeze({ name: "MIST", minScore: 0 }),
  Object.freeze({ name: "VAPOR", minScore: 8000 }),
  Object.freeze({ name: "CIRRUS", minScore: 18000 }),
  Object.freeze({ name: "STRATOS", minScore: 32000 }),
  Object.freeze({ name: "SKYWARD", minScore: 50000 }),
  Object.freeze({ name: "ZENITH", minScore: 75000 }),
  Object.freeze({ name: "APEX 9", minScore: 105000 }),
]);

/** Highest tier whose minScore is not above the score (borders are inclusive). */
export function classifyTier(score) {
  const s = Number.isFinite(score) ? score : 0;
  let name = RANK_TIERS[0].name;
  for (const tier of RANK_TIERS) {
    if (s >= tier.minScore) name = tier.name;
  }
  return name;
}

// ---------------------------------------------------------------------------
// Seeded generator and small math helpers
// ---------------------------------------------------------------------------
/** mulberry32: 32-bit seeded generator returning floats in [0, 1). */
export function createRng(seed) {
  let a = (Number.isFinite(seed) ? Math.floor(seed) : 0) >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function finiteOr(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Distance from point (px, py) to the segment (x1, y1)-(x2, y2). */
export function distanceToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSq = dx * dx + dy * dy;
  let t = lengthSq > 0 ? ((px - x1) * dx + (py - y1) * dy) / lengthSq : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
}

/** Smallest signed difference between two angles, in (-PI, PI]. */
export function angleDelta(a, b) {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * True when a circle of the given radius at (px, py) touches the ring of a
 * shockwave. The ring has one open arc (the gap) a glider can slip through.
 */
export function shockwaveTouches(wave, px, py, radius) {
  const d = Math.hypot(px - wave.x, py - wave.y);
  if (Math.abs(d - wave.radius) > wave.thickness / 2 + radius) return false;
  if (wave.gapHalfAngle > 0 && d > radius) {
    const slack = wave.gapHalfAngle - Math.asin(Math.min(1, radius / d));
    if (slack > 0 && Math.abs(angleDelta(Math.atan2(py - wave.y, px - wave.x), wave.gapAngle)) < slack) {
      return false;
    }
  }
  return true;
}

/** True when a circle of the given radius at (px, py) overlaps the beam. */
export function beamTouches(beam, px, py, radius) {
  return distanceToSegment(px, py, beam.x1, beam.y1, beam.x2, beam.y2) < beam.halfWidth + radius;
}

function timingBonus(age, lifetime) {
  if (age <= lifetime * 0.4) return TIMING_BONUS_FAST;
  if (age <= lifetime * 0.7) return TIMING_BONUS_GOOD;
  return 0;
}

function phaseById(id) {
  return PHASES.find((phase) => phase.id === id) || PHASES[0];
}

/** Core hits only feed avgReactionMs when a run has no target hit; each sample is capped. */
const CORE_REACTION_CAP_TICKS = 120;
const MAX_QUEUED_EVENTS = 5000;

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------
/**
 * Fixed-step arena simulation.
 *
 * Input for step() and advance() is a plain object in arena coordinates:
 * { pointerX, pointerY, fire, fireX, fireY, moveX, moveY, dash }. fire and
 * dash are true only on the tick of the press; missing fields mean neutral.
 * fireX / fireY give the place where the press happened. A shot is resolved
 * there, not at pointerX / pointerY, so pointer travel after the press cannot
 * move it. Without fireX / fireY the shot is resolved at the pointer.
 *
 * One hit emits exactly one of `hit` (orb) or `crit` (gold bullseye).
 */
export class GameEngine {
  constructor({ seed = 1, mode = "gauntlet", practicePhase = "flick", autoSpawn = true } = {}) {
    this.seed = (Number.isFinite(seed) ? Math.floor(seed) : 1) >>> 0;
    this.mode = mode === "practice" ? "practice" : "gauntlet";
    this.practicePhase = this.mode === "practice" ? phaseById(practicePhase).id : null;
    /** When false the seeded spawners stay silent (entities are added through the spawn methods). */
    this.autoSpawn = autoSpawn !== false;
    this.totalTicks = this.mode === "practice" ? PHASE_TICKS : GAUNTLET_TICKS;
    this.rng = createRng(this.seed);

    this.tick = 0;
    this.finished = false;
    this.score = 0;
    this.streak = 0;
    this.multiplier = 1;
    this.maxCombo = 0;
    this.overdrive = false;
    this.pointerX = GLIDER_START_X;
    this.pointerY = GLIDER_START_Y;

    this.targets = [];
    this.beams = [];
    this.shockwaves = [];
    this.shards = [];
    this.glider = {
      active: false,
      x: GLIDER_START_X,
      y: GLIDER_START_Y,
      vx: 0,
      vy: 0,
      radius: GLIDER_RADIUS,
      invulnTicks: 0,
      shieldTicks: 0,
      dashCooldown: 0,
    };
    this.core = {
      active: false,
      x: ARENA_WIDTH / 2,
      y: CORE_Y,
      radius: CORE_RADIUS,
      shield: 0,
      shieldMax: 0,
      breaks: 0,
      pulseTick: 0,
      armed: false,
    };

    this.shots = 0;
    this.hits = 0;
    this.crits = 0;
    this.misses = 0;
    this.decoysHit = 0;
    this.targetsExpired = 0;
    this.shardsCollected = 0;
    this.gliderHits = 0;
    this.dashes = 0;
    this.shockwavesCleared = 0;
    this.coreHits = 0;
    this.coreBreaks = 0;

    this._events = [];
    this._nextId = 1;
    this._accumulator = 0;
    this._latchFire = null;
    this._latchDash = false;
    this._lastStreakTick = 0;
    this._keyboardHoldUntil = 0;
    this._reactionTicks = 0;
    this._reactionSamples = 0;
    this._coreReactionTicks = 0;
    this._targetTimer = 0;
    this._beamTimer = 0;
    this._laneTimer = 0;
    this._waveTimer = 0;
    this._shardTimer = 0;

    this._syncDerived();
    this._beginPhase();
    this._syncDerived();
  }

  // ----- public API --------------------------------------------------------

  /** Advances exactly one tick. Returns false (and changes nothing) once the run has finished. */
  step(input) {
    if (this.finished) return false;
    const tick = this.tick;
    const phaseId = this.phaseId;
    const inp = this._readInput(input);
    const usesGlider = phaseId !== "flick";
    const usesTargets = phaseId !== "dodge";

    this._expireEntities(tick);
    if (usesGlider) {
      this._moveGlider(inp, tick);
      if (inp.dash || (phaseId === "dodge" && inp.fire)) this._tryDash();
    }
    if (usesTargets && inp.fire) this._resolveShot(tick, inp.fireX, inp.fireY);
    if (this.autoSpawn) this._runSpawners(phaseId);
    this._updateHazards(tick);
    if (usesGlider) this._collideGlider();
    this._moveTargets();

    if (this.streak > 0 && tick - this._lastStreakTick >= COMBO_DECAY_TICKS) this._decayStreak();

    const glider = this.glider;
    if (glider.invulnTicks > 0) glider.invulnTicks -= 1;
    if (glider.shieldTicks > 0) glider.shieldTicks -= 1;
    if (glider.dashCooldown > 0) glider.dashCooldown -= 1;

    this.tick = tick + 1;
    if (this.tick >= this.totalTicks) {
      this.finished = true;
      this._syncDerived();
      this._emit("finished", ARENA_WIDTH / 2, ARENA_HEIGHT / 2, this.score, "FINAL");
    } else {
      this._syncDerived();
      if (this.mode === "gauntlet" && this.tick % PHASE_TICKS === 0) {
        this._beginPhase();
        this._syncDerived();
      }
    }
    return true;
  }

  /**
   * Fixed-step accumulator: runs the whole ticks contained in elapsedMs, carries
   * the remainder, and never runs more than MAX_CATCHUP_TICKS in one call (the
   * excess is dropped, so a stalled frame loop cannot fast-forward the round).
   * A fire or dash press is latched until a tick consumes it and is applied to
   * the first tick only. A latched fire press keeps the place it was made at
   * (fireX / fireY, or the pointer of the call that carried the press), so a
   * later call with another pointer position cannot move the shot. Returns
   * the number of ticks run.
   */
  advance(elapsedMs, input) {
    if (this.finished) return 0;
    const src = input && typeof input === "object" ? input : {};
    if (src.fire === true) {
      this._latchFire = {
        x: finiteOr(src.fireX, finiteOr(src.pointerX, this.pointerX)),
        y: finiteOr(src.fireY, finiteOr(src.pointerY, this.pointerY)),
      };
    }
    if (src.dash === true) this._latchDash = true;
    const ms = typeof elapsedMs === "number" && Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
    this._accumulator += ms * TICK_RATE;
    let ticks = Math.floor(this._accumulator / 1000 + 1e-9);
    if (ticks <= 0) return 0;
    if (ticks > MAX_CATCHUP_TICKS) {
      ticks = MAX_CATCHUP_TICKS;
      this._accumulator = 0;
    } else {
      this._accumulator = Math.max(0, this._accumulator - ticks * 1000);
    }
    let ran = 0;
    for (let i = 0; i < ticks && !this.finished; i += 1) {
      const shot = i === 0 ? this._latchFire : null;
      this.step({
        ...src,
        fire: shot !== null,
        fireX: shot !== null ? shot.x : undefined,
        fireY: shot !== null ? shot.y : undefined,
        dash: i === 0 && this._latchDash,
      });
      ran += 1;
    }
    this._latchFire = null;
    this._latchDash = false;
    return ran;
  }

  /** Returns the queued events and clears the queue. */
  drainEvents() {
    const events = this._events;
    this._events = [];
    return events;
  }

  getTelemetry() {
    let avgReactionMs = 0;
    if (this._reactionSamples > 0) {
      avgReactionMs = Math.round((this._reactionTicks * 1000) / TICK_RATE / this._reactionSamples);
    } else if (this.coreHits > 0) {
      avgReactionMs = Math.round((this._coreReactionTicks * 1000) / TICK_RATE / this.coreHits);
    }
    return {
      score: this.score,
      accuracyPct: this.shots > 0 ? Math.round((this.hits / this.shots) * 1000) / 10 : 0,
      avgReactionMs,
      maxCombo: this.maxCombo,
      tier: classifyTier(this.score),
      shots: this.shots,
      hits: this.hits,
      crits: this.crits,
      decoysHit: this.decoysHit,
      shardsCollected: this.shardsCollected,
      gliderHits: this.gliderHits,
      coreBreaks: this.coreBreaks,
      mode: this.mode,
      seed: this.seed,
      ticks: this.tick,
      misses: this.misses,
      targetsExpired: this.targetsExpired,
      coreHits: this.coreHits,
      shockwavesCleared: this.shockwavesCleared,
      dashes: this.dashes,
      finished: this.finished,
    };
  }

  /** Plain deep copy of the whole visible state (used by tests and debugging). */
  snapshot() {
    return JSON.parse(
      JSON.stringify({
        tick: this.tick,
        finished: this.finished,
        mode: this.mode,
        seed: this.seed,
        phaseId: this.phaseId,
        phaseTick: this.phaseTick,
        phaseTicksLeft: this.phaseTicksLeft,
        score: this.score,
        streak: this.streak,
        multiplier: this.multiplier,
        maxCombo: this.maxCombo,
        overdrive: this.overdrive,
        pointerX: this.pointerX,
        pointerY: this.pointerY,
        targets: this.targets,
        beams: this.beams,
        shockwaves: this.shockwaves,
        shards: this.shards,
        glider: this.glider,
        core: this.core,
        telemetry: this.getTelemetry(),
      }),
    );
  }

  /** Adds a target. kind is orb, crit or decoy. Returns the target object. */
  spawnTarget({ kind = "orb", x = ARENA_WIDTH / 2, y = ARENA_HEIGHT / 2, radius, lifetime = 90, vx = 0, vy = 0 } = {}) {
    const safeKind = kind === "crit" || kind === "decoy" ? kind : "orb";
    const target = {
      id: this._nextId++,
      kind: safeKind,
      x,
      y,
      vx,
      vy,
      radius: finiteOr(radius, TARGET_RADIUS[safeKind]),
      spawnTick: this.tick,
      lifetime: Math.max(1, Math.floor(lifetime)),
    };
    this.targets.push(target);
    this._emit("targetSpawn", target.x, target.y, 0, "", { id: target.id, kind: target.kind });
    return target;
  }

  /** Adds a beam hazard along a segment. It is harmless for telegraphTicks, then active for activeTicks. */
  spawnBeam({
    x1 = 0,
    y1 = ARENA_HEIGHT / 2,
    x2 = ARENA_WIDTH,
    y2 = ARENA_HEIGHT / 2,
    halfWidth = BEAM_HALF_WIDTH,
    telegraphTicks = BEAM_TELEGRAPH_TICKS,
    activeTicks = BEAM_ACTIVE_TICKS,
    kind = "beam",
  } = {}) {
    const beam = {
      id: this._nextId++,
      kind: kind === "lane" ? "lane" : "beam",
      x1,
      y1,
      x2,
      y2,
      halfWidth,
      spawnTick: this.tick,
      telegraphTicks: Math.max(0, Math.floor(telegraphTicks)),
      activeTicks: Math.max(1, Math.floor(activeTicks)),
      active: false,
      ticksToActive: Math.max(0, Math.floor(telegraphTicks)),
    };
    this.beams.push(beam);
    this._emit("beamSpawn", (x1 + x2) / 2, (y1 + y2) / 2, 0, "", { id: beam.id, kind: beam.kind });
    return beam;
  }

  /** Adds an expanding ring hazard with one open arc centred on gapAngle. */
  spawnShockwave({
    x = ARENA_WIDTH / 2,
    y = ARENA_HEIGHT / 2,
    radius = 0,
    speed = SHOCKWAVE_SPEED,
    thickness = SHOCKWAVE_THICKNESS,
    gapAngle = 0,
    gapHalfAngle = SHOCKWAVE_GAP_HALF_ANGLE,
    maxRadius = SHOCKWAVE_MAX_RADIUS,
  } = {}) {
    const wave = { id: this._nextId++, x, y, radius, speed, thickness, gapAngle, gapHalfAngle, maxRadius, spawnTick: this.tick };
    this.shockwaves.push(wave);
    this._emit("shockwaveSpawn", x, y, 0, "", { id: wave.id });
    return wave;
  }

  /** Adds a Surge Shard pickup. */
  spawnShard({ x = ARENA_WIDTH / 2, y = ARENA_HEIGHT / 2, radius = SHARD_RADIUS, lifetime = SHARD_LIFETIME } = {}) {
    const shard = { id: this._nextId++, x, y, radius, spawnTick: this.tick, lifetime: Math.max(1, Math.floor(lifetime)) };
    this.shards.push(shard);
    this._emit("shardSpawn", x, y, 0, "", { id: shard.id });
    return shard;
  }

  // ----- internals ---------------------------------------------------------

  _emit(type, x, y, points, label, extra) {
    if (this._events.length >= MAX_QUEUED_EVENTS) this._events.splice(0, 1000);
    this._events.push({ type, tick: this.tick, x, y, points, label, ...extra });
  }

  _phaseAt(tick) {
    if (this.mode === "practice") return phaseById(this.practicePhase);
    return PHASES[Math.min(PHASES.length - 1, Math.floor(tick / PHASE_TICKS))];
  }

  _syncDerived() {
    const phase = this._phaseAt(Math.min(this.tick, this.totalTicks - 1));
    this.phaseIndex = phase.index;
    this.phaseId = phase.id;
    this.phaseName = phase.name;
    this.phaseTick = this.mode === "practice" ? this.tick : this.tick - phase.startTick;
    this.phaseTicksLeft = Math.max(0, PHASE_TICKS - this.phaseTick);
    this.phaseTimeLeftS = this.phaseTicksLeft / TICK_RATE;
    this.ticksLeft = Math.max(0, this.totalTicks - this.tick);
    this.timeS = this.tick / TICK_RATE;
    this.timeLeftS = this.ticksLeft / TICK_RATE;
    this.glider.active = phase.id !== "flick";
    this.core.armed = this.core.active && this.tick - this.core.pulseTick >= CORE_REARM_TICKS;
  }

  _beginPhase() {
    this.targets = [];
    this.beams = [];
    this.shockwaves = [];
    this.shards = [];
    this._targetTimer = 20;
    this._beamTimer = 50;
    this._laneTimer = 70;
    this._waveTimer = SHOCKWAVE_FIRST_TICK;
    this._shardTimer = 30;
    const core = this.core;
    core.active = this.phaseId === "finale";
    core.x = ARENA_WIDTH / 2;
    core.shieldMax = core.active ? CORE_SHIELD_BASE : 0;
    core.shield = core.shieldMax;
    core.pulseTick = this.tick;
    core.armed = false;
    this._emit("phaseStart", ARENA_WIDTH / 2, ARENA_HEIGHT / 2, 0, this.phaseName, {
      phaseId: this.phaseId,
      phaseIndex: this.phaseIndex,
    });
  }

  _readInput(input) {
    const src = input && typeof input === "object" ? input : {};
    this.pointerX = clamp(finiteOr(src.pointerX, this.pointerX), 0, ARENA_WIDTH);
    this.pointerY = clamp(finiteOr(src.pointerY, this.pointerY), 0, ARENA_HEIGHT);
    let moveX = clamp(finiteOr(src.moveX, 0), -1, 1);
    let moveY = clamp(finiteOr(src.moveY, 0), -1, 1);
    const length = Math.hypot(moveX, moveY);
    if (length > 1) {
      moveX /= length;
      moveY /= length;
    }
    return {
      fire: src.fire === true,
      fireX: clamp(finiteOr(src.fireX, this.pointerX), 0, ARENA_WIDTH),
      fireY: clamp(finiteOr(src.fireY, this.pointerY), 0, ARENA_HEIGHT),
      dash: src.dash === true,
      moveX,
      moveY,
    };
  }

  _addScore(points) {
    const before = this.score;
    this.score = Math.max(0, before + points);
    return this.score - before;
  }

  _raiseStreak(x, y) {
    const before = this.multiplier;
    this.streak += 1;
    if (this.streak > this.maxCombo) this.maxCombo = this.streak;
    this._lastStreakTick = this.tick;
    this.multiplier = comboMultiplier(this.streak);
    this.overdrive = this.multiplier >= OVERDRIVE_MULTIPLIER;
    if (this.multiplier > before) {
      this._emit("comboUp", x, y, 0, `${this.multiplier}x`, { multiplier: this.multiplier, streak: this.streak });
      if (this.overdrive) {
        this._emit("overdrive", x, y, 0, `${OVERDRIVE_MULTIPLIER}x OVERDRIVE`, {
          multiplier: this.multiplier,
          streak: this.streak,
        });
      }
    }
  }

  _setStreak(value, reason, x, y, label) {
    if (this.streak === value) return;
    const from = this.streak;
    this.streak = value;
    this.multiplier = comboMultiplier(value);
    this.overdrive = this.multiplier >= OVERDRIVE_MULTIPLIER;
    this._emit("comboDrop", x, y, 0, label, { reason, from, to: value, multiplier: this.multiplier });
  }

  _resetStreak(reason, x, y) {
    this._setStreak(0, reason, x, y, "COMBO LOST");
  }

  _decayStreak() {
    const tier = comboMultiplier(this.streak);
    const floor = tier > 1 ? (tier - 2) * COMBO_STEP : 0;
    this._lastStreakTick = this.tick;
    this._setStreak(floor, "decay", ARENA_WIDTH / 2, ARENA_HEIGHT - 60, "COMBO FADING");
  }

  _expireEntities(tick) {
    if (this.targets.length > 0) {
      const kept = [];
      for (const target of this.targets) {
        if (tick - target.spawnTick < target.lifetime) {
          kept.push(target);
          continue;
        }
        this.targetsExpired += 1;
        this._emit("targetExpired", target.x, target.y, 0, "", { id: target.id, kind: target.kind });
        if (target.kind !== "decoy") this._resetStreak("expired", target.x, target.y);
      }
      this.targets = kept;
    }
    if (this.shards.length > 0) {
      this.shards = this.shards.filter((shard) => tick - shard.spawnTick < shard.lifetime);
    }
  }

  _moveGlider(inp, tick) {
    const glider = this.glider;
    const fromX = glider.x;
    const fromY = glider.y;
    if (inp.moveX !== 0 || inp.moveY !== 0) {
      glider.x += inp.moveX * GLIDER_KEY_SPEED;
      glider.y += inp.moveY * GLIDER_KEY_SPEED;
      this._keyboardHoldUntil = tick + KEYBOARD_HOLD_TICKS;
    } else if (tick >= this._keyboardHoldUntil) {
      const dx = this.pointerX - glider.x;
      const dy = this.pointerY - glider.y;
      const distance = Math.hypot(dx, dy);
      if (distance > 0) {
        const stride = Math.min(distance, GLIDER_POINTER_SPEED);
        let toX = glider.x + (dx / distance) * stride;
        let toY = glider.y + (dy / distance) * stride;
        if (this.phaseId === "finale") [toX, toY] = this._holdAtLanes(fromX, fromY, toX, toY);
        glider.x = toX;
        glider.y = toY;
      }
    }
    glider.x = clamp(glider.x, glider.radius, ARENA_WIDTH - glider.radius);
    glider.y = clamp(glider.y, glider.radius, ARENA_HEIGHT - glider.radius);
    glider.vx = glider.x - fromX;
    glider.vy = glider.y - fromY;
  }

  /**
   * Finale rule for a glider that follows the pointer. The pointer is also
   * the gun there, so the glider trails every shot across the arena. It holds
   * at the edge of a lane (telegraphed or active) instead of flying into it
   * and slides along that edge. A lane that spawns on top of the glider can be
   * left in any direction, and steering with moveX / moveY is never held back.
   * Returns the position the glider may move to.
   */
  _holdAtLanes(fromX, fromY, toX, toY) {
    const reach = this.glider.radius + LANE_HOLD_MARGIN;
    const lanes = this.beams.filter((beam) => beam.kind === "lane" && !beamTouches(beam, fromX, fromY, reach));
    if (lanes.length === 0) return [toX, toY];
    const enters = (x, y) => lanes.some((beam) => beamTouches(beam, x, y, reach));
    if (!enters(toX, toY)) return [toX, toY];
    if (!enters(toX, fromY)) return [toX, fromY];
    if (!enters(fromX, toY)) return [fromX, toY];
    return [fromX, fromY];
  }

  _tryDash() {
    const glider = this.glider;
    if (glider.dashCooldown > 0) return false;
    glider.invulnTicks = Math.max(glider.invulnTicks, DASH_INVULN_TICKS);
    glider.shieldTicks = DASH_INVULN_TICKS;
    glider.dashCooldown = DASH_COOLDOWN_TICKS;
    this.dashes += 1;
    this._emit("dash", glider.x, glider.y, 0, "DASH SHIELD", { radius: DASH_CLEAR_RADIUS });
    const kept = [];
    for (const wave of this.shockwaves) {
      const distance = Math.hypot(glider.x - wave.x, glider.y - wave.y);
      if (Math.abs(distance - wave.radius) > DASH_CLEAR_RADIUS) {
        kept.push(wave);
        continue;
      }
      const points = this._addScore(SHOCKWAVE_CLEAR_POINTS * this.multiplier);
      this.shockwavesCleared += 1;
      const scale = distance > 0 ? wave.radius / distance : 0;
      this._emit(
        "shockwaveCleared",
        wave.x + (glider.x - wave.x) * scale,
        wave.y + (glider.y - wave.y) * scale,
        points,
        `+${points} CLEARED`,
        { id: wave.id, waveX: wave.x, waveY: wave.y, radius: wave.radius },
      );
    }
    this.shockwaves = kept;
    return true;
  }

  /** Resolves one shot at (px, py), the place where the press happened. */
  _resolveShot(tick, px, py) {
    let best = null;
    let bestDistance = Infinity;
    for (const target of this.targets) {
      if (tick - target.spawnTick < ARM_TICKS) continue;
      const distance = Math.hypot(px - target.x, py - target.y);
      if (distance <= target.radius && distance < bestDistance) {
        best = target;
        bestDistance = distance;
      }
    }
    if (best) {
      this.shots += 1;
      this.targets = this.targets.filter((target) => target !== best);
      if (best.kind === "decoy") {
        const points = this._addScore(-DECOY_PENALTY);
        this.decoysHit += 1;
        this._emit("decoyHit", best.x, best.y, points, `-${DECOY_PENALTY} DECOY`, { id: best.id, kind: best.kind });
        this._resetStreak("decoy", best.x, best.y);
        return;
      }
      const age = tick - best.spawnTick;
      const multiplier = comboMultiplier(this.streak);
      const kindMultiplier = best.kind === "crit" ? CRIT_MULTIPLIER : 1;
      const bonus = timingBonus(age, best.lifetime);
      const points = this._addScore(kindMultiplier * (ORB_POINTS + bonus) * multiplier);
      const reactionMs = Math.round((age * 1000) / TICK_RATE);
      this.hits += 1;
      this._reactionTicks += age;
      this._reactionSamples += 1;
      const extra = { id: best.id, kind: best.kind, multiplier, reactionMs, timingBonus: bonus };
      if (best.kind === "crit") {
        this.crits += 1;
        this._emit("crit", best.x, best.y, points, `+${points} CRIT!`, extra);
      } else {
        this._emit("hit", best.x, best.y, points, `+${points}`, extra);
      }
      this._raiseStreak(best.x, best.y);
      return;
    }

    const core = this.core;
    if (core.active && Math.hypot(px - core.x, py - core.y) <= core.radius) {
      if (tick - core.pulseTick < CORE_REARM_TICKS) {
        // The core is still re-arming: the shot is absorbed and counts for nothing.
        this._emit("coreAbsorb", px, py, 0, "");
        return;
      }
      this._hitCore(tick, px, py);
      return;
    }

    this.shots += 1;
    this.misses += 1;
    this._emit("miss", px, py, 0, "MISS");
    this._resetStreak("miss", px, py);
  }

  _hitCore(tick, px, py) {
    const core = this.core;
    this.shots += 1;
    this.hits += 1;
    this.coreHits += 1;
    this._coreReactionTicks += Math.min(tick - core.pulseTick, CORE_REACTION_CAP_TICKS);
    core.pulseTick = tick;
    core.shield -= 1;
    const points = this._addScore(CORE_HIT_POINTS * comboMultiplier(this.streak));
    this._emit("coreDamaged", px, py, points, `+${points}`, { shield: core.shield, shieldMax: core.shieldMax });
    this._raiseStreak(core.x, core.y);
    if (core.shield <= 0) {
      const bonus = this._addScore(CORE_BREAK_BONUS * this.multiplier);
      this.coreBreaks += 1;
      core.breaks += 1;
      core.shieldMax += CORE_SHIELD_STEP;
      core.shield = core.shieldMax;
      this._emit("coreShieldBreak", core.x, core.y, bonus, `+${bonus} CORE BREAK!`, {
        breaks: core.breaks,
        shieldMax: core.shieldMax,
        multiplier: this.multiplier,
      });
    }
  }

  _runSpawners(phaseId) {
    const progress = clamp(this.phaseTick / PHASE_TICKS, 0, 1);
    if (phaseId === "flick" || phaseId === "finale") {
      this._targetTimer -= 1;
      if (this._targetTimer <= 0) {
        if (this.targets.length >= MAX_ACTIVE_TARGETS) {
          this._targetTimer = SPAWN_RETRY_TICKS;
        } else {
          this._spawnSeededTarget(phaseId, progress);
          this._targetTimer =
            phaseId === "flick"
              ? Math.round(lerp(FLICK_SPAWN_INTERVAL_START, FLICK_SPAWN_INTERVAL_END, progress))
              : Math.round(lerp(FINALE_SPAWN_INTERVAL_START, FINALE_SPAWN_INTERVAL_END, progress));
        }
      }
    }
    if (phaseId === "dodge") {
      this._beamTimer -= 1;
      if (this._beamTimer <= 0) {
        this._spawnAimedBeams(progress);
        this._beamTimer = Math.round(lerp(BEAM_INTERVAL_START, BEAM_INTERVAL_END, progress));
      }
      this._waveTimer -= 1;
      if (this._waveTimer <= 0) {
        this._spawnSeededShockwave();
        this._waveTimer = SHOCKWAVE_INTERVAL;
      }
      this._shardTimer -= 1;
      if (this._shardTimer <= 0) {
        if (this.shards.length >= MAX_ACTIVE_SHARDS) {
          this._shardTimer = SPAWN_RETRY_TICKS;
        } else {
          this.spawnShard({
            x: Math.round(lerp(70, ARENA_WIDTH - 70, this.rng())),
            y: Math.round(lerp(110, ARENA_HEIGHT - 70, this.rng())),
          });
          this._shardTimer = SHARD_INTERVAL;
        }
      }
    }
    if (phaseId === "finale") {
      this._laneTimer -= 1;
      if (this._laneTimer <= 0) {
        this._spawnLane();
        this._laneTimer = Math.round(lerp(LANE_INTERVAL_START, LANE_INTERVAL_END, progress));
      }
    }
  }

  _spawnSeededTarget(phaseId, progress) {
    const roll = this.rng();
    let kind = roll < DECOY_CHANCE ? "decoy" : roll < DECOY_CHANCE + CRIT_CHANCE ? "crit" : "orb";
    if (kind === "decoy" && phaseId === "flick" && this.phaseTick < DECOY_FREE_TICKS) kind = "orb";
    const radius = TARGET_RADIUS[kind];
    const [lifeStart, lifeEnd] = TARGET_LIFETIME[phaseId][kind];
    const bounds = TARGET_BOUNDS[phaseId];
    let x = 0;
    let y = 0;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      x = Math.round(lerp(bounds.left, bounds.right, this.rng()));
      y = Math.round(lerp(bounds.top, bounds.bottom, this.rng()));
      let free = true;
      for (const other of this.targets) {
        if (Math.hypot(other.x - x, other.y - y) < other.radius + radius + 24) {
          free = false;
          break;
        }
      }
      if (free) break;
    }
    let vx = 0;
    let vy = 0;
    if (phaseId === "finale") {
      const angle = this.rng() * Math.PI * 2;
      const speed = lerp(FINALE_TARGET_SPEED_MIN, FINALE_TARGET_SPEED_MAX, this.rng());
      vx = Math.cos(angle) * speed;
      vy = Math.sin(angle) * speed;
    }
    this.spawnTarget({ kind, x, y, radius, lifetime: Math.round(lerp(lifeStart, lifeEnd, progress)), vx, vy });
  }

  _addBeamThrough(cx, cy, angle) {
    const reach = 1600;
    const dx = Math.cos(angle) * reach;
    const dy = Math.sin(angle) * reach;
    this.spawnBeam({ x1: cx - dx, y1: cy - dy, x2: cx + dx, y2: cy + dy });
  }

  _spawnAimedBeams(progress) {
    const glider = this.glider;
    const cx = clamp(glider.x + (this.rng() - 0.5) * 120, 0, ARENA_WIDTH);
    const cy = clamp(glider.y + (this.rng() - 0.5) * 120, 0, ARENA_HEIGHT);
    const angle = this.rng() * Math.PI;
    const cross = this.rng() < 0.35;
    this._addBeamThrough(cx, cy, angle);
    if (cross && progress > 0.5) this._addBeamThrough(cx, cy, angle + Math.PI / 2);
  }

  _spawnLane() {
    const glider = this.glider;
    const horizontal = this.rng() < 0.5;
    const jitter = (this.rng() - 0.5) * 60;
    const lane = { halfWidth: LANE_HALF_WIDTH, telegraphTicks: LANE_TELEGRAPH_TICKS, activeTicks: LANE_ACTIVE_TICKS, kind: "lane" };
    if (horizontal) {
      const y = clamp(glider.y + jitter, LANE_HALF_WIDTH, ARENA_HEIGHT - LANE_HALF_WIDTH);
      this.spawnBeam({ ...lane, x1: 0, y1: y, x2: ARENA_WIDTH, y2: y });
    } else {
      const x = clamp(glider.x + jitter, LANE_HALF_WIDTH, ARENA_WIDTH - LANE_HALF_WIDTH);
      this.spawnBeam({ ...lane, x1: x, y1: 0, x2: x, y2: ARENA_HEIGHT });
    }
  }

  _spawnSeededShockwave() {
    const glider = this.glider;
    let x = 0;
    let y = 0;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      x = Math.round(lerp(100, ARENA_WIDTH - 100, this.rng()));
      y = Math.round(lerp(100, ARENA_HEIGHT - 100, this.rng()));
      if (Math.hypot(x - glider.x, y - glider.y) >= 320) break;
    }
    this.spawnShockwave({ x, y, gapAngle: this.rng() * Math.PI * 2 - Math.PI });
  }

  _updateHazards(tick) {
    if (this.beams.length > 0) {
      const kept = [];
      for (const beam of this.beams) {
        const age = tick - beam.spawnTick;
        if (age >= beam.telegraphTicks + beam.activeTicks) continue;
        const active = age >= beam.telegraphTicks;
        if (active && !beam.active) {
          this._emit("beamActive", (beam.x1 + beam.x2) / 2, (beam.y1 + beam.y2) / 2, 0, "", { id: beam.id, kind: beam.kind });
        }
        beam.active = active;
        beam.ticksToActive = Math.max(0, beam.telegraphTicks - age);
        kept.push(beam);
      }
      this.beams = kept;
    }
    if (this.shockwaves.length > 0) {
      const kept = [];
      for (const wave of this.shockwaves) {
        wave.radius += wave.speed;
        if (wave.radius <= wave.maxRadius) kept.push(wave);
      }
      this.shockwaves = kept;
    }
  }

  _collideGlider() {
    const glider = this.glider;
    if (this.shards.length > 0) {
      const kept = [];
      for (const shard of this.shards) {
        if (Math.hypot(shard.x - glider.x, shard.y - glider.y) > shard.radius + glider.radius) {
          kept.push(shard);
          continue;
        }
        const points = this._addScore(SHARD_POINTS * this.multiplier);
        this.shardsCollected += 1;
        this._emit("shardCollected", shard.x, shard.y, points, `+${points}`, { id: shard.id });
        this._raiseStreak(shard.x, shard.y);
      }
      this.shards = kept;
    }
    if (glider.invulnTicks > 0) return;
    let hazard = null;
    for (const beam of this.beams) {
      if (beam.active && beamTouches(beam, glider.x, glider.y, glider.radius)) {
        hazard = beam.kind;
        break;
      }
    }
    if (!hazard) {
      for (const wave of this.shockwaves) {
        if (shockwaveTouches(wave, glider.x, glider.y, glider.radius)) {
          hazard = "shockwave";
          break;
        }
      }
    }
    if (!hazard) return;
    const points = this._addScore(-GLIDER_HIT_PENALTY);
    this.gliderHits += 1;
    glider.invulnTicks = HIT_GRACE_TICKS;
    this._emit("gliderHit", glider.x, glider.y, points, `-${GLIDER_HIT_PENALTY}`, { hazard });
    this._resetStreak("gliderHit", glider.x, glider.y);
  }

  /** Moves drifting targets and the core to where they will be on the next tick. */
  _moveTargets() {
    const bounds = TARGET_BOUNDS[this.phaseId] || TARGET_BOUNDS.flick;
    for (const target of this.targets) {
      if (target.vx === 0 && target.vy === 0) continue;
      target.x += target.vx;
      target.y += target.vy;
      if (target.x < bounds.left || target.x > bounds.right) {
        target.vx = -target.vx;
        target.x = clamp(target.x, bounds.left, bounds.right);
      }
      if (target.y < bounds.top || target.y > bounds.bottom) {
        target.vy = -target.vy;
        target.y = clamp(target.y, bounds.top, bounds.bottom);
      }
    }
    const core = this.core;
    if (core.active) {
      const phaseTick = this.phaseTick + 1;
      core.x = ARENA_WIDTH / 2 + CORE_SWAY * Math.sin((phaseTick * Math.PI * 2) / CORE_SWAY_PERIOD_TICKS);
    }
  }
}
