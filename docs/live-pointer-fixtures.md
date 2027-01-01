# Opt-in owned Live virtual cursor and named mod test fixtures

The existing classic `game.virtualMouse` path remains foreground-only. For a test game that owns its own window, explicit assisted Live enables the scoped pointer path:

```sh
gothic-test live experiment --assisted --virtual-pointer --allow-test-fixtures --new-game
gothic-test send experiment virtualmouse world move 12 -5
gothic-test send experiment virtualmouse world click
gothic-test send experiment virtualmouse world drag 12 0 0 8
gothic-test send experiment testfixture practice-loot
```

The feature is negotiated using `virtualPointer:1` and `testFixture:1`. No feature is enabled by default; fair Live refuses these test-only requests. The gesture is relative, single-command, and confined to the engine-owned HWND, game thread and generation. It disables physical input and restores previous device state; no system mouse move, click, capture or focus change. A visible foreground window is no longer required for this **opted-in Live** path. A minimized/foreign window or changed generation is rejected. Live supports only `world` and `paused`, not a native menu. The receipt includes `scope:"owned-live"`, actual foreground samples, actual getter reads and `readsComplete`; a rendered frame or a read is not proof that a mod used the input. Verify the resulting UI or game state separately.

Custom UI which previously required Windows foreground focus can query the optional public native export `GothicTest_HasVirtualPointerV1()` inside its own render/input routine. It is true only during the specific armed sample, and should not be used to replace general WM/OS focus checks. UI must actually read the existing engine mouse getters. Without a cooperating adapter, a custom mod may still refuse the input.

Fixture execution is a different test-only path: `gothic-test test --allow-test-fixtures` enables `await game.testFixture("practice-loot")`, with the same opt-in in assisted Live. A mod may poll the exact allowlisted name using `GothicTest_TakeFixtureV1(name)`, invoke its already existing action, and acknowledge once via `GothicTest_CompleteFixtureV1(name, accepted)` inside the same armed game render. Other names are unsupported. No external lookup by script symbol, dynamic addresses or arbitrary function invocation. The bridge validates the world/generation, one-frame receipt and explicit status (accepted/rejected/unsupported/unconfirmed). `proof:false` always: acceptance only confirms the provider acknowledged preparation. Check actual NPC identity, HP, items, or UI state independently; do not score prepared fixture activity as ordinary gameplay progress or learn it as a gameplay action.

These changes are compiled and tested offline. Real renderer and SOTF adapter behavior, coexistence of opt-in Live device hooks with generation hooks, and actual user-visible effects still require exclusive live acceptance.
