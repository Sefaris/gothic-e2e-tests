# Changelog

## Unreleased

## 0.1.29 - 2027-01-01

Expose explicitly opted-in owned Live virtual-pointer and named fixture contracts. Add scoped per-render Back dispatch through a cooperating panel's normal handler; receipt proves consumption, never closure.

Preserve raw capture evidence while marking the known hidden-system-DirectDraw uniform-world-frame path and uncertain provenance as diagnostic-only. The diagnostic change is tested offline; it does not repair hidden DirectDraw capture.

Isolated SK9 testing verified actual cooperating SOTF menu pointer use, fixture preparation with independent evidence, and details-first Back. Known issue: virtual-pointer motion in the nonpausing SOTF character sheet can also move the in-game camera behind the panel. This release does not claim that issue is resolved or that the freshly rebuilt release binaries themselves were used in the earlier live tests.

Add pinned optional ZenKit static offline asset inspection for local ZEN, DAT, MAN, MDH, TEX and MOD/VDF files; distinguish parse/assertion results from native gameplay testing.

Keep ordinary actions and Combat Watch active with a hidden HUD. Offer diagnostics for paused views and accept optional current reports from visible mod panels.

Restore generic Live transfers from an active selected stack with an unknown owner. Report both item counts on each side and compare optional pane revisions. Treat a paused world or hidden status HUD without a recognized screen as uncertain with `worldView: 1`.

Add typed classic `game.npcFrame`, negotiated bridge metadata and optional profile-specific `requiredFiles`. Keep the hero's belt and visible NPC model evidence in scope. Suggest existing exits on confirmed modal screens. Add optional Live `lootSource: 1` support, including scoped transfers and verified last-stack receipts.

## 0.1.28 - 2026-12-31

Pair with GothicTest 0.1.26. Assisted Live adds `document state`, `document close revision=N generation=N session=ID`, `mob state` and `mob release mob:ID generation=N`. Checkpoint saves refuse known document and active MOB interactions; unsupported state remains explicit. Closing a document uses one ordinary ENTER; release uses bounded ordinary BACK and observes the transition. A successful unlock is not itself proof of MOB release. Fair Live retains ordinary manual key input. Verified in isolated English Gothic II NotR; Gothic I native build passed offline.

## 0.1.27 — 2026-12-31

Pair with [GothicTest 0.1.25](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.25). Restart the test client after updating.

- Use `game.saveSlots()` or `checkpoint slots` to inspect regular slots. Even previous test saves now require an explicit slot and opt-in to replace. Use `game.saveSlot(n, { overwrite: true })` or `checkpoint save N overwrite=true` only for disposable saves you intend to replace.
- Live `newgame` starts the profile's initial world in the same process, releases input and checks the new generation. It discards unsaved progress. Check `newgame status` after a long transition.
- Use `game.overlay` or Live `overlay` for independent named labels with position, color and lifetime. Command cards remain separate.

## 0.1.26 — 2026-12-30

Pair with [GothicTest 0.1.24](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.24).

- Use `game.virtualMouse.move()`, `click()` and `drag()` on `world`, `menu` or `paused` in a focused classic test with `--headed`. Existing mouse commands and Live keep their behavior.
- Inspect `readsComplete` and individual polls. Loss of focus interrupts the gesture. Check the visible effect before sending another command.
- A controlled UI in Gothic I Classic and Gothic II Night of the Raven received all 72 samples and showed the expected changes in 54 screenshots. The stock Gothic II pause menu did not poll movement in the baseline frame. Integration with individual mod interfaces remains unverified.

## 0.1.25 — 2026-12-30

Pair with [GothicTest 0.1.22](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.22).

- In classic tests, use `game.dialog.skip()` for one spoken line or `game.dialog.skipAll()` to reach a choice, trade or the end of a conversation. The returned state includes `skippedLines`. Short forms are `game.skip()` and `game.skipAll()`.
- Pass `{ wait: false }` to `dialog.talk` or `dialog.choose` for manual playback. Existing tests keep their automatic waits.
- The new DLL closes active dialogue, trade and inventory before loading or starting a game within the same test. No save format changes.

## 0.1.24 — 2026-12-29

Pair with [GothicTest 0.1.21](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.21) and restart Live. The default fair movement policy is unchanged.

- Try [`--fair-motor`](docs/guide.md#optional-movement-on-the-learned-map) for measured turns on discovered routes. Inspect local clearance with `geometry 150`. The scan reports anonymous obstacles.
- Check item placement and focus before pickup and verify the inventory change. Repeated display names now give an optional hint based on NPCs actually seen. Every dialogue remains available.
- Use [`combat watch radius=1200 interrupt=on`](docs/guide.md#watching-threats-during-movement) for early interruptions. Check the last interruption, event cursor and `hero.weaponState` to distinguish equipment from a drawn weapon.
- Match a checkpoint to a save receipt within one session. Opt into physical mouse handoff in headed Live. Inspect movement corrections in one navigation card and an optional bounded, redacted [trace](docs/guide.md#live-transport-trace-opt-in).

## 0.1.23 — 2026-12-29

- With [GothicTest 0.1.20](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.20), `dialog context` returns the visible menu, trading balance when available and complete journal from one engine sample. Live invalidates older observations on loads and world changes.
- Bind an explicit choice to its snapshot and observation ID. Check the matching history event and use `dialog verify RECEIPT_UUID` to compare observed effects. Unknown balances stay null and the runner never infers payment from a label or balance change.
- Existing dialogue commands remain compatible with older bridges. [The Live guide](docs/guide.md#bound-dialogue-choices) explains the new capability and expiration rules.

## 0.1.22 — 2026-12-28

- Fair Live checks waypoint names before replacing an action, including sequence and retreat destinations. Route previews explain invalid or unknown names, missing visible starting points and disconnected paths.
- `observe` and its stream include the held movement input. `passage` reports the world, tick, action ID, movement input and effective forward range. Missing forward measurements now raise an error.

## 0.1.21 — 2026-12-28

**Live now starts in fair mode** in both the CLI and Studio. Install [GothicTest 0.1.19](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.19) with the game closed and restart Live. Choose `--assisted` or Studio **Assisted** for technical scans, global and script diagnostics, full routes, co-op and compatibility with earlier bridges. Existing E2E scenarios keep their test API.

- Added local and discovered WayNet pages, graph-only export and reuse, route planning on known edges, last NPC sightings and paged dialogue history.
- Use stable `WP_` identifiers throughout fair Live discovery, lookup, NPC sightings, routes and exports. Fair imports migrate older discovery files. Update saved plans to use identifiers from `waypoints list discovered`. Assisted sessions retain WayNet names.
- Added `spell cycle [next|previous]` using verified book bindings and `spell cycle up` for the guarded physical selector gesture. Check `action status ID` for a stable change.
- Require a confirmed death to open corpse loot. Honor the G1 pane's transfer gesture and keep checking inventory deltas. Visible unconscious fighters now have the `knockout` disposition.
- Added `combat watch` for one current Live threat and hero snapshot. In fair sessions a lost threat stays uncertain throughout its 15-second memory. A recent drop in hero HP also raises an alert. Neutral bystanders alone leave the scan clear.
- Added `inventory state` and guarded key presses for an active hero pane with the `liveInventoryCursor` bridge capability. The original inventory toggle and classic test selectors remain available.
- Added optional physical digit overrides for melee and ranged draws. Fixed the starting node of fair routes when a known connection goes out of sight. Reject technical rows and extra data in imported discovery graphs.
- Added journal controls with native bindings, verified weapon draws, spell selection and casting, visible loot panes and combat history by cursor. These require the matching GothicTest capabilities. See the [Live guide](docs/guide.md#control-a-live-session).

G1 corpse transfer and the physical 3 + Up gesture still need in-game confirmation. Check `confirmed` for loot and `ready` plus `displacementXZ` for the gesture. Use `spell cycle` for normal selection via the registered digit.

## 0.1.20 — 2026-12-27

Use [GothicTest 0.1.18](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.18) or later for per-strike tracking. Restart Live after replacing the DLL and check `attackIds: true` in session details.

- Added optional `interruptOn` to a Live sequence or step. A fresh hit, stagger or selected enemy's next strike can stop a pending plan, release its input and report the interruption.
- Added per-strike phase and event filters with an `attackIds: true` bridge. Fixed inferred misses after confirmed hits in the same animation.

## 0.1.19 — 2026-12-27

Use [GothicTest 0.1.16](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.16) or later for command cards, combat events and passage scans.

- Added `live --show-commands` for fading in-game action cards, including individual steps in local plans.
- Added attack windows, combat events and animation confirmation. Plans can wait for an enemy phase or a hit on a particular target.
- Added speaker-checked dialogue and checkpoint steps. Expected greetings can interrupt navigation. Fixed the ten-second server disconnect during long checkpoint requests and added `checkpoint status` with observed load results.
- Fixed a Live session exit when opening the character screen during Combat Watch. NPC scans pause on the character screen and in the console, then resume automatically. The runner also handles the status screen rejection from GothicTest 0.1.15.
- Live navigation now checks walking clearance and ground support, tries up to three measured detours and asks GothicTest to replan around blocked WayNet edges. A change in the observed door or gate state can reopen a route before the block expires.
- Added `passage [distance]`, `route to NAME avoid=FROM:TO` and collision diagnostics in `action status`. These features require a bridge advertising `passages: true`. Older bridges use single rays with bounded turns.

## 0.1.18 — 2026-12-27

The new Live commands require [GothicTest 0.1.15](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.15) or later.

- Execute bounded Live sequences locally with per-step conditions, timeouts, emergency retreat, cancellation and timing reports. Use `send NAME sequence --wait @file.json` for one final result.
- Add `combat state`, `combat retreat`, `escape`, `follow npc:ID`, `access state` and verified `ranged shoot npc:ID`. Navigation avoids detected private rooms by default.
- Select an unambiguous dialogue script with its snapshot number, check observed effects with `dialog verify` and keep an empty-slot checkpoint separate from quicksave.
- Stop held movement when dialogue interrupts a plan. Allow delayed conversations to open and check focus before interacting in a crowd.

## 0.1.17 — 2026-12-26

The new Live commands require [GothicTest 0.1.14](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.14) or later.

- Inspect story state in Live with `quest_state`, `flag get`, `flags get`, `dialog inspect`, `journal inspect` and a field-selectable `snapshot`. Missing symbols stay null. Read existing dialogue records without evaluating script conditions.
- Recognize an existing GothicTest bridge in New Balance slot 04 and detect a single localized New Balance scripts archive when Union's base language differs.
- Read visible objects, obstacles, interaction targets, the WayNet and active quests with Live commands. Subscribe to compact observations from the CLI without taking screenshots.
- Start navigation, interaction or pickup by ID. Track progress with `action status`, change the goal or stop the character. Disconnecting an attached controller cancels its own pending action.
- Read the current speaker, line and numbered dialogue choices. Skip one line with `skip` or skip to the next decision with `skip all`. Use inventory and trade commands in Live.
- Use `draw`, `attack`, `block`, `sheath`, `weapon`, `turn`, `jump`, `sneak` and `inventory` in Live. The CLI and Studio use the same commands and the game's own controls.
- Inspect timed combat input in `get_state.action`. The client releases it on timeout, replacement, stop or shutdown. An older bridge still supports the original Live commands.
- Keep the music parser available for mod menus in silent headless runs when the test copy already has music disabled and its volume set to zero.

## 0.1.16 — 2026-12-26

Live control requires [GothicTest 0.1.13](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.13) or later.

- Start named games with `live` or `studio --live`. Use `sessions`, `attach` and `send` to control a game by name or PID without switching focus.
- Read the current frame, actor state and optional script counters. Compare two clients, take a screenshot or follow another test hero in the same world.
- Run `update-agent --check` to check the bundled skill and managed instructions. Run `update-agent` to back up and refresh them.

## 0.1.15 — 2026-12-26

The new engine operations and recording modes require [GothicTest 0.1.12](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.12) or later. The encoding override works with existing language-aware bridges.

- Send the full keyboard, mouse buttons (`LMB`, `MMB`, `RMB`) and wheel events to `menu.press()` and let the active menu or journal control interpret the event. Send relative mouse movement with `menu.moveMouse()`. `walkTo()` follows the player's forward binding.
- Enable game sound on a hidden desktop in Studio or with `--headless-audio`. Use `{ video: false }` for AAC-only M4A clips or `{ audio: true }` for MP4 with sound.
- Select `gameEncoding` independently of game language. Studio shows the resolved code page and preserves Windows-1250 dialog text from older bridges alongside UTF-8 fields.
- Inspect custom journal tabs by item and label. Enter can resume gameplay through the mod's own action.
- Read and force individual script array elements with `globalAt()` and `setVarAt()`. Reports flag indexed writes as forced state.
- Simulate damage with `hitHero()`, optionally from a nearby attacker. Equip owned bows and crossbows with `equip()`.
- Use `keyboard.type()` for Unicode editor text outside F2 and `{ mode: 'text' }` for ASCII fields.
- Frame a 3D title scene with `menu.camera.set()` and restore the original view with `menu.camera.reset()`.

## 0.1.14 — 2026-12-26

The new engine operations and readings require [GothicTest 0.1.11](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.11) or later. The shutdown setting works independently.

- Use all 144 physical DirectInput keys supported by Gothic with `press`, `down` and `up`. Import `keyboardKeys` for the accepted names and aliases. Use `keyboard.type()` for character screen codes and F2 text. Read `consoleInput` before submitting with Enter.
- Pass navigation through the menu event handler. Start a game by confirming a title menu's `NEW_GAME` action, including a queued selection from a custom screen. Read the resulting `started` state or `game.current`.
- Inspect the full Gothic II `hitChance` array, animation fade flags and head, face and body variants for the hero and NPCs. Read menu actor equipment with configurable slot names.
- Wait for rendered world frames, set a fixed camera and hide the native status display. Map custom font bytes with `textMap`.
- Configure `shutdownTimeout` in the project, Studio or CLI. Timeout reports distinguish forced shutdown from a crash.

## 0.1.13 — 2026-12-26

Loading screen capture and the new keyboard and console features require [GothicTest 0.1.10](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.10) or later.

- [Save loading screen PNGs](docs/guide.md#capture-the-loading-screen) during `newGame()` and `load()`. Read the requested and actual percentages in `game.loadingScreenshots`. Pass `recordLoading: true` to include loading screen redraws in an active MP4.
- Press `B`, `C`, `V`, `N`, `F2`, `4` and `Escape` with the keyboard API. The [Marvin example](docs/guide.md#test-the-character-screen) checks rejected and accepted codes, F2 and deactivation with 42.
- Read `game_testmode` (integer), `testMode` and `consoleOpen` (booleans) in gameplay snapshots and locators. Older bridges return `null`.
- Show current dexterity, test mode and console visibility in Studio and offline reports. Hero and NPC dexterity have been available in the API since runner 0.1.10 with GothicTest 0.1.7.

## 0.1.12 — 2026-12-26

Gameplay wheel input requires [GothicTest 0.1.9](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.9) or later.

- Use `game.mouse.wheel('up')` or `game.mouse.wheel('down')` to scroll one notch at the current pointer position in gameplay and custom panels. Each call advances one tick and returns the game state.
- Keep using `game.menu.press('WHEELUP')` and `game.menu.press('WHEELDOWN')` in native menus and the journal.

## 0.1.11 — 2026-12-25

- Report a failed shutdown as `shutdownFailed` when all scenario steps passed. Keep the original error if a step failed. Both outcomes fail the run.
- Record the last game exchange, the acknowledgement of `quit` and the process exit code in the report.
- With [GothicTest 0.1.8](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.8) or later, report the module and address of a shutdown access violation on Windows. Use `--headless --minidump` to capture a local process dump.

## 0.1.10 — 2026-12-25

The new commands and readings require [GothicTest 0.1.7](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.7) or later.

- Open the menu through the game manager's Esc handler using `game.menu.escape()`. Read the native `inGame` mode, selected `item` and `label` even after death. The existing `pause()` still forces in-game mode.
- Accept `WHEELUP` and `WHEELDOWN` in `MenuKey` and `game.menu.press()`. Each call sends one native wheel event to the focused control.
- Hold keys across actions with `keyboard.down()` and `keyboard.up()`, press `X`, move the mouse and press its left, middle or right button.
- Read active animations, native equipment slots, facing and combat stats for heroes and NPCs. Hero snapshots also expose both hands, ranged weapons and the native weapon mode. The camera has a separate direction.
- Read the inventory cursor with `inventory.selected()` and highlight an instance with `inventory.select()`.
- Expose `numAlphaPolys` and `alphaLimitReached` in `GameState`, locators, Studio and offline reports. Both fields are `null` with GothicTest 0.1.6 and older. Gothic I reports the count only.

## 0.1.9 — 2026-12-24

- Hold a combination with `game.keyboard.press(['Ctrl', 'Up'])` or `game.press(['Ctrl', 'Up'])`. Combinations require [GothicTest 0.1.5](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.5) or later.
- Select the installed renderer, skip detected GD3D11 (`--no-dx11`) or require GD3D11 (`--dx11`). The new `renderer` setting, Studio selector and `--renderer` support DX7, DX9, Vulkan and OpenGL via LegacyAltRenderer. `--alt-renderer` defaults to DX9. The runner downloads and verifies the selected components on first use.
- Opt into [MultiProcess](docs/guide.md#run-multiple-games) from Studio or with `--multiprocess`. The first run downloads and verifies the plugin and its loader. Use independent game copies for concurrent runs.

## 0.1.8 — 2026-12-24

- Open the [native journal](docs/guide.md#navigate-the-journal) with `game.menu.journal()`. Navigate tabs and topics, read the selected title and content and capture the screen with `game.screenshot()`.
- Use LEFT and RIGHT with `game.menu.press()` to adjust choices and sliders and inspect `value`. Both changes require [GothicTest 0.1.4](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.4) or later.

## 0.1.7 — 2026-12-24

- Run headless and windowed tests on [Linux through Wine](docs/guide.md#run-on-linux), open Studio in the browser and install the bridge from the CLI or Studio. See [PR #1](https://github.com/Sefaris/gothic-e2e-tests/pull/1).
- Detect game files regardless of capitalization and accept linked game archives on Linux.
- Use GothicTest 0.1.2-build.9 or later for [LeGo saves, fast world entry and DirectDraw or Vulkan screenshots](https://github.com/Sefaris/GothicTest/pull/1). MP4 recording is unavailable with Wine 11.23.

## 0.1.6 — 2026-12-24

The new menu, checkpoint and world object commands require GothicTest 0.1.1-build.8 or later.

- Use [`game.menu.open()`, `press()` and `advance()`](docs/guide.md#test-the-title-menu) to inspect the title menu and take screenshots before loading a world. Read the selected item and its localized label through `game.menuState`. The runner starts a fresh process if the previous test already entered a world.
- Open the in-game menu with `game.menu.pause()` and press ESC at its root to resume. When available, `game.menuState.scene` reports the world, actor, armor and position. Studio and offline reports show the screenshot and selection for each captured menu step.
- Inspect a named world object with [`game.vob(name).value()`](docs/api.md#named-world-objects). Each read returns its visual, visibility flag and first morph channel's animation and frame, or `null` if the object is missing.
- Use [`game.saveSlot(slot?)`](docs/guide.md#save-and-reload-a-checkpoint) to save a checkpoint on disk and `game.load(slot?)` to restore it. Both default to the project slot. Use an empty slot or a matching GothicTest save in slots 1–15 for Gothic I or 1–20 for Gothic II.
- Apply the configured load timeout to saving and show an update hint when the installed DLL lacks these commands.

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
