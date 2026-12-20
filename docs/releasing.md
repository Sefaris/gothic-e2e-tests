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

- **Check Gothic E2E** runs on pushes, pull requests and manual dispatch. The Windows job checks formatting, lint, types, unit tests and Rust formatting, builds the hosts and tests installation of the package in a clean directory. Download the `gothic-e2e-windows` artifact for the tarball and skill ZIP.
- **Release Gothic E2E** runs on version tags such as `v0.1.0`. Match the tag to the version in the runner manifest, update the changelog and commit the lockfiles first. Checks run again on the tag. A successful run attaches both archives to a draft GitHub release. Review it before publishing.
- npm publication is opt-in. Configure the package for [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) with the standalone repository, `release.yml` and environment `npm`. Configure required reviewers on that environment and set the repository variable `PUBLISH_TO_NPM=true` to enable publication on matching tags. The job publishes the tested tarball after drafting the GitHub release. It does not wait for the draft to be published. Leave the variable unset for builds and draft releases only.

See the [GitHub Actions Node.js guide](https://docs.github.com/en/actions/tutorials/build-and-test-code/nodejs) for runner setup. Run gameplay tests locally on a dedicated Windows installation with Union and the separately installed bridge. CI uses unit tests, simulated protocol replies and package discovery.
