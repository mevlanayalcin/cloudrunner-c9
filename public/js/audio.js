/**
 * CloudRunner 9: Sky Reflex - procedural Web Audio synth.
 *
 * No audio files: the beat, the chimes and every effect are oscillators and
 * filtered noise scheduled on the Web Audio clock.
 *
 * Signal chain: voices -> music / effect buses -> master gain (peak 0.5) ->
 * dynamics compressor -> destination.
 *
 * The audio context is created or resumed only inside resume(), which the
 * page calls from a user gesture (browser autoplay policy). Importing this
 * module does nothing, and the AudioContext constructor and the storage are
 * looked up when they are needed, so the class also runs headless with fakes.
 */

export const MUTE_STORAGE_KEY = "cloudrunner9.muted";
export const MASTER_PEAK = 0.5;
const LOOKAHEAD_S = 0.18;
const SCHEDULER_INTERVAL_MS = 40;
const MAX_STEPS_PER_PASS = 16;
const MAX_VOICES_PER_TYPE = 3;
const STEPS_PER_BAR = 16;
const BPM_BY_LEVEL = Object.freeze([112, 124, 136]);
const OVERDRIVE_BPM_BOOST = 8;
/** Semitone offsets that lift the hit chime as the multiplier climbs from 1x to 8x. */
const MULTIPLIER_STEPS = Object.freeze([0, 2, 4, 7, 9, 12, 14, 16]);
const HIT_BASE_HZ = 587.33;

/** Four-bar loop in A minor: root note and an eight-note arpeggio per bar (MIDI numbers). */
const PROGRESSION = Object.freeze([
  Object.freeze({ root: 45, arp: Object.freeze([57, 60, 64, 69, 72, 69, 64, 60]) }),
  Object.freeze({ root: 41, arp: Object.freeze([53, 57, 60, 65, 69, 65, 60, 57]) }),
  Object.freeze({ root: 48, arp: Object.freeze([55, 60, 64, 67, 72, 67, 64, 60]) }),
  Object.freeze({ root: 43, arp: Object.freeze([55, 59, 62, 67, 71, 67, 62, 59]) }),
]);

function midiToHz(note) {
  return 440 * Math.pow(2, (note - 69) / 12);
}

function clampInt(value, low, high) {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : low;
  return n < low ? low : n > high ? high : n;
}

export class AudioEngine {
  constructor({ AudioContextCtor = null, storage = null, setIntervalFn = null, clearIntervalFn = null } = {}) {
    this._ctor = AudioContextCtor;
    this._storage = storage;
    this._setInterval = setIntervalFn;
    this._clearInterval = clearIntervalFn;

    this.ctx = null;
    this.master = null;
    this.compressor = null;
    this.musicBus = null;
    this.sfxBus = null;
    this.bassBus = null;
    this.arpBus = null;
    this.noiseBuffer = null;

    this.muted = this._readMuted();
    this.masterTarget = this.muted ? 0 : MASTER_PEAK;
    this.musicOn = false;
    this.intensity = 0;
    this.overdrive = false;
    this._timer = null;
    this._step = 0;
    this._nextNoteTime = 0;
  }

  // ----- lifecycle -----------------------------------------------------------

  /**
   * Creates the audio context on first use and resumes it. Call this from a
   * user gesture. Returns true when a context is available.
   */
  resume() {
    try {
      if (!this.ctx) {
        const Ctor = this._ctor || globalThis.AudioContext || globalThis.webkitAudioContext;
        if (typeof Ctor !== "function") return false;
        this._build(new Ctor());
      }
      if (this.ctx.state === "suspended" && typeof this.ctx.resume === "function") {
        const pending = this.ctx.resume();
        if (pending && typeof pending.catch === "function") pending.catch(() => {});
      }
      return true;
    } catch {
      this.ctx = null;
      this.master = null;
      return false;
    }
  }

  /** Pauses the audio clock (used while the tab is hidden). */
  suspend() {
    try {
      if (this.ctx && this.ctx.state === "running" && typeof this.ctx.suspend === "function") {
        const pending = this.ctx.suspend();
        if (pending && typeof pending.catch === "function") pending.catch(() => {});
      }
    } catch {
      // nothing to pause
    }
  }

  isReady() {
    return this.ctx !== null;
  }

  _build(ctx) {
    const master = ctx.createGain();
    master.gain.value = this.masterTarget;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 24;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.2;
    master.connect(compressor);
    compressor.connect(ctx.destination);

    const musicBus = ctx.createGain();
    musicBus.gain.value = 0.5;
    musicBus.connect(master);
    const sfxBus = ctx.createGain();
    sfxBus.gain.value = 0.9;
    sfxBus.connect(master);

    const bassBus = ctx.createBiquadFilter();
    bassBus.type = "lowpass";
    bassBus.frequency.value = 420;
    bassBus.connect(musicBus);
    const arpBus = ctx.createBiquadFilter();
    arpBus.type = "lowpass";
    arpBus.frequency.value = 2600;
    arpBus.connect(musicBus);

    // One second of white noise, reused by every noise voice.
    const length = Math.max(1, Math.floor(ctx.sampleRate || 44100));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate || 44100);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;

    this.ctx = ctx;
    this.master = master;
    this.compressor = compressor;
    this.musicBus = musicBus;
    this.sfxBus = sfxBus;
    this.bassBus = bassBus;
    this.arpBus = arpBus;
    this.noiseBuffer = buffer;
  }

  // ----- mute ------------------------------------------------------------------

  isMuted() {
    return this.muted;
  }

  setMuted(value) {
    this.muted = value === true;
    this.masterTarget = this.muted ? 0 : MASTER_PEAK;
    this._writeMuted();
    this._applyMasterTarget();
    return this.muted;
  }

  toggleMute() {
    return this.setMuted(!this.muted);
  }

  _applyMasterTarget() {
    if (!this.ctx || !this.master) return;
    const gain = this.master.gain;
    const now = this.ctx.currentTime;
    try {
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(gain.value, now);
      gain.linearRampToValueAtTime(this.masterTarget, now + 0.06);
    } catch {
      gain.value = this.masterTarget;
    }
  }

  _getStorage() {
    if (this._storage) return this._storage;
    try {
      return globalThis.localStorage || null;
    } catch {
      return null;
    }
  }

  _readMuted() {
    try {
      const storage = this._getStorage();
      return storage ? storage.getItem(MUTE_STORAGE_KEY) === "1" : false;
    } catch {
      return false;
    }
  }

  _writeMuted() {
    try {
      const storage = this._getStorage();
      if (storage) storage.setItem(MUTE_STORAGE_KEY, this.muted ? "1" : "0");
    } catch {
      // storage is blocked: the choice lasts for this page only
    }
  }

  // ----- voices ------------------------------------------------------------------

  _tone({ type = "sine", freq, endFreq = 0, at, attack = 0.005, decay = 0.15, peak = 0.2, bus = null }) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const end = at + attack + decay;
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), at);
    if (endFreq > 0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), end);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.linearRampToValueAtTime(peak, at + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(gain);
    gain.connect(bus || this.sfxBus);
    osc.start(at);
    osc.stop(end + 0.03);
  }

  _noise({ at, duration = 0.1, peak = 0.1, filterType = "bandpass", freq = 1200, endFreq = 0, q = 1, bus = null }) {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    const end = at + duration;
    source.buffer = this.noiseBuffer;
    source.loop = true;
    filter.type = filterType;
    filter.frequency.setValueAtTime(Math.max(20, freq), at);
    if (endFreq > 0) filter.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), end);
    filter.Q.value = q;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.linearRampToValueAtTime(peak, at + Math.min(0.01, duration / 4));
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(bus || this.sfxBus);
    source.start(at);
    source.stop(end + 0.03);
  }

  // ----- music: lookahead scheduler on the audio clock ---------------------------

  /** Starts the arpeggiated beat. Needs a context, so call resume() first. */
  startMusic() {
    if (!this.ctx) return false;
    if (this.musicOn) return true;
    this.musicOn = true;
    this._step = 0;
    this._nextNoteTime = this.ctx.currentTime + 0.06;
    const setTimer = this._setInterval || globalThis.setInterval;
    if (typeof setTimer === "function") {
      this._timer = setTimer(() => this.scheduleAhead(), SCHEDULER_INTERVAL_MS);
      if (this._timer && typeof this._timer.unref === "function") this._timer.unref();
    }
    this.scheduleAhead();
    return true;
  }

  stopMusic() {
    this.musicOn = false;
    if (this._timer !== null) {
      const clearTimer = this._clearInterval || globalThis.clearInterval;
      if (typeof clearTimer === "function") clearTimer(this._timer);
      this._timer = null;
    }
  }

  /** Tempo in beats per minute: it steps up with the stage and again in overdrive. */
  tempo() {
    return BPM_BY_LEVEL[clampInt(this.intensity, 0, BPM_BY_LEVEL.length - 1)] + (this.overdrive ? OVERDRIVE_BPM_BOOST : 0);
  }

  /** Schedules every sixteenth note that starts within the lookahead time. Returns the count. */
  scheduleAhead() {
    if (!this.musicOn || !this.ctx) return 0;
    const now = this.ctx.currentTime;
    // After a stall (hidden tab) restart from now instead of replaying the backlog.
    if (this._nextNoteTime < now - 0.25) this._nextNoteTime = now + 0.03;
    let scheduled = 0;
    while (this._nextNoteTime < now + LOOKAHEAD_S && scheduled < MAX_STEPS_PER_PASS) {
      this._scheduleStep(this._step, Math.max(this._nextNoteTime, now));
      this._nextNoteTime += 60 / this.tempo() / 4;
      this._step = (this._step + 1) % (STEPS_PER_BAR * PROGRESSION.length);
      scheduled += 1;
    }
    return scheduled;
  }

  _scheduleStep(step, at) {
    const chord = PROGRESSION[Math.floor(step / STEPS_PER_BAR) % PROGRESSION.length];
    const s = step % STEPS_PER_BAR;
    const level = clampInt(this.intensity, 0, 2);
    const hot = this.overdrive;

    // Kick on every beat, clap on beats two and four.
    if (s % 4 === 0) {
      this._tone({ type: "sine", freq: 150, endFreq: 42, at, attack: 0.002, decay: 0.16, peak: 0.5, bus: this.musicBus });
    }
    if (s === 4 || s === 12) {
      this._noise({ at, duration: 0.11, peak: 0.16, filterType: "bandpass", freq: 1800, q: 0.8, bus: this.musicBus });
    }
    // Hats: off-beat eighths, every sixteenth from the second stage on and in overdrive.
    if (s % 4 === 2 || (s % 2 === 1 && (level >= 1 || hot))) {
      this._noise({ at, duration: 0.035, peak: hot ? 0.09 : 0.06, filterType: "highpass", freq: 7000, bus: this.musicBus });
    }
    // Bass: roots on one and three, extra pushes in later stages.
    const push = level >= 1 && (s === 6 || s === 14);
    const octave = level >= 2 && (s === 3 || s === 11);
    if (s === 0 || s === 8 || push || octave) {
      this._tone({
        type: "sawtooth",
        freq: midiToHz(chord.root + (octave ? 12 : 0)),
        at,
        attack: 0.005,
        decay: 0.2,
        peak: 0.2,
        bus: this.bassBus,
      });
    }
    // Arpeggio: eighths in the first stage, sixteenths after that, an octave up in overdrive.
    const every = level === 0 && !hot ? 2 : 1;
    if (s % every === 0) {
      const note = chord.arp[(s / every) % chord.arp.length] + (hot ? 12 : 0);
      this._tone({ type: "square", freq: midiToHz(note), at, attack: 0.004, decay: 0.11, peak: 0.1, bus: this.arpBus });
      if (level >= 2) {
        this._tone({ type: "triangle", freq: midiToHz(note + 12), at, attack: 0.004, decay: 0.08, peak: 0.06, bus: this.arpBus });
      }
    }
  }

  // ----- effects -------------------------------------------------------------------

  /**
   * Plays the effects for one frame of engine events and follows the engine
   * state (stage and overdrive) for the music. Returns the number of events
   * that produced sound.
   */
  handleEvents(events, state) {
    if (state && typeof state === "object") {
      this.intensity = clampInt(state.phaseIndex, 0, 2);
      this.overdrive = state.overdrive === true;
    }
    if (!this.ctx || !Array.isArray(events) || events.length === 0) return 0;
    const at = this.ctx.currentTime + 0.005;
    const perType = new Map();
    let played = 0;
    for (const ev of events) {
      if (!ev || typeof ev.type !== "string") continue;
      const used = perType.get(ev.type) || 0;
      if (used >= MAX_VOICES_PER_TYPE) continue;
      // A few ms between repeats of one type so stacked events do not phase-cancel.
      if (this._playEvent(ev, at + used * 0.018)) {
        perType.set(ev.type, used + 1);
        played += 1;
      }
    }
    return played;
  }

  _hitHz(multiplier) {
    const index = clampInt(multiplier, 1, MULTIPLIER_STEPS.length) - 1;
    return HIT_BASE_HZ * Math.pow(2, MULTIPLIER_STEPS[index] / 12);
  }

  _playEvent(ev, at) {
    switch (ev.type) {
      case "hit": {
        // Crisp laser chime: the pitch rises with the multiplier.
        const hz = this._hitHz(ev.multiplier);
        this._tone({ type: "triangle", freq: hz * 2, endFreq: hz, at, attack: 0.002, decay: 0.12, peak: 0.24 });
        this._tone({ type: "sine", freq: hz * 2, at, attack: 0.002, decay: 0.08, peak: 0.08 });
        this._noise({ at, duration: 0.02, peak: 0.05, filterType: "highpass", freq: 5000 });
        return true;
      }
      case "crit": {
        const hz = this._hitHz(ev.multiplier);
        this._tone({ type: "square", freq: hz, at, attack: 0.002, decay: 0.16, peak: 0.1 });
        this._tone({ type: "sine", freq: hz * 1.5, at: at + 0.05, attack: 0.002, decay: 0.26, peak: 0.2 });
        this._tone({ type: "sine", freq: hz * 2, at: at + 0.1, attack: 0.002, decay: 0.32, peak: 0.16 });
        this._noise({ at, duration: 0.03, peak: 0.06, filterType: "highpass", freq: 6000 });
        return true;
      }
      case "decoyHit":
      case "gliderHit":
        this._tone({ type: "sawtooth", freq: 140, endFreq: 50, at, attack: 0.004, decay: 0.32, peak: 0.28 });
        this._tone({ type: "square", freq: 70, at, attack: 0.004, decay: 0.25, peak: 0.12 });
        this._noise({ at, duration: 0.2, peak: 0.12, filterType: "lowpass", freq: 600 });
        return true;
      case "miss":
        this._tone({ type: "sine", freq: 200, endFreq: 140, at, attack: 0.002, decay: 0.07, peak: 0.08 });
        return true;
      case "comboUp": {
        // Level-up chord: a quick major triad that climbs with the multiplier.
        const root = 60 + MULTIPLIER_STEPS[clampInt(ev.multiplier, 1, MULTIPLIER_STEPS.length) - 1];
        [0, 4, 7].forEach((interval, i) => {
          this._tone({ type: "triangle", freq: midiToHz(root + interval), at: at + i * 0.03, attack: 0.004, decay: 0.25, peak: 0.12 });
        });
        return true;
      }
      case "overdrive":
        [72, 76, 79, 84, 88, 91].forEach((note, i) => {
          this._tone({ type: "sawtooth", freq: midiToHz(note), at: at + i * 0.055, attack: 0.004, decay: 0.2, peak: 0.12 });
        });
        this._noise({ at, duration: 0.5, peak: 0.08, filterType: "highpass", freq: 2000, endFreq: 9000 });
        return true;
      case "comboDrop":
        if (!(ev.from >= 3)) return false;
        this._tone({ type: "triangle", freq: 392, at, attack: 0.004, decay: 0.12, peak: 0.12 });
        this._tone({ type: "triangle", freq: 262, at: at + 0.09, attack: 0.004, decay: 0.18, peak: 0.12 });
        return true;
      case "phaseStart":
        this._noise({ at, duration: 0.6, peak: 0.14, filterType: "bandpass", freq: 300, endFreq: 4200, q: 1.2 });
        this._tone({ type: "sawtooth", freq: 110, endFreq: 440, at, attack: 0.02, decay: 0.55, peak: 0.1 });
        return true;
      case "dash":
        // Shield whoosh: band-passed noise swept upward.
        this._noise({ at, duration: 0.34, peak: 0.26, filterType: "bandpass", freq: 500, endFreq: 3400, q: 0.9 });
        this._tone({ type: "sine", freq: 300, endFreq: 900, at, attack: 0.01, decay: 0.25, peak: 0.08 });
        return true;
      case "shockwaveSpawn":
        this._tone({ type: "sine", freq: 70, endFreq: 110, at, attack: 0.02, decay: 0.3, peak: 0.12 });
        return true;
      case "shockwaveCleared":
        this._tone({ type: "sine", freq: 1175, at, attack: 0.002, decay: 0.2, peak: 0.14 });
        this._tone({ type: "sine", freq: 1760, at: at + 0.04, attack: 0.002, decay: 0.22, peak: 0.12 });
        return true;
      case "shardCollected":
        this._tone({ type: "sine", freq: 1319, at, attack: 0.002, decay: 0.09, peak: 0.14 });
        this._tone({ type: "sine", freq: 1760, at: at + 0.05, attack: 0.002, decay: 0.14, peak: 0.12 });
        return true;
      case "beamActive":
        this._tone({ type: "sawtooth", freq: 92, at, attack: 0.004, decay: 0.16, peak: 0.09 });
        return true;
      case "coreDamaged":
        this._tone({ type: "square", freq: 196, at, attack: 0.002, decay: 0.07, peak: 0.1 });
        this._noise({ at, duration: 0.03, peak: 0.05, filterType: "highpass", freq: 3000 });
        return true;
      case "coreAbsorb":
        this._tone({ type: "sine", freq: 120, at, attack: 0.002, decay: 0.04, peak: 0.05 });
        return true;
      case "coreShieldBreak":
        // Shield break boom with a bright tail.
        this._tone({ type: "sine", freq: 130, endFreq: 32, at, attack: 0.004, decay: 0.75, peak: 0.5 });
        this._noise({ at, duration: 0.6, peak: 0.3, filterType: "lowpass", freq: 900, endFreq: 120 });
        [880, 1108.73, 1318.51].forEach((hz, i) => {
          this._tone({ type: "sine", freq: hz, at: at + 0.08 + i * 0.03, attack: 0.004, decay: 0.5, peak: 0.1 });
        });
        return true;
      case "finished":
        // Round-end sting.
        [57, 64, 69, 73, 76].forEach((note, i) => {
          this._tone({ type: "triangle", freq: midiToHz(note), at: at + i * 0.04, attack: 0.006, decay: 1.1, peak: 0.14 });
        });
        return true;
      default:
        return false;
    }
  }
}
