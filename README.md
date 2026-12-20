# Gothic E2E Tests

Write TypeScript tests that run inside Gothic. Start a new game or load a real save, drive the hero, inspect script state and pause at the step that failed. Gothic E2E Studio includes a test tree, breakpoints, a state inspector and offline HTML reports.

The runner, CLI, report UI and Rust desktop host live in this project. The npm package includes the Studio window and the Windows desktop helper. The GothicTest Union DLL is a separate release.

## Quick start

Use Windows, Node.js 22.18 or newer, and a dedicated copy of the game with Union. Use Gothic I Classic (1.08k_mod) or Gothic II Night of the Raven (2.6 fix). Launch the test installation manually once and finish any first-run dialogs. The generated example uses a save in slot 1. To start without a save, replace `await game.load()` with `await game.newGame()`. Only run trusted test files.

Once the package is published, run this from an empty project directory.

```powershell
npx @sefaris/gothic-e2e-tests init
```

With a local release archive, install the package first.

```powershell
npm install --save-dev ./sefaris-gothic-e2e-tests-0.1.0.tgz
npx gothic-test init
```

Initialization adds npm scripts, a TypeScript example, local settings, a shareable template and Git ignore rules. It also installs the [Gothic E2E skill](skills/gothic-e2e/SKILL.md) and links it from `AGENTS.md`. Existing tests and local skill edits are preserved. Use `init --no-install` to prepare files and install dependencies later.

With the game closed, back up any previous test DLL outside `System/Autorun`. Download `GothicTest.dll` directly from the native bridge's GitHub Releases and copy that single file into the game. Keep both runner executables in the npm package.

```powershell
$game = 'D:\Games\Gothic-Test'
$bridge = './GothicTest.dll'
New-Item -ItemType Directory -Force "$game/System/Autorun" | Out-Null
Copy-Item $bridge "$game/System/Autorun/"
npm run tests:studio
```

Open **Settings** and select Gothic I or Gothic II. Choose a suggested Steam library or use **Browse** to select the root of your test copy. Studio checks the executable, Union, GothicTest.dll, profile and game data. Select the profile and save slot, choose the report folder, then click **Save**. Run the generated test. The browser UI is available with `npm run tests:studio -- --browser`.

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

| Command                                                | Purpose                                            |
| ------------------------------------------------------ | -------------------------------------------------- |
| `npm run tests:list`                                   | Discover specs without launching the game.         |
| `npm run tests:studio`                                 | Select tests, debug or take control after a run.   |
| `npm run tests:run -- --headless`                      | Run on a separate Windows desktop.                 |
| `npm run tests:run -- --headed --grep "Saved game"`    | Watch a group in the game window.                  |
| `npm run tests:run -- --lang de --screenshots failure` | Generate a German report with failure screenshots. |
| `npx gothic-test --help`                               | List command-line options.                         |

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
  "mode": "window",
  "screenshots": "auto",
  "skipDialogs": true,
  "timeMultiplier": 5,
  "timeout": 90000,
  "reuseGame": true
}
```

- Select the edition in Studio or use `--engine auto|g1|g2`. Auto prefers `Gothic2.exe` if both games are present. Classic uses `GothicMod.exe` when installed and otherwise tries `Gothic.exe`.
- Headless mode silences the game and skips video playback. Windowed tests use the game's audio settings.
- Interface languages are English, German, Polish and Russian (`en`, `de`, `pl`, `ru`). Use `--game-language` to override text decoding independently.
- Default game resolution is `640x480` in both modes. Choose a preset in Studio or use `--resolution 1280x720` to override it once. Custom dimensions range from 640×480 to 5120×2880. The runner temporarily applies the display overrides to GD3D11 during startup.
- Playback in a visible window ranges from 1× to 8×. Headless runs omit frame pacing. The startup and load timeout is in milliseconds.
- Screenshot policies are `all`, `manual`, `failure`, `off` and the config default `auto`. Manual capture also saves failed steps.
- Reuse reloads a save in the same process within a file when safe. Use `--isolate` when testing a plugin with process-wide state.

## Develop independently

Run these commands from this directory. The TypeScript build and tests need no game files, SDK, Rust toolchain or native checkout.

```powershell
npm ci
npm run check
npm run build
node dist/runner/run.js --help
```

Building the two Windows executables requires Rust, Cargo and MSVC. Studio also uses the WebView2 runtime. From this checkout run the following commands.

```powershell
npm run build:studio
npm run pack:tests
```

The first command builds `native/GothicTestStudio.exe` and `native/GothicDesktop.exe` with the committed Cargo lockfile. The desktop helper launches headless games on an isolated Windows desktop and opens the folder picker. Both programs stay with the runner. Packaging places compiled JavaScript, declarations, browser assets, documentation and both executables in the npm archive under `dist`. Building and packaging do not require a Gothic installation, DLL, Union SDK or native bridge checkout.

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
