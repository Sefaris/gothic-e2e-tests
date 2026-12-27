---
name: gothic-e2e
description: Write, review and debug TypeScript end-to-end scenarios for Gothic I Classic and Gothic II Night of the Raven using @sefaris/gothic-e2e-tests. Use for quests, NPC dialogue, journal entries, inventory, saves, world transitions and gameplay regression tests in Gothic E2E Studio.
---

# Gothic E2E scenarios

## Control a running test client

- Live maneuvers require runner 0.1.18 and GothicTest 0.1.15 or later. If the verified session reports `maneuvers: true`, use `send NAME sequence --wait @plan.json` for a local pickup and retreat without model pauses. Use `{"steps":[{"do":"item pick INSTANCE","timeoutMs":8000,"emergency":{"when":{"hpBelow":20},"retreat":["GATE"]},"onFailure":["GATE"]},{"do":"navigate waypoint GATE","until":{"safe":true}}]}` with real names. Check every step result. Use `stop` to release inputs.
- Inspect `combat state`, `access state`, `follow npc:ID 250`, `combat retreat WAYPOINT` and `ranged shoot npc:ID`. Verify release, consumption and readiness. Treat lost contacts and unknown hits as unresolved. Check portal owners before entering. Follow monitors the partner and does not attack.
- Select a current choice ID or `dialog choose SCRIPT snapshot=N` with the actual dialogue snapshot. After `skip all`, run `dialog verify` before another answer. On a disposable copy only, use `checkpoint save N` in an empty regular slot before opening dialogue and `checkpoint load N` in that session. Verify actual flags, inventory and effects.

- Use read-only Live queries for story checks. Run `quest_state` on world, dialogue or mission changes. Read `flag get Kapitel`, `flags get Kapitel RavenAway CHOOSE_WAY` or `snapshot fields=hero,nearby,dialog,quests,flags flags=Kapitel,RavenAway` for one coherent sample. Request up to 24 flags. Preserve null as unknown, distinct from zero.
- Use `dialog inspect npc:1` for displayed options and known C_INFO records, and `journal list` then `journal inspect quest:1` for the actual topic. IDs are local to the loaded world. Consult the local mod compendium for condition logic. Never execute a Condition or Information function as a probe, set story flags, create items or teleport in player mode.

- Verify the name and PID with `npx gothic-test sessions`. With `perception: true`, keep `npx gothic-test attach NAME` open. Use `observe` or `observe subscribe rate=5` for compact text state. Separate asynchronous JSON lines with `event: "observe"` from command replies. Use `observe unsubscribe` to end the stream. Request `shot` only when necessary.
- Read `actions`, `nearby npc 1500`, `nearby items 1000`, `nearby mobs 1500`, `inspect ID` or `raycast direction=forward distance=500`. IDs belong to one world. Positive bearings are right, 100 units are about one metre. Use `fov=360` for all directions. Reserve `mode=all` for visibility diagnosis.
- For command cards, combat events, dialogue plans and passage scans, use runner 0.1.19 and GothicTest 0.1.16 or later. For footage add `--show-commands` to `live` when `commandCards: true`. The game shows timed action cards and sequence steps. Leave it off for clean captures.
- With `combatEvents: true`, read `combat state`, use `start.phase` for a visible NPC and `until.event` for a fresh hit from hero to that ID. Verify `animationTriggered`. Estimated windows and inferred misses or dodges are uncertain. See “React to an attack” in the runner's `docs/guide.md`.
- Put `await dialog NPC_INSTANCE` directly after navigation for an automatic greeting. Use `skip all`, `await dialog NPC_INSTANCE SCRIPT`, `dialog choose SCRIPT`, `skip all` and `dialog verify`. Stop on an unexpected speaker or stale choice. After a delayed load use `checkpoint status`, check actual HP and position, then reacquire IDs.
- With runner 0.1.20 and GothicTest 0.1.18 or later (`attackIds: true`), compare the same actor's `attackId`, `comboIndex`, `frame` and `hitFrame` across swings. Only a matching event confirms contact. Set `"interruptOn":["hit","stagger"]` on a sequence or step to return control after a fresh hit or stagger targeting the hero. For the next incoming swing add `{"type":"attack","source":"npc:4","afterAttackId":12}` using observed IDs. On `interrupted`, read `sequence.interruption` and partial reports before deciding again.
- Combat Watch pauses automatically on the native character screen and in the console. Check `combatWatch` in `get_state`. A paused `combat state` reports `safe: null`. Close the screen to resume scanning or use `combat off` to disable it.
- With `passages: true`, use `passage 300` to check the hero's clearance and `route to NAME avoid=FROM:TO` to preview a detour without moving. Navigation already tries up to three measured turns and replans. On `blocked` inspect `navigation.edge`, `obstacle`, `collision`, `availableDirections`, `distanceToGoal` and `alternativeRoute` in `action status ID`. Do not repeat a blocked crossing blindly. Check access before interacting with a door. Unknown permission is not consent.
- Use `waypoints nearby 2000`, `waypoints find TEXT`, `route to NAME`, then `navigate waypoint NAME` or `navigate entity ID`. Track `action status ID` using the returned actionId. Check the reason on blocked or failed actions. Use `stop` to interrupt. Detaching cancels your ongoing action. Single commands sent via `send` continue after the reply.
- Use `interact npc:1`, `interact mob:2` or `item pick item:3` with actual visible IDs. Inspect `inventory list` for instance IDs to use with `item use` or `item equip`. Verify the result after the animation. Check `journal active` and `trade stock` when relevant.
- Read `dialog state` for speaker, current subtitle, voice activity and options. `dialog skip` skips one line. `skip all` stops at a choice, trade or the end of the conversation. Re-read state and send `dialog choose ID` with the exact current option ID. Never guess an index or spam Esc.

- For gameplay actions use runner 0.1.17 and GothicTest 0.1.14 or later. Check `gameActions` in the verified session. Use `draw`, wait for the weapon animation to finish, then use `attack`, `attack left`, `attack right 150`, `block 500` or `sheath`. Use `weapon` to toggle. Other commands include `turn right 250`, `jump`, `sneak` and `inventory`. Let the engine resolve bindings and the control scheme.
- A new move, turn, attack, block or follow replaces the previous timed action or follow. Durations are 1–60000 ms. Verify the effect in `hero.animations`, `hero.weaponMode`, `inventoryOpen` or the target's HP. `action` only reports which combat input is currently held. Use `stop` to release it.

- Use runner 0.1.16 and GothicTest 0.1.13 or newer. Run `npx gothic-test sessions` first. Confirm the session name, game PID and profile. Only opt-in live games accept input. Use Studio **Live** or `npx gothic-test studio --live` without test discovery.
- To start a client, keep `npx gothic-test live bot --game PATH --slot 1 --headless --multiprocess` running. Use `--new-game` instead of a slot for a fresh game. Use a separate initialized copy for each process. Wait for the ready JSON line. Never send OS keystrokes or switch focus.
- From another terminal run `npx gothic-test send bot get_state` or `npx gothic-test attach bot` for one command and one JSON response per line. A selector such as `pid:1234` targets one listed game. Use `move forward 2000`, `interact`, `press Ctrl+Up`, `mouse move -3 2` or `shot`. Motion is asynchronous. Verify frame progress and actual position or animation changes.
- For co-op use `compare player` and `follow player 200` with another named live client in the same world. Follow steers in a straight line. Check `controlError`. MultiProcess does not connect players. Use `--sync VAR1,VAR2` only with actual integer globals provided by the mod. Compare both clients and timestamps. Without counters report synchronization as unknown.
- Use `stop` to cancel movement and release held inputs. Use `detach` to leave an attached session or `quit` to close your own test game. Check the owner exit status. Never quit someone else's session.
- After upgrading the runner run `npx gothic-test update-agent --check` then `npx gothic-test update-agent` at the project root. Keep project guidance outside the managed block. Preserve local edits using the reported backup.

## Choose the starting state

- For a loading screen test, use `await game.newGame({ loadingScreenshots: true })` or `await game.load(slot, { loadingScreenshots: [0, 50, 100] })` with manual or all screenshots. Check `game.loadingScreenshots` for actual percentages and PNG names. Compare the same text region within one load. For video, start a clip and pass `recordLoading: true` on the load. Requires runner 0.1.13 and GothicTest 0.1.10 or later.
- Read current dexterity with `game.locator('hero.dexterity')` or `game.npc(instance).field('0.dexterity')` (runner 0.1.10, GothicTest 0.1.7 or later). Wait for a consumed item's bonus before checking mod-specific training counters separately.
- With runner 0.1.13 and GothicTest 0.1.10 or later, send B, M, A, R, V, I, N, B as individual `game.keyboard.press()` calls. Check `testMode` or the integer `game_testmode` after closing the character screen and `consoleOpen` after F2. Check a wrong code first. Use Escape to dismiss the console and B, 4, 2, B to disable the mode.
- With runner 0.1.14 and GothicTest 0.1.11 or later, use `keyboardKeys` for the full list of physical keys, including `F`, `End` and the numpad. Use `await game.keyboard.type('marvin')` between B presses. In F2, check `consoleOpen`, type a command, inspect `consoleInput` and send Enter separately.
- Read `hero.hitChance[0]` for unarmed combat in Gothic II. Gothic I returns an empty array. Check `isFadingOut` on animation channels. Hero and NPC snapshots also include `head`, `faceTex` and `bodyTex`.
- Use `game.waitForWorldReady()` to wait for consecutive world renders and DX11 presentation. Check plugin overlays separately. For a fixed shot use `game.camera.set({ position, target, fov: 65 })` and `game.hud.hide()`. Restore with `game.camera.reset()` and `game.hud.show()` in a finally block.

- For parallel sessions, run one CLI or Studio instance per fully initialized test copy. Use `--multiprocess` or enable MultiProcess in Settings. First use downloads [MultiProcess](https://github.com/Patrix9999/MultiProcess) and Ultimate ASI Loader into the local game cache. Keep the ASI out of Union Autorun. Complete first-run prompts before running headless. Keep data, saves and INI files separate. The default waits for other games to close. Use `--single-process` to override a saved preference. Tests within one selection still run in order.
- Add `--no-dx11` to skip detected GD3D11 for a run. If screenshots are blank on DirectDraw, use `--alt-renderer` or select LegacyAltRenderer DX9 in Studio. The first run downloads the verified wrapper. Use `--renderer dx9` or set `"renderer": "dx9"` for a specific backend. Other options include `dx7`, `vulkan`, `vulkan-legacy` and `opengl`. `dx11` requires installed GD3D11. Use `--renderer auto` to restore the default. Compare `renderer` and `multiProcess` in the reports.
- Send a combination as one step with `await game.keyboard.press(['Ctrl', 'Up'], { frames: 6 })` or `game.press()`. For several attacks, use `await game.keyboard.down('Ctrl')`, then release it in a `finally` block with `await game.keyboard.up('Ctrl')`. Check bindings before using `X`, `game.mouse.move(dx, dy)` and mouse `down`, `up` or `click`.
- Use `game.waitFor(s => s.hero.animations.some(a => a.name === name))` for transitions. Check actual hands and `actor.slots` on heroes and NPCs as appropriate for the profile. A drawn weapon may leave the storage slot empty. Compare `hero.direction` with `cameraDirection` for aiming.
- Open the inventory through the profile binding. Use `await game.inventory.select(instance)` to highlight an item, then check `await game.inventory.selected()` before pressing the use key. The engine owns sorting and categories.

- Identify the edition, profile, world, save or fresh start and the observable change. A script symbol can mean different things in different installations. Check the target scripts and existing scenarios for exact instance names, dialogue IDs, waypoints, journal symbols and numeric states.
- Read the installed package's `docs/guide.md` and declarations when available. In a source checkout use `src/gothic-e2e-tests/src/api/` or the standalone runner's `src/api/`. Match the installed API. Keep paths, local preferences and game data out of the scenario.
- Use `*.spec.ts` for the default suite. Keep cases requiring another game, mod or save in an explicitly selected file such as `tests/gothic1/start.ts`. Check the project's npm scripts for the correct configuration. Use a separate test installation with Union and the independently supplied GothicTest.dll.
- Group related branches with a synchronous `describe` callback. Import `test` or `it`, `expect` and hooks by name. `beforeAll` and `afterAll` receive suite metadata. Load the starting state in `beforeEach` or the test itself, including on process reuse. Await game commands sequentially. The bridge handles one request at a time.
- For a title screen test, call `game.menu.open()` before loading a world. Inspect `game.menuState` and use `game.screenshot()` to capture a selection. To test character selection, follow the menu path with `game.menu.press('ENTER')` until the result has `started`. Check the resulting `game.current`. Direct `game.newGame()` bypasses that path. Read `scene.slots` and configure custom equipment roles with `game.menu.mapSlots()`. Allow extra frames for animated save thumbnails with `game.menu.advance()`.
- In a loaded world, use `game.menu.pause()` outside dialogue and inventory. Resume with `game.menu.press('ESC')` at the pause menu root before issuing gameplay commands.
- For the game's Esc decision, especially after death, call `await game.menu.escape()` from gameplay. Check `inGame`, `item` and `label` on the reply and take a screenshot. `game.menu.pause()` forces in-game mode even at zero HP.
- In a custom in-game panel, use relative `game.mouse.move(dx, dy)`, then `game.mouse.click('left')`, `game.mouse.click('right')` or `game.mouse.wheel('down')` / `game.mouse.wheel('up')`. Check the panel's initial pointer position and resolution. One wheel notch takes one tick and requires runner 0.1.12 and GothicTest 0.1.9 or later.
- For one notch in a native menu, use `await game.menu.press('WHEELDOWN')` or `await game.menu.press('WHEELUP')`. Assert the exact returned `item` or `journal.index` after each event. Menu controls can ignore the wheel.
- With runner 0.1.15 and GothicTest 0.1.12, send mod shortcuts through `menu.press()` using the same physical key names as `keyboard.press()`. For mouse events use `menu.press('LMB')`, `menu.press('MMB')`, `menu.press('RMB')` or `menu.moveMouse(dx, dy)`. Check `menuState` after an action that can resume play. `walkTo()` follows the forward binding.
- If the mod's code page differs from the game locale, select `gameEncoding` in Studio or pass `--game-encoding windows-1250` for Polish. Keep the locale for `text()`.
- To record speech without game windows, use `--headless --headless-audio --full-dialogs` and `game.startVideo('Voice', { video: false, fps: 40 })`. Advance the game and call `game.stopVideo()` for M4A. Use `{ audio: true }` for MP4 with sound. The game is audible while running.
- Open the native journal with `game.menu.journal()`. UP and DOWN select a tab or topic. ENTER opens the list and then its text. Check `game.menuState?.journal` and use `game.screenshot()` at each level. ESC backs out one level and resumes gameplay from the tabs. In Options, compare `value` before and after LEFT or RIGHT.
- With runner 0.1.15 and GothicTest 0.1.12, a journal action without a native list reports `journal.tab === 'custom'`. Check `menu.item` and `menu.label`, press ENTER, then check whether the menu closed and the mod opened its own panel.
- Use `game.globalAt(symbol, index)` and `game.setVarAt(symbol, index, value)` for zero-based integer arrays. Indexed writes force state. For a timed interruption, wait for the desired progress and use `await game.hitHero({ damage: 10, type: 'edge' })`. Optionally name a nearby attacker. Check actual HP loss and completed work. Use `game.equip(id)` for bows and crossbows and check `hero.ranged`.
- Use `game.keyboard.type(text, { mode: 'text' })` in a focused editor. Non-ASCII lines select text mode automatically outside F2. For a 3D title shot use `game.menu.camera.set({ position, target, fov: 65 })` and `game.menu.camera.reset()` before entering the game.
- Use `game.vob(name).value()` for a named world object. Check for a missing object and a missing morph channel before comparing animation frames. Offscreen objects can stop animating.
- For a persistent checkpoint, reserve an empty slot on the test copy and call `game.saveSlot(slot)` outside dialogue and inventory. Change the state, call `game.load(slot)` and verify that the saved state returned. Use slots 1–15 in Gothic I or 1–20 in Gothic II.

## Test a transition

Check the precondition, perform the action, then inspect an independent outcome. For a quest, an available answer, an updated journal topic and an actual world consequence are different observations. For a gate, verify permission and passage. For a payment compare balances before and after the dialogue. For a refusal prove the relevant option was unavailable or rejected and the guarded state stayed unchanged.

```ts
import { beforeEach, describe, expect, it } from '@sefaris/gothic-e2e-tests';

describe('Gothic I opening', () => {
  beforeEach(async ({ game }) => {
    await game.newGame();
    await expect(game.locator('world')).toBe('WORLD', { timeout: 0 });
  });

  it('Diego greets the hero', async ({ game }) => {
    await expect(game.locator('dialogNpc')).toBe('PC_THIEF', { timeout: 5000 });
    await expect(game.npc('PC_THIEF').field('0.active')).toBe(true);
    await game.screenshot('Diego');
  });
});
```

This example targets the original Gothic I campaign. For a save-based route call `await game.load()` for the configured slot. A shared save must precede all tested dialogue choices.

- Exercise both sides of meaningful thresholds. For example, compare nine and ten herbs or 99 and 100 gold under otherwise identical conditions. Check the original state before testing refusal so an already completed quest cannot pass.
- Prefer typed locators and `expect` for eventual results. Polling advances the simulation between reads. Use `{ timeout: 0 }` for a single observation, especially before an action or while a specific dialogue menu is open. Check delayed refusals after the interaction settles. Use `game.advance()` for a deliberate number of frames. Wall-clock sleeps do not drive a paused simulation.
- Use `game.dialog.offers(id)` for a current option, `game.dialog.choose(id)` for the decision and `game.journal.status(topic)` or `game.journal.hasEntry(text, topic)` for the record. Prefer script symbols when available. Use the context's `text({ en, pl, de, ru })` for localized prose. Verify each translation against the tested game.
- Mark setup shortcuts in the scenario. Teleporting skips travel, `giveItem` skips acquisition, `simulateKill` skips combat, and `setVar` forces an integer. When testing earned progression, let scripts award experience, learning points, guild membership and quest completion. Keep forced-state shortcuts separate. Node mocks verify runner behavior only.

## Verify and diagnose

If all steps passed but the report shows `shutdownFailed`, check `tests[i].shutdown` for the last exchange, quit acknowledgement and exit code. Acknowledging `quit` alone does not establish the cause of a crash. With runner 0.1.11 and GothicTest 0.1.8 or later on Windows, inspect `shutdown.fault` for access violations. Use `--headless --minidump` for a local dump and keep it private.

Use `npm run typecheck` and `npm run tests:list` where available. Run the new case by file or full group title, then run related cases together. For example, from a project root use `npm run tests:run -- --headless --grep "Lester" --screenshots failure`. Use `--isolate` to investigate state that survives a reload. Run a different edition only with the matching configuration.

Inspect the first failing step and its before/after state in the report. Compare the edition, profile, slot, skip setting, time multiplier and resolution before attributing a failure to timing. Reproduce in Studio with Debug and Next. Screenshots are evidence for visual checks. Use semantic assertions for gameplay. Report the executed cases, shortcuts and any unverified paths separately from type checks and mocks.
