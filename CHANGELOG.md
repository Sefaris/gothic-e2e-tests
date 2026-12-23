# Changelog

## Unreleased

- Run tests on Linux through Wine, including hidden headless games, Studio in the browser and bridge installation. See the [Linux guide](docs/guide.md#run-on-linux) for requirements and NVIDIA cards. Use a GothicTest build newer than 0.1.1-build.7. Older ones fail to enter Gothic II worlds above 1200 frames per second and take black screenshots of DirectDraw and Vulkan renderers. Video recording does not work in Wine yet.

## 0.1.5 — 2026-12-23

- Add `audio: true` to `game.startVideo()` for real-time stereo AAC from Gothic in windowed runs. Audio requires [GothicTest 0.1.1-build.6](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.1-build.6) or later. Silent recording remains the default.

## 0.1.4 — 2026-12-23

- Record silent, full-frame MP4s at 60 or 40 fps with `game.startVideo()` and `game.stopVideo()`. Play or download them from Studio and offline reports. Recording requires [GothicTest 0.1.1-build.5](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.1-build.5) or later.

## 0.1.3 — 2026-12-22

- Add `game.takeItem()`, `game.lootItem()`, `game.useItem()`, `game.useMob()` and `game.simulateHit()`. These methods require [GothicTest 0.1.1-build.4](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.1-build.4) or later.
- Show simulated NPC hits separately from monster kills and forced state changes in Studio and offline reports.

## 0.1.2 — 2026-12-21

### Fixed

- Headless tests now disable sound effects and music at engine startup in Gothic I and Gothic II. Windowed tests still use the game's audio settings. The fix is in the runner's desktop helper and requires no DLL update.

## 0.1.1 — 2026-12-20

### Bridge installation and updates

- Install or update `GothicTest.dll` from **Settings** in Studio or run `npx gothic-test install-bridge`. Both use the [latest published GothicTest release](https://github.com/Sefaris/GothicTest/releases/latest) and leave matching files untouched.
- Run `npx gothic-test install-bridge --check` to compare the installed DLL with the latest release without downloading the DLL or changing any files. The command exits with code `0` for a match, `1` for a missing or different DLL and `2` for an error.
- The installer checks the game executable and Union, then verifies the download size, SHA-256 digest and x86 DLL format. It backs up the previous file in `System/GothicTest-backups/` before replacing it.
- Newly initialized projects include `npm run tests:bridge` as a shortcut.

**Upgrading from 0.1.0** — Close Gothic, update the runner and use the CLI command or Studio with your existing configuration. You can keep a manually installed DLL. Running the installer replaces a custom build if it differs from the published release.

### Package information

- Added npm, build, Node.js, license and GothicTest release badges to the README. The npm package now includes search keywords and links to the project homepage and issue tracker.

## 0.1.0 — 2026-12-20

First public npm release of `@sefaris/gothic-e2e-tests` for Windows.

### Test runner and Studio

- Write TypeScript scenarios with nested `describe` groups, `test`, `it`, scoped hooks, typed locators and automatic assertions. Filter scenarios by full title or select groups in Studio.
- Run tests in a visible game window or on an isolated desktop with muted audio and skipped intro videos. Set the resolution in Studio or with `--resolution`. Both modes default to `640x480`.
- Debug with breakpoints and step controls, capture screenshots and review offline HTML reports.
- Use Studio, standard CLI messages and reports in English, German, Polish or Russian. English is the default. Game text encoding supports automatic detection and a per-project override.

### Game support

- Test Gothic I Classic and Gothic II Night of the Raven. Detect the engine automatically or select an edition, choose a Steam installation or browse for a game folder, and check the installation before launch.
- Start a new game with `game.newGame()` or load a save. Inspect merchant stock, buy and sell items in Gothic II, and prepare, reset or accept barter offers in Gothic I.

### Project setup and tooling

- Scaffold a test project with `init`. Keep machine-specific settings in the ignored `gothic-test.config.json` and share `gothic-test.config.example.json`.
- Install the Gothic E2E Codex skill and `AGENTS.md` during initialization. Add the skill separately with `install-skill` or the standalone ZIP.
- The npm package includes the TypeScript API, CLI, Rust Studio host and Windows desktop helper. The GothicTest Union DLL ships separately.
- Added API documentation, editor JSDoc, a typed translation helper, ESLint, Prettier and CI checks for tests, public documentation and package installation. Successful builds on `master` publish to npm and prepare a GitHub draft independently.
