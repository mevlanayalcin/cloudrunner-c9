/**
 * CloudRunner 9: Sky Reflex - page controller.
 *
 * The only module that touches the page. It wires the pure engine, the demo
 * pilot, the renderer and the audio synth to the canvas, the buttons and the
 * Worker API. Page content is built with createElement and textContent only.
 *
 * createApp(host) takes the window, the document and fetch from its argument
 * (defaulting to the real ones), so the whole controller can also be driven
 * headless with stand-ins. The module boots itself when it is loaded in a page.
 */
import { ARENA_HEIGHT, ARENA_WIDTH, GameEngine, MAX_CATCHUP_TICKS, PHASES, TICK_RATE } from "./game-engine.js";
import { createDemoPilot } from "./demo-pilot.js";
import { buildCoachFallback, sanitizeCoachStats } from "./leaderboard-core.js";
import { AudioEngine } from "./audio.js";
import { Renderer, formatScore } from "./renderer.js";

export const LEADERBOARD_POLL_MS = 20000;
export const RESULTS_IDLE_MS = 25000;
export const DEMO_END_HOLD_MS = 4500;
export const COACH_WAIT_MS = 7000;
export const MAX_PIXEL_RATIO = 2;
export const LEADERBOARD_ROWS = 15;
/** Presses waiting for a frame. More than this many in one frame are dropped. */
export const MAX_QUEUED_PRESSES = 4;
const TICK_MS = 1000 / TICK_RATE;

const MOVE_CODES = Object.freeze({
  KeyW: "up",
  ArrowUp: "up",
  KeyS: "down",
  ArrowDown: "down",
  KeyA: "left",
  ArrowLeft: "left",
  KeyD: "right",
  ArrowRight: "right",
});

function clamp(value, low, high) {
  return value < low ? low : value > high ? high : value;
}

export function createApp(host = {}) {
  const win = host.window || globalThis.window;
  const doc = host.document || globalThis.document;
  const fetchFn = host.fetch || ((...args) => globalThis.fetch(...args));
  if (!win || !doc) throw new Error("CloudRunner 9 needs a window and a document");

  const nowMs = () => (win.performance && typeof win.performance.now === "function" ? win.performance.now() : Date.now());
  const must = (id) => {
    const node = doc.getElementById(id);
    if (!node) throw new Error(`Missing element #${id}`);
    return node;
  };
  const el = (tag, text = "", className = "") => {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  const ui = {
    stage: must("stage"),
    canvas: must("arena"),
    startOverlay: must("start-overlay"),
    playBtn: must("play-btn"),
    demoBtn: must("demo-btn"),
    practiceFlick: must("practice-flick"),
    practiceDodge: must("practice-dodge"),
    practiceFinale: must("practice-finale"),
    muteBtn: must("mute-btn"),
    fullscreenBtn: must("fullscreen-btn"),
    dashBtn: must("dash-btn"),
    runControls: must("run-controls"),
    runMuteBtn: must("run-mute-btn"),
    exitBtn: must("exit-btn"),
    leaderboardPanel: must("leaderboard-panel"),
    leaderboardList: must("leaderboard-list"),
    leaderboardStatus: must("leaderboard-status"),
    telemetryCard: must("telemetry-card"),
    telemetryTitle: must("telemetry-title"),
    statTier: must("stat-tier"),
    statScore: must("stat-score"),
    statAccuracy: must("stat-accuracy"),
    statReaction: must("stat-reaction"),
    statCombo: must("stat-combo"),
    statDetail: must("stat-detail"),
    coachTip: must("coach-tip"),
    submitRow: must("submit-row"),
    playerTag: must("player-tag"),
    submitBtn: must("submit-score-btn"),
    submitStatus: must("submit-status"),
    playAgainBtn: must("play-again-btn"),
    menuBtn: must("menu-btn"),
  };

  const ctx = ui.canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("This browser has no 2D canvas");

  // ----- HiDPI backing store ---------------------------------------------------
  let ratioQuery = null;
  let ratioListener = null;

  function watchPixelRatio() {
    if (typeof win.matchMedia !== "function") return;
    if (ratioQuery && ratioListener && typeof ratioQuery.removeEventListener === "function") {
      ratioQuery.removeEventListener("change", ratioListener);
    }
    ratioQuery = win.matchMedia(`(resolution: ${Number(win.devicePixelRatio) || 1}dppx)`);
    ratioListener = () => fitCanvas();
    if (ratioQuery && typeof ratioQuery.addEventListener === "function") {
      ratioQuery.addEventListener("change", ratioListener);
    }
  }

  /** Sizes the backing store to 1280x720 times the pixel ratio (capped at 2) and maps drawing to 1280x720 units. */
  function fitCanvas() {
    const ratio = clamp(Number(win.devicePixelRatio) || 1, 1, MAX_PIXEL_RATIO);
    const width = Math.round(ARENA_WIDTH * ratio);
    const height = Math.round(ARENA_HEIGHT * ratio);
    if (ui.canvas.width !== width) ui.canvas.width = width;
    if (ui.canvas.height !== height) ui.canvas.height = height;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    watchPixelRatio();
    return ratio;
  }

  fitCanvas();
  win.addEventListener("resize", fitCanvas);

  // ----- renderer and audio --------------------------------------------------------
  const motionQuery = typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const renderer = new Renderer(ctx, {
    width: ARENA_WIDTH,
    height: ARENA_HEIGHT,
    reducedMotion: Boolean(motionQuery && motionQuery.matches),
    createCanvas: (width, height) => {
      const canvas = doc.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas;
    },
  });
  if (motionQuery && typeof motionQuery.addEventListener === "function") {
    motionQuery.addEventListener("change", (event) => renderer.setReducedMotion(event.matches === true));
  }

  let storage = null;
  try {
    storage = win.localStorage || null;
  } catch {
    storage = null;
  }
  const audio = new AudioEngine({
    AudioContextCtor: win.AudioContext || win.webkitAudioContext || null,
    storage,
    setIntervalFn: (fn, ms) => win.setInterval(fn, ms),
    clearIntervalFn: (handle) => win.clearInterval(handle),
  });

  // ----- run state -------------------------------------------------------------------
  /** attract | demo | play | practice | results */
  let mode = "attract";
  let engine = null;
  let pilot = null;
  let soundOn = false;
  let lastFrameMs = null;
  let demoAccumulator = 0;
  let finishedHandled = false;
  let holdUntil = 0;
  let resultsDeadline = 0;
  let rafId = null;
  let pollId = null;
  let stopped = false;
  let lastRun = { kind: "gauntlet", practicePhase: null };
  let lastTelemetry = null;
  let submitted = false;
  let submitting = false;
  let coachRequestId = 0;
  let highlight = null;
  let seedState = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;

  const input = { pointerX: ARENA_WIDTH / 2, pointerY: ARENA_HEIGHT / 2, dash: false };
  /** Presses in arena coordinates, oldest first. Each one is shot where it happened. */
  const presses = [];
  const keys = { up: false, down: false, left: false, right: false };

  function nextSeed() {
    seedState = (Math.imul(seedState, 1664525) + 1013904223) >>> 0;
    return seedState;
  }

  function isPlaying() {
    return mode === "play" || mode === "practice";
  }

  /** The touch DASH button is on screen only while a human flies the glider (stages 2 and 3). */
  function syncDashButton() {
    const show = isPlaying() && engine !== null && !engine.finished && engine.glider.active === true;
    if (ui.dashBtn.hidden === show) ui.dashBtn.hidden = !show;
  }

  function setMode(next) {
    mode = next;
    ui.stage.dataset.mode = next;
    ui.startOverlay.hidden = !(next === "attract" || next === "demo");
    ui.leaderboardPanel.hidden = !(next === "attract" || next === "results");
    ui.telemetryCard.hidden = next !== "results";
    ui.runControls.hidden = !(next === "play" || next === "practice");
    syncDashButton();
  }

  function startRun({ kind, practicePhase = null, demo, gesture, nextMode }) {
    engine = new GameEngine({ seed: nextSeed(), mode: kind, practicePhase: practicePhase || "flick" });
    pilot = demo ? createDemoPilot({ seed: engine.seed }) : null;
    lastRun = { kind, practicePhase };
    finishedHandled = false;
    demoAccumulator = 0;
    holdUntil = 0;
    presses.length = 0;
    input.dash = false;
    keys.up = keys.down = keys.left = keys.right = false;
    coachRequestId += 1;
    if (!demo) highlight = null;

    audio.stopMusic();
    soundOn = gesture === true && audio.resume();
    if (soundOn) audio.startMusic();

    if (!demo && doc.activeElement && typeof doc.activeElement.blur === "function") doc.activeElement.blur();
    setMode(nextMode);
  }

  /** Attract loop: a silent demo pilot gauntlet that restarts with a new seed when it ends. */
  function startAttract() {
    startRun({ kind: "gauntlet", demo: true, gesture: false, nextMode: "attract" });
  }

  /** Demo on demand: the same pilot with sound and a compact dock. */
  function startDemo() {
    startRun({ kind: "gauntlet", demo: true, gesture: true, nextMode: "demo" });
  }

  /** A fresh human gauntlet. Works at any moment, including in the middle of a demo run. */
  function startPlay() {
    startRun({ kind: "gauntlet", demo: false, gesture: true, nextMode: "play" });
  }

  function startPractice(phaseId) {
    startRun({ kind: "practice", practicePhase: phaseId, demo: false, gesture: true, nextMode: "practice" });
  }

  // ----- leaderboard -------------------------------------------------------------------
  function renderLeaderboard(rows) {
    const items = [];
    for (const row of Array.isArray(rows) ? rows.slice(0, LEADERBOARD_ROWS) : []) {
      if (!row || typeof row !== "object") continue;
      const item = el("li", "", "lb-row");
      if (row.rank === 1) item.classList.add("is-top");
      if (highlight && row.rank === highlight.rank && row.score === highlight.score && row.benchmark !== true) {
        item.classList.add("is-you");
      }
      item.append(
        el("span", String(row.rank), "lb-rank"),
        el("span", String(row.playerTag), "lb-tag"),
        row.benchmark === true ? el("span", "BENCHMARK", "lb-chip") : el("span", "", "lb-spacer"),
        el("span", formatScore(row.score), "lb-score"),
      );
      item.title = `${row.tier} | ${row.accuracyPct}% accuracy | ${row.avgReactionMs} ms | peak combo ${row.maxCombo}`;
      items.push(item);
    }
    ui.leaderboardList.replaceChildren(...items);
  }

  function refreshLeaderboard() {
    return Promise.resolve()
      .then(() => fetchFn("/api/leaderboard", { headers: { Accept: "application/json" } }))
      .then((response) => {
        if (!response || !response.ok) throw new Error("leaderboard unavailable");
        return response.json();
      })
      .then((body) => {
        if (!body || !Array.isArray(body.leaderboard)) throw new Error("leaderboard malformed");
        renderLeaderboard(body.leaderboard);
        ui.leaderboardStatus.textContent = `${body.total} runs. BENCHMARK rows are reference scores.`;
      })
      .catch(() => {
        ui.leaderboardStatus.textContent = "Leaderboard offline. The game still works.";
      });
  }

  function postJson(path, payload) {
    return Promise.resolve()
      .then(() =>
        fetchFn(path, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(payload),
        }),
      )
      .then((response) =>
        Promise.resolve()
          .then(() => response.json())
          .catch(() => null)
          .then((body) => ({ status: response.status, body })),
      );
  }

  // ----- results card ------------------------------------------------------------------
  function touchResults() {
    resultsDeadline = nowMs() + RESULTS_IDLE_MS;
  }

  function localCoachTip(telemetry) {
    return buildCoachFallback(sanitizeCoachStats(telemetry));
  }

  function requestCoach(telemetry) {
    coachRequestId += 1;
    const requestId = coachRequestId;
    let settled = false;
    const show = (text) => {
      if (settled || requestId !== coachRequestId) return;
      settled = true;
      ui.coachTip.textContent = text;
    };
    ui.coachTip.textContent = "Coach is reviewing your run...";
    win.setTimeout(() => show(localCoachTip(telemetry)), COACH_WAIT_MS);
    postJson("/api/coach-recap", {
      accuracyPct: telemetry.accuracyPct,
      avgReactionMs: telemetry.avgReactionMs,
      maxCombo: telemetry.maxCombo,
      score: telemetry.score,
      tier: telemetry.tier,
    })
      .then(({ body }) => {
        const tip = body && typeof body.tip === "string" ? body.tip.trim() : "";
        show(tip || localCoachTip(telemetry));
      })
      .catch(() => show(localCoachTip(telemetry)));
  }

  function showResults() {
    const telemetry = engine.getTelemetry();
    const ranked = telemetry.mode === "gauntlet";
    lastTelemetry = telemetry;
    submitted = false;
    submitting = false;

    ui.telemetryTitle.textContent = ranked ? "Run Telemetry" : `Practice Telemetry: ${engine.phaseName}`;
    ui.statTier.textContent = telemetry.tier;
    ui.statScore.textContent = formatScore(telemetry.score);
    ui.statAccuracy.textContent = telemetry.accuracyPct.toFixed(1);
    ui.statReaction.textContent = String(telemetry.avgReactionMs);
    ui.statCombo.textContent = String(telemetry.maxCombo);
    ui.statDetail.textContent =
      `Hits ${telemetry.hits} of ${telemetry.shots} shots | Crits ${telemetry.crits} | Decoys hit ${telemetry.decoysHit} | ` +
      `Shards ${telemetry.shardsCollected} | Glider hits ${telemetry.gliderHits} | Core breaks ${telemetry.coreBreaks}`;

    ui.submitRow.hidden = !ranked;
    ui.submitBtn.disabled = !ranked;
    ui.playerTag.disabled = !ranked;
    ui.playerTag.value = "";
    ui.submitStatus.textContent = ranked ? "" : "Practice rounds are not ranked. Play the 60s gauntlet to enter the leaderboard.";
    ui.playAgainBtn.textContent = ranked ? "Play Again" : "Practice Again";

    setMode("results");
    touchResults();
    if (ranked) requestCoach(telemetry);
    else ui.coachTip.textContent = localCoachTip(telemetry);
    refreshLeaderboard();
  }

  /** Sends the finished gauntlet to the leaderboard. At most one accepted or rejected submission per run. */
  function submitScore() {
    if (mode !== "results" || submitted || submitting || !lastTelemetry || lastTelemetry.mode !== "gauntlet") return;
    const telemetry = lastTelemetry;
    submitting = true;
    ui.submitBtn.disabled = true;
    ui.submitStatus.textContent = "Submitting...";
    touchResults();
    postJson("/api/leaderboard", {
      playerTag: String(ui.playerTag.value || ""),
      score: telemetry.score,
      accuracyPct: telemetry.accuracyPct,
      avgReactionMs: telemetry.avgReactionMs,
      maxCombo: telemetry.maxCombo,
      tier: telemetry.tier,
    })
      .then(({ status, body }) => {
        submitting = false;
        if (lastTelemetry !== telemetry) return;
        if (status === 200 && body && body.ok === true) {
          submitted = true;
          ui.playerTag.disabled = true;
          if (body.entry && typeof body.entry.playerTag === "string") ui.playerTag.value = body.entry.playerTag;
          ui.submitStatus.textContent =
            typeof body.rank === "number"
              ? `Rank #${body.rank} of ${body.total} on the booth board.`
              : "Submitted. The board is full and this run sits below the stored rows.";
          highlight = typeof body.rank === "number" ? { rank: body.rank, score: telemetry.score } : null;
          renderLeaderboard(body.leaderboard);
        } else if (status === 429) {
          ui.submitBtn.disabled = false;
          ui.submitStatus.textContent = "The board is busy. Try again in a moment.";
        } else if (status >= 400 && status < 500) {
          submitted = true;
          ui.submitStatus.textContent = "The leaderboard did not accept this run.";
        } else {
          ui.submitBtn.disabled = false;
          ui.submitStatus.textContent = "Could not reach the leaderboard. Try again.";
        }
        touchResults();
      })
      .catch(() => {
        submitting = false;
        if (lastTelemetry !== telemetry) return;
        ui.submitBtn.disabled = false;
        ui.submitStatus.textContent = "Could not reach the leaderboard. Try again.";
      });
  }

  // ----- main loop -----------------------------------------------------------------------
  function onRunFinished(frameMs) {
    audio.stopMusic();
    if (pilot) {
      // Demo and attract runs never reach the leaderboard: hold the final frame, then fly again.
      holdUntil = frameMs + DEMO_END_HOLD_MS;
      return;
    }
    showResults();
  }

  /** One frame: advance the engine by the elapsed time, draw, play sound. */
  function frame(frameMs) {
    if (stopped) return;
    if (doc.hidden === true) {
      lastFrameMs = null;
      return;
    }
    const dt = lastFrameMs === null ? 0 : Math.max(0, frameMs - lastFrameMs);
    lastFrameMs = frameMs;

    if (!engine.finished) {
      if (pilot) {
        // The pilot answers once per engine tick, so the demo steps tick by tick.
        demoAccumulator += dt;
        let ticks = Math.floor(demoAccumulator / TICK_MS + 1e-9);
        if (ticks > MAX_CATCHUP_TICKS) {
          ticks = MAX_CATCHUP_TICKS;
          demoAccumulator = 0;
        } else {
          demoAccumulator -= ticks * TICK_MS;
        }
        for (let i = 0; i < ticks && !engine.finished; i += 1) engine.step(pilot.nextInput(engine));
      } else {
        // The oldest waiting press rides on this frame and is shot where it happened,
        // wherever the pointer has moved since.
        const press = presses.length > 0 ? presses[0] : null;
        const ran = engine.advance(dt, {
          pointerX: input.pointerX,
          pointerY: input.pointerY,
          fire: press !== null,
          fireX: press !== null ? press.x : undefined,
          fireY: press !== null ? press.y : undefined,
          dash: input.dash,
          moveX: (keys.right ? 1 : 0) - (keys.left ? 1 : 0),
          moveY: (keys.down ? 1 : 0) - (keys.up ? 1 : 0),
        });
        // A frame without a tick leaves the press latched in the engine. It is handed in
        // again on the next frame, which keeps it one shot at the same place.
        if (ran > 0 && press !== null) presses.shift();
        input.dash = false;
      }
      syncDashButton();
    }

    const events = engine.drainEvents();
    renderer.render(engine, { nowMs: frameMs, dtMs: dt, events, pilot: pilot ? "demo" : "human" });
    if (soundOn) audio.handleEvents(events, engine);

    if (engine.finished && !finishedHandled) {
      finishedHandled = true;
      onRunFinished(frameMs);
    }
    if (engine.finished && pilot && frameMs >= holdUntil) startAttract();
    else if (mode === "results" && nowMs() >= resultsDeadline) startAttract();
  }

  function loop(frameMs) {
    if (stopped) return;
    rafId = win.requestAnimationFrame(loop);
    frame(frameMs);
  }

  // ----- pointer, keyboard and touch input -------------------------------------------------
  /** Maps a pointer event to arena coordinates, or null while the canvas has no size. */
  function arenaPoint(event) {
    const rect = ui.canvas.getBoundingClientRect();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
    return {
      x: clamp(((event.clientX - rect.left) / rect.width) * ARENA_WIDTH, 0, ARENA_WIDTH),
      y: clamp(((event.clientY - rect.top) / rect.height) * ARENA_HEIGHT, 0, ARENA_HEIGHT),
    };
  }

  function trackPointer(event) {
    const point = arenaPoint(event);
    if (point) {
      input.pointerX = point.x;
      input.pointerY = point.y;
    }
    return point;
  }

  ui.canvas.addEventListener("pointermove", trackPointer);
  ui.canvas.addEventListener("pointerdown", (event) => {
    const point = trackPointer(event);
    if (!isPlaying()) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    try {
      ui.canvas.setPointerCapture(event.pointerId);
    } catch {
      // capture is a convenience only
    }
    // The press keeps its own position: moves that arrive before the next frame do not shift the shot.
    if (presses.length < MAX_QUEUED_PRESSES) presses.push(point || { x: input.pointerX, y: input.pointerY });
  });
  ui.canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  ui.dashBtn.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    if (isPlaying()) input.dash = true;
  });

  function isTyping(event) {
    const target = event.target;
    const tag = target && typeof target.tagName === "string" ? target.tagName.toUpperCase() : "";
    return tag === "INPUT" || tag === "TEXTAREA";
  }

  win.addEventListener("keydown", (event) => {
    if (isTyping(event)) {
      if (mode === "results") touchResults();
      if (event.key === "Enter" && event.target === ui.playerTag) submitScore();
      return;
    }
    const direction = MOVE_CODES[event.code];
    if (direction) {
      if (isPlaying()) {
        keys[direction] = true;
        event.preventDefault();
      }
      return;
    }
    if (event.code === "Space") {
      if (isPlaying()) {
        if (!event.repeat) input.dash = true;
        event.preventDefault();
      }
      return;
    }
    if (event.repeat) return;
    const onButton = event.target && typeof event.target.tagName === "string" && event.target.tagName.toUpperCase() === "BUTTON";
    if (event.code === "KeyM") toggleMute();
    else if (event.code === "Escape" && mode !== "attract") startAttract();
    else if (event.code === "Enter" && !onButton && (mode === "attract" || mode === "demo")) startPlay();
  });

  win.addEventListener("keyup", (event) => {
    const direction = MOVE_CODES[event.code];
    if (direction) keys[direction] = false;
    if (event.code === "Space" && isPlaying() && !isTyping(event)) event.preventDefault();
  });

  win.addEventListener("blur", () => {
    keys.up = keys.down = keys.left = keys.right = false;
  });

  doc.addEventListener("visibilitychange", () => {
    // Skip the time spent hidden: the next frame starts from zero elapsed time.
    lastFrameMs = null;
    if (doc.hidden === true) audio.suspend();
    else if (soundOn) audio.resume();
  });

  // ----- buttons -------------------------------------------------------------------------------
  function syncMuteButton() {
    const muted = audio.isMuted();
    ui.muteBtn.setAttribute("aria-pressed", muted ? "true" : "false");
    ui.muteBtn.textContent = muted ? "Sound: Off" : "Sound: On";
    ui.runMuteBtn.setAttribute("aria-pressed", muted ? "true" : "false");
    ui.runMuteBtn.textContent = muted ? "MUTED" : "MUTE";
  }

  function toggleMute() {
    audio.toggleMute();
    syncMuteButton();
  }

  function toggleFullscreen() {
    try {
      if (doc.fullscreenElement) {
        if (typeof doc.exitFullscreen === "function") {
          const pending = doc.exitFullscreen();
          if (pending && typeof pending.catch === "function") pending.catch(() => {});
        }
      } else if (typeof ui.stage.requestFullscreen === "function") {
        const pending = ui.stage.requestFullscreen();
        if (pending && typeof pending.catch === "function") pending.catch(() => {});
      }
    } catch {
      // fullscreen is optional
    }
  }

  ui.practiceFlick.textContent = PHASES[0].name;
  ui.practiceDodge.textContent = PHASES[1].name;
  ui.practiceFinale.textContent = PHASES[2].name;

  ui.playBtn.addEventListener("click", startPlay);
  ui.demoBtn.addEventListener("click", startDemo);
  ui.practiceFlick.addEventListener("click", () => startPractice(PHASES[0].id));
  ui.practiceDodge.addEventListener("click", () => startPractice(PHASES[1].id));
  ui.practiceFinale.addEventListener("click", () => startPractice(PHASES[2].id));
  ui.muteBtn.addEventListener("click", toggleMute);
  ui.runMuteBtn.addEventListener("click", () => {
    toggleMute();
    // Focus goes back to the page so Space keeps meaning Dash Shield.
    if (typeof ui.runMuteBtn.blur === "function") ui.runMuteBtn.blur();
  });
  ui.exitBtn.addEventListener("click", startAttract);
  ui.fullscreenBtn.addEventListener("click", toggleFullscreen);
  ui.submitBtn.addEventListener("click", submitScore);
  ui.playAgainBtn.addEventListener("click", () => {
    if (lastRun.kind === "practice" && lastRun.practicePhase) startPractice(lastRun.practicePhase);
    else startPlay();
  });
  ui.menuBtn.addEventListener("click", startAttract);
  for (const type of ["pointerdown", "pointermove", "input"]) {
    ui.telemetryCard.addEventListener(type, touchResults);
  }
  doc.addEventListener("fullscreenchange", () => {
    ui.fullscreenBtn.textContent = doc.fullscreenElement ? "Exit Fullscreen" : "Fullscreen";
  });

  // ----- boot ------------------------------------------------------------------------------------
  syncMuteButton();
  startAttract();
  refreshLeaderboard();
  pollId = win.setInterval(() => {
    // Refresh the board only while nobody is playing.
    if (isPlaying() || doc.hidden === true) return;
    refreshLeaderboard();
  }, LEADERBOARD_POLL_MS);
  rafId = win.requestAnimationFrame(loop);

  return {
    get mode() {
      return mode;
    },
    get engine() {
      return engine;
    },
    get pilotActive() {
      return pilot !== null;
    },
    get soundOn() {
      return soundOn;
    },
    renderer,
    audio,
    frame,
    fitCanvas,
    startAttract,
    startDemo,
    startPlay,
    startPractice,
    submitScore,
    refreshLeaderboard,
    stop() {
      stopped = true;
      audio.stopMusic();
      if (rafId !== null && typeof win.cancelAnimationFrame === "function") win.cancelAnimationFrame(rafId);
      if (pollId !== null) win.clearInterval(pollId);
    },
  };
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  createApp();
}
