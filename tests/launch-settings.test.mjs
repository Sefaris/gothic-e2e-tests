import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { prepareDx11 } from '../src/transport/dx11.ts';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderers, validate } from '../src/project/settings.ts';
import { backendIds, prepareAltRenderer, rememberBink } from '../src/transport/alt-renderer.ts';
import { cached, temporaryLinks, unpack } from '../src/project/managed-files.ts';
import { sha256 } from '../src/project/bridge-release.ts';
import { deflateRawSync } from 'node:zlib';
import { prepareMultiProcess } from '../src/project/multi-process.ts';
import { messages } from '../src/i18n/index.ts';
import { html } from '../src/studio/html.ts';

async function setup(t) {
  const system = await mkdtemp(join(tmpdir(), 'gothic-settings-'));
  t.after(() => rm(system, { recursive: true, force: true }));
  return system;
}

test('only detected GD3D11 loaders are skipped, until restore or process exit', async (t) => {
  const system = await setup(t);
  const dll = join(system, 'DDRAW.DLL');
  await mkdir(join(system, 'GD3D11'));
  assert.equal(prepareDx11(system, true, 'win32'), undefined);
  await writeFile(dll, 'different DirectDraw wrapper');
  assert.equal(prepareDx11(system, true, 'win32'), undefined);
  assert.equal(await readFile(dll, 'utf8'), 'different DirectDraw wrapper');
  const data = Buffer.from('Gothic GD3D11');
  await writeFile(dll, data);
  assert.equal(prepareDx11(system, false, 'win32'), undefined);
  const before = process.listenerCount('exit');
  const hidden = prepareDx11(system, true, 'win32');
  assert.equal(existsSync(dll), false);
  assert.throws(() => prepareDx11(system, true, 'win32'), /backup/);
  await assert.rejects(prepareAltRenderer(system, messages('en')), /cannot replace/);
  hidden.restore();
  hidden.restore();
  assert.equal(process.listenerCount('exit'), before);
  assert.deepEqual(await readFile(dll), data);
});

test('restoring GD3D11 never replaces a concurrently installed wrapper', async (t) => {
  const system = await setup(t);
  const dll = join(system, 'ddraw.dll');
  const data = Buffer.from('GD3D11', 'utf16le');
  await writeFile(dll, data);
  const hidden = prepareDx11(system, true, 'win32');
  await writeFile(dll, 'replacement');
  assert.throws(() => hidden.restore(), { code: 'EEXIST' });
  assert.equal(await readFile(dll, 'utf8'), 'replacement');
  assert.deepEqual(await readFile(dll + '.gothic-test-disabled'), data);
});

test('Wine skips only GD3D11 in the child process', async (t) => {
  const system = await setup(t);
  const dll = join(system, 'ddraw.dll');
  await writeFile(dll, 'GD3D11');
  const previous = process.env.WINEDLLOVERRIDES;
  const { env } = prepareDx11(system, true, 'linux');
  assert.match(env.WINEDLLOVERRIDES, /ddraw=b$/);
  assert.equal(process.env.WINEDLLOVERRIDES, previous);
  assert.equal(await readFile(dll, 'utf8'), 'GD3D11');
});

test('MultiProcess validates the pinned asset before installing any files', async (t) => {
  const system = await setup(t);
  const en = messages('en');
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(Buffer.alloc(84992)));
  await assert.rejects(prepareMultiProcess(system, en), /integrity/);
  assert.equal(
    fetch.mock.calls[0].arguments[0],
    'https://github.com/Patrix9999/MultiProcess/releases/download/1.1/MultiProcess.asi',
  );
  const cache = join(system, 'GothicTest-MultiProcess');
  assert.deepEqual(await readdir(cache), []);
  await writeFile(join(cache, 'MultiProcess.asi'), 'corrupt');
  await assert.rejects(prepareMultiProcess(system, en), /integrity/);
  assert.deepEqual(await readdir(system), ['GothicTest-MultiProcess']);
  assert.equal(fetch.mock.callCount(), 1);
});

test('manual plugins and existing loaders stay untouched without downloading', async (t) => {
  const system = await setup(t);
  const en = messages('en');
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('download'));
  const dll = join(system, 'DINPUT.dll');
  await writeFile(dll, 'existing');
  await assert.rejects(prepareMultiProcess(system, en), /separate game/);
  await mkdir(join(system, 'Plugins'));
  await writeFile(join(system, 'Plugins', 'MultiProcess.asi'), 'manual');
  assert.equal(await prepareMultiProcess(system, en), undefined);
  assert.equal(await readFile(dll, 'utf8'), 'existing');
  assert.equal(fetch.mock.callCount(), 0);
});

test('LegacyAltRenderer leaves unknown wrappers, backups and corrupt downloads untouched', async (t) => {
  const system = await setup(t);
  const dll = join(system, 'ddraw.dll');
  const en = messages('en');
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(Buffer.from('invalid')),
  );
  await writeFile(dll, 'unrelated wrapper');
  await assert.rejects(prepareAltRenderer(system, en), /cannot replace/);
  assert.equal(fetch.mock.callCount(), 0);
  await writeFile(dll, 'GD3D11');
  await assert.rejects(prepareAltRenderer(system, en), /integrity/);
  assert.equal(
    fetch.mock.calls[0].arguments[0],
    'https://github.com/SaiyansKing/Gothic-LegacyAltRenderer/releases/download/v1.5/LegacyAltRenderer.zip',
  );
  assert.equal(await readFile(dll, 'utf8'), 'GD3D11');
  assert.deepEqual(await readdir(join(system, 'GothicTest-LegacyAltRenderer')), []);
  await writeFile(dll + '.gothic-test-disabled', 'backup');
  await assert.rejects(prepareAltRenderer(system, en), /cannot replace/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('restore only LegacyAltRenderer Bink edits in DEBUG, including added keys', async (t) => {
  const system = await setup(t);
  const ini = join(system, 'SystemPack.ini');
  await writeFile(ini, '[DEBUG]\r\nFixBink = true\r\n[Other]\r\nFixBink=False\r\n', 'latin1');
  const restore = rememberBink(system);
  await writeFile(
    ini,
    '[DEBUG]\r\nFixBink =False\r\nFixBinkNew=False\r\n[Other]\r\nFixBink=False\r\nUser=\xff\r\n',
    'latin1',
  );
  restore();
  assert.equal(
    await readFile(ini, 'latin1'),
    '[DEBUG]\r\nFixBink = true\r\n[Other]\r\nFixBink=False\r\nUser=\xff\r\n',
  );
});

test('ZIP reader selects a single bounded file and reuses its verified cache offline', async (t) => {
  const system = await setup(t);
  const target = join(system, 'cache.bin');
  const content = Buffer.from('test');
  const entry = (name) => {
    const header = Buffer.alloc(30);
    const data = deflateRawSync(content);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(content.length, 22);
    header.writeUInt16LE(name.length, 26);
    return Buffer.concat([header, Buffer.from(name), data]);
  };
  const zip = Buffer.concat([entry('System/'), entry('System/ddraw.dll')]);
  const wanted = { size: content.length, digest: sha256(content) };
  const load = t.mock.fn(async () => unpack(zip, 'System/ddraw.dll', 4, 'invalid'));
  await cached(target, wanted, load, 'invalid');
  await cached(target, wanted, load, 'invalid');
  assert.equal(load.mock.callCount(), 1);
  assert.throws(() => unpack(zip, 'System/ddraw.dll', 2, 'invalid'), /invalid/);
  assert.throws(() => unpack(zip, 'other', 4, 'invalid'), /invalid/);
  assert.deepEqual(await readFile(target), content);
});

test('partial activation rolls back, cleanup preserves concurrent replacements', async (t) => {
  const system = await setup(t);
  const src = join(system, 'cached');
  const first = join(system, 'settings.ini');
  const second = join(system, 'wrapper.dll');
  await writeFile(src, 'original');
  await writeFile(second, 'manual');
  assert.throws(
    () =>
      temporaryLinks([
        [src, first],
        [src, second],
      ]),
    { code: 'EEXIST' },
  );
  assert.equal(existsSync(first), false);
  assert.equal(await readFile(second, 'utf8'), 'manual');
  const restore = temporaryLinks([[src, first]]);
  await rm(first);
  await writeFile(first, 'replacement');
  restore();
  restore();
  assert.equal(await readFile(first, 'utf8'), 'replacement');
  assert.equal(await readFile(src, 'utf8'), 'original');
});

test('CLI resolves renderer aliases and persists opt-ins for new projects', async (t) => {
  const cli = fileURLToPath(new URL('../src/run.ts', import.meta.url));
  for (const [args, mode, mp] of [
    [
      ['--alt-renderer', '--multiprocess', '--headless-audio', '--game-encoding', 'windows-1250'],
      'dx9',
      true,
    ],
    [['--alt-renderer', 'opengl'], 'opengl', false],
    [['--no-dx11'], 'no-dx11', false],
    [['--dx11'], 'dx11', false],
    [['--renderer', 'vulkan-legacy', '--multi-process'], 'vulkan-legacy', true],
  ]) {
    const cwd = await setup(t);
    execFileSync(process.execPath, [cli, 'init', '--no-install', ...args], {
      cwd,
      windowsHide: true,
    });
    const config = JSON.parse(await readFile(join(cwd, 'gothic-test.config.json'), 'utf8'));
    assert.equal(config.renderer, mode);
    assert.equal(config.multiProcess, mp);
    assert.equal(config.headlessAudio, args.includes('--headless-audio'));
    assert.equal(config.gameEncoding, args.includes('--game-encoding') ? 'windows-1250' : 'auto');
  }
});
test('LegacyAltRenderer IDs match the v1.5 launcher and exclude GD3D11', () => {
  assert.deepEqual(backendIds, {
    dx7: 7,
    dx9: 9,
    vulkan: 6,
    'vulkan-legacy': 5,
    opengl: 3,
  });
});
test('unsupported DX12 never reaches installation or game startup', async (t) => {
  assert.throws(() => validate({ renderer: 'dx12' }));
  const cwd = await setup(t);
  const cli = fileURLToPath(new URL('../src/run.ts', import.meta.url));
  for (const flag of ['--renderer', '--alt-renderer']) {
    assert.throws(() =>
      execFileSync(process.execPath, [cli, 'init', '--no-install', flag, 'dx12'], {
        cwd,
        windowsHide: true,
        stdio: 'pipe',
      }),
    );
  }
  assert.deepEqual(await readdir(cwd), []);
});
test('Studio exposes renderer choice and MultiProcess in every language', async () => {
  for (const lang of ['en', 'pl', 'de', 'ru']) {
    const page = await html(undefined, lang);
    assert.ok(!page.includes('value="dx12"'));
    for (const renderer of renderers) {
      assert.equal(validate({ renderer }).renderer, renderer);
      assert.ok(page.includes('value="' + renderer + '"'));
    }
    for (const key of ['renderer', 'multiProcess']) {
      assert.ok(page.includes('name="' + key + '"'));
      assert.ok(page.includes(messages(lang)[key]));
    }
    for (const key of ['installedRenderer', 'disableDx11', 'altRenderer']) {
      assert.ok(page.includes(messages(lang)[key]));
    }
  }
});
