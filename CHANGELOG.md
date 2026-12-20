# Changelog

## Unreleased

- Added merchant stock inspection, immediate purchases and sales in Gothic II, and barter offers, resets and acceptance in Gothic I.
- Added TypeScript API documentation, editor JSDoc, ESLint, Prettier, game-independent CI and a build check for missing public documentation.
- Publish the tested Windows package to npm after a successful push to `master`. GitHub drafts are independent.
- Added a project-local Codex skill and AGENTS.md to `init`, plus `install-skill` and a standalone skill ZIP.

- Added Steam library suggestions, manual selection and installation checks for both game editions.
- Ignore all local settings and use a versioned `gothic-test.config.example.json` template.
- Ship Studio and the Windows helper with the runner. Install the GothicTest DLL separately.
- Added a game resolution selector and `--resolution`, defaulting to `640x480` in both modes.
- Added Gothic I Classic alongside Gothic II Night of the Raven, automatic engine detection, an edition selector and `game.newGame()`.
- Silenced headless gameplay and skipped intro videos on the isolated desktop.
- Split the TypeScript runner and Rust Studio host into an independent package with its own build, tests and lockfiles.
- Added nested `describe` groups, `test.describe` and `it` aliases, scoped hooks, group selection and filtering by full title.
- Added English, German, Polish and Russian for Studio, standard CLI messages and HTML reports. English is the default.
- Added automatic detection of game text encoding, a per-project override and a typed translation helper for assertions.

## 0.1.0

- Initial local package with game commands, typed locators, automatic assertions and test hooks.
- Added windowed and headless execution, screenshots, interactive debugging and offline reports.
