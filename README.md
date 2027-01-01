# Gothic E2E Tests

[![npm version](https://img.shields.io/npm/v/@sefaris/gothic-e2e-tests)](https://www.npmjs.com/package/@sefaris/gothic-e2e-tests)
[![GothicTest bridge](https://img.shields.io/github/v/release/Sefaris/GothicTest?label=GothicTest)](https://github.com/Sefaris/GothicTest/releases/latest)
[![Build and publish](https://github.com/Sefaris/gothic-e2e-tests/actions/workflows/release.yml/badge.svg?branch=master)](https://github.com/Sefaris/gothic-e2e-tests/actions/workflows/release.yml)
[![Node.js](https://img.shields.io/node/v/@sefaris/gothic-e2e-tests)](https://nodejs.org/en/download)
[![License](https://img.shields.io/npm/l/@sefaris/gothic-e2e-tests)](https://github.com/Sefaris/gothic-e2e-tests/blob/master/LICENSE)

Write TypeScript tests that run inside Gothic. Start a new game or load a real save, drive the hero, inspect script state and pause at the step that failed. Gothic E2E Studio includes a test tree, breakpoints, a state inspector and offline HTML reports.

The runner, CLI, report UI and Rust desktop host live in this project. The npm package includes the Studio window and the Windows desktop helper. The runner installs the [GothicTest Union DLL](https://github.com/Sefaris/GothicTest) separately for each game folder.

Runner 0.1.27 with [GothicTest 0.1.25](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.25) supports [regular slot inspection and explicit replacement](docs/guide.md#save-and-reload-a-checkpoint), in-session Live `newgame` and [named gameplay labels](docs/guide.md#gameplay-labels). Earlier test saves are protected by default. Update both components before reusing a test slot.

## Quick start

Use Windows or [Linux with Wine](#linux), Node.js 22.18 or newer, and a dedicated copy of the game with Union. Use Gothic I Classic (1.08k_mod) or Gothic II Night of the Raven (2.6 fix). Launch the test installation manually once and finish any first-run dialogs. The generated example uses a save in slot 1. To start without a save, replace `await game.load()` with `await game.newGame()`. Only run trusted test files.

Start in an empty project directory.

```powershell
npx @sefaris/gothic-e2e-tests init
```

With a local release archive, install the package first.

```powershell
npm install --save-dev ./sefaris-gothic-e2e-tests-0.1.26.tgz
npx gothic-test init
```

Initialization adds npm scripts, a TypeScript example, local settings, a shareable template and Git ignore rules. It also installs the [Gothic E2E skill](skills/gothic-e2e/SKILL.md) and links it from `AGENTS.md`. Existing tests and local skill edits are preserved. Use `init --no-install` to prepare files and install dependencies later.

## Install or update the bridge

Use runner 0.1.26 and [GothicTest 0.1.24](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.24) for [virtual mouse gestures](docs/guide.md#check-a-virtual-mouse-sample) in focused classic tests. See the [example](examples/virtual-mouse.ts).

Use runner 0.1.25 and [GothicTest 0.1.22](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.22) for [manual dialogue skipping](docs/guide.md#skip-dialogue-in-a-classic-test) and reloading during a conversation.

Close the game. Run `npm run tests:studio`, open **Settings** and select the game folder. Click **Install DLL** next to the file checks. For an existing installation, use **Update DLL**. The button applies immediately to the selected folder. Choose a profile and save slot, then click **Save**.

From the command line, use the same command for the first installation and subsequent updates.

```powershell
npx gothic-test install-bridge --game "D:\Games\Gothic-Test"
```

With a game folder saved in Studio, omit `--game`. Add `--check` to compare against the latest release without changing the installation.

```powershell
npx gothic-test install-bridge --check
npx gothic-test install-bridge
```

The installer verifies the SHA-256 digest and x86 DLL format before replacing `System/Autorun/GothicTest.dll`. It keeps the previous file in `System/GothicTest-backups/`. For offline installation, download the DLL from [GothicTest Releases](https://github.com/Sefaris/GothicTest/releases/latest) and copy it to `System/Autorun/`. See the [installation guide](docs/guide.md#set-up-the-installation) for path selection and rollback.

## Optional Codex skill

The skill helps an agent write typed gameplay tests, verify both sides of quest conditions and diagnose failures in Studio. In a project that already has the runner, install only the skill with the following command.

```powershell
npx gothic-test install-skill
```

Alternatively, download `gothic-e2e-skill.zip` from the release and extract its `gothic-e2e` folder into `.agents/skills/` at the project root. The entry point should be `.agents/skills/gothic-e2e/SKILL.md`. To update a customized skill, compare it with the [repository copy](skills/gothic-e2e) before replacing it. The CLI leaves an existing installation intact.

Example prompt for Codex

> Use $gothic-e2e to test that the merchant rejects an underpaid offer and returns all items on cancellation.

## Your first suite

Create `tests/hero.spec.ts`.

```ts
import { beforeEach, describe, expect, test } from '@sefaris/gothic-e2e-tests';

describe('Saved game', () => {
  beforeEach(async ({ game }) => {
    await game.load();
  });

  test('the hero is alive', async ({ game }) => {
    await expect(game.locator('hero.hp')).toBeGreaterThan(0);
    await game.screenshot('Spawn');
  });
});
```

See the [API reference](docs/api.md) for commands, assertions, purchasing and barter. Use [the guide](docs/guide.md) for nested groups, `describe` and `it` aliases, hook order, mocks, game controls, localization and reports.

## Commands

| Command                                                | Purpose                                                  |
| ------------------------------------------------------ | -------------------------------------------------------- |
| `npm run tests:bridge`                                 | Install or update GothicTest.dll in the configured game. |
| `npm run tests:list`                                   | Discover specs without launching the game.               |
| `npm run tests:studio`                                 | Select tests, debug or take control after a run.         |
| `npm run tests:run -- --headless`                      | Run on a hidden desktop.                                 |
| `npm run tests:run -- --headed --grep "Saved game"`    | Watch a group in the game window.                        |
| `npm run tests:run -- --lang de --screenshots failure` | Generate a German report with failure screenshots.       |
| `npx gothic-test --help`                               | List command-line options.                               |

## Project settings

Keep the entire `gothic-test.config.json` local. The `init` command creates it, adds its filename to `.gitignore` and writes a shareable `gothic-test.config.example.json` with defaults. Existing files are preserved. Commit only the example. If a previous release already tracked the local file, run `git rm --cached -- gothic-test.config.json` once to keep it on disk while removing it from the index.

In a fresh checkout the runner uses the example until the first **Save** creates your local settings. Relative paths resolve from the project file. The game path is read in order of precedence from `--game`, `GOTHIC_TEST_GAME` and the selected configuration. For a custom `--config` filename, add that filename to your ignore rules as well.

Example configuration

```json
{
  "game": "./game",
  "engine": "auto",
  "resolution": "640x480",
  "profile": "GothicGame.ini",
  "slot": 1,
  "out": "./gothic-results",
  "language": "en",
  "gameLanguage": "auto",
  "gameEncoding": "auto",
  "headlessAudio": false,
  "mode": "window",
  "screenshots": "auto",
  "skipDialogs": true,
  "renderer": "auto",
  "multiProcess": false,
  "timeMultiplier": 5,
  "timeout": 90000,
  "reuseGame": true
}
```

- Select the edition in Studio or use `--engine auto|g1|g2`. Auto prefers `Gothic2.exe` if both games are present. Classic uses `GothicMod.exe` when installed and otherwise tries `Gothic.exe`.
- Headless mode skips movies and defaults to silence. Enable game sound with `--headless-audio` or the matching Studio setting. Use `--full-dialogs` for speech.
- If a mod uses Polish text with a different game language, set **Game text encoding** to **Windows-1250** in Studio or pass `--game-encoding windows-1250`.
- In Studio **Settings**, choose the [renderer](docs/guide.md#run-without-gd3d11) and whether to [run multiple games](docs/guide.md#run-multiple-games). Use `--no-dx11` to skip GD3D11, `--alt-renderer` for LegacyAltRenderer (DX9 by default), `--renderer vulkan` to choose another backend and `--multiprocess` for concurrent sessions on separate copies. Optional components download on first use.
- Hold several keys together with `await game.press(['Ctrl', 'Up'], { frames: 6 })` or `game.keyboard.press()`. With GothicTest 0.1.11, use all 144 physical keys or [type in the F2 console](docs/guide.md#control-the-game).
- [Start a new game from the title menu](docs/guide.md#test-the-title-menu), inspect character and menu equipment, [wait for world renders and control the camera](docs/guide.md#wait-for-a-rendered-world-and-frame-a-shot).
- Interface languages are English, German, Polish and Russian (`en`, `de`, `pl`, `ru`). Use `--game-language` to override text decoding independently.
- Default game resolution is `640x480` in both modes. Choose a preset in Studio or use `--resolution 1280x720` to override it once. Custom dimensions range from 640×480 to 5120×2880. The runner temporarily applies the display overrides to GD3D11 during startup.
- Playback in a visible window ranges from 1× to 8×. Headless runs omit frame pacing. The startup and load timeout is in milliseconds.
- Runner 0.1.24 and [GothicTest 0.1.21](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.21) add [optional fair steering](docs/guide.md#optional-movement-on-the-learned-map), item placement, [early combat interruptions](docs/guide.md#watching-threats-during-movement), weapon state and [mouse handoff, replay and navigation logs](docs/guide.md#live-control-handoff-replay-and-navigation-logs).
- Runner 0.1.23 and [GothicTest 0.1.20](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.20) support [Live dialogue receipts](docs/guide.md#bound-dialogue-choices). Check `dialogReceipts` and use `dialog context` for a fresh menu, trading balance and journal before choosing a response.
- [Inspect the title menu](docs/guide.md#test-the-title-menu) with `await game.menu.open()` before entering the world. In a loaded game use `await game.menu.pause()`. Send keyboard and mouse events with `game.menu.press()` and `game.menu.moveMouse(dx, dy)`. See the [right-click test](https://github.com/Sefaris/gothic-e2e-tests/blob/master/examples/menu-mouse.ts).
- [Open the journal](docs/guide.md#navigate-the-journal) with `await game.menu.journal()`. Read the selected topic and capture its text with `game.screenshot()`. In Options, use `game.menu.press('LEFT')` or `game.menu.press('RIGHT')` to adjust the selected value.
- Runner 0.1.22 and [GothicTest 0.1.19](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.19) start CLI and Studio Live in [fair mode](docs/guide.md#fair-play-and-test-diagnostics). Use `--assisted` or Studio **Assisted** for full scans, co-op, globals and older bridges. Restart Live after updating the DLL to enable [player actions and history](docs/guide.md#live-history-and-player-actions).
- Runner 0.1.20 and GothicTest 0.1.18 add [per-strike tracking and sequence interruptions](docs/guide.md#react-to-an-attack). Use `"interruptOn":["hit","stagger"]` to return control after a fresh hit or stagger targeting the hero.
- Runner 0.1.19 and GothicTest 0.1.16 add [in-game command cards](docs/guide.md#show-commands-in-gameplay-footage), [combat reactions](docs/guide.md#react-to-an-attack), [dialogue plans](docs/guide.md#handle-an-automatic-conversation) and obstacle checks. Run `npx gothic-test live bot --slot 1 --headed --show-commands` for footage.
- Runner 0.1.18 and GothicTest 0.1.15 add [local action sequences, combat monitoring, NPC following, verified shots and checkpoints](docs/guide.md#local-plans-and-combat). Look for `maneuvers: true` in the session details.
- Runner 0.1.16 and GothicTest 0.1.13 support [live control](docs/guide.md#control-a-live-session) from Studio or the CLI. Runner 0.1.17 and GothicTest 0.1.14 add gameplay commands such as `draw`, `attack left`, `block 500` and `jump`, plus [world observations, navigation and dialogue controls](docs/guide.md#observe-and-navigate-in-live). Use `npx gothic-test studio --live` without a test suite. Run `npx gothic-test update-agent` after updating the package to refresh project instructions.
- Use [read-only story queries](docs/guide.md#read-story-state-in-live) such as `quest_state`, `dialog inspect npc:1`, `flags get Kapitel RavenAway` or `snapshot fields=dialog,quests,flags` in Live.
- Runner 0.1.15 and GothicTest 0.1.12 support custom journal actions, [integer arrays and incoming damage](docs/guide.md#prepare-and-interrupt-an-action), ranged equipment, Unicode editor input and [3D title camera controls](docs/guide.md#frame-a-3d-title-menu).
- [Inspect a named world object](docs/api.md#named-world-objects) with `await game.vob(name).value()` to read its visual and morph animation.
- [Save a checkpoint](docs/guide.md#save-and-reload-a-checkpoint) with `await game.saveSlot(10)` and restore it with `await game.load(10)`. Reserve an empty slot on a test copy.
- Screenshot policies are `all`, `manual`, `failure`, `off` and the config default `auto`. Manual capture also saves failed steps.
- [Record gameplay](docs/guide.md#record-gameplay) with `await game.startVideo('Walk')` and `await game.stopVideo()`. The MP4 uses the entire game view at 60 fps and is independent of the screenshot policy. To include game audio, use `await game.startVideo('Walk', { audio: true })` with sound enabled. Use `{ video: false }` for a standalone M4A file.
- Reuse reloads a save in the same process within a file when safe. Use `--isolate` when testing a plugin with process-wide state.

## Linux

Use GothicTest 0.1.2-build.9 or later. MP4 recording is unavailable with Wine 11.23.

The same package runs Gothic through Wine. Hidden games need Wine 11 or newer. Create a 64-bit prefix for tests and start the game in it once, because Union shows a message on the first start and a hidden game would wait for a click. Then use the commands above from the same environment.

```sh
export WINEPREFIX="$HOME/.local/share/gothic-tests"
npx gothic-test install-bridge --game ~/Games/Gothic-Test
npx gothic-test test --headless
```

Studio opens in the default browser. The [Linux guide](docs/guide.md#run-on-linux) covers renderers, NVIDIA cards and wrapper scripts.

## Develop independently

Run these commands from this directory. The TypeScript build and tests need no game files, SDK, Rust toolchain or native checkout.

```powershell
npm ci
npm run check
npm run build
node dist/runner/run.js --help
```

Building the two Windows executables requires Rust, Cargo and MSVC. Studio also uses the WebView2 runtime. On Linux, `build:studio` needs Wine, MinGW-w64 and the Rust target `x86_64-pc-windows-gnu`. From this checkout run the following commands.

```powershell
npm run build:studio
npm run pack:tests
```

The first command builds `native/GothicTestStudio.exe` and `native/GothicDesktop.exe` with the committed Cargo lockfile. The desktop helper launches headless games on an isolated Windows desktop and opens the folder picker. In Wine it also relays the game's pipe to the runner. Both programs stay with the runner. Packaging places compiled JavaScript, declarations, browser assets, documentation and both executables in the npm archive under `dist`. Building and packaging do not require a Gothic installation, DLL, Union SDK or native bridge checkout.

| Folder                 | Responsibility                                                       |
| ---------------------- | -------------------------------------------------------------------- |
| `src/api`              | Test registration, game commands, locators and matchers              |
| `src/execution`        | Discovery, hook scopes, debugging and report types                   |
| `src/project`          | Initialization and project settings                                  |
| `src/transport`        | Launch, local pipe protocol and PNG encoding                         |
| `src/studio`, `src/ui` | Local server, HTML reports and browser controls                      |
| `src/i18n`             | Typed translation catalogs and game language detection               |
| `studio`               | Rust desktop shell, WebView2 integration and isolated desktop helper |

Run `npm run format` to apply Prettier, `npm run lint` for ESLint and `npm run check` for formatting, lint, type checks and tests. The [release guide](docs/releasing.md) covers GitHub Actions, local game tests, standalone archives and automatic npm publishing from `master`.

## License

The runner and Studio source are available under the [MIT License](LICENSE). Game assets and third-party components retain their own licenses. See the [changelog](CHANGELOG.md).

## Offline asset validation

Use [ZenKit static checks](docs/zenkit-offline.md) without a game process.
