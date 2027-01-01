import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { inspectOfflineAsset } from '../src/offline/index.ts';

const run = promisify(execFile);
const CLI = resolve('src/run.ts');
const fixture = process.env.GOTHIC_TEST_ZENKIT_FIXTURES;

test('unsupported extension never launches a helper', async () => {
  const x = await inspectOfflineAsset('example.png', { python: 'not-a-python-executable' });
  assert.equal(x.status, 'UNSUPPORTED');
  assert.equal(x.backend, 'zenkit-static');
  assert.equal(x.coverage, 'static-only');
  assert.equal(x.sha256, null);
});

test('wrong assertion for format is unsupported', async () => {
  assert.equal((await inspectOfflineAsset('file.DAT', { vobs: ['START'] })).status, 'UNSUPPORTED');
});

test('missing input fails without starting a game', async () => {
  const result = await inspectOfflineAsset('not-present-test-asset.ZEN');
  assert.equal(result.status, 'FAIL');
  assert.match(result.error, /ENOENT/);
});

test('CLI reports distinct unsupported exit code', async () => {
  await assert.rejects(
    run(process.execPath, [CLI, 'offline', 'inspect', 'anything.unknown']),
    (e) => {
      assert.equal(e.code, 2);
      assert.equal(JSON.parse(e.stdout).status, 'UNSUPPORTED');
      return true;
    },
  );
});

test('CLI reports malformed route as failure', async () => {
  await assert.rejects(
    run(process.execPath, [CLI, 'offline', 'inspect', 'world.ZEN', '--route', 'bad']),
    (e) => {
      assert.equal(e.code, 1);
      assert.equal(JSON.parse(e.stderr).status, 'FAIL');
      return true;
    },
  );
});

test('pinned real ZenKit RR46 native fixtures (opt-in)', { skip: !fixture }, async () => {
  const cases = [
    ['WORLDS/MENU/SOTF_WRAK.ZEN', ['--require-vob', 'START_WRAK', '--engine', 'g2'], 'vobs', 5],
    [
      'WORLDS/VISENIA/VISENIA.ZEN',
      ['--route', 'VIS_WRECK:VIS_WRECK_NARROWS', '--engine', 'g2'],
      'waypoints',
      589,
    ],
    ['SCRIPTS/_COMPILED/CAMERA.DAT', ['--require-symbol', 'CCAMSYS'], 'symbols', 59],
    ['ANIMS/_COMPILED/HUMANS-T_SOTF_SHIELDHIT.MAN', ['--min-frames', '8'], 'frames', 9],
    ['ANIMS/_COMPILED/HUMANS_SOTF_AXE30.MDH', ['--require-bone', 'BIP01'], 'nodes', 34],
    ['TEXTURES/_COMPILED/VIS_756140-C.TEX', [], 'width', 8],
  ];
  for (const [file, args, key, expected] of cases) {
    const { stdout } = await run(process.execPath, [
      CLI,
      'offline',
      'inspect',
      join(fixture, file),
      ...args,
    ]);
    const report = JSON.parse(stdout);
    assert.equal(report.status, 'PASS', file);
    assert.equal(report.coverage, 'static-only');
    assert.match(report.sha256, /^[0-9a-f]{64}$/);
    assert.equal(report.facts[key], expected, file);
  }
  await assert.rejects(
    run(process.execPath, [
      CLI,
      'offline',
      'inspect',
      join(fixture, cases[0][0]),
      '--require-vob',
      'ABSENT_VOB_123',
    ]),
    (e) => {
      assert.equal(e.code, 1);
      const report = JSON.parse(e.stdout);
      assert.equal(report.status, 'FAIL');
      assert.equal(report.checks.at(-1).actual, 0);
      return true;
    },
  );
});
