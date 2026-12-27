$ErrorActionPreference = 'Stop'
$package = Get-Content -Raw package.json | ConvertFrom-Json
$version = if ($env:GOTHIC_RELEASE_VERSION) { $env:GOTHIC_RELEASE_VERSION } else { $package.version }
$archive = (Get-Item -LiteralPath "dist/sefaris-gothic-e2e-tests-$version.tgz").FullName
$manifest = tar.exe -xOf $archive package/package.json | ConvertFrom-Json
if ($manifest.name -cne '@sefaris/gothic-e2e-tests' -or $manifest.version -cne $version -or $manifest.private) {
    throw 'Unexpected release package name, version or visibility'
}
if ($manifest.repository.url -cne $package.repository.url) { throw 'Incorrect source repository' }
if (!$manifest.keywords.Count -or $manifest.homepage -cne $package.homepage -or $manifest.bugs.url -cne $package.bugs.url) {
    throw 'Missing npm discovery or project links'
}
if ($env:GOTHIC_RELEASE_VERSION -and (!$env:GITHUB_SHA -or $manifest.releaseCommit -cne $env:GITHUB_SHA)) {
    throw 'Release package does not match the source commit'
}
$files = tar.exe -tf $archive
foreach ($file in 'live/owner.js','live/cli.js','live/ipc.js','live/control.js','live/story.js','live/tasks.js','live/perception.js','live/navigation.js','live/passages.js','live/sequence.js','live/combat.js','live/combat-events.js','live/plan-dialog.js','live/plan-combat.js','live/decisions.js','ui/live.js','skills/gothic-e2e/agents/openai.yaml') {
    if ($files -notcontains "package/$file") { throw "Missing $file" }
}
foreach ($file in 'GothicDesktop.exe','GothicTestStudio.exe','index.d.ts','api/game.d.ts','project/bridge.js','project/bridge-release.js','skills/gothic-e2e/SKILL.md','docs/guide.md') {
    if ($files -notcontains "package/$file") { throw "Missing $file" }
}
if ($files -match '\.dll$|gothic-test\.config\.json$') { throw 'Unexpected game DLL or local configuration' }
$skill = tar.exe -tf dist/gothic-e2e-skill.zip
if ($skill -notcontains 'gothic-e2e/SKILL.md') { throw 'Invalid skill archive' }
$consumer = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('gothic-e2e-' + [guid]::NewGuid()))
Push-Location $consumer.FullName
try {
    '{"private":true,"type":"module"}' | Set-Content package.json -Encoding utf8
    npm.cmd install --offline --ignore-scripts --no-audit --no-fund $archive
    if ($LASTEXITCODE) { throw 'Tarball install failed' }
    & ./node_modules/.bin/gothic-test.cmd init
    if ($LASTEXITCODE) { throw 'Initialization failed' }
    foreach ($path in '.agents/skills/gothic-e2e/SKILL.md','AGENTS.md','gothic-test.config.json','gothic-test.config.example.json','tests/hero.spec.ts') {
        if (!(Test-Path -LiteralPath $path)) { throw "Missing $path" }
    }
    $help = & ./node_modules/.bin/gothic-test.cmd install-bridge --help
    if ($LASTEXITCODE -or !($help -match 'install-bridge')) { throw 'Missing bridge command' }
    npm.cmd run tests:list
    if ($LASTEXITCODE) { throw 'Example discovery failed' }
} finally {
    Pop-Location
}
