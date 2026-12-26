# Gothic E2E Tests

- For interactive sessions read [live control](docs/guide.md#control-a-live-session). Check `gothic-test sessions` and verify the PID before sending commands. Run `gothic-test update-agent --check` in a consumer project after upgrading the runner.

- For concurrent sessions use `--multiprocess` in each runner or enable MultiProcess in Studio. Use a separate, fully initialized game copy per session. The first run downloads [MultiProcess](https://github.com/Patrix9999/MultiProcess) and its ASI loader. Keep both out of Union Autorun. See the [launch guide](docs/guide.md#run-multiple-games). Use `--no-dx11` for DirectDraw. If headless captures are blank, select LegacyAltRenderer DX9 in Studio or pass `--alt-renderer`. It downloads on first use. Select an explicit backend with `--renderer dx9` or `"renderer": "dx9"` in the local config. `--dx11` requires installed GD3D11.

- Read the repository's `gothic-e2e` skill for gameplay scenarios and API examples. Update JSDoc, the English API guide and typed tests for public API changes. Run `npm run format` and `npm run check` before packaging.

- Use the repository skills `typescript-pro` for API design, runtime guards and report types and `javascript-pro` for asynchronous I/O, ESM, process lifecycle and browser integration. Read them from the nearest repository's .agents/skills.
- Keep the TypeScript runner, Rust Studio host and Rust desktop helper together. Package these without the Union DLL. Do not import game SDK files, native source or consumer project tests.
- Keep `gothic-test.config.json` entirely local and ignored. Share only `gothic-test.config.example.json`. Verify installation checks through both the CLI and Studio.
- Prefer named imports for `describe`, `test` or `it` and lifecycle hooks in examples. Keep the existing property aliases compatible.
- Keep code comments, documentation, examples and the default interface in English. Translate user-facing strings in all four catalogs and verify their keys. Preserve raw engine errors, user test names and script identifiers.
- Run `npm run typecheck`, `npm test` and `npm run build` from this package. Build both Windows executables with `npm run build:studio` before packaging. Test the tarball in a clean consumer project with a separately installed DLL. Run game tests only against a separate game copy.
