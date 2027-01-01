# TypeScript API reference

Import the public API from `@sefaris/gothic-e2e-tests`. The package contains declarations and JSDoc for editor completion. See [the guide](guide.md) for a first suite.

For real-time input from an agent or another terminal, use [live CLI and Studio sessions](guide.md#control-a-live-session). The test API below continues to use explicit frame advancement.

## Renderer statistics

Read these fields from `GameState` or with `await game.locator('numAlphaPolys').value()` and `await game.locator('alphaLimitReached').value()`. Both readings work without PNG capture and independently of `dxFrame`.

| Field               | Type              | Source                                                           |
| ------------------- | ----------------- | ---------------------------------------------------------------- |
| `numAlphaPolys`     | `number \| null`  | ZenGin's `zTRnd_Stats::numAlphaPolys` in Gothic I and II         |
| `alphaLimitReached` | `boolean \| null` | `GetAlphaLimitReached()` in Gothic II, always `null` in Gothic I |

Unavailable readings are `null`, including both fields on GothicTest 0.1.6 and earlier. Test `alphaLimitReached === true` to detect the limit. The count alone cannot establish whether the pool was exhausted. A replacement renderer such as GD3D11 can leave ZenGin counters at zero.

The snapshot holds the last completed gameplay render of a command. It does not accumulate a peak across frames. Menus and state queries preserve the last gameplay sample.

## Named world objects

`game.vob(name)` returns a `Locator<VobState | null>`. Each read looks up the first matching VOB in the loaded world. Pass the object's `vobName` from the world file. The visual filename can differ from this name. Use a unique name in identifier format. A missing object returns `null`. Requires GothicTest 0.1.1-build.8 or later.

`visual` is the engine visual name (possibly without the extension) or `null`. `showVisual` is an object flag, independent of camera visibility. `animation` and fractional `frame` describe the first active morph channel. Both fields are `null` without one. Offscreen objects can pause.

## Registration and lifecycle

```ts
import { afterEach, beforeEach, describe, expect, it } from '@sefaris/gothic-e2e-tests';

describe('Inventory', () => {
  beforeEach(async ({ game }) => {
    await game.load();
  });

  it('can be opened', async ({ game }) => {
    await game.keyboard.press('Tab');
    await expect(game.locator('inventoryOpen')).toBe(true);
  });

  afterEach(async ({ game }) => {
    if (game.current?.inventoryOpen) await game.keyboard.press('Tab');
  });
});
```

| Export                    | When it runs                                      | Context         |
| ------------------------- | ------------------------------------------------- | --------------- |
| `describe(title, define)` | Synchronously during discovery. Groups can nest.  | No game session |
| `beforeAll`, `afterAll`   | Once per selected scope, including the file scope | `SuiteContext`  |
| `beforeEach`, `afterEach` | Before and after each selected test in the scope  | `TestContext`   |
| `test`, `it`              | Once for each selected scenario                   | `TestContext`   |

`SuiteContext` includes the detected `engine`, selected `profile`, `slot`, test count, language settings and the `text` translation helper. `TestContext` adds `name`, `game` and the Node.js `mock` tracker. Mocked functions are restored between tests. A new game wrapper is created even when the underlying process is reused.

## Reads and assertions

A `Locator<T>` defers its read until `value()` or an assertion. Reuse it across commands. A snapshot from `state()` stays unchanged. A missing field throws. An absent journal topic returns `null`.

```ts
const health = game.locator('hero.hp');
const before = await health.value();
await game.advance(10);
await expect(health).toBe(before, { timeout: 0 });
```

| Observed type | Matchers                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------- |
| Any           | `toBe` uses strict deep equality                                                              |
| Number        | `toBeLessThan`, `toBeGreaterThan`                                                             |
| String        | `toContain` checks a case-sensitive substring                                                 |
| Array         | `toHaveCount` checks length. `toContain` uses `includes()` and compares objects by reference. |

Each failed read advances the game one frame. The default limits are 3000 ms and 180 frames. The first limit reached ends polling. Use `{ timeout: 0 }` to assert an immediate precondition. A successful matcher returns the observed value. Await operations sequentially because one game process accepts one command at a time.

## Game commands

| Method                                                                          | Behavior                                                                                                                                                                                        |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `menu.open()`, `menuState`                                                      | Open the [title menu](guide.md#test-the-title-menu) before loading a world. Read the latest menu selection.                                                                                     |
| `menu.pause()`                                                                  | Open the pause menu in a loaded game. ESC at the root clears `menuState` and resumes the game.                                                                                                  |
| `menu.escape()`                                                                 | Send Esc during gameplay. Read the game's chosen `inGame` mode, `item` and `label`, including after death. Requires GothicTest 0.1.7+.                                                          |
| `menu.journal()`                                                                | Open the [native journal](guide.md#navigate-the-journal). Inspect custom tabs by `item` and `label`. Enter can close the journal.                                                               |
| `menu.camera.set({ position, target, fov? })`, `menu.camera.reset()`            | Frame a 3D title scene before loading. Both calls render one frame and return a menu snapshot.                                                                                                  |
| `menu.press(key)`, `menu.advance(frames?)`                                      | Send a key, mouse button (`LMB`, `MMB`, `RMB`) or wheel notch or render 1–300 menu frames. A title menu that issues NEW_GAME returns the initial snapshot in `started` and sets `game.current`. |
| `menu.moveMouse(dx, dy)`                                                        | Expose relative motion to the active menu for one render and return its state. Both values are integers from −32768 to 32767.                                                                   |
| `menu.mapSlots({ secondSword?, shield? })`                                      | Assign model slot names for `scene.secondSword` and `scene.shield`. The scene also exposes `melee` and `slots`.                                                                                 |
| `waitForWorldReady({ stableFrames?, timeout?, maxFrames? }?)`                   | Wait for consecutive world renders without a loading screen. Defaults to three frames, 30 seconds and 3000 retries. See [renderer limits](guide.md#wait-for-a-rendered-world-and-frame-a-shot). |
| `camera.set({ position, target, fov? })`, `camera.reset()`                      | Override the render camera using world coordinates and a horizontal FOV in degrees, or release it. Each call advances one tick.                                                                 |
| `hud.hide()`, `hud.show()`                                                      | Suppress or restore the native player status display during rendering. Each call advances one tick.                                                                                             |
| `newGame(options?)`, `load(slot?, options?)`, `load(options)`                   | Start the initial world or load a save. Use slots 1–15 in Gothic I or 1–20 in Gothic II. Both return the ready gameplay snapshot.                                                               |
| `loadingScreenshots`                                                            | Read the latest [loading PNGs](guide.md#capture-the-loading-screen) as a list of `{ target, percent, image }`. Requires `loadingScreenshots: true` or an array of percentages on the load.      |
| `saveSlot(slot?)`                                                               | [Save a checkpoint](guide.md#save-and-reload-a-checkpoint) in an empty slot or replace a matching GothicTest save.                                                                              |
| `state()`, `current`                                                            | Fetch a fresh snapshot or access the last state-bearing result.                                                                                                                                 |
| `advance(frames)`, `waitFor(predicate, options?)`                               | Render 1–300 frames or poll a state predicate.                                                                                                                                                  |
| `waitUntil(hour, minute?)`                                                      | Set the world clock using a 24-hour time.                                                                                                                                                       |
| `gotoWaypoint(name, { settleFrames })`, `gotoPosition({x,y,z})`                 | Teleport for setup. Coordinates are integers in world units.                                                                                                                                    |
| `walkTo(target, radius?)`                                                       | Use the current forward binding to move toward a waypoint or a horizontal position. Radius defaults to 150.                                                                                     |
| `keyboard.press(keys, { frames })`, `press(keys, { frames })`                   | Hold a key or a nonempty array of distinct keys together for 1–300 ticks (default 1), then release them for one tick.                                                                           |
| `keyboard.down(key)`, `keyboard.up(key)`                                        | Hold a key across commands or release it. Each call advances one tick. Import `keyboardKeys` for the supported names and aliases.                                                               |
| `keyboard.type(text, options?)`                                                 | Send gameplay keys, Unicode editor text or a line to the visible F2 console. Use `{ mode: 'text' }` for ASCII editors. Press Enter separately.                                                  |
| `mouse.move(dx, dy)`                                                            | Supply signed integer deltas (−32768…32767) for one render to ZenGin. The desktop pointer stays in place.                                                                                       |
| `mouse.wheel(direction)`                                                        | Scroll one notch `'up'` or `'down'` during gameplay and advance one tick. Requires runner 0.1.12 and GothicTest 0.1.9 or later.                                                                 |
| `mouse.down(button?)`, `mouse.up(button?)`, `mouse.click(button?, { frames }?)` | Use `'left'` (default), `'middle'` or `'right'`. Timing matches keyboard down, up and press.                                                                                                    |
| `inventory.selected()`                                                          | Read the highlighted item instance without advancing time. Returns `null` when closed, empty or in dialogue.                                                                                    |
| `inventory.select(instance)`                                                    | Highlight an owned item in the open inventory and advance one tick. Returns game state. Using the item is a separate action.                                                                    |
| `dialog.talk(npc)`, `dialog.choose(id)`                                         | Talk to a nearby NPC or choose a script response. Wait until the next choice, trade or end.                                                                                                     |
| `giveItem(id, count?)`, `equip(id)`                                             | Grant a fixture item or equip an owned melee weapon, bow, crossbow or armor. The game checks item requirements.                                                                                 |
| `globalAt(symbol, index)`, `setVarAt(symbol, index, value)`                     | Locate or force one zero-based global integer array element. A write verifies the value and flags the intervention.                                                                             |
| `hitHero({ damage, type, attacker? })`                                          | Apply an incoming hit through OnDamage and advance one tick. Optionally attribute it to the nearest matching living NPC within 20 m.                                                            |
| `setVar(symbol, value)`                                                         | Force a mutable integer global and verify the resulting value. The report flags the intervention.                                                                                               |
| `simulateKill(instance)`                                                        | Simulate a lethal hit on the nearest matching living monster within 20 m. Scripts award experience.                                                                                             |
| `simulateHit(instance)`                                                         | Simulate a hit on a nearby NPC, including talking opponents. Check the result, since the opponent may fall unconscious.                                                                         |
| `takeItem(instance)`                                                            | Pick up an existing loose item within 3.5 m.                                                                                                                                                    |
| `lootItem(instance)`                                                            | Take one item from the nearest fallen NPC carrying it within 6 m.                                                                                                                               |
| `useItem(instance)`                                                             | Start using an item already in the hero's inventory.                                                                                                                                            |
| `useMob(scheme)`                                                                | Start using a nearby object such as a chest or alchemy bench. Wait for the menu before choosing an action.                                                                                      |
| `pause(label?)`, `screenshot(label?)`                                           | Mark a debug breakpoint or request a screenshot under the current capture policy.                                                                                                               |
| `startVideo(label?, { fps, audio, video }?)`                                    | Record [MP4 or M4A](guide.md#record-gameplay) at 60 or 40 fps. Use `audio: true` for MP4 sound or `video: false` for audio only. Enable sound with `--headed` or `--headless-audio`.            |
| `stopVideo()`                                                                   | Finish the active recording. Returns the report-relative MP4 or M4A file name.                                                                                                                  |

Other locators include `npc(instance).field('0.active')`, `item(instance)`, `global(symbol)`, `distanceTo(waypoint)`, `dialog.offers(id)`, `dialog.knows(id)`, `journal.topics()`, `journal.topic(title)`, `journal.status(title)` and `journal.hasEntry(textOrPattern, title?)`. Pass a title or a `TOPIC_` symbol. Text matching for journal entries is case-insensitive for strings and follows the flags of a regular expression.

## Reading a snapshot

Hover over the fields of `GameState`, `TestContext`, `Character`, `TradeState` or `ProjectSettings` in a TypeScript editor for their units, defaults and conditions. A locator evaluates its query again on every read. The snapshot returned by a command records one point in time.

```ts
const before = await game.state();
await game.waitFor((state) => state.dialogNpc === 'PC_THIEF', { timeout: 5000 });
const after = await game.state();
console.log(before.frame, after.frame, after.choices);
```

- `world` and `dialogNpc` are script identifiers. `choices` and `hud` contain localized text. Use `dialog.offers(id)` for a script-level choice check.
- Coordinates are in world units. `distanceTo` measures the horizontal X/Z plane. Y is height. Check `active` before using a distant NPC's position.
- `game_testmode` is the engine integer. `testMode` is true when it is nonzero. `consoleOpen` separately reports console visibility. All three are `null` with GothicTest 0.1.9 and earlier. Use `game.locator('game_testmode')` for this engine field. See [character screen input](guide.md#test-the-character-screen).
- `hero` and every `game.npc(instance).value()` entry expose `dexterity`, plus `oneHanded`, `twoHanded`, `bow` and `crossbow`. Weapon skills are talent values in Gothic I and hit chances in Gothic II.
- Read current dexterity including bonuses with `game.locator('hero.dexterity')` or `game.npc(instance).field('0.dexterity')`. A mod may track training separately in a script field such as `hero.aivar.82`. After using a potion, wait for the bonus with `await expect(game.locator('hero.dexterity')).toBe(32, { maxFrames: 180 })` before checking the training value.
- `direction` on a character and `cameraDirection` on the snapshot are separate world-space forward vectors (`x`, `y`, `z`). Character direction follows the body. The camera can turn independently.
- Each entry in `animations` contains `name`, `layer`, fractional `frame`, `frameCount` and `isFadingOut`. Multiple channels can overlap. A character without an active model may have no channels.
- Hero and NPC snapshots include `head`, `faceTex`, `bodyTex` and the complete Gothic II `hitChance` array. Use index 0 for unarmed combat. Gothic I returns an empty array.
- The new keyboard, title selection, character readings, camera and HUD controls and world readiness require runner 0.1.14 and [GothicTest 0.1.11](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.11) or later. See [textMap and shutdownTimeout](guide.md#configure-custom-fonts-and-shutdown) for project configuration.
- `hero.slots` and `npc.slots` map the engine's slot names to item instances. A registered slot without an item returns `null`. Reading an absent name directly returns `undefined`. Use `Object.hasOwn(hero.slots, name)` to check a custom mount before using a locator. Pure visual attachments are outside this list.
- `hero.leftHand` and `hero.rightHand` show actual items, including ammunition. `hero.ranged` also follows a drawn bow or crossbow. `hero.melee` keeps its previous equipment-slot meaning and can become `null` on draw. `hero.weaponMode` is the native number (0 sheathed, 5 bow, 6 crossbow).
- `trade` is null until a merchant window opens. Narrow the inspected offer by `mode` before accessing barter trays.

Native Esc, menu wheel events, held keys, mouse movement and buttons, the X key, inventory selection, character readings and alpha statistics require runner 0.1.10 and [GothicTest 0.1.7](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.7) or later. Gameplay wheel input requires runner 0.1.12 and [GothicTest 0.1.9](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.9) or later. With GothicTest 0.1.6 and earlier, missing scalar readings and vectors default to `null`, animations to `[]` and slots to `{}`. An unsupported command reports a bridge update error.

## Trading

Use the merchant's real dialogue. Inspect the active `game.trade` window with `inspect()` or observe available stock with `item(instance)`. A transfer command attempts a transaction under the game's rules. Assert the resulting inventories to distinguish acceptance from refusal. `value` is the item's base value. Actual sale prices can differ.

### Gothic II gold

From a save where Canthar is offering trade, the following exchange buys two bottles and sells one back. The prices below apply to the stock Night of the Raven profile. Provide sufficient gold during setup.

```ts
await game.trade.open('DIA_CANTHAR_TRADE');
await expect(game.locator('trade')).toBe('gold');
const bottles = await game.item('ITFO_WINE').value();
const balance = await game.item('ITMI_GOLD').value();
await game.trade.buy('ITFO_WINE', 2);
await expect(game.item('ITMI_GOLD')).toBe(balance - 40);
await game.trade.sell('ITFO_WINE');
await game.trade.close();
await expect(game.item('ITFO_WINE')).toBe(bottles + 1);
await expect(game.item('ITMI_GOLD')).toBe(balance - 37);
```

### Gothic I barter

In conversation with Fisk, start with at least twenty ore nuggets. The exchange is pending until `accept()`. An insufficient offer leaves the window open. Use `reset()` to return both trays or `close()` to cancel and leave.

```ts
await game.trade.open('STT_311_FISK_TRADE');
const before = await game.item('ITKELOCKPICK').value();
await game.trade.request('ITKELOCKPICK', 2);
await game.trade.offer('ITMINUGGET', 20);
const deal = await game.trade.inspect();
if (deal.mode !== 'barter' || deal.offeredValue < deal.requestedValue) {
  throw Error('Expected a balanced barter offer');
}
await game.trade.accept();
await expect(game.item('ITKELOCKPICK')).toBe(before + 2);
```

In a barter snapshot, `requested` contains the merchant's proposed goods and `offered` contains the hero's payment. Each stack has `instance`, `amount` and `value`. A gold snapshot has only `mode` and `stock`.

## Opt-in test fixtures

See [owned Live cursor and named test fixtures](live-pointer-fixtures.md) for the TestFixtureReceipt, scope and independent gameplay evidence requirements.

## Static offline resource inspection

See [ZenKit static checks](zenkit-offline.md) for inspectOfflineAsset and setupZenKit, supported formats, assertions, and offline coverage boundaries.
