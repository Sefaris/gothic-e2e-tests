# Building and releasing

Run these commands from the standalone runner repository on Windows with Node.js 24, Rust, Cargo, MSVC and the Windows SDK.

```powershell
npm ci
npm run check
npm run build
npm run build:studio
npm run pack:tests
npm run pack:skill
./scripts/check-package.ps1
```

The source manifest is private. The pack step generates the distributable manifest, compiles JavaScript and declaration files, and bundles Studio, the desktop helper, docs and the skill. Publish the verified `.tgz` under `dist`. The separate GothicTest release supplies the game DLL.

## GitHub Actions

[Check Gothic E2E](../.github/workflows/ci.yml) runs on pull requests, pushes to other branches and manual dispatch. The Windows job checks formatting, lint, types, unit tests, public JSDoc and Rust formatting. It builds both Windows executables and installs the tarball in a clean project. The Linux job repeats the formatting, lint, type and unit checks. The `gothic-e2e-windows` artifact contains the npm tarball and the skill ZIP.

[Release Gothic E2E](../.github/workflows/release.yml) runs on every push to `master`, including documentation changes. It queues pushes, selects the package version and calls the same checks once. After a successful build, two independent jobs run.

- **npm** publishes the tested tarball as public `@sefaris/gothic-e2e-tests` with the `latest` tag and provenance. A GitHub release or Git tag is unnecessary.
- **draft** attaches the tarball and the standalone skill ZIP to a GitHub draft for the same commit. Publishing the draft is optional. A failed draft does not block npm. Check the npm job before retrying.

## Versioning

The version in `package.json` is the minimum for the next release. The first publication uses that version. Subsequent pushes use the next patch above the highest stable version on npm, unless the minimum is higher. For example, after `0.1.9`, a push produces `0.1.10`. Raise the tracked version and lockfile to `0.2.0` for the next minor release.

Only the generated manifest gets the computed version and `releaseCommit`. CI never commits a version bump back to the branch. Rerunning the workflow for an already published commit skips npm. If a failed publication needs a new version calculation, rerun the entire workflow.

## npm authentication

Prefer [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/). Configure GitHub Actions for `Sefaris/gothic-e2e-tests`, workflow `release.yml`, environment `npm`, and allow direct `npm publish`. The publish job alone receives `id-token: write`. Required reviewers on the GitHub environment will pause publication for approval.

If you need to bootstrap the package with a token, the publish step also accepts the `NPM_TOKEN` secret (or `NODE_AUTH_TOKEN`). Limit its scope to the package or organization and remove it once trusted publishing works. Keep write credentials out of build and pull request jobs.

## Local verification

Run gameplay tests locally on a dedicated Windows installation with Union and the separately installed bridge. CI uses unit tests, simulated protocol replies and package discovery.
