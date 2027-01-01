# Writing tests

A spec registers tests synchronously. Each selected file owns a suite. Commands run in declaration order, and the runner waits for each one to finish. Use `await` for every game operation.

## Read a group of NPCs on one frame

In a classic test, use a bridge advertising `npcFrame: 1` on protocol 1. This unreleased extension requires both components. The stock 0.1.26 DLL lacks it. Inspect `game.bridge` or Live `info` for the DLL's own `bridgeVersion`. A missing version stays null. Check the advertised capability independently.

```ts
if (game.bridge?.npcFrame !== 1) throw Error('Missing NPC frame capability');
const pair = await game.npcFrame('GUARD_A', 'GUARD_B');
for (const row of pair.npcs) {
  console.log(
    pair.sessionId,
    pair.world,
    pair.stateGeneration,
    pair.frame,
    row.instance,
    row.instanceId,
    row.npcId,
    row.runtimeId,
    row.aiState,
    row.mobUse,
    row.actualMob,
    row.character.animations,
  );
}
```

One read covers all matches without a simulation step. Use distinct script symbols within one 128-byte command. Check the number of matches per symbol. Inactive actors have no runtime identity. An invalid current AI state has a null name. `mobUse` is `none`, `unknown` or `using`. Only the last yields `actualMob`, confirmed by both the actor and the same live world object. Check its `runtimeId`, `vobName`, `visual`, `occupied`, `state` and `targetState` independently. Shared furniture can have several users. Use fresh rows after loading and require a new generation even in the same world. A runtime ID has meaning only within its session, world and generation. Older bridges still support `game.npc` and `game.vob`. A missing capability rejects the new method without an approximate fallback.

For the hero use `(await game.state()).hero` or Live `get_state.hero`. For a classic sample use `row.character`. Read `armor`, `belt`, `weaponMode` and `weaponState` (equipped melee, equipped ranged and drawn). The belt can be absent, unknown or unsupported in Gothic I. Legacy DLLs omit it. Gothic II reports `oneHanded`, `twoHanded`, `bow` and `crossbow` as current hit chances. Gothic I returns talent values and an empty `hitChance` array. Read strength, dexterity, level, experience, learning points, HP and mana from the same state.

With `appearance: 1`, visible Live NPCs in `observe`, `nearby npc` and `inspect` include base `bodyState` and `appearance`. Armor and melee, ranged and drawn weapon visuals require model evidence. Unknown values stay null. Read `animations` and `weaponMode` on the same row. Modes 0–7 mean sheathed, fists, dagger, one-handed, two-handed, bow, crossbow and magic. The same animation name and combo length can occur at different proficiencies. `appearance.style` stays null without a validated variant. Never infer percentages or carry a pose over a lost sighting. Classic group inspection is unavailable in Live. The `actions` query only suggests commands. A menu or status screen offers `press esc`, or `journal close` for the confirmed Live journal. Assisted Live can suggest the existing session-bound `document close` command for a current, topmost closeable document with no competing input. Fair documents, ambiguous screens and unknown dialogue phases stay read-only. Check the next state after choosing an action.

## Check loose files for a specific profile

Optionally add a profile map to the local JSON configuration. List only loose files required by that profile. For example

```json
{
  "requiredFiles": {
    "Local.ini": ["_work/Data/Presets/DialogCams.zen"]
  }
}
```

The launcher and Studio check nonempty regular files under the selected game folder using case-insensitive profile matching. Use forward slashes and relative paths. No requirement applies to a different INI, including a CLI override. Missing files appear under game files and block startup before renderer changes. The check cannot inspect archive entries, validate contents or dismiss first-run prompts. Test listing remains offline.

## Control a live session

Use runner 0.1.24 with [GothicTest 0.1.21](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.21) for the complete Live features below. Restart Live after updating. See [optional fair movement](#optional-movement-on-the-learned-map) and [mouse handoff and replay](#live-control-handoff-replay-and-navigation-logs).

### Live transport trace (opt-in)

Start a session with `gothic-test live alice --trace --game <copy> --profile GothicGame.ini`.
`--trace-raw` selects bounded, redacted protocol payloads instead of the default curated
summary. The existing `--trace` screenshot setting remains compatible. The live owner
reports `traceFile` in its ready/info object; the path is
`<out>/live-<alias>-<unique>/transport.jsonl`. A separate file is created for each owner:
the session UUID is assigned by the runner, not an inherited environment variable.
Do not pass another owner's file or UUID to attribute events.

Each JSONL line uses `traceVersion: 1`. Request and response share `alias`, `session`,
`sequence` and `requestId`. `source: "bridge"` is the actual game transport, including
startup (command null), automatic advance/observe/sense, menu, input, actions and quit.
`source: "client"` represents the owner's authenticated application command, including
cached responses; `source: "observation-sample"` represents a requested observation
sample during a subscription (not necessarily an emitted SSE/NDJSON sample). Do not
count cached commands or samples as additional bridge calls, and do not infer causal
ownership of every autonomous tick from proximity to a client command. Response rows
include wall-clock start/end, monotonic latency, transport ok/error, status/receipt/etc.
when present, and bridge-only `sent` (write accepted locally), `received` (complete frame),
and image byte count. These are transport facts, not proof of damage, quest success or
payment. A rejected local attempt can have sent=false; an engine error can have
received=true. IDs belong to the owning session regardless of other concurrent sessions.

Only the opt-in owner writes the log; auth headers, IPC secrets, local paths and binary
pixels are not logged. Credential-shaped field names/text are redacted; free-form
console/typing/card labels are withheld, and raw mode is sanitized, not a byte-perfect
dump. Avoid recording sensitive text in game mods. Treat log files as local diagnostics
and delete when no longer needed. Each sanitized tree has bounded depth/items/string
length and 16 KiB payload cap; `truncated` indicates bounded projection. Unknown fields
are omitted in summary mode. A maximum of four approximately 8 MiB files is retained
(current, .1, .2, .3; oldest discarded). Tail current file and read rotations oldest to
newest if needed, matching both actual alias and session UUID. No cross-session shared
file or model/panel dependency. Writes are serialized asynchronously and never awaited
by game actions. At over 512 queued records, a gap marker reports lost **records**;
a failed write disables tracing and warns once without changing gameplay. On normal
shutdown queued records flush. A sudden process crash can lose buffered rows;
rotated or missing rows must not be reconstructed as if observed. Default OFF.

### Bound dialogue choices

Use runner 0.1.23 and [GothicTest 0.1.20](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.20) or later.

Check `info` for `dialogReceipts: true` and `dialogHistory: true`. Use a single attached client for time-sensitive decisions. The following commands illustrate a single explicit answer. Replace every ID with a value from the active session.

```text
dialog context
dialog choose choice:3:2 snapshot=3 observation=OBSERVATION_UUID
dialog verify RECEIPT_UUID
```

1. `dialog context` reads only visible menu fields, the current trading currency and all journal topics with entries in one engine sample. The owner stamps `sessionId`, PID, profile, `sampledAt` (Unix milliseconds) and a unique `observationId`. The bridge supplies `world`, `stateGeneration`, `tick`, `conversation` and history `cursor`. Compare the first three with the current Live world, generation and frame. Discard older observations on load, world change, owner replacement or a new context request. The profile name alone cannot identify a mod revision or a save branch.
2. Select the exact visible NPC, label and ID. Use the latest context once, within 1.2 seconds and 60 ticks. The owner rechecks the full sample before Enter. For a known required minimum, append `minBalance=N` (positive integer up to nine digits). This checks the same inventory unit and amount again. The owner never parses prices or selects a paid answer on its own. Unknown currency blocks a minimum check. Gothic I, packed inventories and missing stacks can return `currency: null`.
3. A successful response contains `before`, `post` and an immutable `receipt` with `receiptId`, `actionId`, exact choice, NPC, generation, observation IDs and the matching history sequence. Look up `dialog history after=N limit=100` using `receipt.after`. The choice event must match `receipt.seq`, tick, conversation and receipt ID. A rejection before dispatch sends no Enter. If the result is unknown, inspect history and refresh context. Never resend the previous choice automatically.
4. `dialog verify RECEIPT_UUID` is read-only. It returns a fresh sample and observed balance and journal differences. Check the actual entries and statuses. `paid` remains null even for an exact price-sized delta. A second answer, another conversation, discontinuity, more than 100 events or a generation change makes the evidence interval ambiguous. Verify before selecting again. The owner retains up to 16 receipts in memory per generation.

Legacy `dialog state`, unbound `dialog choose` and bare `dialog verify` keep their existing formats. Older bridges have no bound receipts. Treat their menu reads as advisory. A missing capability never downgrades a bound command into an ordinary choice.

### Fair play and test diagnostics

The CLI and Studio start Live in **fair** mode by default. Check `info` for the policy, PID, world and capabilities. A bridge without `localWaypoints` requires an upgrade or an explicit `--assisted` launch. For previous diagnostic workflows use `gothic-test live bot --assisted --slot 1` or check **Assisted** before starting in Studio. The session owner chooses the policy once. Attaching clients share it.

Use assisted sessions for full WayNet, unrestricted rays and scans, globals, script IDs, quest snapshots, trade helpers, inventory shortcuts and cross-session follow or sync. Keep deterministic fixture setup and assertions in the existing test API. Fair mode is a client contract for cooperative local tools. Anyone with direct access to the test bridge or a modified runner can bypass client policy.

With `localWaypoints` use the following reads in an attached session. All leave player input alone.

```text
observe radius=800 fov=90
waypoints list local offset=0 limit=25
waypoints list discovered
waypoints find WP_
npc find XARDAS
waypoints export
```

A narrower fair `observe` scan also narrows the map sample to the requested radius and field of view. Local graph samples cover up to 128 nearby points with footing and a clear line of sight in a forward 120° cone within 1500 world units. The point underfoot counts too. Names and positions identify vertices in a world. Connections stay within this sample and omit obstructed edges, jumps and chasms. `visited` means observed within 100 units. The runner merges samples per world and searches only observed NPCs in fair sessions. `lastSeen` is a historical position, tick and nearest observed waypoint when available. Reacquire IDs after loading. Assisted `waypoints list all` includes the technical graph. Here `technical` marks points outside the current physical observation, including distant vertices. No game-specific marker names are assumed. Follow `next` as the next offset until null. Limits are 1–100 and default to 50. The world may change between calls.

In fair mode copy the exact `WP_` identifier from a point's `name`. It stays stable for the same profile, world and underlying point name. Connections, sightings, lookups, `escape` and route steps use the same identifiers. The runner replaces technical names before indexing. A search for a spawn marker or room name cannot reveal its purpose. Use assisted mode for script names.

Use the full `WP_` name with 24 hexadecimal digits, case insensitive. Numeric node indices and partial search hits are invalid destinations. For `route to`, check `available` and `reason`. An unknown ID is absent from both memory and the local view. A known destination can still lack a visible starting point or a path over discovered edges. Fair Live checks names in `navigate waypoint`, `escape`, `combat retreat` and every sequence step and fallback before replacing the current input. A rejected name leaves an existing action running. Use `stop` to cancel it. A valid name alone does not guarantee travel.

While walking, use `observe subscribe rate=5 radius=100 fov=45 limit=4` or a single `observe radius=100 fov=45 limit=4`. Compare `hero.pos` on different ticks in the same world and action. The `moving` field identifies held input, which can remain `FORWARD` even against a wall. Empty `nearby` means no reported entities in this scan. Check terrain separately with `passage 100`. A forward row with `obstacle: null` applies only to `forwardRange` (up to 350 units in fair mode). Side probes have their own length. A missing measurement raises an error. Each passage reply has its own `world`, `tick`, `actionId` and `moving`. Two commands can sample different frames.

Fair `route to NAME` and `navigate waypoint NAME` use A* over discovered edges with the existing local passage checks and detours during movement. Unknown routes are unavailable. Normal steering uses short bound turns. Save the JSON result of `waypoints export` and pass your own file via `--learned-map FILE` on a later launch with the same profile and world. Fair exports use `gothic-discovery-2`. A fair session converts older `gothic-discovery-1` exports on import. Assisted sessions read and write version 1. This optional graph contains names, positions, visits and connections only. Keep separate files for different map revisions. Imported points start out of sight. NPC IDs, quests, flags and transient obstacles stay out of the export.

### Watching threats during movement

When `info` advertises `combatWatch: true`, use one attached connection and send `combat watch` repeatedly, including while deciding the next step. It starts the existing combat sampler. One response combines a fresh scan with the hero's HP, mana, position, weapon mode, equipment and current action ID. Compare `world`, `tick`, `sampledAt` (Unix milliseconds) and `lastDamage` across polls. Recheck before acting after a delay. A decrease in HP between sampled frames has no implied attacker. For individual engine impacts read `combat state after=N` and check for gaps.

Fair mode uses a forward scan of up to 100 visible NPCs within 1500 units and 120°. The compact read skips WayNet discovery. Use `observe` or `waypoints list local` for the map. Only import your own unedited graph exports. The loader rejects technical rows, extra fields and missing connection endpoints. File contents cannot establish that the player actually visited a place.

- `unsafe` covers an engaged opponent, a visible hostile targeting the hero, attacking or closer than 950 units, a drop in HP in the last two seconds, or death. Nearby neutral bystanders alone do not trigger it.
- `unknown` covers an unresolved threat lost within the last 15 seconds or a full scan page. Lost entries carry the previous observation tick, time and age. Loss of sight proves neither death nor departure.
- `clear` applies only to this sample and its local field of view. A paused scan returns `safe: null` and a reason. Check `paused` first. The default watch is passive. Use `cancel ID` or `stop` to interrupt movement and `combat off` to stop polling and reset the watch options.

With `info.combatPreContact`, send `combat watch radius=1200 interrupt=on` once before travel. The owner checks every active loop, including while the client is thinking. `radius=0..1500` adds early warning for visible living hostiles within that many centimetres. Zero disables the extra warning. Baseline danger thresholds still apply. `interrupt=on` rejects unsafe starts and interrupts standalone forward moves, navigation, item pickup, targeted interaction and following on a fresh warning or recent HP loss. Inspect `action status ID` for `watchInterruption`, including the tick and release confirmation. A paused UI or stale scan blocks guarded travel separately. Dialog, trade, inventory, stats, menu and console all suspend scanning. The watch never chooses a counterattack or escape. Combat input, manual keys, strafing, retreat and local sequences retain their own policies. Set `interruptOn` or an emergency on a sequence.

Plain `combat watch` preserves the options. Use `combat watch interrupt=off radius=0` to restore passive sampling. Compare the returned `sessionId`, `stateGeneration` (when available), `world`, `tick` and `sampledAt`. `lastWarning` retains one observed contact for up to 15 seconds and may be historical. `timing` separates owner queue delay, handler duration and scan duration in milliseconds. The scan can be shared with another request on that tick. These times exclude the client's decision and network round trip. With `combatCursor`, use `combat watch after=N` to include the native engine events, `cursor` and `gap` in the same response. Do not advance the cursor during a UI pause. A gap means incomplete history. Start a new baseline after a load or generation change.

On a compatible bridge `hero.weaponState` reports `equippedMelee`, `equippedRanged`, `mode` and `drawn`. The legacy `hero.melee` slot can be null when a sword is in hand. A single matching drawn weapon fills the corresponding empty equipment field. Ambiguous hands, fists and spells have no confirmed drawn item. Check the result of `draw melee` or `draw ranged` for readiness.

### Live inventory

Check `info.liveInventoryCursor` before using this interface. The old bare `inventory` command toggles the inventory. `inventory list` enumerates carried items. Neither tells you which item is selected. Classic E2E retains `game.inventory.selected()` and `game.inventory.select(instance)` for deterministic tests.

1. Read `inventory state`. Only `pane: "hero"`, `open: true`, `active: true` permits a guarded press. A closed or external pane has no selection. A null category is normal in Gothic II. Keep loot, dialogue and trade controls separate.
2. From a closed inventory and an idle, living hero, use `inventory open`. It checks local safety and pulses the current inventory binding once. Keep the returned `changed` flag. If HP falls while opening, stop on `status: "interrupted"` and clean up your own pane. Opening and closing wait up to eight observations.
3. Read `inventory state` again. Send one `inventory press right tick=123` using the actual tick. Other directions are `left`, `up` and `down`. Bound the number of steps. Stop on unchanged focus, interruption or stale evidence. A state read authorizes one guarded pulse within 80 ticks and two seconds. Ordinary `press Right` still tests the physical input without these guards.
4. Only with explicit approval of the exact item, read its selection again and send `inventory press action INSTANCE tick=N`. This uses the bound interaction gesture (action and forward in G1, action in G2). Verify your game's actual response on an isolated copy before enabling it in automation. The runner compares the active pane, selection, requirements, resources and gear immediately before input. A blocked requirement includes its attribute and required value. A mod may apply additional checks. Never infer that a quest or permanent item is safe to consume from its name.
5. `sent` only acknowledges a key pulse. Check `before`, `after` and subsequent state. Require one fewer item in `inventory list` **and** a gain in the expected resource, or the requested change in `hero.melee`, `hero.ranged` or `hero.armor`. Never repeat a pulse with an unknown outcome. In cleanup, issue `inventory close` only if you opened the pane and it is still the active hero inventory.

### Live history and player actions

- With `dialogHistory`, read `dialog history after=0 limit=25`. Repeat with `after=next` until `next` reaches `latest`. Store the cursor per session. `seq`, `tick`, `conversation` and `participant` correlate start, engine output units, Live choices and end events. Line records include speaker, unit, voice ID and text when supplied by the game. The same voice ID can occur repeatedly. Use the sequence for deduplication. Use `dialog choose ID` to record the selected option. In a fair sequence use `await dialog npc:2` and `dialog choose choice:4:2` with the observed IDs. Script selectors require assisted mode. Refresh `dialog state` before choosing. `skip all` stops before the next selection, trade or end. Custom text painted entirely by a mod may bypass the engine output channel.
- With `liveJournal`, `journal open` uses the game's binding for the log. `journal state` returns `open`, `menu` and `tick`. Use `press Right`, `press Down`, `press Enter` and `shot` to inspect native or mod behavior. `journal close` backs out one level at a time while the journal owns input. A physical `press L` still tests that exact binding. Combat watch pauses during the menu.
- With `combatCursor`, save the cursor from `combat state` before acting. Read `combat state after=42` after the animation, replacing 42 with your cursor. The cursor query returns engine contacts exclusively. Check event ID, source, target, tick, attack ID, combo index, HP and `dead` or `knockout` at contact. Allow null IDs. In fair mode, an unseen attacker hitting the hero has a null source. A missing target remains unobserved. Ordinary combat samples can also include inferred and animation events. Only an engine hit with a decrease in HP proves damage. In either history a true `gap` signals discontinuity. Keep returned events, mark the interval incomplete and resume with the returned cursor. Dialogue retains up to 512 records and combat up to 256 engine records.
- With `playerActions`, send `draw melee`, `draw ranged` or `draw spell`. Poll `action status ID` for `ready`, `animationStarted` and actual weapon mode. The original `draw` remains a toggle helper. Missing gear, transitions, interruptions and unaccepted hotkeys can block the action. Mods can intercept digit keys. For a known custom digit use `draw melee key=2` or `draw ranged key=1`. The usual defaults are 1 and 2. ZenGin exposes a generic weapon toggle. The runner cannot discover arbitrary mod hotkeys. Require the observed mode and `ready`.
- `spell state` reads the registered book. Check slot, key, instance, kind, selected spell, current mana, invested mana, circle, item requirements and range when available. `available` checks observed prerequisites. Script costs remain unknown. `spell select INSTANCE` or `spell select DIGIT` sends the registered hotkey. `spell cast [ID]` requires a drawn spell and checks a supplied target's visibility, focus and known range. Poll each action. A confirmed cast requires the hero's matching engine cast event. Check effects separately.
- Use `spell cycle` or `spell cycle previous` to move one entry in book order with wraparound. It sends the registered digit once. Unbound or ambiguous entries block the action. Read `action status ID` until completion. Success requires the new selection and drawn magic mode on three distinct ticks with a settled book.
- To test the actual gesture, start empty-handed in a clear area with two registered spells. `spell cycle up` holds 3 and waits for `key3Held`, `selectorOpen`, a stationary selector and drawn magic before sending one Up and releasing 3. It stops after 100 ticks without confirmation. Older bridges without selector observations block before input. Check `arrowSent`, `selected` and `ready`. The last observation includes `arrowTick` just before the pulse and `displacementXZ` in world units since that tick. A mod may interpret the arrow as movement. Verify that the hero stayed in place separately. Use `stop` to cancel and recheck `spell state` after cleanup.
- With weapons put away use `loot open ID` on a focused corpse or chest. During the opening animation `pending: true` means the game has started interacting with the chest. Wait for a visible, active `loot state` before transferring. Use a timeout and avoid repeating the interaction key. Only the displayed pane is available. Select a stack normally and request `loot take INSTANCE`. Check the reported inventory delta, pane delta and `confirmed` before retrying. When the last stack closes the pane automatically, `removed` stays null. Confirmation then requires gaining the exact remaining quantity of the only visible stack (`last-stack-closed`). Custom interfaces may not expose native containers.
- Check `info.lootSource === 1` for source verification. A fresh `loot state` can include `"source":{"runtimeId":"npc:27","type":"npc"}`, `"tick":120` and `"stateGeneration":3`. A chest source uses `mob:ID` and type `container`. An unproven owner gives null. An ambiguous view fails verification. Never assign a pane to the focus or last interaction.
- With an already open, active pane and no requested source, `loot take APPLE` permits a selected, present stack even when `source` is null. A confirmed generic transfer proves an item delta only. With no proven owner, `sourceVerified` stays false even on exact last-stack closure. A missing owner cannot satisfy a previous open or an explicit source requirement.
- Read `inventoryBefore`, `inventoryAfter`, `paneBefore` and `paneAfter` for amounts of the requested instance. A closed pane has a null after amount. If available, `beforeRevision` and `paneRevision` must match even on closure. An observed change invalidates confirmation. On older bridges both revisions are null. No revision proves ownership or excludes reuse of a view in place.
- In the same session use `loot take APPLE source=npc:27 generation=3` to require that exact current source. A plain take after `loot open` also checks the requested ID and generation. Only a fresh explicit target or new open changes that constraint until verified closure. Require `sourceVerified` plus `opened` or `confirmed`. A transfer receipt reports the before source, `afterSource`, `beforeTick`, `tick` and generation. Only a stamped closure can replace the second source for a final stack. If the source changes, or a stale sample fails after input, inspect again before deciding what to do. Never replay a key automatically.
- Without this capability `opened` describes a pane and `confirmed` describes generic deltas only. Source and stamps remain null, and an explicit source requirement fails before input.
- For corpse looting require a visible, focused NPC with `dead: true`. A visible `knockout` is temporary. Recheck the actor after recovery. An unrecognized external inventory keeps the hero cursor unavailable. A G1 corpse pane with `transfer: "action-right"` sends the bound action plus Right. Chests and G2 use action alone. In fair barter use the normal trade screen controls. The direct trade helpers require assisted mode.
- For mod-specific attributes use a read-only client profile based on visible HUD text or effects. Keep unknown values unknown. Live does not assume stamina or call script conditions to discover capabilities.

### Show commands in gameplay footage

Use runner 0.1.19 with [GothicTest 0.1.16](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.16) or later for command cards, combat events, dialogue plans and passage scans. Start Live in one terminal and send actions from another.

```sh
gothic-test live bot --slot 1 --headed --show-commands
gothic-test send bot draw
gothic-test send bot attack forward 280
```

With a bridge reporting `commandCards: true`, the optional Live flag shows up to four numbered cards in the game. Each card slides in, stays briefly and fades out within 3.2 seconds. Movement, combat, keyboard and interaction commands appear individually. A sequence displays its steps as they start. State polls, JSON plans, console typing and file paths stay off the overlay. Cards are part of the rendered image, including screenshots and video captured from it. Leave the flag out for a clean image. Check `action status` to verify the result of an action.

### Local plans and combat

Use runner 0.1.18 with [GothicTest 0.1.15](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.15) or later. Check the session name, PID and `maneuvers: true` first. In Studio Live or `attach`, send `sequence` followed by a single JSON object on one line. The owner validates the complete plan before starting. The CLI can also read a file on the **client** and wait for one final JSON report.

```sh
npx gothic-test send bot sequence --wait @plan.json
npx gothic-test send bot stop
```

Save this example as `plan.json` and substitute visible instances. In fair sessions replace every waypoint placeholder, including emergency paths, with a `WP_` name from `waypoints list discovered`. Assisted sessions use actual WayNet names.

```json
{
  "steps": [
    { "do": "navigate waypoint APPROACH", "start": { "hpAtLeast": 40 }, "timeoutMs": 30000 },
    {
      "do": "item pick ITEM_INSTANCE",
      "until": { "item": "ITEM_INSTANCE" },
      "timeoutMs": 9000,
      "emergency": { "when": { "hpBelow": 20 }, "retreat": ["EXIT", "GATE"] },
      "onFailure": ["EXIT", "GATE"]
    },
    { "do": "navigate waypoint EXIT" },
    { "do": "navigate waypoint GATE", "until": { "safe": true }, "onFailure": ["SQUARE"] }
  ]
}
```

Without `--wait` you get an action ID. Read `action status ID`, use `cancel ID` or send `stop` from another client. Stopping releases all held input and prevents later steps from starting. Disconnecting an attached or waiting client cancels its own unfinished plan. A normal one-shot send continues after disconnect. An emergency ends the original job as blocked even after a successful retreat. Check the step reports for partial success. Plan limits are 16,384 characters, 32 steps, 24 escape waypoints and 1–1,800,000 ms per step (default 30,000, including the start condition).

- Use `navigate waypoint NAME`, `navigate entity ID`, `interact ID`, `item pick item:ID`, `item pick INSTANCE`, `ranged shoot npc:ID`, `move forward|back|left|right MS`, `attack MS`, `block MS` or `wait MS`. Durations are 1–60000 ms. A waypoint step can use `within` (65–600 horizontal units) to stop short of an NPC’s work station. Instance pickup resolves the nearest visible match within 2500 units when that step starts. Pickup requires focus and an inventory increase.
- `start`, `until` and `emergency.when` combine all specified fields. Use integer `hpAtLeast`, `hpBelow` and `guild`, instance names `item` and `armor`, or boolean `dialog`, `danger` and `safe`. Timed steps can end early when the condition matches. Navigation and shots must also pass their own completion checks. A step emergency overrides the optional plan emergency. Provide a clear exit path on the correct side of the hazard. An unsafe destination triggers the supplied fallback immediately. A blocked route, dialogue or exhausted escape plan requires a new decision.
- In `sequence`, optional input `kevMs` records the caller's measured decision time or stays null. `queueMs` starts when the owner receives the command. Each report has an offset from that time, start and end ticks, HP and duration. `inputMs` is the delay from step start to its first requested movement or interaction. `animationMs` runs from input to the first observed change of active animation names. `effectMs` runs from step start to confirmed completion. These intervals overlap. Missing evidence stays null. Timed input alone confirms only the elapsed duration.
- `combat state` enables periodic visible NPC scans until `combat off`. Inspect the current target, hostility, pursuit, attack, distance trend and possible warning states. Lost contacts retain a timestamp and last observed position for up to 15 s. Sight loss never proves death. `safe` requires a clear local scan. Fair mode retains uncertainty for the full 15 s after losing a threat. During this uncertainty neither `danger: true` nor `danger: false` matches in a sequence. Recent HP loss counts as danger. Assisted mode retains its 1.8 s grace period. Hidden enemies, scripts and future attacks are unknown. `combat retreat EXIT GATE` and `escape EXIT GATE` check this at the last waypoint.
- `follow npc:ID 250` maintains a gap, rechecks moving targets, uses obstacle probes and reports partner HP, enemy, nearby attackers and witnessed outcome in `action status`. It closes the gap during combat. It stops on loss of sight or death and never autonomously attacks. Use `access state` and `raycast` to check room ownership. Automatic navigation avoids detected entry into owned rooms unless that step sets `allowPrivate: true`. The engine still enforces locked doors. Ownership does not establish a right to enter.
- Draw a bow or crossbow first. Check `ranged state npc:ID` then `ranged shoot npc:ID`. Classic controls hold the bound action and add forward. Modern controls use action while aiming. The shot must produce a projectile or a new engine shot signal and reduce total ammunition including the round in hand. A target HP drop is observational. Unconfirmed hits or misses remain unknown. Check `shot.ready` before repeating, especially on the last round.
- Read `dialog state` and choose the current ID or use `dialog choose SCRIPT snapshot=42` with the returned snapshot. Duplicate or missing script names require the exact choice ID. Use `skip all` then `dialog verify` before the next answer to compare XP, guild and journal changes with the previous selection. Verify relevant flags separately.
- Outside dialogue use `checkpoint save 15` on a disposable copy with an empty regular slot outside the mod's rotating quicksave range. `checkpoint load 15` works only for checkpoints created in this Live session. It compares world, position, level, guild, XP, armor and journal, and reports HP drift. Re-scan all entities after loading. Check decision flags and inventory as well. F5 is forwarded only when explicitly requested with `press F5` and depends on the game's settings.

The gameplay commands `draw`, `sheath`, `weapon`, `attack`, `block`, `turn`, `jump`, `sneak` and `inventory` require runner 0.1.17 and GothicTest 0.1.14 or later. Look for `gameActions: true` in the session details. The bridge reads the current bindings and the Gothic II control scheme. Classic attacks and parries use an action plus a direction.

Timed inputs accept 1–60000 ms and return immediately. Starting a move, turn, attack, block or follow replaces the previous timed command or follow. Use `stop` to release everything. Check `get_state.action` for a held attack or block, and `hero.animations`, `hero.weaponMode` and `inventoryOpen` for the actual result. Wait for the hero to finish drawing before attacking. The game still decides which actions are available with the current weapon, skill level and target.

Use runner 0.1.16 with GothicTest 0.1.13 or later. A live session runs continuously at a target of 40 game ticks per second. It loads the configured slot unless you specify `--slot N` or `--new-game`. Regular tests still advance only on command. Live control applies only to games started in this mode. It cannot take over an arbitrary window, a regular test or a game handed off with Play.

In Studio, open **Live** or run `npx gothic-test studio --live` to skip test discovery. Select a running session by name and PID, or start one with the current profile, save slot, display mode and settings. **New game** ignores the slot. The command field and shortcuts use the same commands as the CLI. Closing the panel keeps the session alive. Closing the Studio server stops its own game and leaves external sessions alone.

For two clients, initialize two separate game copies and run each of these commands in its own terminal. Keep both terminals open. The first launch prints the session identity as a JSON line when ready. Each game uses its own saves, configuration and Union installation. Replace the paths and slots with your own.

```sh
npx gothic-test live player --assisted --game C:/Tests/Player --multiprocess --slot 1 --headed
npx gothic-test live bot --assisted --game C:/Tests/Bot --multiprocess --slot 1 --headless
```

From a third terminal, use `sessions` to verify the profile, game PID and window handle. You can substitute `pid:1234` for the session name in `send` and `attach`. The PID must identify exactly one live game. Headless mode sends input on a separate desktop without switching focus.

```sh
npx gothic-test sessions
npx gothic-test send bot get_state
npx gothic-test send bot move forward 2000
npx gothic-test send bot interact
npx gothic-test send bot draw
# Wait for the draw animation to finish before sending the next command.
npx gothic-test send bot attack left
npx gothic-test send bot block 500
npx gothic-test send bot compare player
npx gothic-test send bot follow player 200
npx gothic-test send bot stop
npx gothic-test send bot shot
npx gothic-test attach bot
```

For low latency keep `attach` running. It prints the game identity, reads one command per line and returns one JSON value per line. Type `detach` or close stdin to leave the game running. A one-shot `send` reports errors on stderr with a nonzero exit code. Stop held inputs before detaching. Use `send bot quit` to close the selected game or Ctrl+C in the owning terminal. Check the owner process exit status for shutdown errors.

| Command                                                                                       | Effect                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_state` or `state`                                                                        | Read the last completed frame, including `world`, `hero.x/y/z`, `hero.hp`, `hero.animations`, `sampledAt` in Unix milliseconds, `moving`, `following` and `controlError`.                                                         |
| `move forward 2000`                                                                           | Start moving for 2000 ms. Returns immediately. Directions are `forward`, `back`, `left` and `right` (strafe). Durations are 1–60000 ms. A new move replaces a previous move or follow.                                            |
| `turn left 250`, `turn right 250`                                                             | Rotate for the specified time in milliseconds. Use `move left` or `move right` with a duration to strafe.                                                                                                                         |
| `draw`, `sheath`, `weapon`                                                                    | Draw if unarmed, put the weapon away if drawn, or toggle unconditionally. The first two inspect `hero.weaponMode`.                                                                                                                |
| `attack [forward\|left\|right] [ms]`                                                          | Attack forward by default. Hold the input for 150 ms by default. Examples include `attack`, `attack right` and `attack 300`.                                                                                                      |
| `block [ms]`                                                                                  | Hold the parry input for 500 ms by default.                                                                                                                                                                                       |
| `jump`, `sneak`, `inventory`                                                                  | Press jump, sneak or inventory once. The hero needs the relevant skill to sneak.                                                                                                                                                  |
| `interact`                                                                                    | Press the currently bound action key. Gothic I may also need a direction.                                                                                                                                                         |
| `press Ctrl+Up`, `down Ctrl`, `up Ctrl`                                                       | Use gameplay keyboard keys and chords. Balance holds with releases.                                                                                                                                                               |
| `mouse move -5 3`, `mouse click left`, `mouse down right`, `mouse up right`, `mouse wheel up` | Use relative input, left/middle/right buttons or up/down wheel events.                                                                                                                                                            |
| `follow player 200`                                                                           | Steer directly toward the named live hero and stop within 200 horizontal world units (default 200, range 50–10000). No pathfinding. Loss of the target, stale data, death or a different world cancels follow and releases input. |
| `compare player`                                                                              | Return both snapshots, world match, horizontal separation, sample skew in milliseconds and differing shared counters.                                                                                                             |
| `shot`                                                                                        | Save a PNG under the configured output directory and return its path. Requires screenshots enabled.                                                                                                                               |
| `stop` / `quit`                                                                               | Cancel movement and release all held keys and buttons / close the session.                                                                                                                                                        |

### React to an attack

When `combatEvents: true`, use `inspect npc:4`, `observe fov=360` or `combat state` for current animations, `frame`, `frameCount`, `animations[].isFadingOut`, `target`, `targetDistance` and distance from the hero. An attack has a `phase` of `wind-up`, `active` or `recovery`. Other animations may have no phase. `phaseSource` is `combo` for matching native markers and `estimated` for an approximate 40–65% window. Short attacks may progress between samples.

With runner 0.1.20 and [GothicTest 0.1.18](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.18) or later, check `attackIds: true` in session details. Then compare `attackId` for the same actor to detect a new swing even if the animation name stays the same. `comboIndex` starts at zero. Compare the fractional `frame` with `hitFrame` in the same clip. The marker is the optimal impact frame. Actual contact can lead to recovery before `activeEnd`. Estimated windows have null markers and indices. A combat event carries the matching `attackId` when known. Use an optional `attackId` in a `phase` or `event` selector to wait for that exact swing. Reacquire IDs after loading.

Use `combat state` before an encounter to track recent events. Each has a tick, Unix timestamp in ms, source, target, HP before and after and evidence. The bridge records damage as `hit` when HP drops, `contact` for a damage callback without a drop, `stagger` for a stumble and `parry` when the engine plays parry effects with one identifiable defender. An unknown source stays null. The watch can also detect a stagger from animation. `miss` and `dodge` are inferences from a continuously observed melee swing through recovery without contact. A dodge also needs a visible evasion animation. Do not treat either inference as proof. Combat events are bounded and reset on load. The watch pauses while menus, inventory, dialogue or console own input.

Replace `npc:4` with the current visible enemy ID, draw a melee weapon and face the target first. The example runs locally and permits a second swing only after a fresh hit by the hero on that enemy.

```json
{
  "steps": [
    {
      "do": "backstep 170",
      "start": { "phase": { "npc": "npc:4", "is": "wind-up" } },
      "timeoutMs": 6000
    },
    {
      "do": "attack 240",
      "requireAnimation": true,
      "until": { "event": { "type": "hit", "source": "hero", "target": "npc:4" } },
      "timeoutMs": 1600
    },
    { "do": "attack 240", "requireAnimation": true }
  ]
}
```

Use an optional `animation` name inside `phase` to restrict the move. An `until.event` on an attack must occur after its input. A `start.event` can observe the preceding step. Check `animationTriggered`, `animationTick` and the positions before and after a timed movement, attack or block in `action status` or a sequence step's `result`. Animation detection requires a matching channel to start or restart. Fading channels do not count. A failed `requireAnimation` blocks the plan.

To return control to the caller upon taking a hit or staggering, send this as a single Live command.

```text
sequence {"interruptOn":["hit","stagger"],"steps":[{"do":"block 300","start":{"phase":{"npc":"npc:4","is":"wind-up"}},"timeoutMs":4000}]}
```

`interruptOn` accepts 1–8 triggers on the whole plan or on a single step. The two scopes are additive. Short names match events targeting the hero. An explicit filter such as `{"type":"hit","source":"npc:4","target":"hero","attackId":12}` can restrict the actor and strike. Events must be newer than plan acceptance or entry into the subscribed step. A plan can interrupt before input, while holding it or while waiting for an effect. An emergency retreat takes priority. The runner releases held input and returns `status: "interrupted"` in `action status ID`, with the cause in `sequence.interruption` and partial step reports. It skips subsequent steps and `onFailure`. Without triggers, existing plans continue waiting.

To stop on the next incoming swing from a visible NPC, add `{"type":"attack","source":"npc:4","afterAttackId":12}` to the list. Replace 12 with the last observed ID. This matches a newer wind-up or active strike targeting the hero. Check a matching `parry` event to confirm a successful block. A guard animation alone only confirms movement.

### Handle an automatic conversation

```json
{
  "steps": [
    { "do": "checkpoint save 12" },
    { "do": "navigate waypoint TOWN" },
    { "do": "await dialog NPC_INSTANCE" },
    { "do": "skip all" },
    { "do": "await dialog NPC_INSTANCE DIA_REPORT_INFO" },
    { "do": "dialog choose DIA_REPORT_INFO" },
    { "do": "skip all" },
    { "do": "dialog verify" }
  ]
}
```

Replace the example names and pick an empty regular slot on a disposable copy. An expected greeting can end navigation early when its very next step is `await dialog`. Specify the NPC by instance or current `npc:ID`. With a script argument, the wait requires exactly one matching option. A choice is bound to the observed speaker and snapshot and can additionally require `snapshot=N`. A changed speaker, stale choice or ambiguous script prevents Enter. `skip all` stops at a choice, trade or the end of dialogue. `dialog verify` reports observed effects and does not assume a reward was granted.

`checkpoint load 12` is also a plan step. Load only a checkpoint made by this session. Check `restored` and `actual` for the observed world, position, HP, XP, equipment, body state and animations. A difference in HP now fails verification. Reacquire entity IDs after loading. While a save or load is in progress or after a client disconnects, query `checkpoint status` on the same live session before considering a retry. A pending status does not establish restoration.

### Co-op observations

MultiProcess allows simultaneous processes. The mod must establish the multiplayer connection. Add `--sync COOP_CONNECTED,COOP_SEQUENCE` on both launches only if your mod exposes those scalar Daedalus integers. Studio takes the same comma-separated names. The runner samples up to eight globals at roughly 250 ms intervals. Inspect `sync` and `syncAt` on each snapshot. With no counters, `sync` is null. A comparison reports `syncDifferences: null` if no symbols overlap. An empty list means the shared values matched at their sample times. Check timestamps, compare relevant game state and capture both views before concluding that replication works.

Commands stay local to the current account. The runner uses a Windows named pipe or Unix socket and per-launch credentials in `~/.gothic-e2e/live`. Keep this directory private. A single owner serializes commands for each installation. A connection is pinned to one launch, even if a later game reuses the same name.

### Observe and navigate in Live

For visible items, check `placement`, `held`, `attached`, `ground`, `available` and `actions`. A loose object on a table also counts as ground. Use the current `item pick item:ID` offer. The runner rechecks the object, requires focus and checks the inventory delta. A held weapon or food used in an animation can change between observations. Older bridges only provide the action list.

Visible NPCs include `displayName` and `sharedDisplayNameCount`. The count includes the current actor and distinct observed actors with exactly the same displayed name in this world generation. It becomes null for missing names or after the 1,024-actor limit. `ambientLikely` is true for a repeated name with an interaction offer and null otherwise. Never use it to exclude a character or dismiss a new dialogue option.

The Xardas examples below use assisted diagnostics. In fair sessions obtain a destination with `waypoints list local` and pass its `name` to `route to` and `navigate waypoint`. Fair observations and commands follow the limits above.

Use runner 0.1.17 with GothicTest 0.1.14 or later. Look for `perception: true` in the session details. After verifying the session and PID, use the Studio Live command field, `npx gothic-test send bot COMMAND` or a persistent `npx gothic-test attach bot` process. The following lines are individual commands inside `attach`. Replace names and IDs with values observed in that game.

```text
observe radius=1500 fov=120 limit=20
actions
nearby npc 1500
inspect npc:1
waypoints find XARDAS
route to NW_XARDAS_TOWER_PATH_01
navigate waypoint NW_XARDAS_TOWER_PATH_01
navigation status
stop
```

| Commands                                                                                                                                                    | Result                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `observe`, `nearby npc 1500`, `nearby items 1000`, `nearby mobs 1500`                                                                                       | Read a compact frame or a filtered array. The frame includes tick, world, hero, focus, nearby objects, blocked directions, dialogue and current action ID.                                                           |
| `inspect npc:1`, `inspect mob:3`, `actions`                                                                                                                 | Inspect an observed target or list context-dependent inputs. Mob types include doors, containers, switches and ladders.                                                                                              |
| `raycast direction=forward distance=500`                                                                                                                    | Read obstruction distance, point and floor height at the endpoint. Use forward, back, left, right or a signed angle from -180 to 180.                                                                                |
| `waypoints nearby 2000`, `waypoints find XARDAS limit=10`, `route to NAME`                                                                                  | Read nearby or matching points with coordinates and connections. Plan a native WayNet route with availability, length and ordered points.                                                                            |
| `navigate waypoint NAME`, `navigate entity npc:1`                                                                                                           | Start walking to a point or approaching a visible target.                                                                                                                                                            |
| `interact npc:1`, `interact mob:3`, `item pick item:2`                                                                                                      | Approach, check focus, trigger the normal action and verify the resulting conversation, interaction, state change or inventory increase. The original `interact` without a target still taps the use binding.        |
| `dialog state`, `dialog choose choice:1:2`                                                                                                                  | Read the participant, speaker, subtitle, voice activity, phase and options. A line can be null between utterances or without subtitles. Use a current option ID. Re-read the choices after a selection.              |
| `dialog skip` or `skip`                                                                                                                                     | Stop one active speech unit and its voice. Returns `skipped: false` between lines, at a choice, in trade or outside dialogue.                                                                                        |
| `dialog skip all` or `skip all`                                                                                                                             | Skip successive lines at normal game speed up to the next choice, trade, different interlocutor or end of dialogue. Never chooses a reply. A two-minute timeout bounds the operation.                                |
| `inventory list`, `item use ID`, `item equip ID`                                                                                                            | List carried items, amounts, active equipment and requirements. Use the inventory instance ID, such as `ITPO_HEALTH_01`. A request queues a normal engine action. Check the resulting inventory after the animation. |
| `journal active`, `trade stock`                                                                                                                             | Read active quests with latest entries or inspect a shop during trade.                                                                                                                                               |
| `trade buy ITEM [count]`, `trade sell ITEM [count]`, `trade offer ITEM [count]`, `trade request ITEM [count]`, `trade reset`, `trade accept`, `trade close` | Use the game's trading system. Buy and sell in Gothic II. Offer and request items in Gothic I before accepting the barter.                                                                                           |

Coordinates use [x, y, z] with y up. About 100 units equal one metre. Bearing is relative to the hero, negative to the left and positive to the right. The default scan uses radius 1500, a 120° field of view and 20 results. Bounds are 1–10000 units, 1–360° and 1–100 results. `fov=360` still checks line of sight. For diagnosis only, `mode=all` includes hidden targets in the scan or inspection with `visible: false`. IDs identify objects in the current world only. Refresh them after a load or world change.

Visibility does not guarantee a walkable path. The local controller checks the route, probes obstacles and floor height, turns and presses forward at up to 20 Hz. It tries short detours and reports a reason if progress stops. It never teleports, unlocks a door or creates an item. Sheathe weapons and close other interfaces before interacting.

Long actions return an `actionId`. Use `action status ID` for one action or `navigation status` for the latest. Check `status` for `running`, `completed`, `blocked`, `cancelled` or `failed`. Navigation reports the current waypoint, remaining horizontal distance and reason for stopping. The last 64 finished actions are retained. A replacement goal cancels the previous one. `stop` interrupts the controller and releases input. Losing the controlling `attach` connection cancels that client's ongoing action. Single commands sent via `send` or Studio continue after the reply.

### Check a passage and reroute

Check for `passages: true` in the Live session. Older DLLs keep single-ray navigation. Both examples below are read-only. Substitute actual waypoint names from the current route.

```text
passage 300
route to DESTINATION
route to DESTINATION avoid=FROM:TO
```

`passage` looks ahead 150 units by default (range 1–1500) and checks 145 units to either side at 30°, 60° and 90°. The bridge samples the centre and both sides of the hero at three heights, with a ground check every 32 units or less. Scans distinguish walls, doors, closed movers such as grates, NPCs, occupied VOBs, steps, steep slopes, cliffs and known private entrances. A clear sample does not guarantee passage. Door `canInteract` describes current focus and readiness. It can be null when a script would have to decide. No door opens automatically. `allowPrivate` on a sequence step only permits approaching a known owned room. It grants no permissions.

`navigate` checks the next segment up to 1500 units ahead, then checks again as the hero walks. If progress stops or an obstacle is close, it tries at most three distinct clear headings, up to 75 units or 360 ms each. A locked door, closed gate or detected private entry stops the approach immediately. The controller excludes the failed WayNet edge in both directions and runs A* from the previous point, walking back if necessary. It keeps up to six exclusions for 30 seconds (3.5 seconds for NPCs), checks doors and movers again when planning, and clears exclusions on load or world change. A preview with `avoid` excludes one additional edge on the current route for that query only.

Check `action status ID` for `navigation.edge`, `position`, `obstacle`, `collision`, `distanceToGoal`, `availableDirections`, `attempts` and `alternativeRoute`. Coordinates and distances refer to the observation. A missing floor reports the unsupported sample. A stall without a measured contact has a null collision. `diversions` records the alternatives taken. If no path is found, the controller returns `blocked` with a null alternative. It also stops after four replans per action or when the blocked approach is outside the graph. Use the report to choose another goal or decide on a normal interaction.

### Read story state in Live

Start with `--assisted` for the diagnostic commands below.

These queries work through `send`, `attach` and the Studio Live command field. They do not select a reply, open the journal, advance a frame or run a script function. The game continues playing between commands.

```text
quest_state
flag get Kapitel
flags get Kapitel RavenAway CHOOSE_WAY
dialog inspect npc:1
journal list
journal inspect quest:1
snapshot fields=hero,nearby,dialog,quests,flags flags=Kapitel,RavenAway,CHOOSE_WAY
```

- `quest_state` reports world, tick, chapter, true and displayed guild IDs, apprenticeship master, specialization, path, mode and difficulty indicators, active quests with latest entries, the dialogue, last recorded choice and active script identifiers. `chapter` and `master` read `Kapitel` and `Player_IsApprentice`. Optional groups expose raw script values, including New Balance's RX path flags and `RealMode[2]`. An unavailable group is null. Use the installed scripts or a local knowledge base to interpret values.
- `flag get NAME` returns the scalar. `flags get NAME OTHER` returns a JSON object with your spelling of each name. Read 1–24 distinct names per request. Use `NAME[2]` for an indexed global integer. Finite floats, integers and strings up to 512 game bytes are supported. Missing symbols, unsupported types, functions and unavailable indices yield null. Zero is a real value. No assignments, expressions or script calls are accepted.
- `dialog inspect npc:1` uses a current visible NPC or the conversation partner. It gives the current status, displayed lines and IDs inside `dialog`, the last answer selected through `dialog choose` for that partner when available, and up to 256 existing C_INFO records with `known`, condition and information identifiers. Check `records.truncated`. A known record means the engine's told flag is set. Only displayed options can be selected. A unique matching description or subchoice label may supply `info` and `script`. Ambiguous matches remain null. The bridge never calls Condition or Information to test availability.
- `journal active` lists running missions. `journal list` also includes closed missions and notes. `journal inspect quest:1` reads status and entries in engine order. Use the returned world-local ID, or an exact title symbol such as `TOPIC_Lehrling`. The engine stores a title and section without a permanent script quest ID. Absent topics return null.
- `snapshot fields=hero,nearby,dialog,quests,flags` returns selected data from one tick, with `sampledAt` in Unix milliseconds. Omit unneeded fields. If flags are selected the defaults are `Kapitel,Player_IsApprentice,CHOOSE_WAY,RavenAway`. Override them with `flags=NAME,OTHER`. Large flag groups use bounded protocol messages within one serialized Live job. No game tick runs between those reads.

Request story data when entering a world, changing dialogue, starting a quest or checking a specific condition. Ordinary observation streams do not poll these flags. If a value or dependency is unknown, inspect it or consult the local knowledge base before deciding. Live exposes no flag setter, item creation, teleport command or arbitrary script invocation.

On a New Balance test installation where slot 04 is assigned to GothicTest, the runner recognizes an existing `System/Autorun/NB_UNION_PLUGIN_ALLOWED_04.DLL` by its bridge markers. An update preserves that name. Keep only one copy of the bridge in Autorun. Leave slots assigned to other plugins untouched.

### Stream changes to a local agent

Keep one `attach` process open and send `observe subscribe rate=5`. It accepts the scan options and rates of 1–10 Hz. Read newline-delimited JSON and route objects with `event: "observe"` separately from command replies. The first sample starts the stream. Changes exclude the tick alone, with an unchanged sample repeated every two seconds. Use `observe unsubscribe` to stop streaming. For a read-only stream, run `npx gothic-test send bot observe subscribe rate=5` until Ctrl+C. Each owner supports up to four streams and uses one connection to the DLL.

Keep long-term goals in the calling application. A local agent can select a target from the stream and `actions`, send one goal, then monitor its ID while the owner drives the character. No external model, voice service or automatic screenshot is required. Request `shot` only when needed.

## Refresh agent instructions

After upgrading the package, run `npx gothic-test update-agent --check` from the project root. It prints JSON with the affected paths and exits with status 1 when changes are pending. Run `npx gothic-test update-agent` to apply them. It updates the bundled skill and its metadata under `.agents/skills/gothic-e2e` and the marked block in `AGENTS.md`. Existing project instructions outside the block stay intact. The original generated block is recognized on first upgrade. Review the backup path printed in JSON for any local edits to the distributed files. `install-skill` and repeated `init` continue to preserve an existing skill.

Hand-written guidance that already points to the skill and has no managed block is preserved as-is.

## Group tests by the state they share

```ts
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from '@sefaris/gothic-e2e-tests';

describe('Saved game', () => {
  beforeAll(({ total }) => {
    console.log('Selected tests', total);
  });
  beforeEach(async ({ game }) => {
    await game.load();
  });

  it('starts with a living hero', async ({ game }) => {
    await expect(game.locator('hero.hp')).toBeGreaterThan(0);
  });

  describe('Inventory', () => {
    test('opens with Tab', async ({ game }) => {
      await game.keyboard.press('Tab');
      await expect(game.locator('inventoryOpen')).toBe(true);
      await game.screenshot('Inventory');
    });

    afterEach(async ({ game }) => {
      if (game.current?.inventoryOpen) await game.keyboard.press('Tab');
    });
  });
});
```

`it` is an alias for `test`. The named exports `describe`, `beforeAll`, `beforeEach`, `afterEach` and `afterAll` also work as properties on `test`. Use a synchronous callback for each group. Hooks and tests may be asynchronous. Titles must be unique within a group. Filter on the full path with `--grep "Saved game › Inventory"` or select a group in Studio.

`beforeAll` and `afterAll` run once per selected scope and receive the profile, slot, selected count, language and text helper. `beforeEach` runs from the outermost scope inward. `afterEach` runs from the innermost scope outward. Test callbacks and per-test hooks receive a fresh `game` and the Node test runner's `mock`. Mocks reset after each test. A failed group setup skips its contents and still runs teardown.

## Set up the installation

In Studio open **Settings** and pick the game edition. The Steam selector offers library folders from the Steam installation and `steamapps/libraryfolders.vdf`. Installed editions appear first. Suggestions are starting points for selecting a test copy. **Browse** accepts a folder outside Steam. Select the root that contains `System` and `Data`.

Close Gothic and click **Install DLL** or **Update DLL** below the selected game folder. This action writes immediately to that folder, even before you save project settings. The button is available when Studio detects the game executable and Union. Only the explicit installer downloads GothicTest.dll.

The CLI command `npx gothic-test install-bridge` uses the same installer without discovering or running tests. Newly initialized projects also provide `npm run tests:bridge`. An explicit `--game` overrides `GOTHIC_TEST_GAME`, which overrides the local project setting. Relative command-line paths start at the current directory. Relative settings start at the directory containing the configuration file. Use `--config` to select a different project and `--engine g1` or `--engine g2` to check the edition.

The installer compares the local SHA-256 digest with the DLL in the [latest published release](https://github.com/Sefaris/GothicTest/releases/latest). Matching files are left untouched. A different file, including a custom build, is backed up before replacement. The read-only `--check` option requests release metadata only. It exits with code 0 for a match, 1 for a missing or different file, and 2 for an installation or download error.

To roll back, close the game and copy the desired `.bak` file from `System/GothicTest-backups/` over `System/Autorun/GothicTest.dll`. Use that exact DLL filename and keep all other copies outside `Autorun`.

The checks below the folder show the detected executable, Union loader and resources, the separate `System/Autorun/GothicTest.dll`, the selected profile and core runtime files. Hover over a check for its paths. The CLI runs the same checks before launch. File checks cannot establish whether a mod's world, scripts and save match. The DLL confirms protocol compatibility when it connects.

Studio saves all settings locally in `gothic-test.config.json`. Share the `gothic-test.config.example.json` template through Git. In CI, supply `GOTHIC_TEST_GAME` or `--game`. Use `--resolution 800x600` for one run or change the local preset in Studio. The default is 640×480.

## Start a game

Choose a dedicated installation in Studio. Use `--engine g1` for Gothic I Classic or `--engine g2` for Gothic II Night of the Raven. Automatic selection checks the executables in `System`. If both editions are present, it selects Gothic II. Each test must establish its own starting state, even when reusing the process.

```ts
import { expect, test } from '@sefaris/gothic-e2e-tests';

test('enters the starting world', async ({ game }) => {
  const start = await game.newGame();
  await expect(game.locator('hero.hp')).toBeGreaterThan(0);
  await game.advance(20);
  await expect(game.locator('frame')).toBeGreaterThan(start.frame);
});
```

The INI profile supplies the initial world in `[SETTINGS]`. Scripts, waypoints, items and dialogue identifiers vary across editions and mods. In Gothic I the one-handed value is a talent rank. Gothic II reports a hit chance.

By default, headless runs launch the game with `-zNoSound -zNoMusic` and skip video playback. Some mods, including New Balance, query the music parser while rendering menus. For silent tests of these mods set both `musicEnabled=0` and `musicVolume=0` in the `[SOUND]` section of the test copy's `System/Gothic.ini`. The desktop helper then omits `-zNoMusic` so the parser remains available. These switches apply only to the test process. Windowed runs use the game's normal audio settings. If a custom `GOTHIC_TEST_DESKTOP` path points to an older helper, update that executable or unset the override to use the bundled helper.

Enable **Game sound in headless mode** in Studio, set `"headlessAudio": true` or pass `--headless-audio` at launch. `--no-headless-audio` restores silence for one run. Sound can be audible for the whole session, including outside recordings. The game stays on the hidden desktop and Bink playback remains disabled.

## Run without GD3D11

In Studio open **Settings → Renderer**. The CLI overrides the saved `renderer` value for one run.

| CLI                        | Local setting     | Effect                                                             |
| -------------------------- | ----------------- | ------------------------------------------------------------------ |
| `--renderer auto`          | `"auto"`          | Use the installed renderer (default).                              |
| `--no-dx11`                | `"no-dx11"`       | Skip detected GD3D11 without downloading anything.                 |
| `--dx11`                   | `"dx11"`          | Require an installed GD3D11 loader.                                |
| `--renderer dx7`           | `"dx7"`           | LegacyAltRenderer DirectDraw pass-through.                         |
| `--renderer dx9`           | `"dx9"`           | LegacyAltRenderer DirectX 9. Recommended for headless screenshots. |
| `--renderer vulkan`        | `"vulkan"`        | LegacyAltRenderer via DXVK 3.1.1.                                  |
| `--renderer vulkan-legacy` | `"vulkan-legacy"` | LegacyAltRenderer via DXVK 1.10.3.                                 |
| `--renderer opengl`        | `"opengl"`        | LegacyAltRenderer via WineD3D 10.0.                                |

For example, set `"renderer": "dx9"` and `"multiProcess": true` in `gothic-test.config.json`. All values work with `--renderer`. The shortcut `--alt-renderer` uses the saved LegacyAltRenderer backend or DX9 by default. You can also specify a backend, e.g. `--alt-renderer vulkan`. DX11 uses GD3D11 separately. The runner reports the requested mode.

DirectDraw and DX7 pass-through can return solid-color screenshots on a hidden Windows desktop. Try `npx gothic-test test --headless --renderer dx9 --screenshots all`. Hidden game windows can still trigger a system alert sound.

The first LegacyAltRenderer run downloads [SaiyansKing's LegacyAltRenderer 1.5](https://github.com/SaiyansKing/Gothic-LegacyAltRenderer/releases/tag/v1.5), validates the ZIP and required libraries by size and SHA-256, and caches them under `System/GothicTest-LegacyAltRenderer`. Later runs verify the cached files offline. The runner temporarily links the selected libraries and their launcher-free INI into `System` until the game exits, including after Play. It restores GD3D11, the existing renderer INI and the two Bink settings changed by the wrapper. An unrecognized `ddraw.dll` stops this launch. Use a separate writable test copy with hard link support.

For `--no-dx11`, the runner checks the local `System/ddraw.dll` for GD3D11 markers and leaves unrelated wrappers in place. On Windows it temporarily moves the detected loader to `ddraw.dll.gothic-test-disabled` using exclusive hard links. It restores the original when GothicTest connects or startup fails. On Wine it requests built-in DirectDraw in the child's environment. Both paths skip GD3D11 INI edits. Windows headless DirectDraw runs in a window on the hidden desktop.

If a forced shutdown interrupts startup, close the game and check the backup. For LegacyAltRenderer, also check `legacyaltrenderer.ini.gothic-test-disabled`. Verify any temporary links against the cache before removing them. Restore original filenames only when the corresponding destination is free. The runner refuses to overwrite a conflicting file.

## Run multiple games

By default a runner waits for an existing Gothic process to exit. To run two independent sessions, use two fully initialized test installations with separate data, saves and settings. Complete Union's first-launch prompts in each copy beforehand. Use a separate terminal or Studio instance for each run. Tests selected in one Studio window still run in sequence.

```powershell
npx gothic-test test --game "D:\Tests\Gothic-A" --multiprocess --headless
npx gothic-test test --game "D:\Tests\Gothic-B" --multiprocess --headless --no-dx11
```

In Studio enable **Allow parallel games with MultiProcess**. Save `"multiProcess": true` in the local config or pass `--multiprocess` (alias `--multi-process`). Use `--single-process` to return to the normal wait for one run. This setting is independent of `--isolate`, which restarts the game between tests.

The first enabled launch downloads [MultiProcess 1.1](https://github.com/Patrix9999/MultiProcess/releases/tag/1.1) and the x86 [Ultimate ASI Loader 10.1.4](https://github.com/ThirteenAG/Ultimate-ASI-Loader/releases/tag/v10.1.4) from GitHub. It verifies pinned sizes and SHA-256 digests and keeps the files under `System/GothicTest-MultiProcess` for offline reuse. The runner temporarily links `dinput.dll` and `dinput.ini` in `System` until the game exits. Use a writable copy on a filesystem that supports hard links. Existing files are preserved. An existing `System/plugins/MultiProcess.asi` uses its own loader.

The [plugin author](https://github.com/Patrix9999/MultiProcess#how-to-use) warns about Union compatibility. This runner uses early ASI loading. Putting the plugin in Union's Autorun can crash startup. The matching GothicTest build checks for the loaded ASI. If startup fails, check the plugin set and use full copies of `Data`, `_work` and `Miles`. Sharing these folders through junctions caused startup errors in local tests. To remove the cache, close all sessions first.

## Run on Linux

Use GothicTest 0.1.2-build.9 or later. This build fixes loading LeGo saves, world entry at high frame rates and black screenshots under DirectDraw and Vulkan.

The runner starts Gothic and its own helper with `wine` from `PATH`. It passes your environment on, so set `WINEPREFIX` and `WINEDLLOVERRIDES` as you would for the game. The helper is a 64-bit program and needs a 64-bit prefix. Use a separate prefix for tests. The runner waits for another Gothic to close only within the same prefix.

| Variable              | Purpose                                                                          |
| --------------------- | -------------------------------------------------------------------------------- |
| `WINEDLLOVERRIDES`    | Load a renderer from `System`, for example `ddraw=n,b`.                          |
| `GOTHIC_TEST_WINE`    | Command that replaces `wine`, for example another build or a wrapper script.     |
| `GOTHIC_TEST_DISPLAY` | X11 display for headless games, for example `:1`. Windowed games keep `DISPLAY`. |

`GOTHIC_TEST_WINE` is a single path without arguments. A wrapper script must finish with `exec`, so that the runner can stop a frozen game. Do not let the wrapper put each program into a sandbox of its own, for example with `bwrap`. Wine cannot read the game's memory across sandboxes and some Union plugins then fail to load. Start the whole runner in one sandbox instead.

Headless games run on a Wine desktop without a display driver, which requires Wine 11 or newer. Vulkan renderers, including DXVK, present there through the driver extension `VK_EXT_headless_surface`. Mesa supports it. **NVIDIA's driver does not**, so every present fails. Tests and screenshots still work when the renderer ignores that error. If yours stops the game or draws nothing, give it a display of its own. [gamescope](https://github.com/ValveSoftware/gamescope) can create one that stays invisible. Keep this command running and note the display it prints.

```sh
gamescope --backend headless -W 1920 -H 1080 -- sh -c 'echo "$DISPLAY"; exec sleep infinity'
```

Then start the tests in another terminal.

```sh
GOTHIC_TEST_DISPLAY=:1 npx gothic-test test --headless
```

In the folder picker, select the game folder in the list before you click **Open**. Wine's dialog ignores the button while nothing is selected.

Video recording does not work in Wine yet. Wine 11.23 lacks the Media Foundation call that finishes an MP4 file, so `stopVideo()` fails.

## Test the title menu

Use a GothicTest.dll build with title menu support. Omit any world-loading `beforeEach` hook for this group. A pooled process that already loaded a world is replaced automatically.

```ts
import { test } from '@sefaris/gothic-e2e-tests';
import { strict as assert } from 'node:assert';

test('title screen', async ({ game }) => {
  const title = await game.menu.open();
  assert.equal(title.name, 'MENU_MAIN');
  await game.screenshot('Title');
  const next = await game.menu.press('DOWN');
  assert.notEqual(next.item, title.item);
  await game.menu.advance(8);
  await game.screenshot('Second item');
});
```

Menu operations return the active menu symbol `name`, selected script symbol `item` and localized `label`. The latter two can be null. `game.menuState` holds the last selection. Use UP or DOWN to send one event through the menu's native handler, ENTER for a submenu, Back or a title screen's new game action and ESC for the parent. Loading a save, playing a movie and quitting via ENTER are unsupported. Use `game.menu.advance(1)` through `game.menu.advance(300)` for extra menu frames. You can capture PNGs throughout.

With runner 0.1.15 and GothicTest 0.1.12, `menu.press()` accepts every key in `keyboardKeys`, including aliases. For example, `await game.menu.press('J')` sends J to the current control. A mod decides what J means. When a shortcut closes the journal or pause menu, `game.menuState` becomes `undefined`. Check the expected gameplay state before continuing. A single physical key produces one event. Use `keyboard.press()` for chords in gameplay.

Use `game.menu.press('LMB')`, `game.menu.press('MMB')` and `game.menu.press('RMB')` for mouse buttons. The active control receives the engine's mouse event. A mod may ignore a right-click on the title screen and use it to go back in Options. See the [title and Options test](https://github.com/Sefaris/gothic-e2e-tests/blob/master/examples/menu-mouse.ts). A request to close the root title screen fails the step. Use `await game.menu.moveMouse(dx, dy)` to supply relative motion to menus that poll `GetMousePos` during rendering. It leaves the desktop pointer alone. The stock menu can ignore motion.

For a mod that opens a character selection screen, follow its menu path. When the menu issues `NEW_GAME`, the result has an empty name and a `started` snapshot. The runner sets `game.current` and clears `game.menuState`. Calling `game.newGame()` directly bypasses the selection. On the stock menu the first ENTER can start the game immediately.

```ts
await game.menu.open();
await game.menu.press('ENTER'); // Open this mod's selector.
await game.menu.press('DOWN');
const result = await game.menu.press('ENTER');
assert.ok(result.started);
assert.equal(result.started.hero.hitChance[1], 15);
```

In a menu scene, read `scene.melee` and `scene.slots` for the actor's equipped weapon and model slots. By default `scene.shield` and `scene.secondSword` read `ZS_SHIELD` and `ZS_SWORD_LEFT`. Supply your own mount names before opening the menu with `game.menu.mapSlots({ secondSword: 'ZS_OFFHAND', shield: 'ZS_BACK' })`. Empty or missing roles return null.

After `game.load()` or `game.newGame()`, use `await game.menu.pause()` to inspect the in-game menu. Close dialogue and inventory first. Use the same navigation and screenshot commands. ESC returns from a submenu. At the pause root, `await game.menu.press('ESC')` returns an empty name and clears `game.menuState`. The current world stays loaded. When the menu has a world and an actor, the optional `scene` field reports the world, actor instance, armor and coordinates in centimeters. UP and DOWN hold the key during the rendered frames, so you can also check whether the actor moved. Resume before sending gameplay commands.

Use LEFT and RIGHT on a choice or slider to change its value. Read `value` on the returned state for the localized choice text or the numeric slider position. The selected label stays in `label`. The game can stop at an endpoint, so compare values before and after each press. Options can persist in the test installation.

### Open the menu after death

Use `game.menu.escape()` with runner 0.1.10 and [GothicTest 0.1.7](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.7) or later in a loaded world outside dialogue and inventory. The game manager handles Esc and selects the mode. If it declines to open a menu, the command fails. Use `game.menu.pause()` when a test explicitly needs in-game mode. Inside an open menu, `game.menu.press('ESC')` still navigates back.

```ts
// Start after a lethal event in the tested profile.
await expect(game.locator('hero.hp')).toBe(0);
const menu = await game.menu.escape();
await game.screenshot('After death');
assert.equal(menu.inGame, false);
assert.equal(menu.item, 'MENUITEM_MAIN_NEWGAME');
```

Check the menu script for the expected item symbol. The label is localized. A profile can leave disabled entries visible. The optional `inGame` field is absent from older menu snapshots and after closing the menu.

### Scroll a menu

With runner 0.1.10 and GothicTest 0.1.7 or later, `game.menu.press('WHEELDOWN')` and `game.menu.press('WHEELUP')` each send one native mouse wheel event. The active menu or journal control decides how far to scroll. A control that ignores the wheel can leave the selection unchanged. Check `item` for a scripted menu or `journal.index` for a journal list.

```ts
// Replace the two symbols with the item names in your menu script.
assert.equal(game.menuState?.item, 'MENUITEM_TOPIC_7');
assert.equal((await game.menu.press('WHEELDOWN')).item, 'MENUITEM_TOPIC_8');
assert.equal((await game.menu.press('WHEELUP')).item, 'MENUITEM_TOPIC_7');
```

### Frame a 3D title menu

With runner 0.1.15 and GothicTest 0.1.12, call `game.menu.camera.set({ position, target, fov: 65 })` after `game.menu.open()`. Use the same coordinates as the gameplay camera. If the menu has a `scene`, its actor position is a useful starting point for the target. Each camera command renders one frame and returns the menu selection. The camera stays fixed across menu renders until `game.menu.camera.reset()` or a world load. A flat title screen has no 3D camera and rejects the override.

## Navigate the journal

Journal navigation and option changes require runner 0.1.8 and [GothicTest 0.1.4](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.4) or later. Open the journal in a loaded game outside dialogue and inventory. The game stays paused until you leave the journal. This example expects a save with an active mission.

```ts
import { test } from '@sefaris/gothic-e2e-tests';
import assert from 'node:assert/strict';

test('Read the first mission', async ({ game }) => {
  await game.load();
  const { journal } = await game.menu.journal();
  assert.equal(journal.tab, 'active');
  assert.ok(journal.count > 0);
  await game.menu.press('ENTER');
  const entry = await game.menu.press('ENTER');
  assert.equal(entry.journal?.focus, 'content');
  assert.equal(entry.journal.title, journal.title);
  assert.ok(entry.journal.content);
  await game.screenshot('Mission text');
  await game.menu.press('ESC'); // List
  await game.menu.press('ESC'); // Tabs
  await game.menu.press('ESC'); // Resume
});
```

UP and DOWN move between tabs, move through a list or scroll the open text. ENTER or RIGHT enters the list and then opens the selected topic. LEFT or ESC goes back one level. ESC on the tabs resumes play. An empty native list stays on the tabs when you press ENTER.

Read `game.menuState?.journal` or the latest command result. The native tabs are `active`, `completed`, `failed` and `notes`. The `focus` is `tabs`, `list` or `content`. The selection includes the topic count, zero-based `index`, localized `title` and full `content`. The last three fields are null on an empty tab. Use `game.journal.topics().value()` before opening the menu to compare the displayed selection with the underlying quest log.

Runner 0.1.15 and GothicTest 0.1.12 also support selectable actions without native lists. These have `journal.tab === 'custom'`, focus `tabs` and count zero. Check the script symbol and label to identify the action. ENTER goes to the mod. When its handler closes the journal, the reply has an empty name and `game.menuState` is cleared. Use a polling assertion for a panel that opens on a subsequent tick.

```ts
await game.menu.journal();
for (let i = 0; i < 4; i++) await game.menu.press('DOWN');
assert.equal(game.menuState?.item, 'MENU_ITEM_MY_NOTES');
assert.equal(game.menuState?.journal?.tab, 'custom');
await game.screenshot('Extra tab');
await game.menu.press('ENTER');
assert.equal(game.menuState, undefined);
await expect(game.global('MY_NOTES_OPEN')).toBe(1);
```

## Inspect game state

### Prepare and interrupt an action

With runner 0.1.15 and GothicTest 0.1.12, read an integer array element with `game.globalAt(name, index)`. Indices start at zero. The bridge checks the actual length. A symbol with one element is indistinguishable from a scalar in ZenGin. Use `global()` and `setVar()` for those symbols. Indexed writes check mutability and mark the report as forced.

```ts
await game.setVarAt('PLAYER_TALENT_ALCHEMY', 0, 1);
await expect(game.globalAt('PLAYER_TALENT_ALCHEMY', 0)).toBe(1);
await expect(game.global('PORTIONS_DONE')).toBe(2);
const hit = await game.hitHero({ damage: 10, type: 'edge' });
await expect(game.global('CRAFTING_OPEN')).toBe(0);
```

Replace the example symbols with your mod's names. A simulated hit calls the native damage handler and advances one tick. For an attributed attack add `attacker: 'WOLF'` to select the closest living wolf within 20 m. Damage is an input between 1 and 1000000. Attacker stats, protection and scripts can change the HP loss. Inspect `hit.hero.hp` and check subsequent reactions. Available types are `edge`, `blunt`, `point`, `fire`, `magic`, `fly`, `fall` and `barrier`.

Use `await game.equip(id)` for owned bows and crossbows. The engine checks requirements and runs the normal equip callback. Verify `game.locator('hero.ranged')` after equipping. Giving the hero an item bypasses acquisition.

For both the hero and NPCs, inspect `head`, `faceTex`, `bodyTex` and `animations[i].isFadingOut`. Older bridges return null for missing readings. Gothic II exposes `hitChance` in native order starting with unarmed, then one-handed, two-handed, bow and crossbow. Gothic I and older bridges return an empty array.

### Wait for a rendered world and frame a shot

`await game.waitForWorldReady()` checks three consecutive renders of the active game world without a load screen or pause. With GD3D11 it requires a DXGI presentation. When a frame is captured, the bridge waits for its GPU copy to complete. A renderer or plugin can still draw its own overlay or stream assets after presenting the world. You can adjust `stableFrames`, `timeout` in milliseconds and `maxFrames`. The initial check uses the last rendered frame. Each retry advances one tick.

```ts
await game.waitForWorldReady({ stableFrames: 5, timeout: 30000 });
try {
  await game.camera.set({
    position: { x: 1200, y: 180, z: 350 },
    target: { x: 1500, y: 160, z: 500 },
    fov: 65,
  });
  await game.hud.hide();
  await game.screenshot('Harbour');
} finally {
  await game.camera.reset();
  await game.hud.show();
}
```

Each camera or HUD command advances one tick. The camera overrides only the world render. Both settings reset on load. The horizontal field of view accepts 15–110 degrees and defaults to 65. Choose a target with a different X or Z. HUD control affects the native player status display. Plugins can draw independent overlays.

### Configure custom fonts and shutdown

Set `"textMap": { "154": "Р", "205": "у" }` in the local config to replace individual font bytes with Unicode characters in menu labels, choices, journal entries and HUD text. Supply decimal byte keys from 1 through 255. Unmapped spans use the game code page. Script and item identifiers stay unchanged.

Set `"shutdownTimeout": 30000` or pass `--shutdown-timeout 30000` to allow 30 seconds for exit after the quit handshake. The default is 8000 ms. Studio shows seconds. A timeout sets `shutdown.timedOut` and reports the limit separately from the exit code. `forced` indicates whether the runner requested termination successfully.

| Operation                              | Result                                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `await game.newGame()`                 | Start the initial world without a saved game.                                                                                  |
| `await game.saveSlot()`                | Save to the configured test slot. Pass a number to override it.                                                                |
| `await game.load()`                    | Load the configured slot. Pass a number to override it.                                                                        |
| `await game.state()`                   | Read a fresh snapshot. `game.current` holds the last snapshot.                                                                 |
| `game.locator('hero.hp')`              | Read a typed field or pass the locator to `expect`.                                                                            |
| `game.item('ITMI_GOLD')`               | Count an item by its script identifier.                                                                                        |
| `game.global('KAPITEL')`               | Read an integer script variable.                                                                                               |
| `game.vob(name).value()`               | Read the visual and first morph channel by world object name, or `null` if missing. See [the API](api.md#named-world-objects). |
| `game.npc(instance).field('0.active')` | Read the first matching NPC's active state.                                                                                    |
| `game.journal.status(topic)`           | Read a mission status. Pass a title or a TOPIC_ symbol.                                                                        |
| `game.journal.hasEntry(text, topic)`   | Match an entry by string or regular expression. The topic is optional.                                                         |

Use `await locator.value()` for an immediate read. Assertions such as `toBe`, `toContain`, `toHaveCount` and `toBeGreaterThan` can advance the simulation between attempts. Pass `{ timeout: 0 }` to check the current frame or `{ maxFrames: 120 }` to bound the wait. Prefer waiting for an observable condition over a fixed delay.

See [trading](api.md#trading) for merchant stock, gold purchases and barter.

### Check the renderer's alpha pool

Read the [renderer statistics](api.md#renderer-statistics) on the state returned by a command, or inspect a step in Studio or the offline report. For a changing view, sample one frame at a time.

```ts
const state = await game.advance(1);
console.log(state.frame, state.numAlphaPolys, state.alphaLimitReached);
if (state.alphaLimitReached === true) await game.screenshot('AlphaLimit');
```

`await game.state()` returns the same sample until the game renders again. If a render hangs, the last successful step tells you what happened **before** the timeout. The unfinished frame has no snapshot.

## Capture the loading screen

Runner 0.1.13 and GothicTest 0.1.10 or later can save the frames that Gothic actually draws while the world loads. Use `--screenshots manual` or `--screenshots all`. Each captured PNG has a separate step in Studio and the offline report.

```ts
await game.newGame({ loadingScreenshots: true });
const firstWorld = game.loadingScreenshots;

// Use an existing save. Omit the slot to load the configured one.
await game.startVideo('Load', { fps: 40 });
await game.load(1, { loadingScreenshots: [0, 25, 50, 75, 100], recordLoading: true });
await game.stopVideo();
for (const { target, percent, image } of game.loadingScreenshots) {
  console.log(target, percent, image);
}
```

`true` requests 0, 50 and 100. A custom list accepts one to eight strictly increasing integers from 0 to 100. The endpoints capture the first and last progress draws. For intermediate targets the bridge keeps the nearest draw, preferring the earlier one on a tie. A bar may finish at 98% or skip an interval. Several targets can refer to the same draw. Use `percent` to check the actual value and `image` for the PNG name relative to the report directory. For text comparisons, use the same region of the PNGs from **one** load. Another load may choose a different tip.

The next load replaces `game.loadingScreenshots`. With PNGs disabled or set to failure only, the list stays empty. Both commands still return the ready gameplay state. An explicit capture fails if the profile never draws the native progress bar.

Use `recordLoading: true` on either load operation after `startVideo()` to add one frame per progress redraw, even with PNGs off. The MP4 plays these at the recording rate and skips the time spent waiting for disk I/O. By default, loading adds no video frames.

## Check a virtual mouse sample

Use runner 0.1.26 and [GothicTest 0.1.24](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.24) in a classic `--headed` session. The game must already have focus. Choose `world` for gameplay, `menu` for an open native menu or `paused` for a game-owned paused view outside native menus. Existing mouse commands retain their behavior. The virtual provider serves polling clients only.

```ts
const move = await game.virtualMouse.move('paused', 17, 0);
console.log(move.polls);
if (!move.readsComplete) throw Error('Pointer was not read');
await game.screenshot('Verify the cursor before clicking');
```

Verify the cursor on the intended target before using `game.virtualMouse.click('paused')` or `game.virtualMouse.drag('paused', [[4, -2], [6, 0]])`. Drag accepts one to six signed 16-bit pairs. These calls offer a stationary left press and release. A missing read cuts the drag short. Stop on incomplete receipts or focus changes. Recheck the surface before any further input. Never retry a click automatically.

Poll IDs increase within the session. `inputUpdates` counts observed engine input updates inside the refresh. `positionRead` means a render consumer called GetMousePos. A count of zero does not establish a hardware failure. Verify the actual cursor or effect separately. Do not mix the gesture with held keys, recording, journal, dialogue, inventory, console, camera overrides or Live. The command neither moves the desktop cursor nor activates a window.

## Skip dialogue in a classic test

With GothicTest 0.1.22 or later, use explicit skips even when automatic playback uses `--full-dialogs`. For an automatic encounter wait until the NPC actually starts talking.

```ts
await expect(game.locator('dialog')).toBe(true);
const first = await game.dialog.skip();
const rest = await game.dialog.skipAll();
console.log(first.skippedLines, rest.skippedLines, rest.choices);
```

`game.skip()` and `game.skipAll()` are equivalent shortcuts. Each call returns the updated state with `skippedLines`, the number of active lines the engine stopped. Silence may take several frames. A choice, merchant window or idle gameplay returns immediately with zero skipped lines. Neither operation selects a response. A stop request or timeout interrupts the wait.

By default, `talk` and `choose` already wait for the next decision, trade or dialogue end. Pass `{ wait: false }` as their second argument to return after the initial command and control playback yourself. If an NPC is still turning or approaching, wait for the dialogue before skipping.

## Gameplay labels

Use runner 0.1.27 with [GothicTest 0.1.25](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.25). Labels belong to one game session. They use the current game font and do not require `--show-commands`, focus or desktop input.

```ts
await game.overlay.set('alias', 'Łowca', { x: 100, y: 0, ttl: 0 });
await game.overlay.set('action', 'Szukam mostu', { x: 100, y: 6, color: 'FFE084' });
await game.advance();
await game.screenshot('Labels');
await game.overlay.remove('action');
await game.overlay.clear();
```

```sh
gothic-test send bot overlay set alias x=100 y=0 ttl=0 "Łowca"
gothic-test send bot overlay set action x=100 y=6 ttl=2500 color=FFE084 "Szukam mostu"
gothic-test send bot overlay remove action
gothic-test send bot overlay clear
```

Set the same ID again to replace its text, position and expiry. Use up to eight IDs of 1–16 ASCII letters, digits, underscores or hyphens. X and Y are integer percentages of available space. The default is top left. The bottom right is (100, 100). TTL is 0–600000 milliseconds of wall time, default 3000. Zero keeps a label across world changes until removal or disconnect. A label may shift vertically to avoid another label or a command card. An acknowledgment confirms the update. Verify visibility on a subsequent gameplay render. A label too large for the screen is omitted.

Use public display text only. It can appear on screenshots and in reports. The limit is 64 printable UTF-8 bytes, converted to the configured game code page. For Polish use `--game-encoding windows-1250` with compatible game fonts. In Live, use `--` before text beginning with an option such as `x=1`. Pass arguments literally, without evaluating shell input.

## Save and reload a checkpoint

GothicTest 0.1.22 closes active dialogue, trade and inventory before `game.load()` and `game.newGame()`, including a second load inside the same test. A mod that prevents closing can cause the operation to fail before the world changes. Inspect the current state before retrying. Saving still requires a closed interface.

Use runner 0.1.27 and GothicTest 0.1.25 together on a dedicated test copy. Close inventory, menus and dialogue before saving. The hero must be alive and conscious. Use `await game.saveSlots()` or `checkpoint slots` to see regular slots 1–15 in Gothic I or 1–20 in Gothic II. Quicksave is excluded. A previous test save also counts as occupied. With no argument, `saveSlot()` and `load()` use the project slot (default 1). The new runner refuses classic saves against older bridges that silently replace matching test titles.

**Replacement destroys the previous save.** Check the session, PID and slot before using `await game.saveSlot(10, { overwrite: true })` or `checkpoint save 10 overwrite=true`. Reserve the slot exclusively for this copy, outside any rotating saves. Never move files during play. A stale manager or incomplete save blocks writes. Reopen the profile to rescan. The reply includes `savedSlot` in classic tests and `metadata` in Live. Compare its revision with a fresh listing. A revision tracks file timestamps and sizes. Verify actual progress by loading and checking game state. A failed verification can follow a partial write.

```sh
gothic-test send bot checkpoint slots
gothic-test send bot checkpoint save 10
gothic-test send bot checkpoint status
gothic-test send bot checkpoint load 10 receipt=UUID
```

Replace UUID with the returned `checkpointId`. Only checkpoints created in this Live session can be replayed. A replacement retires the previous receipt. A changed revision prevents replay. After loading check `restored`, `generationChanged` and the observed state.

**Live restart** discards unsaved progress. Run `gothic-test send bot newgame` to release inputs, end actions and enter the initial world in the same process, including after death. It uses the classic native reset and skips custom title selections. Resume from a blocking menu first. During loading poll `gothic-test send bot newgame status` instead of resending. Check the session ID, PID, changed generation, new frame, HP and world. The returned SHA-256 `stateHash` covers the ordered JSON array of world, generation, frame, HP, XP, level and XYZ. It identifies the observed sample, not the contents of a save file. No checkpoint is written.

This example starts with a playable save in slot 1 and uses slot 10 for the checkpoint. The extra item is a test fixture.

```ts
await game.load(1);
const currency = engine === 'g1' ? 'ITMINUGGET' : 'ITMI_GOLD';
const count = await game.item(currency).value();
await game.saveSlot(10);
await game.giveItem(currency, 1);
await expect(game.item(currency)).toBe(count + 1);
await game.load(10);
await expect(game.item(currency)).toBe(count);
```

Saving returns a game snapshot and keeps the frame counter. Loading resets the counter and waits for the world to be ready. A save persists on disk across runs.

## Control the game

Import `keyboardKeys` for all physical key names and aliases. Examples include `F`, `End`, `F1` through `F15`, `RightCtrl`, `Numpad0`, `NumpadEnter`, `Home`, `PageDown`, `Delete` and `Backslash`. The same names work for taps, chords and holds. These events stay inside Gothic.

```ts
await game.keyboard.press('B');
await game.keyboard.type('marvin');
await game.keyboard.press('B');
const state = await game.keyboard.press('F2');
assert.ok(state.consoleOpen);
const typed = await game.keyboard.type('toggle time');
assert.equal(typed.consoleInput, 'toggle time');
await game.keyboard.press('Enter');
```

Outside F2, ASCII gameplay codes use physical keys. Letter case is ignored. In the visible console, `type` appends text in the game's code page without submitting. Use one printable line, up to 255 UTF-8 bytes per call and 255 encoded bytes for the entire console line.

With runner 0.1.15 and GothicTest 0.1.12, focus the editor before typing. A line containing non-ASCII characters uses character events for the entire line. Force that path for ASCII with `mode: 'text'`.

```ts
await game.keyboard.type('Pokaż zęby');
await game.keyboard.type(' Take 2', { mode: 'text' });
```

Each Unicode scalar takes one tick. The game window receives WM_UNICHAR or WM_CHAR. A field polling GetChar can read characters in the configured game code page. Use `gameLanguage: 'pl'` for Polish Windows-1250. Check the editor's value or screenshot separately. A field that only watches physical keys needs its own text event handler.

Held keys, the X key, mouse movement and buttons, and inventory selection require runner 0.1.10 and GothicTest 0.1.7 or later.

Use `await game.keyboard.press('X')` for the physical X key. Check the profile binding before asserting sneaking. To keep a key down across several actions, release it in `finally`. This example assumes a drawn bow, Gothic I controls and the stock aim and reload animation names.

```ts
const waitForAnimation = (name: string) =>
  game.waitFor((s) => s.hero.animations.some((a) => a.name === name), { name });
await game.keyboard.down('Ctrl');
try {
  await waitForAnimation('S_BOWAIM');
  await game.mouse.move(7, -3);
  for (let shot = 0; shot < 2; shot++) {
    await game.press('Up', { frames: 3 });
    await waitForAnimation('T_BOWRELOAD');
    await waitForAnimation('S_BOWAIM');
  }
} finally {
  await game.keyboard.up('Ctrl');
}
```

Each down or up advances one tick. A duplicate down, a press of an already held key or an unmatched up fails. Release held inputs before entering menus. Starting or loading a world clears holds. Mouse buttons follow the same rules. Use `await game.mouse.click('right')` for a single right click. Relative mouse deltas go through the engine, so sensitivity and mods can affect the result. Check `cameraDirection` separately from `hero.direction`.

To scroll a custom panel during gameplay, use runner 0.1.12 and GothicTest 0.1.9 or later. Each panel controls its pointer's starting position and the meaning of each button. If the pointer starts at the center of a 1280 × 720 frame and moves in pixels, the following move points at (730, 180).

```ts
await game.mouse.move(90, -180);
await game.mouse.click('left');
await game.mouse.wheel('down');
await game.mouse.wheel('up');
await game.mouse.click('right');
```

Each wheel call sends one event and exposes the same notch through ZenGin's mouse query for one render. The pointer stays put. Check the selected item or first visible row after each call. For a native menu or journal use `game.menu.press('WHEELDOWN')` or `game.menu.press('WHEELUP')`.

On a profile with Tab bound to inventory, use `await game.press('Tab')`, then `await expect(game.locator('inventoryOpen')).toBe(true)`. Call `await game.inventory.select(instance)` and check `await game.inventory.selected()` before pressing the action key. Gothic I changes categories automatically. For equipment checks, read the [native slot names and hand items](api.md) before and after drawing a weapon.

With Gothic I controls, draw a weapon or raise your fists, then use `await game.keyboard.press(['Ctrl', 'Up'], { frames: 6 })` for a forward attack. The shortcut `game.press()` takes the same arguments. All keys are held together for six simulation ticks and released together for one more tick. A single key still works with older bridges. Combinations require runner 0.1.9 and [GothicTest 0.1.5](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.5) or later. Menu navigation uses `game.menu.press()` one key at a time.

`walkTo()` uses the current forward binding (`GAME_UP`). If the game has no usable binding, the step reports the problem.

Use `gotoWaypoint`, `gotoPosition`, `walkTo`, `advance`, `waitUntil` and `keyboard.press` for movement and timing. Use `game.dialog.talk(instance)`, `game.dialog.offers(info)` and `game.dialog.choose(info)` with identifiers from the tested scripts. Use `equip` for owned equipment. `giveItem`, `setVar` and `simulateKill` change the test state directly. A forced variable alone does not complete the underlying quest.

Studio runs the selected tests in sequence. Debug pauses before the first step. Click a line number to toggle a breakpoint. Use F10 to step and F8 to resume. The gamepad runs one test in a visible window and hands it to the player after successful teardown. Taking control at a breakpoint stops the test without running its remaining steps or per-test teardown. The game is never saved automatically.

### Test the character screen

With `info.worldView === 1`, read the current snapshot's `worldView.paused` and `worldView.showPlayerStatus`. Hiding the HUD alone leaves actions, observation, combat scans and travel unchanged. On an unexplained engine pause, Combat Watch reports `unknown-screen` with `safe: null`. Try `get_state`, `observe` for current screen indicators or `shot` when `info.liveShot` is true. Paused observations omit the world scan. A missing sample does not identify a screen.

With `info.publicModal === 1`, a cooperating mod can report a visible panel that captures input during this render. The optional `publicModal` includes the current `tick`, `stateGeneration` and `backKey`. An unambiguous `"esc"` allows an ordinary `press esc` hint. Back can collapse details and the panel may remain open. Check the next observation and screenshot. Null means no current report. Never infer closure or send an automatic key. Older bridges and mods without this adapter cannot reliably identify unpaused custom overlays.

The updated bridge reports `characterScreenOpen` in gameplay snapshots. Older bridges return no flag and the runner exposes null. In Live, `combat state` enables Combat Watch. Check `get_state.combatWatch` for `active`, `paused` or `off`. Opening the character screen or console suspends background scans. Closing it resumes them automatically. A manual `combat state` while paused reports `paused: true`, the reason and `safe: null`. Use `combat off` to disable the watch even after closing the screen.

Use runner 0.1.13 with GothicTest 0.1.10 or later. Start with an idle hero and check the profile's character screen binding (usually B or C). Send each letter separately so Gothic can evaluate the code when you close the screen.

```ts
for (const key of ['B', 'M', 'A', 'R', 'V', 'I', 'V', 'B', 'F2'] as const) {
  await game.keyboard.press(key);
}
await expect(game.locator('testMode')).toBe(false, { timeout: 0 });
await expect(game.locator('consoleOpen')).toBe(false, { timeout: 0 });

for (const key of ['B', 'M', 'A', 'R', 'V', 'I', 'N', 'B'] as const) {
  await game.keyboard.press(key);
}
await expect(game.locator('game_testmode')).toBe(1, { timeout: 0 });
await game.keyboard.press('F2');
await expect(game.locator('consoleOpen')).toBe(true, { timeout: 0 });
await game.keyboard.press('Escape');
for (const key of ['B', '4', '2', 'B'] as const) await game.keyboard.press(key);
await expect(game.locator('testMode')).toBe(false, { timeout: 0 });
```

Use `game.keyboard.press('Escape')` to dismiss the console and `game.menu.escape()` to open the pause menu. Use a fresh process for independent trials if the profile retains test mode between loads.

## Record gameplay

Use a GothicTest.dll build with `startvideo` support. Windows Media Foundation encodes an H.264 MP4 at the game's actual resolution. Choose even dimensions, for example `--resolution 1920x1080`. The game view includes any HUD or renderer overlay you see in a screenshot.

```ts
import { test } from '@sefaris/gothic-e2e-tests';

test('record a walk', async ({ game }) => {
  await game.load();
  await game.startVideo('Walk');
  await game.keyboard.press('W', { frames: 120 });
  await game.screenshot('Arrival');
  await game.advance(40);
  const file = await game.stopVideo();
  console.log(file);
});
```

By default the bridge renders **60 distinct engine steps per second** of normal gameplay. `advance(40)` still represents one second. The shorter physics step can affect movement and triggers. For a regression test that needs the original physics step, use `await game.startVideo('Walk', { fps: 40 })`. Silent recording follows the simulation even in headless mode and at accelerated window speeds.

**Game audio is opt-in per clip.** Start the game with `--headless --headless-audio --full-dialogs` or `--headed --full-dialogs`. In Studio, enable sound for headless runs and turn off dialogue skipping. Use GothicTest 0.1.12 or later for hidden sound and audio-only clips on [Windows build 20348 or later](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/).

```ts
await game.startVideo('Voice', { video: false, fps: 40 });
await game.advance(80);
const voice = await game.stopVideo(); // Two seconds of stereo AAC in an M4A file.
```

`video: false` enables audio by default. Explicitly disabling both tracks is an error. For MP4 with sound, pass `{ audio: true }`. To avoid PNGs as well, use `--screenshots off`. The game still renders to advance the simulation.

Both formats capture stereo AAC at 48 kHz from the Gothic process and its children. The recorder never opens a microphone or records the whole desktop. Check the game's volume settings before recording. Audio paces gameplay at 1× for this clip, then the configured multiplier resumes. Skipping lines still cuts off speech. For smooth sound, avoid pausing mid-sentence and choose a resolution your computer can encode in real time. Long pauses and render stalls discard queued sound.

The name is optional. You can start before loading, use the calls in hooks or record several clips in sequence. Include at least one action that renders a frame between start and stop. Debugger pauses, screenshots and state queries add no frames. [Loading frames](#capture-the-loading-screen) require `recordLoading: true`. The screenshot policy, including `--screenshots off`, only controls PNGs.

**Menu clips** require [GothicTest 0.1.6](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.6) or later. To capture exactly four seconds, open the title menu in a fresh session before recording.

```ts
await game.menu.open();
await game.startVideo('Menu', { fps: 40 });
await game.menu.advance(160);
const file = await game.stopVideo();
```

`game.menu.advance(160)` renders 160 frames at either recording rate. The default 60 fps gives a shorter clip. Menu navigation during recording adds its own frames. You can also record the pause menu and journal without advancing the world. If a DX9 clip or screenshot shows only part of the menu, match the resolution in the test copy's `Gothic.ini` to `--resolution`.

Select the step marked **MP4** or **M4A** to play or download the clip in Studio or the offline report. `stopVideo()` returns the file name relative to the report directory. If you leave a recording open, the runner finalizes it after `afterEach` and attaches it to the last step, including after an assertion failure. A game crash or forced process termination can prevent finalization.

## Language and reports

`language` selects Studio, the CLI and the report language. `gameLanguage` selects the locale for `text()` and the default code page. For New Balance, automatic detection recognizes a single localized archive such as `Data/AB_Scripts_pl.vdf` alongside `AB_Scripts.vdf`. Otherwise it reads `[CORE] Language` from `System/SystemPack.ini`. With no known locale the bridge keeps the Windows ANSI default.

If a Polish mod runs on an English installation, choose **Game text encoding → Windows-1250** in Studio, pass `--game-encoding windows-1250`, or set `"gameEncoding": "windows-1250"`. Other values are `auto`, `windows-1251` and `windows-1252`. Run the test again. The state preview and report show the effective encoding. This setting affects game strings and `GetChar()` input. `textMap` can still override individual display bytes. The game locale used below stays independent.

```ts
test('finds a translated entry', async ({ game, text }) => {
  await game.load();
  const word = text({ en: 'tower', de: 'Turm', pl: 'wieża', ru: 'башня' });
  await expect(game.journal.hasEntry(word)).toBe(true, { timeout: 0 });
});
```

Use a save with the expected journal entry. If detection is inconclusive, `text` uses the interface language. The runner leaves game assets, test titles, assertions and native diagnostics in their original language.

Each run gets its own directory. Keep `report.html` beside its PNG, M4A and MP4 files to review the run offline. `report.json` keeps stable machine-readable status codes and records both languages. Review test source and captures before sharing.

## Diagnose a game exit

A test with passing steps can end with `status: "shutdownFailed"`. The run still fails in CI. A failing assertion keeps its original error and status. Look at `tests[i].shutdown` for the separate process result. With process reuse, only the test that owned the session when it closed gets this record.

- `lastCommand` and `lastResponse` describe the exchange before shutdown. The reply includes its command, up to 512 characters of JSON and a separate image byte count.
- `exitPhase` distinguishes an already observed exit (`before-quit`), a lost connection without a write (`without-quit`), a locally queued write (`after-send`) and a confirmed `true` reply (`after-ack`). Only the last proves the game received `quit`. `afterAckMs` measures time to observed exit, including any dump capture.
- `exitCode`, `exitHex`, `forced` and `quitError` distinguish a crash, forced termination and transport errors. The exit code can describe the desktop helper. Wine limits it to 255.

On Windows, runner 0.1.11 and [GothicTest 0.1.8](https://github.com/Sefaris/GothicTest/releases/tag/v0.1.8) or later record the first access violation during quit. For exit code `0xc0000005`, inspect `shutdown.fault` for the instruction, module, offset, access type, target and thread. `stackCandidates` contains possible return addresses from the x86 stack. A plugin calling engine code may appear there even when the faulting instruction belongs to the game. Compare repeated runs with one change at a time.

To also write a local minidump on a headless Windows run, use

```powershell
npx gothic-test test tests --headless --minidump
```

Keep the `.dmp`, `.fault` and report together. A dump can contain private process data. Studio does not serve these files. The helper captures the process while the x86 exception handler waits, so use the report for the original fault address. Older bridges, faults before shutdown and forced kills can leave no native record.

### Optional movement on the learned map

`live bot --fair --fair-motor` enables an experimental Live-only controller when the bridge advertises `localGeometry`, `localWaypoints`, `passages` and `combatEvents`. Supply your usual isolated game and start options. Leave the switch off for the original fair behavior. Combining it with `--assisted` is rejected.

- `send bot geometry 200` reads 12 directions at 30° intervals around the actor. The default radius is 150 cm, the maximum 350. Angle 0 is forward. Each row gives the start and end floor elevation, distance and obstruction. An unknown floor is null. A solid never identifies an actor, item or room. No waypoint or actor is discovered by this command.
- `send bot waypoints list local` and `waypoints list discovered` include `anchor` for measured local joins and `adjacent` for freshly confirmed edges. Each edge has an opaque destination name, absolute heading in degrees from +Z toward +X, length in cm and vertical rise. A known nearby endpoint rechecked behind the actor keeps `visible:false`. Historical `connections` can outlive visibility. No edge guarantees clearance.
- Use `route to WP_…` and `navigate waypoint WP_…` with a complete discovered ID. A* uses the learned graph. Corner cuts require fresh body probes. A small correction can overlap one bound turn pulse with ordinary forward movement when the arc and threat checks permit it. Large turns retain the stop-and-turn behavior. `action status ID` includes `steering` and `motor` counters during movement. `stop` releases input. Review physical displacement, HP, timing and interruptions in the target game before enabling this in a regression run.

### Live control handoff, replay and navigation logs

Start with `live NAME --headed --allow-physical-mouse` on an isolated local copy. The device starts disabled. Confirm `info.physicalMouse`, focus the window yourself and send `mouse physical on`. The owner cancels ongoing input and checks release. The bridge asks the engine to enable its mouse device and checks the reported device setting. `mouse physical status` reports that setting. IPC, observations, screenshots and the Live clock stay active. No cursor warp, capture, focus change or synthetic click is requested. This is separate from leaving the test session for manual play.

A focus loss observed during frame processing disables the device. Synthetic actions remain locked until `mouse physical off` or `stop` acknowledges release. Use the same recovery after a refused handoff. No action resumes automatically. Device state does not establish that a specific camera or menu received input. Test that separately in the foreground.

Use `checkpoint save N` with a free regular slot on an isolated game copy. Record `checkpointId` from a successful save. `checkpoint load N receipt=UUID` requires this exact receipt in the same owner and a generation-aware bridge. Each successful load request reports its own `replayId`, `generationChanged`, actual state and `restored`. Check the returned values or `checkpoint status` before continuing. A matching world name alone cannot confirm a load. An unchanged generation or disagreement in measured fields yields a mismatch. Existing `checkpoint load N` still accepts session-created checkpoints on older DLLs, where generation evidence may be null. The check compares position within 150 cm, world, level, HP, guild, XP, armor and journal summaries. It cannot certify every script variable. Reacquire targets and choices.

With `--show-commands` and `info.navigationCards` a direct `navigate` has a single retained card. Its final label includes acknowledged heading requests and forward releases. These are command counts, not measured distance or yaw. Older DLLs keep the timed label. The optional JSONL trace adds `source: "navigation"` events marked `begin`, `step` and `end`, keyed by action ID and tick. Compare motor decisions with bridge request/response pairs tagged `activeActionId`. This tag indicates the active operation at send time. Internal polls are not additional user commands.

In fair mode both trace levels withhold unfiltered bridge replies, even with `--trace-raw`. Client responses have passed through the Live policy. Plan text, typed input and card labels are withheld from command logs. Do not copy raw diagnostic files to public reports.

### Release a document and the hero's own MOB in assisted Live

With GothicTest 0.1.26 and runner 0.1.28, call `document state` to inspect native modality. It returns `supported`, `open` (null when unknown), `top`, `closeable`, `revision`, `stateGeneration`, `tick`, `movementLocked` and `sessionId`. For a supported, open, current top document, call `document close revision=N generation=N session=ID` using the returned identifiers. The action sends ordinary ENTER once. Stop on unverified closure. Successful closure requires the document to be absent and movement unlocked; it does not prove that the hero has left the MOB.

Call `mob state` again, then `mob release mob:ID generation=N` using the fresh own MOB identity. It uses bounded ordinary BACK in supported Gothic II NotR. Never repeat an unverified action automatically. Read fresh state until the pointer is absent and the hero is neutral standing, then save an empty checkpoint. Known open documents and active hero MOBs block checkpoint writes. Fair Live still supports ordinary manual key input, not these assisted commands. Older bridges retain their known capabilities; unknown document state is not a claim that the document is closed.

## Explicitly opted-in Live virtual cursor and mod fixtures

See [owned Live cursor and named fixtures](live-pointer-fixtures.md).
