# JetBrains workflow for CloudRunner 9: Sky Reflex

This file describes the JetBrains IDE, Qodana and AI assistant workflow the repository is set up for, and states plainly which parts have been run.

## 1. Run configuration: `CloudRunner Tests`

`.idea/runConfigurations/CloudRunner_Tests.xml` is a shared Shell Script run configuration that runs

```bash
node --test tests/*.test.mjs
```

from the project root.

To launch it in WebStorm or IntelliJ IDEA:

1. Open the project folder. The IDE picks up the shared configuration from `.idea/runConfigurations/`.
2. Choose `CloudRunner Tests` in the run widget of the toolbar.
3. Press Run (Shift+F10 in the default Windows and Linux keymap). The test output appears in the Run tool window.

The configuration type is Shell Script, which comes from the Shell Script plugin bundled with both IDEs. Node must be on the PATH. The tests use the built-in `node:test` runner and the global `Request` and `Response` classes, and they have been run with Node v24.22.3 only.

## 2. Qodana

`qodana.yaml` selects the `jetbrains/qodana-js:2025.2` linter with the `qodana.recommended` profile and excludes `.wrangler` and `node_modules`.

Run the scan with Docker from the project root:

```bash
docker run --rm -v "$PWD":/data/project -e QODANA_TOKEN jetbrains/qodana-js:2025.2 --show-report
```

or with the Qodana CLI:

```bash
qodana scan --show-report
```

`QODANA_TOKEN` is read from the environment of the shell that starts the scan. No value is stored in this repository.

## 3. Why the code suits an AI assistant

The game is split so that an assistant, or a person, gets a verdict on a change in a few seconds without opening a browser:

- **Pure engine.** `public/js/game-engine.js` has no clock, no page access and no unseeded randomness. One seed plus one input sequence always gives the same run, so a test can replay any situation exactly.
- **Seeded tests.** The tests place targets, beams and shards by hand, or fly whole gauntlets with the scripted pilot, and assert on exact scores and ticks. A regression shows up as a changed number.
- **Simulation instead of guesswork.** Balance questions are answered by flying scripted pilots through the engine: 200 reference gauntlets set the coach ladder and the benchmark reaction figures, and a pointer-steered pilot checks the finale lane rule. The tests rerun those flights, so the numbers in the code cannot drift from the engine.
- **One source for rules.** `public/js/leaderboard-core.js` holds the validation and coach rules for both the Worker and the page, and a fuzz test feeds the engine's own telemetry from 24 seeded runs through the validator.
- **Injected page objects.** The renderer takes a 2D context, the audio engine takes an AudioContext constructor, and the page controller takes a window, a document and `fetch`. The tests pass in stand-ins and drive a full run headless, through the real Worker handler.
- **Static guards.** Tests read the real files and fail on HTML-string sinks, inline script or style in `index.html`, and imports that do not resolve.

The loop is: change code, run `CloudRunner Tests`, read the first failing assertion, repeat.

## Status

What has been run, as of 2026-11-27:

- **Unit and headless tests:** run with Node v24.22.3 on the build host. 101 tests, 101 passed, 0 failed.
- **Qodana scan:** configured, not executed in this build environment. There is no scan result to report.
- **IDE run configuration:** configured and checked to be well-formed XML, not executed in this build environment. No JetBrains IDE was available on the build host.
- **How the code was written:** the code was produced with an AI coding agent working test-first against the suite above. Any use of a JetBrains IDE, JetBrains AI Assistant or Junie by the author is to be added here by the author.
