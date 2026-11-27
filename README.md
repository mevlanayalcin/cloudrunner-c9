# CloudRunner 9: Sky Reflex

A 60-second reflex arcade gauntlet for a live event booth, built for the Cloud9 x JetBrains "Sky's The Limit" Hackathon 2026, Category 3: Event Mini Game.

- **Live game:** https://cloudrunner-c9.bedir-ai.workers.dev
- **Repository:** https://github.com/mevlanayalcin/cloudrunner-c9
- **Demo video:** 1080p live gameplay demo (`cloudrunner-c9-demo-1080p.mp4` — uploaded to YouTube for Devpost submission)
- **License:** MIT

The goal reads in three seconds: aim and click the cyan orbs, dodge the red beams, break the core. One run lasts exactly 60 seconds and ends with a telemetry card and a place on the booth leaderboard.

## The 60-second loop

Every gauntlet runs three stages of 20 seconds each, back to back. Each stage can also be played alone from the practice selector.

| Time | Stage | What you do |
| --- | --- | --- |
| 0-20 s | SKY-AIM FLICK | Click cyan target orbs before their timing ring closes. Gold bullseyes are crits worth 2x. Red decoys cost 150 points and the streak if you shoot them. |
| 20-40 s | PULSE DODGE ARENA | Steer the Cloud-Glider away from telegraphed crimson beams and expanding shockwave rings, collect golden Surge Shards, and use the Dash Shield for 0.5 s of invulnerability that also clears nearby shockwaves. |
| 40-60 s | TACTICAL OVERDRIVE FINALE | Moving targets, beam lanes and a boss core at the same time. Every core hit removes one shield point, and breaking the shield pays a 600 point bonus times the multiplier. Lanes are aimed at the glider. |

In the finale the pointer both aims the shots and leads the glider, so the glider trails every shot across the arena. A glider that follows the pointer therefore holds at the edge of a lane (telegraphed or active) instead of flying into it, and slides along that edge. A lane that appears on top of the glider still has to be left, or dashed through, before it fires. Steering with W A S D or the arrow keys is never held back. In simulated finale practice rounds over seeds 1 to 40 the demo pilot scored a median of 27,797.5 when it steered with keys and 27,120 when its glider only followed its aim pointer (0.03 glider hits per round). With the hold rule switched off the pointer-steered figure was 13,162.5 with 5.45 hits per round. This rule was chosen from simulation, not from a play-test.

Combo: every three streak points raise the multiplier by one, from 1x up to 8x OVERDRIVE at a streak of 21. A miss, a decoy, an expired target or a glider hit resets the streak. Three seconds without a streak action drops the multiplier one step.

## Controls

| Input | Action |
| --- | --- |
| Mouse move or finger drag | Aim, and steer the glider toward the pointer |
| Click or tap | Shoot (stages 1 and 3), Dash Shield (stage 2). A shot lands where the press happened, even when the pointer moves on before the next frame is drawn. |
| W A S D or arrow keys | Steer the glider directly. After a key press the glider ignores the pointer for two seconds. |
| Space, or the on-screen DASH button on touch screens | Dash Shield. The DASH button is shown in stages 2 and 3 only, in the top right corner, where no target and no part of the core can be. |
| On-screen MUTE button, or M | Mute or unmute |
| On-screen EXIT button, or Esc | Back to the attract screen |
| Enter | Start a gauntlet from the attract screen |

The MUTE and EXIT buttons stay on screen during every human run, so a touch-only booth needs no keyboard. The start screen names the controls under the how-to line, each stage banner repeats the keys for that stage, and a key reminder stays next to the Dash Shield meter while the glider flies.

## Booth behaviour

- **Attract mode.** On load the AI Demo Pilot flies a full gauntlet in silence and starts again with a new seed when it ends. The run is marked `AI DEMO PILOT` on the canvas and on the page.
- **Take over at any second.** `PLAY 60s GAUNTLET` stays on screen during every demo run and starts a fresh human run immediately.
- **AI Demo Pilot button.** Starts the same pilot on demand with sound and a compact layout.
- **Idle return.** A telemetry card that nobody touches for about 25 seconds gives way to the attract mode.
- **Sound** starts only after a click or key press (browser autoplay policy). The mute choice is kept in `localStorage`.

The AI Demo Pilot is a deterministic heuristic autopilot, not a learned model. It reads the public engine state once per tick and returns the same input object a human produces: it sweeps a virtual pointer toward the best armed target after a reaction delay of at least 10 ticks, prefers crits, never fires on a decoy on purpose, misses now and then from its own seeded generator, steers away from hazards and attacks the core. Over seeds 1 to 40 it scored between 51,110 and 86,555 (median 70,852.5) in simulation on the build host. Demo and practice runs are never submitted to the leaderboard.

## Telemetry and rank tiers

The post-round card shows Score, Accuracy %, Avg Reaction (ms), Peak Combo and the Pro Rank Tier. Reaction time is measured in engine ticks from target spawn to hit, and the smallest value the engine can record is 100 ms. With up to five targets on screen the figure includes the time a target waits its turn, so it runs well above a bare reflex time: in simulation over seeds 1 to 40 the scripted reference pilots recorded medians of 362 ms (elite), 548 ms (the AI Demo Pilot), 682 ms (regular player), 999 ms (casual player) and 1,242 ms (first-time visitor). The benchmark rows on the leaderboard quote reaction figures on the same scale.

The Match Coach places accuracy, reaction and peak combo on a ladder built from the median stats of those five reference pilots and gives its tip for the stat that sits lowest. Over the 200 reference runs it chose the combo 92 times, accuracy 54 times and reaction 54 times. The ladder comes from simulated pilots, not from human runs.

| Tier | Minimum score |
| --- | --- |
| MIST | 0 |
| VAPOR | 8,000 |
| CIRRUS | 18,000 |
| STRATOS | 32,000 |
| SKYWARD | 50,000 |
| ZENITH | 75,000 |
| APEX 9 | 105,000 |

## Architecture

Static assets and a small API on one Cloudflare Worker. Plain JavaScript ES modules, no bundler, no npm dependencies.

| File | Role |
| --- | --- |
| `public/js/game-engine.js` | Deterministic fixed-step engine: 60 ticks per second, seeded generator, no clock, no page access. Same seed and same inputs give the same run. A shot is resolved at the position of the press, which the input carries separately from the pointer. |
| `public/js/demo-pilot.js` | The heuristic AI Demo Pilot. |
| `public/js/leaderboard-core.js` | Tag sanitising, submission validation, the sorted score store, benchmark rows, the coach reference ladder and the built-in coach. Shared by the Worker and the page. |
| `public/js/renderer.js` | Canvas renderer (1280x720 logical units): parallax cloud horizon and grid, glow sprites, particles, popups, shake, hit-stop, HUD and combo gauge. Effects never change engine time. Hit-stop holds the picture for at most 80 ms and is used only in the flick stage, where targets stand still; in the dodge stage and the finale every frame is drawn. |
| `public/js/audio.js` | Web Audio synth: arpeggiated beat on a lookahead scheduler, effects and mute. No audio files. |
| `public/js/app.js` | Page controller: main loop, input, modes, telemetry card, leaderboard and coach requests. Builds page content with `createElement` and `textContent` only. |
| `public/index.html`, `public/styles.css`, `public/favicon.svg` | Markup, styles and icon. No inline script or style, no external URL. |
| `worker/index.js` | Worker: API routes and static asset serving with a same-origin Content-Security-Policy on HTML. |
| `worker/state.js` | The per-isolate state (leaderboard, coach cache, model budget, submission throttle) and a reset helper for the tests. |
| `tests/cloudrunner.test.mjs` | The unit and headless smoke tests. |

All art and sound is generated in code: canvas paths and gradients, oscillators and filtered noise.

## API

### `GET /health`

```json
{
  "ok": true,
  "service": "cloudrunner-c9",
  "game": "CloudRunner 9: Sky Reflex",
  "leaderboardSize": 12
}
```

### `GET /api/leaderboard`

Top 15 rows, score descending. Ties go to higher accuracy, then lower reaction time, then the earlier submission.

```json
{
  "ok": true,
  "leaderboard": [
    {
      "rank": 1,
      "playerTag": "MACH TEN",
      "score": 108650,
      "accuracyPct": 96.4,
      "avgReactionMs": 352,
      "maxCombo": 142,
      "tier": "APEX 9",
      "benchmark": true
    }
  ],
  "total": 12
}
```

### `POST /api/leaderboard`

Request:

```json
{ "playerTag": "NOVA", "score": 18400, "accuracyPct": 78.5, "avgReactionMs": 412, "maxCombo": 23, "tier": "CIRRUS" }
```

Answer `200` (this example comes from the Worker handler run locally against the seed board, since test rows are not sent to the live board): `{ "ok": true, "rank": 12, "total": 13, "entry": { ... }, "leaderboard": [ ... ] }`.

Validation, all numbers must be JSON numbers:

| Field | Rule |
| --- | --- |
| `score` | integer from 0 to 260,320 |
| `accuracyPct` | number from 0 to 100 |
| `avgReactionMs` | 0 (only when `accuracyPct` is 0) or a number from 100 to 5,000 |
| `maxCombo` | integer from 0 to 239 |
| `tier` | must be the tier that the score maps to |
| cross-field | `score` may not exceed 32,540 times the multiplier that `maxCombo` allows; with `accuracyPct` 0 the score may not exceed 35,120 and `maxCombo` may not exceed 28 |
| `playerTag` | sanitised, never rejected: NFKC, only `A-Z a-z 0-9 space _ . -`, upper-cased, 16 characters, `PILOT` when empty |

Errors: `400` for invalid JSON or a failed rule, `413` for a body over 2,048 bytes, `405` for other methods, and `429` with a `Retry-After` header when one address (the `CF-Connecting-IP` header) has already had 8 rows accepted within 60 seconds in that isolate. Validation runs before the throttle, so a tampered payload is always a `400`. Live example of a tampered payload (score 999999999):

```json
{
  "ok": false,
  "error": "Invalid submission",
  "reason": "score out of range"
}
```

### `POST /api/coach-recap`

Always answers `200`. The request carries the run stats, and every value is clamped on the server:

```json
{ "accuracyPct": 78.5, "avgReactionMs": 412, "maxCombo": 23, "score": 18400 }
```

Answer of the current code, from the Worker handler run locally on the build host without an AI binding (the two live requests allowed on 2026-11-27 were spent on an earlier version of the coach, see the verification status below):

```json
{
  "ok": true,
  "tip": "CIRRUS flight: 78.5% accuracy, 412 ms average reaction and a peak combo of 23. Combo is the stat to fix first, so keep the chain alive with a Surge Shard or a core hit every three seconds and save the Dash Shield for shockwaves until the gauge reads 8x OVERDRIVE.",
  "source": "coach-fallback",
  "fallbackReason": "no_binding",
  "stats": { "accuracyPct": 78.5, "avgReactionMs": 412, "maxCombo": 23, "score": 18400, "tier": "CIRRUS" }
}
```

`source` is `workers-ai` when the tip comes from Cloudflare Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) and `coach-fallback` when the built-in coach answered. `fallbackReason` is `no_binding`, `ai_error`, `ai_timeout`, `ai_empty` or `ai_budget`. The model sees only the clamped numbers, the tier name and the focus stat chosen from the ladder. Model calls are capped at 30 per hour per isolate, time out after 4 seconds, and answers are cached per rounded stats.

## Run the tests

```bash
node --test tests/*.test.mjs
```

101 tests, 0 failures with Node v24.22.3 on the build host (2026-11-27). They cover fixed-step determinism, scoring, shots resolved at the press position (in the engine and through the page controller, with a press followed by pointer movement), combo decay and overdrive, glider bounds and dash invulnerability, the finale lane hold for a pointer-steered glider, stage transitions, the demo pilot, rank tiers, leaderboard validation, sorting and the submission throttle, the coach ladder and its focus stat on engine-produced telemetry, every Worker route through the real `fetch` handler with stub bindings, the position of the touch and in-run controls against the engine's target bounds, and headless smoke tests of the renderer, the audio synth and the page controller with stand-ins for the canvas context, the AudioContext and the page. No test needs a network or a browser. The suite takes about 11 seconds, most of it the 200 reference pilot gauntlets behind the coach ladder.

## Deploy

```bash
npx wrangler login    # once per machine
npx wrangler deploy
```

`wrangler.jsonc` names the Worker `cloudrunner-c9`, serves `public/` through the `ASSETS` binding and binds Workers AI as `AI`. There is no build step.

## Stable element ids for automated QA

`#stage` (its `data-mode` attribute is `attract`, `demo`, `play`, `practice` or `results`), `#arena`, `#start-overlay`, `#play-btn`, `#demo-btn`, `#demo-badge`, `#practice-flick`, `#practice-dodge`, `#practice-finale`, `#mute-btn`, `#fullscreen-btn`, `#controls-line`, `#run-controls` (shown in `play` and `practice`), `#run-mute-btn`, `#exit-btn`, `#dash-btn` (touch screens, stages 2 and 3), `#leaderboard-panel`, `#leaderboard-list`, `#leaderboard-status`, `#telemetry-card`, `#stat-score`, `#stat-accuracy`, `#stat-reaction`, `#stat-combo`, `#stat-tier`, `#coach-tip`, `#player-tag`, `#submit-score-btn`, `#submit-status`, `#play-again-btn`, `#menu-btn`.

## Verification status on 2026-11-27

- The unit and headless tests pass (101 of 101) on the build host.
- The Worker is deployed and, after the last deploy, `/`, `/health`, `/api/leaderboard`, every script, the stylesheet and the icon answered `200`, and every live file was byte-identical to the file in this tree. A tampered leaderboard submission answered `400`.
- Two live coach requests were sent earlier that day, against an earlier version of the coach, and both answered `200` from the built-in coach. The Worker log of the second request showed Workers AI refusing the call because the account's free daily allocation was used up. No live coach request has been sent since the coach ladder replaced the earlier grading, so the live route with the current code, and the `workers-ai` path in any version, have only been exercised by unit tests through the real handler with stub bindings.
- No valid score has been posted to the live leaderboard, and the submission throttle has not been triggered live.
- The page was not opened in a browser on the build host. Rendering, sound, game feel and frame rate have not been checked or measured there. That includes the controls line on the start screen, the in-run MUTE and EXIT buttons and the DASH button: their positions were computed from the stylesheet and the engine's target bounds and are checked by a unit test, but nobody has seen them on a screen.
- Nobody has play-tested the game yet. The tier thresholds, the coach ladder and the finale lane hold were set from simulated pilot runs, not from human play.

## Limitations

- **The leaderboard is not durable.** It lives in the memory of one Worker isolate. It resets whenever Cloudflare recycles the isolate, and two isolates can show two different boards.
- **Score checks are plausibility bounds, not proof.** The server checks client-reported numbers against what the rules allow. A modified client can still submit any score inside those bounds. The score ceiling of 260,320 is an analytic bound that no legal run can exceed. It is well above the 139,840 that the best of 40 frame-perfect scripted runs reached, so a hand-written request can post a row no player can beat.
- **The submission throttle is light.** One address can add at most 8 rows per minute, counted per isolate, so a second isolate counts separately and a patient sender can still fill the 200 stored rows. Tags are limited to a safe character set, not to polite words.
- **The coach can fall back.** When Workers AI is unavailable, over quota, slow or over the per-isolate budget, the tip comes from a built-in rule-based coach.
- **Benchmark rows are not players.** The 12 seed rows are fictional reference scores, marked `BENCHMARK` on the board.

## License and disclaimer

MIT, see [LICENSE](LICENSE).

CloudRunner 9: Sky Reflex is an independent original work. It is not affiliated with or endorsed by Cloud9 or JetBrains. All art, names and audio are original and generated in code.
## Live Booth Screenshots

| Booth Lobby & Attract Mode | Phase 1: Sky-Aim Flick |
| --- | --- |
| ![Booth Lobby](docs/screenshots/01_booth_lobby.png) | ![Sky-Aim Flick](docs/screenshots/02_phase1_sky_aim_flick.png) |

| Phase 2: Pulse Dodge Arena | Phase 3: Tactical Overdrive Finale |
| --- | --- |
| ![Pulse Dodge Arena](docs/screenshots/03_phase2_pulse_dodge.png) | ![Tactical Overdrive Finale](docs/screenshots/04_phase3_overdrive_finale.png) |

| Post-Round Telemetry & Rank Tier | Instant Human Takeover HUD |
| --- | --- |
| ![Post-Round Telemetry](docs/screenshots/05_post_round_telemetry.png) | ![Human Takeover HUD](docs/screenshots/06_human_play_hud.png) |
