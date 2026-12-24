# TypeScript API reference

Import the public API from `@sefaris/gothic-e2e-tests`. The package contains declarations and JSDoc for editor completion. See [the guide](guide.md) for a first suite.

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

| Method                                                          | Behavior                                                                                                                |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `menu.open()`, `menuState`                                      | Open the [title menu](guide.md#test-the-title-menu) before loading a world. Read the latest menu selection.             |
| `menu.pause()`                                                  | Open the pause menu in a loaded game. ESC at the root clears `menuState` and resumes the game.                          |
| `menu.journal()`                                                | Open the [native journal](guide.md#navigate-the-journal) in a loaded game. Read `journal` on the returned state.        |
| `menu.press(key)`, `menu.advance(frames?)`                      | Use UP, DOWN, LEFT, RIGHT, ENTER or ESC, or render 1–300 menu frames. Both return a `MenuState`.                        |
| `newGame()`, `load(slot?)`                                      | Start the initial world or load a save. Use slots 1–15 in Gothic I or 1–20 in Gothic II.                                |
| `saveSlot(slot?)`                                               | [Save a checkpoint](guide.md#save-and-reload-a-checkpoint) in an empty slot or replace a matching GothicTest save.      |
| `state()`, `current`                                            | Fetch a fresh snapshot or access the last state-bearing result.                                                         |
| `advance(frames)`, `waitFor(predicate, options?)`               | Render 1–300 frames or poll a state predicate.                                                                          |
| `waitUntil(hour, minute?)`                                      | Set the world clock using a 24-hour time.                                                                               |
| `gotoWaypoint(name, { settleFrames })`, `gotoPosition({x,y,z})` | Teleport for setup. Coordinates are integers in world units.                                                            |
| `walkTo(target, radius?)`                                       | Move toward a waypoint or a horizontal position. Radius defaults to 150.                                                |
| `keyboard.press(key, { frames })`                               | Hold a supported key for 1–300 frames.                                                                                  |
| `dialog.talk(npc)`, `dialog.choose(id)`                         | Talk to a nearby NPC or choose a script response. Wait until the next choice, trade or end.                             |
| `giveItem(id, count?)`, `equip(id)`                             | Grant a fixture item or equip an owned weapon or armor.                                                                 |
| `setVar(symbol, value)`                                         | Force a mutable integer global and verify the resulting value. The report flags the intervention.                       |
| `simulateKill(instance)`                                        | Simulate a lethal hit on the nearest matching living monster within 20 m. Scripts award experience.                     |
| `simulateHit(instance)`                                         | Simulate a hit on a nearby NPC, including talking opponents. Check the result, since the opponent may fall unconscious. |
| `takeItem(instance)`                                            | Pick up an existing loose item within 3.5 m.                                                                            |
| `lootItem(instance)`                                            | Take one item from the nearest fallen NPC carrying it within 6 m.                                                       |
| `useItem(instance)`                                             | Start using an item already in the hero's inventory.                                                                    |
| `useMob(scheme)`                                                | Start using a nearby object such as a chest or alchemy bench. Wait for the menu before choosing an action.              |
| `pause(label?)`, `screenshot(label?)`                           | Mark a debug breakpoint or request a screenshot under the current capture policy.                                       |
| `startVideo(label?, { fps, audio }?)`                           | Record a [full-frame MP4](guide.md#record-gameplay) at 60 or 40 fps. Set `audio: true` for game audio in windowed runs. |
| `stopVideo()`                                                   | Finish the active recording. Returns the report-relative MP4 file name.                                                 |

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
- `hero.oneHanded` is a talent rank in Gothic I and a hit chance in Gothic II. `hero.melee` and `hero.armor` can be null.
- `trade` is null until a merchant window opens. Narrow the inspected offer by `mode` before accessing barter trays.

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
