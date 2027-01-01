# Static offline checks with ZenKit

The `offline` command reads selected local files using real ZenKit. It does not open Gothic, install a Union DLL, allocate a game copy, render an image or change any resource.

## Setup

Install Python 3.10+ and use a Python runtime matching the ZenKit wheel (Windows x64 or Linux x64; other platforms are not part of this verification). The latest official stable ZenKit release consulted on 2027-01-01 was [v1.3.0](https://github.com/GothicKit/ZenKit/releases/tag/v1.3.0); the official [ZenKit4Py binding](https://pypi.org/project/zenkit/1.3.0.4/) is pinned to 1.3.0.4. Its wheel SHA-256 is locked in `offline/requirements.txt`. The setup command downloads the verified wheel using pip and installs to a local ignored cache; existing games and global Python modules are not modified.

```sh
npx gothic-test offline setup --python python
npx gothic-test offline inspect path/to/world.ZEN --engine g2 --require-vob START_WRAK
npx gothic-test offline inspect path/to/world.ZEN --require-waypoint VIS_WRECK --route VIS_WRECK:VIS_WRECK_NARROWS
npx gothic-test offline inspect path/to/GOTHIC.DAT --require-symbol KAPITEL
npx gothic-test offline inspect path/to/HUMANS-WALK.MAN --min-frames 8
npx gothic-test offline inspect path/to/HUMANS.MDH --require-bone BIP01
npx gothic-test offline inspect path/to/texture.TEX
npx gothic-test offline inspect path/to/mod.MOD --require-file _WORK/DATA/SCRIPTS/_COMPILED/GOTHIC.DAT
```

All commands accept `--python PATH` and `--zenkit-dir PATH` (or environment variables GOTHIC_TEST_PYTHON and GOTHIC_TEST_ZENKIT_DIR). Set these to the same explicit values for setup and inspection. The default cache is `.gothic-test/zenkit/1.3.0.4`, relative to the project. Assertions may be repeated. Format determined by extension. The report includes SHA-256 of the actual input, `backend: zenkit-static`, `coverage: static-only`, parser version, parser warnings, counts, and each actual assertion result. Exit code 0 = PASS, 1 = FAIL, 2 = UNSUPPORTED. Inspecting without assertions means parse/structural checks only, not a gameplay test. No fallback to a fake parser.

| Format  | Checks and observations                                                                                                                                                                                                                        |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ZEN     | Root/all VOB counts and types, distinct visual labels, named VOB, named waypoints, valid edge indices, graph reachability between unique endpoints.                                                                                            |
| DAT     | Compiled symbol table metadata/types and required symbols. **No VM execution** yet.                                                                                                                                                            |
| MAN     | Animation frame/bone/sample counts, FPS, node indices, checksum, minimum frame count. Not visual correctness.                                                                                                                                  |
| MDH     | Hierarchy bone count, checksum, presence and parent index validity.                                                                                                                                                                            |
| TEX     | Positive dimensions/mipmap counts and format.                                                                                                                                                                                                  |
| VDF/MOD | Directory listing/count, required exact virtual file path (case-insensitive). Not decompression or every payload's validation. Union-compressed archives may be unsupported by this ZenKit release; do not silently substitute another parser. |

Programmatic equivalent:

```ts
import { inspectOfflineAsset } from '@sefaris/gothic-e2e-tests';
import assert from 'node:assert/strict';

const result = await inspectOfflineAsset('resources/world.ZEN', {
  engine: 'g2',
  vobs: ['START_VISENIA'],
  routes: [['VIS_WRECK', 'VIS_WRECK_NARROWS']],
});
assert.equal(result.status, 'PASS', JSON.stringify(result));
```

This verifies stored data, not in-game collision, physics/IK, actual walking, native events, animation blending, saves, rendering, UI, or quest behavior. Those still need GothicTest live tests. Daedalus execution through a VM, with explicit externals and parity tests, is the next separate scope from the existing offline-runtime proposal. No parser metadata assertion can replace that.

For native opt-in tests, set `GOTHIC_TEST_ZENKIT_FIXTURES` to an authorized RR46 unpacked DATA directory with its existing small test resources and VISENIA.ZEN (do not duplicate these in the repository). Standard tests make no network calls or game launches.
