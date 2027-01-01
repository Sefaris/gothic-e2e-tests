import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { validate, runtime, writeSettings, readSettings } from '../src/project/settings.ts';
import { inspectInstallation } from '../src/project/installation.ts';
import { launch } from '../src/transport/launcher.ts';
import { Studio } from '../src/studio/controller.ts';
import { serve } from '../src/studio/server.ts';

const preset = '_work/Data/Presets/DialogCams.zen';
const profile = 'Local.ini';
const requiredFiles = { 'LOCAL.ini': [preset] };

test('profile requirements reject traversal, ambiguous profile keys and invalid paths', () => {
  for (const name of [
    '',
    '/file',
    '../file',
    'a/../file',
    '//host/file',
    'C:/file',
    'a\\file',
    'a//file',
    'dir./file',
    '.../a',
    'a:stream',
    'file*',
    'bad\nname',
  ])
    assert.throws(() => validate({ requiredFiles: { [profile]: [name] } }), /requiredFiles/);
  for (const entry of [
    null,
    [],
    { '*.ini': [preset] },
    { a: [] },
    { 'A.ini': [], 'a.ini': [] },
    { 'A.ini': preset },
  ])
    assert.throws(() => validate({ requiredFiles: entry }), /requiredFiles/);
});

test('launcher and Studio share profile-specific loose files before game startup', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gt-profile-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'local.json');
  const settings = await writeSettings(config, {
    game: '.',
    profile,
    engine: 'g2',
    requiredFiles,
    multiProcess: true,
  });
  assert.deepEqual((await readSettings(config)).requiredFiles, requiredFiles);
  const options = runtime(config, settings);
  const scan = async (name, files = requiredFiles) =>
    (await inspectInstallation(root, 'g2', name, files)).missing;
  assert.ok(!(await scan('Other.ini')).includes(preset));
  assert.ok(!(await scan(profile, {})).includes(preset));
  assert.ok((await scan(profile)).includes(preset));
  // No executable, bridge or game assets exist here. No process may start.
  await assert.rejects(launch(options), /DialogCams\.zen/);
  const studio = new Studio({ ...options, config, settings }, [
    { file: 'example.spec.ts', source: '', specs: [] },
  ]);
  const panel = await serve(studio);
  t.after(panel.close);
  const check = async (name) => {
    const response = await fetch(panel.url + 'options', {
      method: 'POST',
      headers: { Origin: new URL(panel.url).origin },
      body: JSON.stringify({ game: '.', profile: name, engine: 'g2' }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.ok((await check(profile)).missing.includes(preset));
  assert.ok(!(await check('Other.ini')).missing.includes(preset));
  await mkdir(join(root, '_work/Data/Presets'), { recursive: true });
  const path = join(root, '_work/Data/Presets/dialogcams.ZEN');
  await writeFile(path, '');
  assert.ok((await check(profile)).missing.includes(preset));
  await writeFile(path, 'fixture');
  assert.ok(!(await check(profile)).missing.includes(preset));
});
