# Proposal: offline execution backend for Gothic E2E

**Status: proposed / backlog.** No implementation, release, dependency change, or migration is implied by this document.

## Goal

Run a useful subset of Gothic E2E scenarios without starting Gothic, loading a game installation, creating a new game copy, or rendering a frame. Keep the existing TypeScript authoring experience and live runner. Think of Vitest's simulated browser environments rather than a second full game engine: [Vitest environments](https://vitest.dev/guide/environment.html) are distinct from [Browser Mode](https://vitest.dev/guide/browser/), which still launches a real browser even when headless.

## Proposed architecture

- **One TypeScript test API.** Existing scenario definitions, setup, assertions, step reports and test discovery should remain recognizable. Introduce a backend boundary; names such as `live` and `offline` are illustrative, not existing CLI flags. Live remains the existing GothicTest bridge and default.
- **Real compiled script execution.** Accept the actual compiled DAT produced by existing mod tools (GSC, for example); do not introduce a separate compiler or rewrite production Daedalus logic into TypeScript. [ZenKit's Daedalus VM](https://zk.gothickit.dev/library/api/daedalus-vm/) is a candidate: it can execute script bytecode and register typed external functions. A small, synthetic fixture DAT would test VM integration itself, not replace the mod's DAT in integration scenarios. Support Gothic I and II deliberately; start with one pinned version.
- **Deterministic world adapter.** Implement only the necessary external functions and model state: NPC identity, script globals/instance context, inventory/items, journal/quests, dialogue choices, routines, clock, locations and seeded random values. Read real ZEN/VDF metadata through [ZenKit](https://github.com/GothicKit/ZenKit) when useful; model geometry only within explicitly supported bounds.
- **Native logic boundary.** Where a Union plugin has pure, portable C++ logic, run the very same source through a native test executable or library with defined host interfaces. The offline backend may call it; avoid copying algorithms into a fake implementation that can pass while production fails. Windows x86-specific dynamic hooks, engine addresses and DirectInput are _not_ made compatible just by loading DAT.
- **Protocol and evidence.** Prefer a backend implementation under the existing runner abstraction, returning compatible typed responses where semantics match. Reuse trace fixtures, event sequences, step IDs and validators. Record input hashes, clock seed, backend and version, capabilities, result origin, and the first unsupported external/operation. Preserve explicit `OFFLINE`, `LIVE`, `BLOCKED/UNSUPPORTED` classifications; never silently return success from an unimplemented engine external. No fabricated screenshots or videos. Compare selected offline results with actual live traces to detect semantic drift.

## Compiler/VM compatibility

Keep GSC as the compiler and test the resulting ordinary Daedalus DAT bytecode, rather than asking the offline VM to parse source syntax. Compiler-provided extensions (such as `for`, `while`, `switch`, `break`, `continue` and variable array indexes) may work without VM changes when lowered to existing bytecode. This is a hypothesis, not a verified compatibility claim.

Add a bounded conformance fixture compiled with the pinned compiler version. Compare ZenKit and the original game on the same bytes and deterministic inputs:

- Loop entry/exit, nested loops, `break`/`continue`, and `switch` cases/default/fall-through.
- Dynamic array indexing, including class members, reads/writes and out-of-bounds behavior.
- Short-circuit evaluation of conditional expressions, evaluation order and side effects.
- Local variables across calls, return values, stack handling and long bounded loops. Enforce an instruction/time budget for invalid or infinite loops.
- External calls required by compiler-generated code; fail visibly when unavailable, rather than silently accepting a stubbed result.

Record the compiler version, target engine and DAT hash alongside VM version and parity results. If a feature differs from the original engine, mark it unsupported until a documented fix is verified.

## Scope and limits

Good initial candidates: script-level dialogue conditions/choices, quest and journal state, inventory and crafting rules, stat calculations, card/dice/chess rules, save serialization logic, simulated daily routines, deterministic AI policy decisions, and replay/validation of command sequences.

Still require live engine testing: original engine/Union hook integration, native engine-side save format behavior and world transitions, navigation/collision/physics, animations and visual contacts, real mouse/focus/RAW Input, audio, renderer-specific behavior (DX7/DX11), frame-timing and end-to-end NPC behavior. Offline simulations may complement these but cannot establish full gameplay correctness. [OpenGothic](https://github.com/Try/OpenGothic) may inform architecture independently, but it is a different engine and not a drop-in replacement for original Union plugins.

## Small initial proof of concept (future work)

1. Define a minimal backend capability contract, preserving existing live behavior and TypeScript test syntax.
2. Select a pinned ZenKit release; load a DAT compiled using the existing toolchain. Register the minimal external functions and establish isolated instance/global context. Exercise reset and failure cases with a tiny fixture, then real script data.
3. Run a small existing TypeScript scenario family covering deterministic dialogue/inventory/quest results using the offline backend. Use the same assertions and confirm repeatability across runs.
4. Compare the exact scenario against an equivalent controlled live scenario: verify externally observable state, effects, and failures. Unsupported operations must report as blocked, not passed.
5. Add explicit backend metadata to reports and a reliable test-only capability gate. Measure runtime, memory, disk footprint and coverage of the selected scenarios before expanding.
6. Only after that, progressively add tested externals, real asset metadata, native shared C++ rules, and deterministic replay. Keep the live regression lane for unmodeled engine behavior.

## Acceptance criteria

- Existing live TypeScript tests still work unchanged; optional offline runner supports a bounded set without launching Gothic2.exe or requiring copied installations.
- Production DAT and exact native shared code, where applicable, are identified by hashes.
- Deterministic isolated state and seeded time/random inputs; unknown externals fail visibly.
- At least one representative offline/live parity comparison, including a deliberate failing case.
- Reports identify the backend and do not conflate simulated outcomes with actual engine coverage.
- No implementation or scheduling decisions are made by this proposal alone.

The independently implemented [ZenKit static inspection command](zenkit-offline.md) covers read-only file checks; the proposed VM/engine-parity backend is still future work.
