import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { installBridge } from '../src/project/bridge.ts';
import { inspectInstallation } from '../src/project/installation.ts';
import { standard } from '../src/project/settings.ts';
import { runCli } from '../src/cli.ts';
import { Studio } from '../src/studio/controller.ts';
import { serve } from '../src/studio/server.ts';

const tag = 'v0.1.0-build.2';
const api = 'https://api.github.com/repos/Sefaris/GothicTest/releases/latest';
const url = 'https://github.com/Sefaris/GothicTest/releases/download/' + tag + '/GothicTest.dll';

// A header fixture only. Tests never load the file or contact GitHub.
function header(machine = 0x14c) {
  const bytes = Buffer.alloc(128);
  bytes.write('MZ');
  bytes.writeUInt32LE(64, 0x3c);
  bytes.write('PE', 64);
  bytes.writeUInt16LE(machine, 68);
  bytes.writeUInt16LE(0x2000, 86);
  bytes.writeUInt16LE(0x10b, 88);
  return bytes;
}

async function setup(t, engine = 'g2') {
  const root = await mkdtemp(join(tmpdir(), 'gothic-bridge-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const game = join(root, 'test game');
  const system = join(game, 'System');
  const dir = join(system, 'Autorun');
  const target = join(dir, 'GothicTest.dll');
  const config = join(root, 'local.json');
  await Promise.all([
    mkdir(system, { recursive: true }),
    mkdir(join(game, 'Data'), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(system, engine === 'g1' ? 'GothicMod.exe' : 'Gothic2.exe'), 'test'),
    writeFile(join(system, 'Union.patch'), 'patch'),
    writeFile(join(system, 'Shw32.dll'), 'Union\0', 'utf16le'),
    writeFile(join(game, 'Data', 'Union.vdf'), 'archive'),
    writeFile(config, JSON.stringify({ game: 'test game', engine })),
  ]);
  const options = { ...standard, game, engine };
  const bytes = header();
  const asset = {
    name: 'GothicTest.dll',
    browser_download_url: url,
    size: bytes.length,
    digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
  };
  const release = { tag_name: tag, draft: false, prerelease: false, assets: [asset] };
  const fetch = t.mock.method(globalThis, 'fetch', async (address) => {
    if (address === api) return Response.json(release);
    assert.equal(address, url);
    return new Response(bytes);
  });
  return { options, game, system, target, dir, config, bytes, release, asset, fetch };
}

test('New Balance slot 04 is recognized only for an existing GothicTest DLL', async (t) => {
  const { options, game, dir, target } = await setup(t);
  const slot = join(dir, 'NB_UNION_PLUGIN_ALLOWED_04.DLL');
  await mkdir(dir);
  const check = async () =>
    (await inspectInstallation(game, 'g2', 'GothicGame.ini')).checks.find(
      (c) => c.key === 'bridge',
    );
  await writeFile(slot, header());
  assert.equal((await check()).ok, false);
  assert.equal((await installBridge(options, true)).target, target);
  const plugin = Buffer.concat([
    header(),
    Buffer.from('GothicTest.dll\0GOTHIC_TEST_SESSION\0GOTHIC_TEST_CAPTURE'),
  ]);
  await writeFile(slot, plugin);
  assert.equal((await check()).ok, true);
  assert.equal((await installBridge(options, true)).target, slot);
  assert.deepEqual(await readFile(slot), plugin);
  assert.equal(existsSync(target), false);
});

test('install-bridge works before test discovery and resolves game relative to --config', async (t) => {
  const { config, target, bytes, fetch } = await setup(t, 'g1');
  const log = t.mock.method(console, 'log', () => {});
  const gameOverride = process.env.GOTHIC_TEST_GAME;
  delete process.env.GOTHIC_TEST_GAME;
  t.after(() => {
    if (gameOverride !== undefined) process.env.GOTHIC_TEST_GAME = gameOverride;
  });
  await runCli(['install-bridge', '--config', config, '--lang', 'pl'], 'no-tests-here');
  assert.deepEqual(await readFile(target), bytes);
  assert.match(log.mock.calls[0].arguments[0], /Zainstalowano GothicTest.dll/);
  assert.deepEqual(
    fetch.mock.calls.map((call) => call.arguments[0]),
    [api, url],
  );
});

test('CLI --game overrides the environment and --check reports a missing DLL without installing', async (t) => {
  const { game, config, dir, fetch } = await setup(t);
  const oldGame = process.env.GOTHIC_TEST_GAME;
  const oldCode = process.exitCode;
  process.env.GOTHIC_TEST_GAME = join(game, 'does-not-exist');
  t.after(() => {
    if (oldGame === undefined) delete process.env.GOTHIC_TEST_GAME;
    else process.env.GOTHIC_TEST_GAME = oldGame;
    process.exitCode = oldCode;
  });
  const log = t.mock.method(console, 'log', () => {});
  await runCli(['install-bridge', '--config', config, '--game', game, '--check']);
  assert.equal(process.exitCode, 1);
  assert.match(log.mock.calls[0].arguments[0], /missing/);
  assert.equal(existsSync(dir), false);
  assert.deepEqual(
    fetch.mock.calls.map((c) => c.arguments[0]),
    [api],
  );
});

test('check is read-only and identical DLLs skip downloads and backups', async (t) => {
  const { options, dir, system, fetch } = await setup(t);
  assert.equal((await installBridge(options, true)).current, false);
  assert.equal(existsSync(dir), false);
  await installBridge(options);
  assert.equal((await installBridge(options, true)).current, true);
  assert.match((await installBridge(options)).message, /up to date/);
  assert.deepEqual(
    fetch.mock.calls.map((c) => c.arguments[0]),
    [api, api, url, api, api],
  );
  assert.equal(existsSync(join(system, 'GothicTest-backups')), false);
});

test('updates back up the previous bytes outside Autorun and preserve other plugins', async (t) => {
  const { options, dir, target, bytes, system } = await setup(t);
  await mkdir(dir);
  await Promise.all([writeFile(target, 'previous'), writeFile(join(dir, 'Other.dll'), 'other')]);
  const check = await installBridge(options, true);
  assert.equal(check.current, false);
  assert.equal(await readFile(target, 'utf8'), 'previous');
  const { backup, message } = await installBridge(options);
  assert.match(message, /Updated/);
  assert.ok(backup.startsWith(join(system, 'GothicTest-backups')));
  assert.equal(await readFile(backup, 'utf8'), 'previous');
  assert.deepEqual(await readFile(target), bytes);
  assert.equal(await readFile(join(dir, 'Other.dll'), 'utf8'), 'other');
  assert.deepEqual((await readdir(dir)).sort(), ['GothicTest.dll', 'Other.dll']);
});

test('rejects a wrong engine or incomplete Union before network access', async (t) => {
  const { options, system, fetch } = await setup(t);
  await assert.rejects(installBridge({ ...options, engine: 'g1' }), /Gothic.exe/);
  await writeFile(join(system, 'Shw32.dll'), 'stock');
  await assert.rejects(installBridge(options), /Shw32.dll/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('rejects an Autorun junction before network access', async (t) => {
  const { options, dir, game, fetch } = await setup(t);
  const external = join(game, 'elsewhere');
  await mkdir(external);
  try {
    await symlink(external, dir, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('No permission to create a test junction');
    throw error;
  }
  await assert.rejects(installBridge(options), /Invalid path/);
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(await readdir(external), []);
});

test('rejects unpublished, unverified or redirected release assets before a download', async (t) => {
  const { options, asset, release, fetch, dir } = await setup(t);
  for (const change of [
    { draft: true },
    { prerelease: true },
    { assets: [] },
    { tag_name: '../bad' },
    { assets: [{ ...asset, browser_download_url: 'https://example.com/other' }] },
    { assets: [{ ...asset, digest: null }] },
    { assets: [{ ...asset, size: 1e9 }] },
  ]) {
    fetch.mock.mockImplementationOnce(async () => Response.json({ ...release, ...change }));
    await assert.rejects(installBridge(options), /No published/);
  }
  assert.ok(fetch.mock.calls.every((c) => c.arguments[0] === api));
  assert.equal(existsSync(dir), false);
});

test('download, digest and binary format failures preserve the old DLL', async (t) => {
  const { options, dir, target, bytes, fetch, release, asset } = await setup(t);
  await mkdir(dir);
  await writeFile(target, 'existing');
  for (const status of [404, 403, 503]) {
    fetch.mock.mockImplementationOnce(async () => new Response(null, { status }));
    await assert.rejects(installBridge(options), /No published|HTTP/);
  }
  for (const data of [
    bytes.subarray(0, 90),
    Buffer.alloc(500),
    Buffer.alloc(128),
    header(0x8664),
  ]) {
    // A valid digest alone must not make an x64 DLL acceptable.
    if (data.length === 128 && data.readUInt16LE(68) === 0x8664)
      asset.digest = 'sha256:' + createHash('sha256').update(data).digest('hex');
    fetch.mock.mockImplementation(async (addr) =>
      addr === api ? Response.json(release) : new Response(data),
    );
    await assert.rejects(installBridge(options), /Invalid GothicTest.dll/);
  }
  assert.equal(await readFile(target, 'utf8'), 'existing');
  assert.deepEqual(await readdir(dir), ['GothicTest.dll']);
});

test('a concurrent local rebuild wins over an in-flight download', async (t) => {
  const { options, dir, target, bytes, fetch, release } = await setup(t);
  await mkdir(dir);
  await writeFile(target, 'existing');
  fetch.mock.mockImplementation(async (addr) => {
    if (addr === api) return Response.json(release);
    await writeFile(target, 'rebuilt');
    return new Response(bytes);
  });
  await assert.rejects(installBridge(options), /changed/);
  assert.equal(await readFile(target, 'utf8'), 'rebuilt');
  assert.deepEqual(await readdir(dir), ['GothicTest.dll']);
});

test('Studio installs into the selected folder only on an idle same-origin request', async (t) => {
  const http = globalThis.fetch;
  const { config, target, bytes, fetch } = await setup(t);
  const studio = new Studio({ config, settings: standard, language: 'en' }, [
    { file: 'example.spec.ts', source: [], specs: [] },
  ]);
  const panel = await serve(studio);
  t.after(panel.close);
  const origin = new URL(panel.url).origin;
  const post = (caller = origin) =>
    http(panel.url + 'bridge', {
      method: 'POST',
      headers: { Origin: caller },
      body: JSON.stringify({ game: 'test game', profile: 'GothicGame.ini', engine: 'auto' }),
    });
  assert.equal((await post('https://example.org')).status, 404);
  studio.active = true;
  assert.equal((await post()).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
  studio.active = false;
  const response = await post();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).target, target);
  assert.deepEqual(await readFile(target), bytes);
  assert.equal(studio.active, false);
});
