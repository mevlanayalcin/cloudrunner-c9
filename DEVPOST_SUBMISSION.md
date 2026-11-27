# Devpost submission: CloudRunner 9: Sky Reflex

- **Project name:** CloudRunner 9: Sky Reflex
- **Tagline:** A 60-second booth gauntlet: flick, dodge, break the core, climb the leaderboard.
- **Hackathon:** Cloud9 x JetBrains "Sky's The Limit" Hackathon 2026
- **Category:** Category 3: Event Mini Game, plus the AI workflow bonus
- **Live game:** https://cloudrunner-c9.bedir-ai.workers.dev
- **Repository:** https://github.com/mevlanayalcin/cloudrunner-c9
- **Demo video:** 1080p live gameplay demo (`cloudrunner-c9-demo-1080p.mp4` — uploaded to YouTube for Devpost submission)
- **License:** MIT

## What it does

CloudRunner 9 is an arcade mini game for a live event booth. A visitor understands it in three seconds (aim and click the cyan orbs, dodge the red beams, break the core) and plays one run in exactly 60 seconds.

- **Three stages of 20 seconds in every gauntlet.** SKY-AIM FLICK tests aim and reaction on cyan orbs, gold crit bullseyes and red decoys. PULSE DODGE ARENA puts the player in the Cloud-Glider among telegraphed beams, shockwave rings, Surge Shards and a Dash Shield. TACTICAL OVERDRIVE FINALE combines moving targets, beam lanes and a boss core with a shield to break.
- **One pointer is enough.** Mouse or touch aims, shoots and steers. W A S D or the arrow keys steer the glider directly and Space is the Dash Shield. In the finale a glider that follows the pointer holds at the edge of a lane instead of flying into it. Touch screens get a DASH button in stages 2 and 3, and MUTE and EXIT buttons stay on screen during a run.
- **Combo up to 8x OVERDRIVE.** Streaks raise the multiplier, mistakes reset it.
- **Attract mode for the booth screen.** An AI Demo Pilot plays on its own until someone presses `PLAY 60s GAUNTLET`, which works at any second of a demo run. The pilot is a deterministic heuristic autopilot, not a learned model.
- **Telemetry card.** Score, Accuracy %, Avg Reaction (ms), Peak Combo and a Pro Rank Tier from MIST through SKYWARD to APEX 9, with a two-sentence coaching tip for the stat that sits lowest on a ladder of five scripted reference pilots.
- **Live booth leaderboard.** Top 15, with validated and sanitised submissions and a per-address throttle.
- **Practice selector.** Each stage can be played alone for 20 seconds. Practice and demo runs are never ranked.

## How it was built

- **Engine:** a pure ES module that advances in fixed ticks, 60 per second, from a seeded generator. It has no clock and no page access, so every run can be replayed and unit tested. A shot is resolved where the press happened, not where the pointer is when the frame runs.
- **Renderer:** HTML5 canvas at 1280x720 logical units with a HiDPI backing store. Parallax cloud horizon and grid, glow sprites, particles, score popups, screen shake and a visual hit-stop in the flick stage. Effects never change engine time. Reduced motion is respected.
- **Audio:** Web Audio only. An arpeggiated beat on a lookahead scheduler that speeds up with the stage, plus synthesised effects. No audio files.
- **Backend:** one Cloudflare Worker serves the static files and three JSON routes: `GET /health`, `GET` and `POST /api/leaderboard`, `POST /api/coach-recap`. The coach asks Cloudflare Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) and falls back to a built-in rule-based coach, so the route always answers `200`.
- **Safety:** same-origin Content-Security-Policy on the page, no inline script or style, page content built with `createElement` and `textContent` only, strict bounds on submitted scores.
- **Original work:** all art, names and audio are original and generated in code. No third-party assets.
- **No dependencies:** plain JavaScript, no bundler, no npm packages.

## JetBrains tooling

- **Run configuration:** `.idea/runConfigurations/CloudRunner_Tests.xml` runs `node --test tests/*.test.mjs` from WebStorm or IntelliJ IDEA.
- **Qodana:** `qodana.yaml` selects `jetbrains/qodana-js:2025.2` with the `qodana.recommended` profile.
- **AI workflow:** the deterministic engine and the seeded, headless tests give an AI assistant a verify loop of a few seconds. See [JETBRAINS_WORKFLOW.md](JETBRAINS_WORKFLOW.md), which also states which of these tools have been run so far. The Qodana scan and the IDE run configuration are configured but were not executed in the build environment.

## Test evidence

`node --test tests/*.test.mjs` with Node v24.22.3 on the build host, 2026-11-27:

```
tests 101
pass 101
fail 0
cancelled 0
skipped 0
```

Live checks on the same day, after the last deploy: `/`, `/health` and `/api/leaderboard` answered `200`, every live file was byte-identical to the repository file, and a tampered leaderboard submission answered `400`. Earlier that day, against an earlier version of the coach, `POST /api/coach-recap` answered `200` twice with a tip from the built-in coach, because the account's Workers AI free daily allocation was used up at that time. No live coach request has been sent to the current version, and no answer from Workers AI itself has been observed yet.

Not done in the build environment: the page was not opened in a browser, no frame rate was measured, and nobody has play-tested the game. The tier thresholds, the coach ladder and the finale lane hold come from simulated pilot runs.

## Limitations

- **The leaderboard is not durable.** It lives in the memory of one Worker isolate. It resets whenever Cloudflare recycles the isolate, and two isolates can show two different boards.
- **Score checks are plausibility bounds, not proof.** The server checks client-reported numbers against what the rules allow. A modified client can still submit any score inside those bounds. The throttle of 8 rows per minute per address is counted per isolate.
- **The coach can fall back.** When Workers AI is unavailable or over quota, the tip comes from the built-in coach.
- **Benchmark rows are not players.** The 12 seed rows are fictional reference scores, marked `BENCHMARK` on the board.

## Disclaimer

CloudRunner 9: Sky Reflex is an independent original work. It is not affiliated with or endorsed by Cloud9 or JetBrains. All art, names and audio are original and generated in code.
