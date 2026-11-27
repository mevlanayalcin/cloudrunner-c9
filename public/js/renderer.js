/**
 * CloudRunner 9: Sky Reflex - procedural neon canvas renderer.
 *
 * Draws one frame of the arena from the plain state fields of a GameEngine
 * and from the event list of that frame. Everything is drawn with canvas
 * paths, gradients and text: there are no image or font files.
 *
 * The module never touches the page on its own. The caller hands in a 2D
 * context (and optionally a factory for offscreen canvases used as glow
 * sprites), so the class also runs headless with a recording context.
 *
 * Effects are cosmetic only. Screen shake, hit-stop, particles and popups read
 * the engine and never write to it, so they cannot pause, slow or rewind a
 * run. Cosmetic randomness uses Math.random; nothing here feeds the score.
 *
 * Hit-stop holds the picture while the engine keeps stepping, so it is used
 * only in the flick stage, where targets stand still. In the dodge stage and
 * the finale every frame is drawn, so the picture never lags behind the
 * positions that clicks and collisions are checked against.
 */
import {
  ARENA_HEIGHT,
  ARENA_WIDTH,
  ARM_TICKS,
  COMBO_STEP,
  DASH_COOLDOWN_TICKS,
  OVERDRIVE_MULTIPLIER,
  PHASE_TICKS,
  classifyTier,
} from "./game-engine.js";

export const MAX_PARTICLES = 600;
export const MAX_POPUPS = 40;
export const MAX_RINGS = 48;
/** Smallest gap between two full-screen flashes (at most 3 per second). */
export const MIN_FLASH_GAP_MS = 400;
export const MAX_HIT_STOP_MS = 80;
const HIT_STOP_COOLDOWN_MS = 260;
const MAX_SHAKE = 14;
const TRAIL_LENGTH = 16;
const TAU = Math.PI * 2;
const FRAME_MS = 1000 / 60;
const HORIZON_Y = 300;
const HUD_FONT = '"Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif';

/** Colours as "r, g, b" so every draw call can pick its own alpha. */
const RGB = Object.freeze({
  blue: "0, 174, 239",
  blueBright: "95, 212, 255",
  gold: "255, 209, 102",
  crimson: "255, 59, 92",
  violet: "179, 136, 255",
  white: "255, 255, 255",
  ink: "234, 246, 255",
  muted: "143, 169, 189",
  obsidian: "5, 8, 15",
});

const PHASE_HINTS = Object.freeze({
  flick: "CLICK THE CYAN ORBS. GOLD IS A CRIT. LEAVE THE RED DECOYS.",
  dodge: "STEER WITH THE POINTER OR W A S D. GRAB GOLD SHARDS. SPACE OR CLICK = DASH SHIELD.",
  finale: "SHOOT TARGETS AND THE CORE. STEER CLEAR OF LANES WITH W A S D. SPACE = DASH SHIELD.",
});

/** Key reminder drawn next to the Dash Shield meter for as long as the glider flies. */
const GLIDER_KEY_HINTS = Object.freeze({
  dodge: "POINTER OR W A S D: STEER    SPACE OR CLICK: DASH SHIELD",
  finale: "W A S D OR POINTER: STEER    SPACE: DASH SHIELD",
});

const PHASE_TINT = Object.freeze({ flick: "blue", dodge: "crimson", finale: "violet" });
const FIREWORK_COLORS = Object.freeze(["blueBright", "gold", "white", "blue"]);

function rgba(key, alpha) {
  return `rgba(${RGB[key] || RGB.white}, ${alpha})`;
}

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

function finiteOr(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** 12345 -> "12,345". */
export function formatScore(value) {
  const n = Math.max(0, Math.round(finiteOr(value, 0)));
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Seconds -> "0:42" (rounded up, so the clock shows 0:00 only when the run is over). */
export function formatClock(seconds) {
  const total = Math.max(0, Math.ceil(finiteOr(seconds, 0) - 1e-9));
  const s = total % 60;
  return `${Math.floor(total / 60)}:${s < 10 ? "0" : ""}${s}`;
}

export class Renderer {
  constructor(ctx, { width = ARENA_WIDTH, height = ARENA_HEIGHT, reducedMotion = false, createCanvas = null } = {}) {
    if (!ctx) throw new TypeError("Renderer needs a 2D context");
    this.ctx = ctx;
    this.width = width;
    this.height = height;
    this.reducedMotion = reducedMotion === true;
    this.createCanvas = typeof createCanvas === "function" ? createCanvas : null;

    /** Visual clock in ms. It stands still during a hit-stop. */
    this.time = 0;
    this.lastDtMs = 0;
    this.gridScroll = 0;
    this.stats = { frames: 0, drawnFrames: 0, frozenFrames: 0, flashes: 0 };
    this.sprites = {};
    this._buildSprites();
    this._buildBackdrop();
    this.reset(null);
  }

  /** Clears every transient effect. Called automatically when render() sees a new engine. */
  reset(engine) {
    this.engine = engine || null;
    this.particles = [];
    this.popups = [];
    this.rings = [];
    this.fireworks = [];
    this.trail = [];
    this.banner = null;
    this.shake = 0;
    this.hitStopMs = 0;
    this.hitStopCooldownMs = 0;
    this.flashAlpha = 0;
    this.flashColor = "white";
    this.lastFlashAt = -Infinity;
    this.gaugePulse = 0;
    this.gaugeDrop = 0;
    this.gliderAngle = -Math.PI / 2;
    this.shownScore = engine ? engine.score : 0;
    this.scorePulse = 0;
  }

  setReducedMotion(value) {
    this.reducedMotion = value === true;
    if (this.reducedMotion) {
      this.shake = 0;
      this.hitStopMs = 0;
      this.flashAlpha = 0;
    }
  }

  /**
   * Draws one frame. frame = { nowMs, dtMs, events, pilot: 'human' | 'demo' }.
   * Returns true when the frame was drawn and false when a hit-stop kept the
   * previous frame on screen.
   */
  render(engine, frame = {}) {
    if (!engine) return false;
    if (engine !== this.engine) this.reset(engine);
    const dtMs = clamp(finiteOr(frame.dtMs, FRAME_MS), 0, 100);
    const events = Array.isArray(frame.events) ? frame.events : [];
    const pilot = frame.pilot === "demo" ? "demo" : "human";
    this.stats.frames += 1;

    this._consumeEvents(events, engine);

    // A freeze never outlives the flick stage: once targets or the glider move, every frame is drawn.
    if (this.hitStopMs > 0 && (this.reducedMotion || engine.phaseId !== "flick")) this.hitStopMs = 0;
    if (this.hitStopMs > 0) {
      // Visual micro-freeze: keep the last frame. The engine is not touched.
      this.hitStopMs -= Math.max(dtMs, 4);
      if (this.hitStopMs <= 0) {
        this.hitStopMs = 0;
        this.hitStopCooldownMs = HIT_STOP_COOLDOWN_MS;
      }
      this.stats.frozenFrames += 1;
      return false;
    }

    this.time += dtMs;
    this.lastDtMs = dtMs;
    this._update(dtMs, engine);
    this._draw(engine, pilot);
    this.stats.drawnFrames += 1;
    return true;
  }

  // ----- setup ---------------------------------------------------------------

  _buildSprites() {
    if (!this.createCanvas) return;
    try {
      for (const key of ["blue", "blueBright", "gold", "crimson", "violet", "white"]) {
        const size = 128;
        const canvas = this.createCanvas(size, size);
        const g = canvas && typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
        if (!g) {
          this.sprites = {};
          return;
        }
        const half = size / 2;
        const gradient = g.createRadialGradient(half, half, 0, half, half, half);
        gradient.addColorStop(0, rgba(key, 0.95));
        gradient.addColorStop(0.22, rgba(key, 0.5));
        gradient.addColorStop(0.55, rgba(key, 0.14));
        gradient.addColorStop(1, rgba(key, 0));
        g.fillStyle = gradient;
        g.fillRect(0, 0, size, size);
        this.sprites[key] = canvas;
      }
    } catch {
      // No offscreen canvas support: fall back to live radial gradients.
      this.sprites = {};
    }
  }

  _buildBackdrop() {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    this.skyGradient = ctx.createLinearGradient(0, 0, 0, h);
    this.skyGradient.addColorStop(0, "#03050b");
    this.skyGradient.addColorStop(0.32, "#071326");
    this.skyGradient.addColorStop(HORIZON_Y / h, "#0c2a4a");
    this.skyGradient.addColorStop(0.5, "#07101f");
    this.skyGradient.addColorStop(1, "#05080f");
    this.hudGradient = ctx.createLinearGradient(0, 0, 0, 104);
    this.hudGradient.addColorStop(0, rgba("obsidian", 0.92));
    this.hudGradient.addColorStop(0.7, rgba("obsidian", 0.6));
    this.hudGradient.addColorStop(1, rgba("obsidian", 0));

    this.stars = [];
    for (let i = 0; i < 70; i += 1) {
      this.stars.push({
        x: Math.random() * w,
        y: Math.random() * (HORIZON_Y - 10),
        size: 1 + Math.random() * 1.8,
        depth: 0.2 + Math.random() * 0.8,
        phase: Math.random() * TAU,
      });
    }
    this.clouds = [];
    for (let layer = 0; layer < 3; layer += 1) {
      for (let i = 0; i < 5; i += 1) {
        this.clouds.push({
          x: Math.random() * (w + 400) - 200,
          y: 110 + layer * 62 + Math.random() * 40,
          w: 150 + Math.random() * 190 + layer * 60,
          h: 20 + Math.random() * 16 + layer * 8,
          speed: 0.006 + layer * 0.009,
          alpha: 0.05 + layer * 0.03,
        });
      }
    }
  }

  // ----- effect helpers --------------------------------------------------------

  _burst(x, y, count, color, speed, lifeMs, size, gravity = 0) {
    let n = this.reducedMotion ? Math.ceil(count / 2) : count;
    n = Math.min(n, MAX_PARTICLES);
    const overflow = this.particles.length + n - MAX_PARTICLES;
    if (overflow > 0) this.particles.splice(0, overflow);
    for (let i = 0; i < n; i += 1) {
      const angle = Math.random() * TAU;
      const v = speed * (0.3 + Math.random() * 0.7);
      const life = lifeMs * (0.55 + Math.random() * 0.45);
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * v,
        vy: Math.sin(angle) * v,
        life,
        maxLife: life,
        size: size * (0.6 + Math.random() * 0.8),
        color,
        gravity,
      });
    }
  }

  _ring(x, y, fromRadius, toRadius, color, lifeMs, lineWidth = 4) {
    if (this.rings.length >= MAX_RINGS) this.rings.shift();
    this.rings.push({ x, y, from: fromRadius, to: toRadius, color, life: lifeMs, maxLife: lifeMs, lineWidth });
  }

  _popup(text, x, y, color, size, lifeMs = 900) {
    if (!text) return;
    if (this.popups.length >= MAX_POPUPS) this.popups.shift();
    this.popups.push({
      text: String(text),
      x: clamp(x, 70, this.width - 70),
      y: clamp(y, 120, this.height - 30),
      color,
      size,
      life: lifeMs,
      maxLife: lifeMs,
    });
  }

  _shake(magnitude) {
    if (this.reducedMotion) return;
    this.shake = Math.min(MAX_SHAKE, Math.max(this.shake, magnitude));
  }

  _hitStop(ms) {
    if (this.reducedMotion || this.hitStopCooldownMs > 0 || this.hitStopMs > 0) return;
    this.hitStopMs = Math.min(MAX_HIT_STOP_MS, ms);
  }

  /** Full-screen flash, rate limited to one per MIN_FLASH_GAP_MS and off with reduced motion. */
  _flash(color, alpha) {
    if (this.reducedMotion) return;
    if (this.time - this.lastFlashAt < MIN_FLASH_GAP_MS) return;
    this.lastFlashAt = this.time;
    this.flashColor = color;
    this.flashAlpha = Math.min(0.24, alpha);
    this.stats.flashes += 1;
  }

  _fireworks(count) {
    const n = this.reducedMotion ? Math.min(2, count) : count;
    for (let i = 0; i < n; i += 1) {
      this.fireworks.push({
        at: this.time + i * 130,
        x: 160 + Math.random() * (this.width - 320),
        y: 150 + Math.random() * 300,
        color: FIREWORK_COLORS[i % FIREWORK_COLORS.length],
      });
    }
  }

  _consumeEvents(events, engine) {
    // The engine is only read here. Hit-stop is allowed only while targets stand still (flick stage).
    const still = engine.phaseId === "flick";
    for (const ev of events) {
      if (!ev || typeof ev.type !== "string") continue;
      const x = finiteOr(ev.x, this.width / 2);
      const y = finiteOr(ev.y, this.height / 2);
      switch (ev.type) {
        case "targetSpawn":
          this._ring(x, y, 70, 30, ev.kind === "decoy" ? "crimson" : ev.kind === "crit" ? "gold" : "blueBright", 220, 2);
          break;
        case "hit":
          this._burst(x, y, 14, "blueBright", 6.5, 420, 5);
          this._ring(x, y, 20, 74, "blueBright", 260, 4);
          this._popup(ev.label, x, y - 34, "ink", 26 + Math.min(12, finiteOr(ev.multiplier, 1) * 1.5));
          this._shake(2);
          this.scorePulse = 1;
          break;
        case "crit":
          this._burst(x, y, 28, "gold", 9, 560, 6);
          this._burst(x, y, 8, "white", 4, 320, 4);
          this._ring(x, y, 16, 110, "gold", 340, 6);
          this._popup(ev.label, x, y - 40, "gold", 42, 1100);
          this._shake(5);
          if (still) this._hitStop(40);
          this.scorePulse = 1;
          break;
        case "decoyHit":
          this._burst(x, y, 22, "crimson", 8, 520, 6);
          this._ring(x, y, 20, 120, "crimson", 320, 6);
          this._popup(ev.label, x, y - 36, "crimson", 34, 1100);
          this._shake(8);
          this._flash("crimson", 0.2);
          break;
        case "miss":
          this._burst(x, y, 5, "muted", 3, 260, 4);
          this._popup(ev.label, x, y - 20, "muted", 20, 520);
          break;
        case "targetExpired":
          if (ev.kind !== "decoy") this._burst(x, y, 6, "muted", 2.5, 320, 4);
          break;
        case "comboUp":
          this.gaugePulse = 1;
          if (finiteOr(ev.multiplier, 1) < OVERDRIVE_MULTIPLIER) {
            this._popup(`${ev.label} COMBO`, x, y - 78, "blueBright", 28, 800);
          }
          break;
        case "overdrive":
          this.gaugePulse = 1;
          this._popup(ev.label, this.width / 2, 250, "gold", 76, 1500);
          this._fireworks(6);
          this._shake(6);
          this._flash("gold", 0.18);
          break;
        case "comboDrop":
          this.gaugeDrop = 1;
          if (finiteOr(ev.from, 0) >= COMBO_STEP) this._popup(ev.label, x, y + 44, "crimson", 24, 900);
          break;
        case "phaseStart":
          this.banner = { text: String(ev.label || ""), hint: PHASE_HINTS[ev.phaseId] || "", life: 2300, maxLife: 2300 };
          this._ring(this.width / 2, this.height / 2, 40, 760, PHASE_TINT[ev.phaseId] || "blue", 700, 5);
          if (finiteOr(ev.tick, 0) > 0) this._flash(PHASE_TINT[ev.phaseId] || "blue", 0.14);
          break;
        case "dash":
          this._ring(x, y, 24, finiteOr(ev.radius, 240), "blueBright", 380, 7);
          this._burst(x, y, 20, "blueBright", 10, 380, 5);
          this._popup(ev.label, x, y - 52, "blueBright", 24, 700);
          this._shake(3);
          break;
        case "shockwaveCleared": {
          const cx = finiteOr(ev.waveX, x);
          const cy = finiteOr(ev.waveY, y);
          const radius = finiteOr(ev.radius, 0);
          for (let i = 0; i < 10; i += 1) {
            const angle = Math.random() * TAU;
            const px = cx + Math.cos(angle) * radius;
            const py = cy + Math.sin(angle) * radius;
            if (px > -40 && px < this.width + 40 && py > -40 && py < this.height + 40) {
              this._burst(px, py, 3, "blueBright", 4, 420, 5);
            }
          }
          this._burst(x, y, 12, "white", 6, 420, 5);
          this._popup(ev.label, x, y - 30, "gold", 28, 1000);
          break;
        }
        case "shardCollected":
          this._burst(x, y, 12, "gold", 6, 460, 5);
          this._ring(x, y, 10, 60, "gold", 260, 3);
          this._popup(ev.label, x, y - 30, "gold", 24, 800);
          this.scorePulse = 1;
          break;
        case "gliderHit":
          this._burst(x, y, 30, "crimson", 10, 600, 6);
          this._ring(x, y, 20, 150, "crimson", 380, 7);
          this._popup(ev.label, x, y - 44, "crimson", 38, 1100);
          this._shake(11);
          if (still) this._hitStop(60);
          this._flash("crimson", 0.22);
          break;
        case "coreDamaged":
          this._burst(x, y, 6, "violet", 6, 320, 5);
          this._popup(ev.label, x, y - 22, "violet", 20, 520);
          this._shake(1.5);
          this.scorePulse = 1;
          break;
        case "coreAbsorb":
          this._burst(x, y, 3, "muted", 3, 200, 3);
          break;
        case "coreShieldBreak":
          this._burst(x, y, 60, "gold", 13, 900, 7, 0.12);
          this._burst(x, y, 30, "violet", 9, 700, 6);
          this._ring(x, y, 40, 320, "gold", 520, 9);
          this._ring(x, y, 20, 220, "white", 380, 5);
          this._popup(ev.label, x, y + 96, "gold", 54, 1500);
          this._fireworks(3);
          this._shake(12);
          if (still) this._hitStop(70);
          this._flash("white", 0.22);
          break;
        case "beamActive":
          this._shake(1.5);
          break;
        case "finished":
          this._fireworks(7);
          break;
        default:
          break;
      }
    }
  }

  _update(dtMs, engine) {
    const k = dtMs / FRAME_MS;

    if (this.hitStopCooldownMs > 0) this.hitStopCooldownMs = Math.max(0, this.hitStopCooldownMs - dtMs);

    // Queued firework bursts.
    if (this.fireworks.length > 0) {
      const waiting = [];
      for (const fw of this.fireworks) {
        if (fw.at > this.time) {
          waiting.push(fw);
          continue;
        }
        this._burst(fw.x, fw.y, 34, fw.color, 8.5, 900, 5, 0.1);
        this._ring(fw.x, fw.y, 10, 120, fw.color, 420, 3);
      }
      this.fireworks = waiting;
    }

    // Particles (compacted in place).
    let kept = 0;
    for (let i = 0; i < this.particles.length; i += 1) {
      const p = this.particles[i];
      p.life -= dtMs;
      if (p.life <= 0) continue;
      p.x += p.vx * k;
      p.y += p.vy * k;
      p.vy += p.gravity * k;
      const drag = Math.pow(0.94, k);
      p.vx *= drag;
      p.vy *= drag;
      this.particles[kept] = p;
      kept += 1;
    }
    this.particles.length = kept;

    for (const popup of this.popups) {
      popup.life -= dtMs;
      popup.y -= 0.55 * k;
    }
    if (this.popups.length > 0) this.popups = this.popups.filter((popup) => popup.life > 0);

    for (const ring of this.rings) ring.life -= dtMs;
    if (this.rings.length > 0) this.rings = this.rings.filter((ring) => ring.life > 0);

    if (this.banner) {
      this.banner.life -= dtMs;
      if (this.banner.life <= 0) this.banner = null;
    }

    this.shake *= Math.pow(0.84, k);
    if (this.shake < 0.25) this.shake = 0;
    this.flashAlpha = Math.max(0, this.flashAlpha - dtMs / 700);
    this.gaugePulse = Math.max(0, this.gaugePulse - dtMs / 420);
    this.gaugeDrop = Math.max(0, this.gaugeDrop - dtMs / 420);
    this.scorePulse = Math.max(0, this.scorePulse - dtMs / 260);

    const gap = engine.score - this.shownScore;
    this.shownScore = Math.abs(gap) < 1 ? engine.score : this.shownScore + gap * Math.min(1, 0.28 * k);

    const glider = engine.glider;
    if (glider && glider.active) {
      const speed = Math.hypot(glider.vx, glider.vy);
      if (speed > 0.6) {
        const target = Math.atan2(glider.vy, glider.vx);
        let delta = (target - this.gliderAngle) % TAU;
        if (delta > Math.PI) delta -= TAU;
        if (delta < -Math.PI) delta += TAU;
        this.gliderAngle += delta * Math.min(1, 0.3 * k);
      }
      this.trail.push({ x: glider.x, y: glider.y });
      if (this.trail.length > TRAIL_LENGTH) this.trail.shift();
    } else if (this.trail.length > 0) {
      this.trail = [];
    }
  }

  // ----- drawing primitives ----------------------------------------------------

  /** Additive radial glow: a pre-rendered sprite when available, a live gradient otherwise. */
  _glow(x, y, radius, key, alpha) {
    if (!(alpha > 0) || !(radius > 0)) return;
    const ctx = this.ctx;
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = Math.min(1, alpha);
    const sprite = this.sprites[key];
    if (sprite) {
      ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
    } else {
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, rgba(key, 0.95));
      gradient.addColorStop(0.22, rgba(key, 0.5));
      gradient.addColorStop(0.55, rgba(key, 0.14));
      gradient.addColorStop(1, rgba(key, 0));
      ctx.fillStyle = gradient;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  _text(text, x, y, font, color, align = "left") {
    const ctx = this.ctx;
    ctx.font = font;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  _roundRect(x, y, w, h, r) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  _circle(x, y, radius) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.5, radius), 0, TAU);
  }

  // ----- frame -------------------------------------------------------------------

  _draw(engine, pilot) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";
    ctx.setLineDash([]);

    this._drawBackdrop(engine);

    ctx.save();
    if (this.shake > 0 && !this.reducedMotion) {
      ctx.translate((Math.random() * 2 - 1) * this.shake, (Math.random() * 2 - 1) * this.shake);
    }
    this._drawWorld(engine, pilot);
    this._drawEffects();
    ctx.restore();

    if (this.flashAlpha > 0 && !this.reducedMotion) {
      ctx.fillStyle = rgba(this.flashColor, this.flashAlpha);
      ctx.fillRect(0, 0, this.width, this.height);
    }
    if (engine.finished) this._drawFinished(engine, pilot);
    this._drawHud(engine, pilot);
    if (this.banner && !engine.finished) this._drawBanner();
    ctx.restore();
  }

  _drawBackdrop(engine) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const t = this.time;
    const motion = this.reducedMotion ? 0.25 : 1;

    ctx.fillStyle = this.skyGradient;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = "#eaf6ff";
    for (const star of this.stars) {
      const x = (((star.x - t * 0.004 * star.depth * motion) % w) + w) % w;
      ctx.globalAlpha = 0.2 + 0.55 * star.depth * (0.6 + 0.4 * Math.sin(t * 0.002 + star.phase));
      ctx.fillRect(x, star.y, star.size, star.size);
    }
    ctx.globalAlpha = 1;

    // Horizon bloom, tinted by the stage.
    ctx.save();
    ctx.translate(w / 2, HORIZON_Y);
    ctx.scale(1, 0.42);
    this._glow(0, 0, 640, PHASE_TINT[engine.phaseId] || "blue", engine.overdrive ? 0.5 : 0.34);
    ctx.restore();

    // Parallax cloud bands.
    for (const cloud of this.clouds) {
      const span = w + cloud.w * 2;
      const x = ((((cloud.x - t * cloud.speed * motion) % span) + span) % span) - cloud.w;
      ctx.fillStyle = rgba("blueBright", cloud.alpha);
      ctx.beginPath();
      ctx.moveTo(x + cloud.w * 0.5, cloud.y);
      ctx.ellipse(x, cloud.y, cloud.w * 0.5, cloud.h, 0, 0, TAU);
      ctx.moveTo(x + cloud.w * 0.58, cloud.y - cloud.h * 0.5);
      ctx.ellipse(x + cloud.w * 0.28, cloud.y - cloud.h * 0.5, cloud.w * 0.3, cloud.h * 0.8, 0, 0, TAU);
      ctx.moveTo(x - cloud.w * 0.04, cloud.y - cloud.h * 0.3);
      ctx.ellipse(x - cloud.w * 0.3, cloud.y - cloud.h * 0.3, cloud.w * 0.26, cloud.h * 0.7, 0, 0, TAU);
      ctx.fill();
    }

    // Horizon line and the perspective grid that scrolls toward the viewer.
    ctx.lineWidth = 2;
    ctx.strokeStyle = rgba("blueBright", 0.5);
    ctx.beginPath();
    ctx.moveTo(0, HORIZON_Y);
    ctx.lineTo(w, HORIZON_Y);
    ctx.stroke();

    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba("blue", 0.2);
    ctx.beginPath();
    for (let i = -16; i <= 16; i += 1) {
      ctx.moveTo(w / 2 + i * 14, HORIZON_Y);
      ctx.lineTo(w / 2 + i * 190, h);
    }
    ctx.stroke();

    const speed = (0.00022 + (engine.phaseIndex || 0) * 0.00008 + (engine.overdrive ? 0.0002 : 0)) * motion;
    this.gridScroll = (this.gridScroll + this.lastDtMs * speed) % 1;
    const rows = 12;
    for (let j = 0; j < rows; j += 1) {
      const depth = (j + this.gridScroll) / rows;
      const y = HORIZON_Y + (h - HORIZON_Y) * Math.pow(depth, 2.2);
      ctx.strokeStyle = rgba("blue", 0.07 + 0.3 * depth);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    if (engine.overdrive) {
      const a = 0.22 + (this.reducedMotion ? 0 : 0.1 * Math.sin(t * 0.01));
      this._glow(0, h / 2, 460, "gold", a);
      this._glow(w, h / 2, 460, "gold", a);
    }
  }

  _drawWorld(engine, pilot) {
    const tick = engine.tick;
    for (const wave of engine.shockwaves) this._drawShockwave(wave);
    for (const beam of engine.beams) this._drawBeam(beam);
    for (const shard of engine.shards) this._drawShard(shard, tick);
    if (engine.core && engine.core.active) this._drawCore(engine.core, tick);
    for (const target of engine.targets) this._drawTarget(target, tick);
    if (engine.glider && engine.glider.active) this._drawGlider(engine.glider, tick);
    if (!engine.finished && engine.phaseId !== "dodge") this._drawReticle(engine.pointerX, engine.pointerY, pilot);
  }

  _drawShockwave(wave) {
    const ctx = this.ctx;
    const open = wave.gapHalfAngle > 0;
    const start = open ? wave.gapAngle + wave.gapHalfAngle : 0;
    const end = open ? wave.gapAngle - wave.gapHalfAngle + TAU : TAU;
    const r = Math.max(1, wave.radius);

    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = rgba("crimson", 0.26);
    ctx.lineWidth = wave.thickness * 2.4;
    ctx.beginPath();
    ctx.arc(wave.x, wave.y, r, start, end);
    ctx.stroke();
    ctx.globalCompositeOperation = "source-over";

    ctx.strokeStyle = rgba("crimson", 0.95);
    ctx.lineWidth = wave.thickness;
    ctx.beginPath();
    ctx.arc(wave.x, wave.y, r, start, end);
    ctx.stroke();

    ctx.strokeStyle = "rgba(255, 228, 234, 0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(wave.x, wave.y, r, start, end);
    ctx.stroke();

    if (open) {
      // The safe gap: a dashed cyan arc with a marker on each edge.
      ctx.strokeStyle = rgba("blueBright", 0.6);
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.arc(wave.x, wave.y, r, wave.gapAngle - wave.gapHalfAngle, wave.gapAngle + wave.gapHalfAngle);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = rgba("blueBright", 0.95);
      for (const side of [-1, 1]) {
        const angle = wave.gapAngle + side * wave.gapHalfAngle;
        this._circle(wave.x + Math.cos(angle) * r, wave.y + Math.sin(angle) * r, 6);
        ctx.fill();
      }
    }
  }

  _drawBeam(beam) {
    const ctx = this.ctx;
    const width = beam.halfWidth * 2;
    const line = () => {
      ctx.beginPath();
      ctx.moveTo(beam.x1, beam.y1);
      ctx.lineTo(beam.x2, beam.y2);
      ctx.stroke();
    };
    if (!beam.active) {
      // Telegraph: a harmless warning band that fills in as the beam charges.
      const charge = 1 - beam.ticksToActive / Math.max(1, beam.telegraphTicks);
      ctx.strokeStyle = rgba("crimson", 0.07 + 0.2 * charge);
      ctx.lineWidth = width;
      line();
      const length = Math.hypot(beam.x2 - beam.x1, beam.y2 - beam.y1) || 1;
      const nx = (-(beam.y2 - beam.y1) / length) * beam.halfWidth;
      const ny = ((beam.x2 - beam.x1) / length) * beam.halfWidth;
      ctx.strokeStyle = rgba("crimson", 0.35 + 0.55 * charge);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(beam.x1 + nx, beam.y1 + ny);
      ctx.lineTo(beam.x2 + nx, beam.y2 + ny);
      ctx.moveTo(beam.x1 - nx, beam.y1 - ny);
      ctx.lineTo(beam.x2 - nx, beam.y2 - ny);
      ctx.stroke();
      ctx.strokeStyle = `rgba(255, 150, 168, ${0.45 + 0.5 * charge})`;
      ctx.lineWidth = 2 + 3 * charge;
      ctx.setLineDash([16, 12]);
      ctx.lineDashOffset = this.reducedMotion ? 0 : -this.time * 0.08;
      line();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
      return;
    }
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = rgba("crimson", 0.32);
    ctx.lineWidth = width * 1.9;
    line();
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = rgba("crimson", 0.95);
    ctx.lineWidth = width;
    line();
    ctx.strokeStyle = "rgba(255, 236, 240, 0.95)";
    ctx.lineWidth = width * 0.34;
    line();
  }

  _drawShard(shard, tick) {
    const ctx = this.ctx;
    const left = shard.lifetime - (tick - shard.spawnTick);
    const blink = left < 60 && !this.reducedMotion && Math.floor(tick / 5) % 2 === 0 ? 0.4 : 1;
    const r = shard.radius;
    const bob = this.reducedMotion ? 0 : Math.sin(this.time * 0.006 + shard.id) * 3;
    this._glow(shard.x, shard.y + bob, r * 2.8, "gold", 0.6 * blink);
    ctx.save();
    ctx.translate(shard.x, shard.y + bob);
    ctx.rotate(this.reducedMotion ? 0 : Math.sin(this.time * 0.003 + shard.id) * 0.5);
    ctx.globalAlpha = blink;
    ctx.fillStyle = rgba("gold", 1);
    ctx.beginPath();
    ctx.moveTo(0, -r * 1.25);
    ctx.lineTo(r * 0.8, 0);
    ctx.lineTo(0, r * 1.25);
    ctx.lineTo(-r * 0.8, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(255, 250, 230, 0.95)";
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.7);
    ctx.lineTo(r * 0.3, 0);
    ctx.lineTo(0, r * 0.35);
    ctx.lineTo(-r * 0.3, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  _drawTarget(target, tick) {
    const ctx = this.ctx;
    const age = tick - target.spawnTick;
    const progress = clamp(age / Math.max(1, target.lifetime), 0, 1);
    const appear = clamp(age / ARM_TICKS, 0.3, 1);
    const r = target.radius * (0.55 + 0.45 * appear);
    const x = target.x;
    const y = target.y;
    const fading = progress > 0.75 && !this.reducedMotion && Math.floor(tick / 4) % 2 === 0 ? 0.55 : 1;
    const spin = this.reducedMotion ? 0 : this.time * 0.002 + target.id;

    // Motion ghosts behind drifting targets.
    if (target.vx !== 0 || target.vy !== 0) {
      const ghost = target.kind === "decoy" ? "crimson" : target.kind === "crit" ? "gold" : "blueBright";
      for (let i = 1; i <= 3; i += 1) {
        ctx.fillStyle = rgba(ghost, 0.14 - i * 0.03);
        this._circle(x - target.vx * i * 2.4, y - target.vy * i * 2.4, r * (1 - i * 0.1));
        ctx.fill();
      }
    }

    if (target.kind === "decoy") {
      this._glow(x, y, r * 2.3, "crimson", 0.45 * fading);
      ctx.fillStyle = rgba("crimson", 0.2);
      this._circle(x, y, r);
      ctx.fill();
      ctx.strokeStyle = rgba("crimson", 0.95 * fading);
      ctx.lineWidth = 4;
      ctx.setLineDash([9, 7]);
      ctx.lineDashOffset = spin * 30;
      this._circle(x, y, r);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
      // Spikes and a cross mark: do not shoot.
      ctx.fillStyle = rgba("crimson", 0.9 * fading);
      for (let i = 0; i < 8; i += 1) {
        const angle = spin + (i * TAU) / 8;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        ctx.beginPath();
        ctx.moveTo(x + cos * (r + 12), y + sin * (r + 12));
        ctx.lineTo(x + Math.cos(angle + 0.16) * (r + 1), y + Math.sin(angle + 0.16) * (r + 1));
        ctx.lineTo(x + Math.cos(angle - 0.16) * (r + 1), y + Math.sin(angle - 0.16) * (r + 1));
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = `rgba(255, 220, 226, ${0.95 * fading})`;
      ctx.lineWidth = 6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x - r * 0.42, y - r * 0.42);
      ctx.lineTo(x + r * 0.42, y + r * 0.42);
      ctx.moveTo(x + r * 0.42, y - r * 0.42);
      ctx.lineTo(x - r * 0.42, y + r * 0.42);
      ctx.stroke();
      ctx.lineCap = "butt";
    } else if (target.kind === "crit") {
      this._glow(x, y, r * 3, "gold", 0.6 * fading);
      ctx.fillStyle = rgba("gold", 0.16);
      this._circle(x, y, r);
      ctx.fill();
      ctx.strokeStyle = rgba("gold", fading);
      ctx.lineWidth = 4;
      this._circle(x, y, r);
      ctx.stroke();
      ctx.lineWidth = 3;
      this._circle(x, y, r * 0.62);
      ctx.stroke();
      ctx.fillStyle = "rgba(255, 250, 230, 1)";
      this._circle(x, y, r * 0.26);
      ctx.fill();
      ctx.strokeStyle = rgba("gold", 0.9 * fading);
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (let i = 0; i < 4; i += 1) {
        const angle = -spin + (i * TAU) / 4;
        ctx.moveTo(x + Math.cos(angle) * (r + 5), y + Math.sin(angle) * (r + 5));
        ctx.lineTo(x + Math.cos(angle) * (r + 15), y + Math.sin(angle) * (r + 15));
      }
      ctx.stroke();
    } else {
      this._glow(x, y, r * 2.5, "blue", 0.6 * fading);
      ctx.fillStyle = rgba("blue", 0.24);
      this._circle(x, y, r);
      ctx.fill();
      ctx.strokeStyle = rgba("blueBright", fading);
      ctx.lineWidth = 4;
      this._circle(x, y, r);
      ctx.stroke();
      ctx.fillStyle = rgba("blueBright", 0.95 * fading);
      this._circle(x, y, r * 0.42);
      ctx.fill();
      ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
      this._circle(x - r * 0.12, y - r * 0.12, r * 0.14);
      ctx.fill();
    }

    // Shrinking timing ring: it meets the rim when the target expires.
    const ringRadius = r * (1 + 1.25 * (1 - progress));
    const ringColor = target.kind === "decoy" ? "crimson" : progress > 0.7 ? "gold" : "white";
    ctx.strokeStyle = rgba(ringColor, target.kind === "decoy" ? 0.5 : 0.85);
    ctx.lineWidth = 3;
    this._circle(x, y, ringRadius);
    ctx.stroke();
  }

  _drawCore(core, tick) {
    const ctx = this.ctx;
    const r = core.radius;
    const sinceHit = tick - core.pulseTick;
    const pulse = clamp(1 - sinceHit / 12, 0, 1);
    const spin = this.reducedMotion ? 0 : this.time * 0.0008;
    const x = core.x;
    const y = core.y;

    this._glow(x, y, r * 2.7, "violet", 0.5 + 0.35 * pulse);

    // Hexagonal shell.
    ctx.fillStyle = "rgba(26, 16, 48, 0.92)";
    ctx.strokeStyle = rgba("violet", 0.95);
    ctx.lineWidth = 4;
    ctx.beginPath();
    for (let i = 0; i < 6; i += 1) {
      const angle = spin + (i * TAU) / 6;
      const px = x + Math.cos(angle) * r;
      const py = y + Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Reactor heart: white on the tick of a hit.
    ctx.fillStyle = pulse > 0 ? `rgba(255, 255, 255, ${0.6 + 0.4 * pulse})` : rgba("violet", 0.95);
    this._circle(x, y, r * (0.44 + 0.08 * pulse));
    ctx.fill();
    ctx.strokeStyle = rgba("white", 0.5);
    ctx.lineWidth = 2;
    this._circle(x, y, r * 0.66);
    ctx.stroke();

    // Shield arc: one segment per shield point.
    const segments = Math.max(1, core.shieldMax);
    const ringRadius = r + 16;
    const gap = Math.min(0.06, (TAU / segments) * 0.22);
    ctx.lineWidth = 7;
    for (let i = 0; i < segments; i += 1) {
      const start = -Math.PI / 2 + (i * TAU) / segments + gap / 2;
      const end = -Math.PI / 2 + ((i + 1) * TAU) / segments - gap / 2;
      ctx.strokeStyle = i < core.shield ? rgba("blueBright", core.armed ? 0.98 : 0.6) : rgba("white", 0.12);
      ctx.beginPath();
      ctx.arc(x, y, ringRadius, start, end);
      ctx.stroke();
    }

    ctx.textBaseline = "alphabetic";
    this._text(`CORE SHIELD ${core.shield}/${core.shieldMax}`, x, y + r + 48, `800 15px ${HUD_FONT}`, rgba("ink", 0.95), "center");
  }

  _drawGlider(glider, tick) {
    const ctx = this.ctx;
    const r = glider.radius;
    const shielded = glider.shieldTicks > 0;
    const grace = glider.invulnTicks > 0 && !shielded;
    let alpha = 1;
    if (grace) alpha = this.reducedMotion ? 0.6 : Math.floor(tick / 4) % 2 === 0 ? 0.35 : 0.9;

    // Motion trail.
    const n = this.trail.length;
    for (let i = 0; i < n - 1; i += 1) {
      const point = this.trail[i];
      const f = (i + 1) / n;
      this._glow(point.x, point.y, r * (0.7 + 1.3 * f), "blue", 0.08 + 0.26 * f);
    }

    this._glow(glider.x, glider.y, r * 3.2, shielded ? "blueBright" : "blue", 0.6 * alpha);

    ctx.save();
    ctx.translate(glider.x, glider.y);
    ctx.rotate(this.gliderAngle + Math.PI / 2);
    ctx.globalAlpha = alpha;
    const flame = r * (this.reducedMotion ? 1.2 : 0.9 + Math.random() * 0.7);
    ctx.fillStyle = rgba("gold", 0.9);
    ctx.beginPath();
    ctx.moveTo(-r * 0.4, r * 0.7);
    ctx.lineTo(0, r * 0.7 + flame);
    ctx.lineTo(r * 0.4, r * 0.7);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#eaf6ff";
    ctx.strokeStyle = rgba("blue", 1);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, -r * 1.5);
    ctx.lineTo(r * 1.2, r);
    ctx.lineTo(0, r * 0.45);
    ctx.lineTo(-r * 1.2, r);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = rgba("blue", 1);
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.8);
    ctx.lineTo(r * 0.38, r * 0.3);
    ctx.lineTo(0, r * 0.1);
    ctx.lineTo(-r * 0.38, r * 0.3);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    if (shielded) {
      const spin = this.reducedMotion ? 0 : this.time * 0.01;
      ctx.strokeStyle = rgba("blueBright", 0.95);
      ctx.lineWidth = 3;
      this._circle(glider.x, glider.y, r * 2.2);
      ctx.stroke();
      ctx.strokeStyle = rgba("white", 0.9);
      ctx.lineWidth = 4;
      for (let i = 0; i < 3; i += 1) {
        ctx.beginPath();
        ctx.arc(glider.x, glider.y, r * 2.6, spin + (i * TAU) / 3, spin + (i * TAU) / 3 + 0.9);
        ctx.stroke();
      }
    } else if (glider.dashCooldown > 0) {
      const ready = 1 - glider.dashCooldown / DASH_COOLDOWN_TICKS;
      ctx.strokeStyle = rgba("white", 0.4);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(glider.x, glider.y, r * 2, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(ready, 0, 1));
      ctx.stroke();
    } else {
      ctx.strokeStyle = rgba("blueBright", 0.45);
      ctx.lineWidth = 2;
      this._circle(glider.x, glider.y, r * 2);
      ctx.stroke();
    }
  }

  _drawReticle(x, y, pilot) {
    const ctx = this.ctx;
    ctx.strokeStyle = rgba(pilot === "demo" ? "gold" : "white", 0.95);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, TAU);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      ctx.moveTo(x + dx * 18, y + dy * 18);
      ctx.lineTo(x + dx * 28, y + dy * 28);
    }
    ctx.stroke();
    ctx.fillStyle = rgba("blueBright", 1);
    this._circle(x, y, 2.5);
    ctx.fill();
  }

  _drawEffects() {
    const ctx = this.ctx;

    for (const ring of this.rings) {
      const p = clamp(1 - ring.life / ring.maxLife, 0, 1);
      const radius = ring.from + (ring.to - ring.from) * (1 - (1 - p) * (1 - p));
      ctx.strokeStyle = rgba(ring.color, 0.85 * (1 - p));
      ctx.lineWidth = Math.max(1, ring.lineWidth * (1 - p * 0.7));
      this._circle(ring.x, ring.y, radius);
      ctx.stroke();
    }

    if (this.particles.length > 0) {
      ctx.globalCompositeOperation = "lighter";
      for (const p of this.particles) {
        const a = clamp(p.life / p.maxLife, 0, 1);
        const size = p.size * (0.4 + 0.6 * a);
        ctx.globalAlpha = a;
        ctx.fillStyle = rgba(p.color, 1);
        ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }

    if (this.popups.length > 0) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      for (const popup of this.popups) {
        const age = popup.maxLife - popup.life;
        const pop = this.reducedMotion ? 1 : 1 + 0.45 * Math.max(0, 1 - age / 140);
        ctx.globalAlpha = clamp(popup.life / 260, 0, 1);
        ctx.font = `900 ${Math.round(popup.size * pop)}px ${HUD_FONT}`;
        ctx.lineWidth = Math.max(3, popup.size * 0.16);
        ctx.strokeStyle = rgba("obsidian", 0.9);
        ctx.strokeText(popup.text, popup.x, popup.y);
        ctx.fillStyle = rgba(popup.color, 1);
        ctx.fillText(popup.text, popup.x, popup.y);
      }
      ctx.globalAlpha = 1;
      ctx.textBaseline = "alphabetic";
    }
  }

  _drawHud(engine, pilot) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const t = this.time;
    const muted = rgba("muted", 1);

    ctx.fillStyle = this.hudGradient;
    ctx.fillRect(0, 0, w, 104);
    ctx.textBaseline = "alphabetic";

    // Score.
    this._text("SCORE", 28, 28, `800 14px ${HUD_FONT}`, muted);
    const scoreSize = 44 + Math.round(6 * this.scorePulse);
    this._text(formatScore(this.shownScore), 28, 72, `900 ${scoreSize}px ${HUD_FONT}`, "#ffffff");

    // Combo gauge: eight segments, one per multiplier step, up to 8x OVERDRIVE.
    const multiplier = clamp(finiteOr(engine.multiplier, 1), 1, OVERDRIVE_MULTIPLIER);
    const overdrive = engine.overdrive === true;
    const comboColor = overdrive ? "gold" : "blueBright";
    const dropShake = this.reducedMotion ? 0 : Math.sin(t * 0.09) * 5 * this.gaugeDrop;
    const gx = 330 + dropShake;
    const barX = gx + 96;
    const barY = 44;
    const segW = 20;
    const segGap = 4;
    const segH = 14;
    if (overdrive) {
      this._glow(barX + 94, barY + 7, 150, "gold", 0.26 + (this.reducedMotion ? 0 : 0.1 * Math.sin(t * 0.012)));
    }
    this._text(`${multiplier}x`, gx, 72, `900 ${44 + Math.round(12 * this.gaugePulse)}px ${HUD_FONT}`, rgba(comboColor, 1));
    this._text(
      overdrive ? `${OVERDRIVE_MULTIPLIER}x OVERDRIVE` : "COMBO",
      barX,
      28,
      `800 14px ${HUD_FONT}`,
      overdrive ? rgba("gold", 1) : muted,
    );
    for (let i = 0; i < OVERDRIVE_MULTIPLIER; i += 1) {
      const sx = barX + i * (segW + segGap);
      ctx.fillStyle = rgba("white", 0.1);
      ctx.fillRect(sx, barY, segW, segH);
      let fill = 0;
      if (i < multiplier) fill = 1;
      else if (i === multiplier) fill = (engine.streak % COMBO_STEP) / COMBO_STEP;
      if (fill > 0) {
        const shimmer = overdrive && !this.reducedMotion ? 0.75 + 0.25 * Math.sin(t * 0.012 + i * 0.8) : 1;
        const color = this.gaugeDrop > 0 ? "crimson" : comboColor;
        ctx.fillStyle = rgba(color, (i < multiplier ? 0.95 : 0.55) * shimmer);
        ctx.fillRect(sx, barY, segW * fill, segH);
      }
    }
    this._text(`STREAK ${engine.streak}`, barX, 80, `700 13px ${HUD_FONT}`, muted);

    // Stage name and stage countdown.
    const cx = 820;
    const barW = 320;
    const bx = cx - barW / 2;
    this._text(String(engine.phaseName || ""), cx, 30, `800 20px ${HUD_FONT}`, "#ffffff", "center");
    ctx.fillStyle = rgba("white", 0.12);
    ctx.fillRect(bx, 42, barW, 8);
    const tint = PHASE_TINT[engine.phaseId] || "blue";
    ctx.fillStyle = rgba(tint === "blue" ? "blueBright" : tint, 0.95);
    ctx.fillRect(bx, 42, barW * clamp(engine.phaseTicksLeft / PHASE_TICKS, 0, 1), 8);
    const stageLabel = engine.mode === "practice" ? "PRACTICE" : `STAGE ${(engine.phaseIndex || 0) + 1} / 3`;
    this._text(stageLabel, bx, 72, `700 14px ${HUD_FONT}`, muted);
    this._text(`${Math.ceil(engine.phaseTimeLeftS - 1e-9)}s`, bx + barW, 72, `800 16px ${HUD_FONT}`, rgba("ink", 1), "right");

    // Run clock.
    const urgent = !engine.finished && engine.timeLeftS <= 5;
    const blink = urgent && !this.reducedMotion ? 0.65 + 0.35 * Math.sin(t * 0.02) : 1;
    this._text("TIME", w - 28, 28, `800 14px ${HUD_FONT}`, muted, "right");
    this._text(
      formatClock(engine.timeLeftS),
      w - 28,
      72,
      `900 44px ${HUD_FONT}`,
      urgent ? rgba("crimson", blink) : "#ffffff",
      "right",
    );

    // Automated run tag.
    if (pilot === "demo") {
      const lit = this.reducedMotion || Math.floor(t / 500) % 2 === 0;
      this._roundRect(28, 92, 170, 28, 14);
      ctx.fillStyle = rgba("obsidian", 0.78);
      ctx.fill();
      ctx.strokeStyle = rgba("gold", 0.9);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = rgba("gold", lit ? 1 : 0.35);
      this._circle(46, 106, 5);
      ctx.fill();
      this._text("AI DEMO PILOT", 58, 111, `800 14px ${HUD_FONT}`, rgba("gold", 1));
    }

    // Dash Shield cooldown.
    const glider = engine.glider;
    if (glider && glider.active && !engine.finished) {
      const ready = glider.dashCooldown <= 0;
      const fraction = ready ? 1 : clamp(1 - glider.dashCooldown / DASH_COOLDOWN_TICKS, 0, 1);
      const dx = 28;
      const dy = h - 34;
      this._text(GLIDER_KEY_HINTS[engine.phaseId] || "", dx, dy - 28, `700 12px ${HUD_FONT}`, muted);
      this._text(
        ready ? "DASH SHIELD READY" : "DASH SHIELD CHARGING",
        dx,
        dy - 8,
        `800 14px ${HUD_FONT}`,
        ready ? rgba("blueBright", 1) : muted,
      );
      ctx.fillStyle = rgba("white", 0.12);
      ctx.fillRect(dx, dy, 190, 8);
      ctx.fillStyle = rgba(ready ? "blueBright" : "muted", 0.95);
      ctx.fillRect(dx, dy, 190 * fraction, 8);
    }
  }

  _drawBanner() {
    const ctx = this.ctx;
    const w = this.width;
    const banner = this.banner;
    const age = banner.maxLife - banner.life;
    const alpha = Math.min(1, age / 180) * Math.min(1, banner.life / 380);
    const slide = this.reducedMotion ? 0 : (1 - Math.min(1, age / 220)) * -70;

    ctx.globalAlpha = alpha;
    ctx.fillStyle = rgba("obsidian", 0.5);
    ctx.fillRect(0, 290, w, 126);
    ctx.fillStyle = rgba("blue", 0.9);
    ctx.fillRect(0, 290, w, 3);
    ctx.fillRect(0, 413, w, 3);

    let size = 62;
    ctx.font = `italic 900 ${size}px ${HUD_FONT}`;
    const measured = finiteOr(ctx.measureText(banner.text).width, 0);
    if (measured > w - 160) size = Math.max(28, Math.floor((size * (w - 160)) / measured));
    ctx.textBaseline = "middle";
    this._text(banner.text, w / 2 + slide, 345, `italic 900 ${size}px ${HUD_FONT}`, "#ffffff", "center");
    let hintSize = 20;
    ctx.font = `700 ${hintSize}px ${HUD_FONT}`;
    const hintWidth = finiteOr(ctx.measureText(banner.hint).width, 0);
    if (hintWidth > w - 120) hintSize = Math.max(13, Math.floor((hintSize * (w - 120)) / hintWidth));
    this._text(banner.hint, w / 2 - slide, 392, `700 ${hintSize}px ${HUD_FONT}`, rgba("blueBright", 1), "center");
    ctx.textBaseline = "alphabetic";
    ctx.globalAlpha = 1;
  }

  _drawFinished(engine, pilot) {
    const ctx = this.ctx;
    const w = this.width;
    ctx.fillStyle = rgba("obsidian", 0.6);
    ctx.fillRect(0, 0, w, this.height);
    // A human run shows its numbers on the telemetry card of the page.
    if (pilot !== "demo") return;
    ctx.textBaseline = "alphabetic";
    this._text("RUN COMPLETE", w / 2, 250, `italic 900 46px ${HUD_FONT}`, "#ffffff", "center");
    this._text(formatScore(engine.score), w / 2, 368, `900 108px ${HUD_FONT}`, rgba("gold", 1), "center");
    this._text(`RANK TIER  ${classifyTier(engine.score)}`, w / 2, 424, `800 28px ${HUD_FONT}`, rgba("blueBright", 1), "center");
    this._text("AUTOMATED DEMO RUN. NOT ON THE LEADERBOARD.", w / 2, 462, `700 16px ${HUD_FONT}`, rgba("muted", 1), "center");
  }
}
