/**
 * CloudRunner 9: Sky Reflex - AI Demo Pilot.
 *
 * A scripted heuristic autopilot, not a learned model. It reads the public
 * engine state once per tick and answers with the same plain input object a
 * human produces: it sweeps a virtual pointer toward the best armed target
 * after a human-like reaction delay, prefers gold crit targets, never fires on
 * a red decoy on purpose, misses now and then from its own seeded generator,
 * steers the Cloud-Glider away from telegraphed and active hazards, picks up
 * Surge Shards, saves the Dash Shield for contact that cannot be avoided and
 * hammers the core in the finale. Same seed and same engine state give the
 * same input, so a demo run can be replayed exactly.
 */
import {
  ARENA_HEIGHT,
  ARENA_WIDTH,
  ARM_TICKS,
  CORE_REARM_TICKS,
  GLIDER_KEY_SPEED,
  beamTouches,
  createRng,
  shockwaveTouches,
} from "./game-engine.js";

/** The demo pilot never reacts to a target faster than this. */
export const MIN_DEMO_REACTION_TICKS = 10;

/** Tuning used by createDemoPilot(). */
export const DEMO_PILOT_PROFILE = Object.freeze({
  reactionMinTicks: 13,
  reactionJitterTicks: 12,
  missChance: 0.09,
  aimSpeed: 34,
  settleTicks: 2,
  shotGapTicks: 4,
  hazardNoticeTicks: 8,
  coreDelayTicks: 6,
});

const LOOKAHEAD_TICKS = 30;
const GOAL_STEPS = 6;
const IDLE_NUDGE_TICKS = 100;
const DIAGONAL = Math.SQRT1_2;
const DIRECTIONS = Object.freeze([
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [DIAGONAL, DIAGONAL],
  [DIAGONAL, -DIAGONAL],
  [-DIAGONAL, DIAGONAL],
  [-DIAGONAL, -DIAGONAL],
]);

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

function pick(value, fallback, low, high) {
  return typeof value === "number" && Number.isFinite(value) ? clamp(value, low, high) : fallback;
}

/**
 * Builds a scripted pilot. Every option is a plain number:
 * reactionMinTicks and reactionJitterTicks (delay before a new target is
 * noticed), missChance (0..1 share of targets first shot wide), aimSpeed
 * (pointer pixels per tick), settleTicks (ticks the pointer rests on the aim
 * point before a shot), shotGapTicks (minimum ticks between shots),
 * hazardNoticeTicks (delay before a new beam is noticed) and coreDelayTicks
 * (extra ticks after the core re-arms).
 */
export function createScriptedPilot(options = {}) {
  const profile = {
    reactionMinTicks: pick(options.reactionMinTicks, DEMO_PILOT_PROFILE.reactionMinTicks, ARM_TICKS, 600),
    reactionJitterTicks: pick(options.reactionJitterTicks, DEMO_PILOT_PROFILE.reactionJitterTicks, 0, 600),
    missChance: pick(options.missChance, DEMO_PILOT_PROFILE.missChance, 0, 1),
    aimSpeed: pick(options.aimSpeed, DEMO_PILOT_PROFILE.aimSpeed, 1, 4000),
    settleTicks: pick(options.settleTicks, DEMO_PILOT_PROFILE.settleTicks, 0, 120),
    shotGapTicks: pick(options.shotGapTicks, DEMO_PILOT_PROFILE.shotGapTicks, 1, 120),
    hazardNoticeTicks: pick(options.hazardNoticeTicks, DEMO_PILOT_PROFILE.hazardNoticeTicks, 0, 120),
    coreDelayTicks: pick(options.coreDelayTicks, DEMO_PILOT_PROFILE.coreDelayTicks, 0, 120),
  };
  const seed = (typeof options.seed === "number" && Number.isFinite(options.seed) ? Math.floor(options.seed) : 1) >>> 0;
  const rng = createRng((seed ^ 0x9e3779b9) >>> 0);

  let aimX = ARENA_WIDTH / 2;
  let aimY = ARENA_HEIGHT / 2;
  let lockedId = null;
  let settled = 0;
  let nextShotTick = 0;
  let idleTicks = 0;
  const plans = new Map();

  function makePlan(target) {
    const delay = profile.reactionMinTicks + Math.floor(rng() * (profile.reactionJitterTicks + 1));
    const miss = rng() < profile.missChance && target.kind !== "decoy";
    const angle = rng() * Math.PI * 2;
    const spread = rng();
    const reach = miss ? target.radius + 12 + spread * 22 : target.radius * 0.45 * spread;
    return {
      noticeTick: target.spawnTick + delay,
      miss,
      offsetX: Math.cos(angle) * reach,
      offsetY: Math.sin(angle) * reach,
    };
  }

  function insideDecoy(engine) {
    for (const target of engine.targets) {
      if (target.kind === "decoy" && Math.hypot(aimX - target.x, aimY - target.y) <= target.radius + 3) return true;
    }
    return false;
  }

  function chooseTarget(engine, tick) {
    let best = null;
    let bestValue = -Infinity;
    for (const target of engine.targets) {
      if (target.kind === "decoy") continue;
      const plan = plans.get(target.id);
      if (!plan || tick < plan.noticeTick) continue;
      const ticksLeft = target.lifetime - (tick - target.spawnTick);
      const value = (target.kind === "crit" ? 1000 : 0) - ticksLeft;
      if (value > bestValue) {
        best = target;
        bestValue = value;
      }
    }
    return best;
  }

  function sweepPointer(goalX, goalY) {
    const dx = goalX - aimX;
    const dy = goalY - aimY;
    const distance = Math.hypot(dx, dy);
    if (distance <= profile.aimSpeed) {
      aimX = goalX;
      aimY = goalY;
      settled += 1;
      return true;
    }
    aimX += (dx / distance) * profile.aimSpeed;
    aimY += (dy / distance) * profile.aimSpeed;
    settled = 0;
    return false;
  }

  function aim(engine, input) {
    const tick = engine.tick;
    const alive = new Set();
    for (const target of engine.targets) {
      alive.add(target.id);
      if (!plans.has(target.id)) plans.set(target.id, makePlan(target));
    }
    for (const id of plans.keys()) {
      if (!alive.has(id)) plans.delete(id);
    }

    let target = null;
    if (lockedId !== null) target = engine.targets.find((candidate) => candidate.id === lockedId) || null;
    if (!target) {
      target = chooseTarget(engine, tick);
      lockedId = target ? target.id : null;
      settled = 0;
    }

    if (target) {
      const plan = plans.get(target.id);
      const arrived = sweepPointer(target.x + plan.offsetX, target.y + plan.offsetY);
      const armed = tick - target.spawnTick >= ARM_TICKS;
      if (!arrived || !armed || settled <= profile.settleTicks || tick < nextShotTick || tick < plan.noticeTick) return;
      if (insideDecoy(engine)) {
        // Never click a decoy: re-aim at the middle of the real target instead.
        plan.miss = false;
        plan.offsetX = 0;
        plan.offsetY = 0;
        return;
      }
      input.fire = true;
      nextShotTick = tick + profile.shotGapTicks;
      if (plan.miss) {
        // Shot wide: correct onto the target after a short beat.
        plan.miss = false;
        plan.noticeTick = tick + 6 + Math.floor(rng() * 6);
        const angle = rng() * Math.PI * 2;
        const reach = target.radius * 0.35 * rng();
        plan.offsetX = Math.cos(angle) * reach;
        plan.offsetY = Math.sin(angle) * reach;
        settled = 0;
      } else {
        lockedId = null;
        settled = 0;
      }
      return;
    }

    const core = engine.core;
    if (core.active) {
      const arrived = sweepPointer(core.x, core.y + 6);
      const ready = tick - core.pulseTick >= CORE_REARM_TICKS + profile.coreDelayTicks;
      const onCore = Math.hypot(aimX - core.x, aimY - core.y) <= core.radius * 0.8;
      if (arrived && ready && onCore && tick >= nextShotTick && !insideDecoy(engine)) {
        input.fire = true;
        nextShotTick = tick + profile.shotGapTicks;
      }
      return;
    }

    // Nothing to shoot: drift back toward the middle of the arena.
    sweepPointer(ARENA_WIDTH / 2, ARENA_HEIGHT / 2);
  }

  function steer(engine, input) {
    const tick = engine.tick;
    const glider = engine.glider;
    const radius = glider.radius;
    const beams = [];
    for (const beam of engine.beams) {
      if (beam.active || tick - beam.spawnTick >= profile.hazardNoticeTicks) beams.push(beam);
    }
    const waves = engine.shockwaves;

    let goalX = ARENA_WIDTH / 2;
    let goalY = engine.phaseId === "finale" ? 560 : 400;
    let nearest = Infinity;
    for (const shard of engine.shards) {
      const distance = Math.hypot(shard.x - glider.x, shard.y - glider.y);
      if (distance < nearest) {
        nearest = distance;
        goalX = shard.x;
        goalY = shard.y;
      }
    }

    const forceMove = idleTicks >= IDLE_NUDGE_TICKS;
    let best = DIRECTIONS[0];
    let bestCost = Infinity;
    let bestDanger = Infinity;
    for (const direction of DIRECTIONS) {
      if (forceMove && direction[0] === 0 && direction[1] === 0) continue;
      let x = glider.x;
      let y = glider.y;
      let cost = 0;
      let danger = Infinity;
      let closest = Math.hypot(goalX - x, goalY - y);
      for (let k = 1; k <= LOOKAHEAD_TICKS; k += 1) {
        x = clamp(x + direction[0] * GLIDER_KEY_SPEED, radius, ARENA_WIDTH - radius);
        y = clamp(y + direction[1] * GLIDER_KEY_SPEED, radius, ARENA_HEIGHT - radius);
        if (k <= GOAL_STEPS) closest = Math.min(closest, Math.hypot(goalX - x, goalY - y));
        if (glider.invulnTicks - (k - 1) > 0) continue;
        const at = tick + k - 1;
        for (const beam of beams) {
          const age = at - beam.spawnTick;
          if (age < beam.telegraphTicks || age >= beam.telegraphTicks + beam.activeTicks) continue;
          if (beamTouches(beam, x, y, radius + 8)) {
            cost += 400 * (LOOKAHEAD_TICKS - k + 1);
            if (k < danger && beamTouches(beam, x, y, radius + 2)) danger = k;
          }
        }
        for (const wave of waves) {
          const grown = wave.radius + wave.speed * k;
          if (grown > wave.maxRadius) continue;
          const future = { ...wave, radius: grown };
          if (!shockwaveTouches(future, x, y, radius + 6)) continue;
          // A ready Dash Shield clears the ring, so contact only costs when the dash is still cooling down.
          if (glider.dashCooldown > k - 1) cost += 400 * (LOOKAHEAD_TICKS - k + 1);
          if (k < danger) danger = k;
        }
      }
      cost += closest;
      if (cost < bestCost) {
        best = direction;
        bestCost = cost;
        bestDanger = danger;
      }
    }

    input.moveX = best[0];
    input.moveY = best[1];
    idleTicks = best[0] === 0 && best[1] === 0 ? idleTicks + 1 : 0;
    if (bestDanger <= 2 && glider.dashCooldown === 0 && glider.invulnTicks === 0) input.dash = true;
  }

  return {
    profile,
    nextInput(engine) {
      const input = { pointerX: aimX, pointerY: aimY, fire: false, moveX: 0, moveY: 0, dash: false };
      if (!engine || engine.finished) return input;
      const phaseId = engine.phaseId;
      if (phaseId === "dodge") {
        plans.clear();
        lockedId = null;
        aimX = engine.glider.x;
        aimY = engine.glider.y;
      } else {
        aim(engine, input);
      }
      if (phaseId !== "flick") steer(engine, input);
      input.pointerX = aimX;
      input.pointerY = aimY;
      return input;
    },
  };
}

/**
 * The booth autopilot: a scripted pilot with the human-like DEMO_PILOT_PROFILE
 * (reaction delay of at least MIN_DEMO_REACTION_TICKS ticks, occasional misses).
 */
export function createDemoPilot({ seed = 1 } = {}) {
  return createScriptedPilot({
    ...DEMO_PILOT_PROFILE,
    reactionMinTicks: Math.max(MIN_DEMO_REACTION_TICKS, DEMO_PILOT_PROFILE.reactionMinTicks),
    seed,
  });
}
