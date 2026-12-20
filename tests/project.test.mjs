import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  gameOptions,
  readSettings,
  configName,
  exampleName,
  validate,
  writeSettings,
} from '../src/project/settings.ts';
import { initProject } from '../src/project/init.ts';
import { steamFolders } from '../src/project/steam.ts';
import { prepareDisplay, rememberVideoMode } from '../src/transport/display.ts';

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'gothic-project-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('a fresh checkout reads the example until Save writes all settings to a local file', async (t) => {
  const root = await sandbox(t);
  const config = join(root, configName);
  const example = join(root, exampleName);
  const shared = '{"engine":"g1","resolution":"800x600"}\n';
  await writeFile(example, shared);
  assert.equal((await readSettings(config, true)).engine, 'g1');
  assert.equal(existsSync(config), false);
  await writeSettings(config, {
    ...(await readSettings(config)),
    game: '../mine',
    slot: 7,
    resolution: '1280x720',
  });
  const data = await readSettings(config, true);
  assert.equal(data.game, '../mine');
  assert.equal(data.slot, 7);
  assert.equal(data.resolution, '1280x720');
  assert.equal(await readFile(example, 'utf8'), shared);
  await assert.rejects(writeSettings(example, data), /read-only/);
  await assert.rejects(readSettings(join(root, 'other.json'), true), /other.json/);
});

test('init ignores the entire config and preserves local settings, templates and existing ignore rules', async (t) => {
  const root = await sandbox(t);
  const config = join(root, configName);
  const ignore = join(root, '.gitignore');
  await Promise.all([
    writeFile(join(root, 'package.json'), '{}'),
    writeFile(ignore, 'node_modules/'),
    writeFile(config, '{"game":"legacy","slot":4}'),
  ]);
  await initProject(root, await readSettings(config));
  assert.equal((await readSettings(config)).game, 'legacy');
  const example = join(root, exampleName);
  assert.equal(JSON.parse(await readFile(example, 'utf8')).game, 'game');
  await writeFile(example, '{"slot":8}');
  await initProject(root);
  assert.equal((await readSettings(config)).slot, 4);
  assert.equal((await readSettings(example)).slot, 8);
  assert.equal(
    await readFile(ignore, 'utf8'),
    'node_modules/\ngothic-test.config.json\ngothic-results/\n',
  );
  const testFile = await readFile(join(root, 'tests/hero.spec.ts'), 'utf8');
  assert.match(testFile, /^describe\('Saved game'/m);
  assert.doesNotMatch(testFile, /test\.describe/);
});

test('Steam libraries prefer installed editions and keep default paths available', async (t) => {
  const root = await sandbox(t);
  const steam = join(root, 'Steam');
  const other = join(root, 'Extra Library');
  const g1 = join(other, 'steamapps', 'common', 'Gothic');
  await Promise.all([
    mkdir(join(steam, 'steamapps'), { recursive: true }),
    mkdir(join(g1, 'System'), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(g1, 'System', 'GothicMod.exe'), 'game'),
    writeFile(
      join(steam, 'steamapps', 'libraryfolders.vdf'),
      '"libraryfolders"\r\n{\r\n "path"  ' + JSON.stringify(other) + '\r\n}',
    ),
  ]);
  const { g1: first, g2: second } = await steamFolders(steam);
  assert.deepEqual(first.installed, [g1]);
  assert.equal(first.paths[0], g1);
  assert.deepEqual(second.installed, []);
  assert.equal(second.paths[0], join(steam, 'steamapps', 'common', 'Gothic II'));
});

test('a complete Union installation needs no save, but a stock Shw32 or missing DLL is reported', async (t) => {
  const root = await sandbox(t);
  const config = join(root, 'test.json');
  const files = [
    'System/GothicMod.exe',
    'System/Autorun/GothicTest.dll',
    'System/Union.patch',
    'Data/Union.vdf',
    'Data/worlds.VDF',
    'System/Gothic.ini',
    'System/Vdfs32g.dll',
    'System/Mss32.dll',
    'System/BinkW32.dll',
    'VDFS.CFG',
  ];
  await Promise.all(
    files.map(async (file) => {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), 'test');
    }),
  );
  const loader = join(root, 'System/Shw32.dll');
  await writeFile(loader, 'Union\0', 'utf16le');
  await writeFile(join(root, 'System/Test.ini'), '[files]\n[settings]\nworld=world.zen');
  const check = () => gameOptions(config, { game: '.', profile: 'Test.ini' });
  const initial = await check();
  assert.equal(initial.engine, 'g1');
  assert.deepEqual(initial.slots, []);
  assert.deepEqual(initial.missing, []);
  await Promise.all([writeFile(loader, 'stock'), rm(join(root, 'System/Autorun/GothicTest.dll'))]);
  const next = await check();
  assert.deepEqual(
    next.checks.filter((row) => !row.ok).map((row) => row.key),
    ['union', 'bridge'],
  );
});

test('display defaults and validation stay within the native frame limits', () => {
  assert.equal(validate({}).resolution, '640x480');
  for (const resolution of ['800x600', '3440x1440', '5120x2880'])
    assert.equal(validate({ resolution }).resolution, resolution);
  for (const resolution of [
    '640',
    '-1x480',
    '639x480',
    '640x0',
    '8.5x480',
    '7680x4320',
    '640x480 -other',
    null,
  ])
    assert.throws(() => validate({ resolution }));
});

test('GD3D11 restores exact bytes, removes a temporary file and preserves unrelated edits', async (t) => {
  const root = await sandbox(t);
  const folder = join(root, 'GD3D11');
  const file = join(folder, 'UserSettings.ini');
  await mkdir(folder);
  const reset = prepareDisplay(root, '640x480');
  assert.match(await readFile(file, 'latin1'), /Width=640\r\nHeight=480/);
  reset();
  assert.equal(existsSync(file), false);
  const bytes =
    '[Other]\r\nWidth=1\r\n[Display]\r\nWidth = 1440  ; \xff\r\nHeight=900\r\n[Sound]\r\nVolume=12';
  await writeFile(file, bytes, 'latin1');
  const restore = prepareDisplay(root, '800x600');
  const during = await readFile(file, 'latin1');
  assert.match(during, /Width = 800 {2}; \xff\r\nHeight=600/);
  await writeFile(file, during.replace('Volume=12', 'Volume=5'), 'latin1');
  restore();
  assert.equal(await readFile(file, 'latin1'), bytes.replace('Volume=12', 'Volume=5'));
  prepareDisplay(root, '1024x768')();
  assert.equal(await readFile(file, 'latin1'), bytes.replace('Volume=12', 'Volume=5'));
});

test('a 16-bit engine fallback is undone without reverting unrelated Gothic.ini edits', async (t) => {
  const root = await sandbox(t);
  const file = join(root, 'Gothic.ini');
  const ini =
    '[VIDEO]\r\nzVidResFullscreenX=800\r\nzVidResFullscreenY=600\r\nzVidResFullscreenBPP=32\r\nNote=original\r\n';
  await writeFile(file, ini);
  const restore = rememberVideoMode(root, '640x480');
  await writeFile(
    file,
    ini.replace('800', '640').replace('600', '480').replace('32', '16').replace('original', 'new'),
  );
  restore();
  assert.equal(await readFile(file, 'utf8'), ini.replace('original', 'new'));
});

test('init provisions a new project with the skill and keeps hand-edited guidance on repeat', async (t) => {
  const root = await sandbox(t);
  const agent = join(root, 'AGENTS.md');
  await writeFile(agent, 'Keep these instructions.\n');
  await initProject(root);
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.ok(manifest.devDependencies['@sefaris/gothic-e2e-tests']);
  assert.equal(manifest.private, true);
  const instructions = await readFile(agent, 'utf8');
  assert.match(instructions, /Keep these instructions/);
  assert.match(instructions, /gothic-e2e\/SKILL.md/);
  const skill = join(root, '.agents', 'skills', 'gothic-e2e', 'SKILL.md');
  assert.match(await readFile(skill, 'utf8'), /name: gothic-e2e/);
  await writeFile(skill, 'customized');
  await initProject(root);
  assert.equal(await readFile(skill, 'utf8'), 'customized');
  assert.equal(await readFile(agent, 'utf8'), instructions);
});
