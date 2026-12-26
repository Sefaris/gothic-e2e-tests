import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Game } from '../src/index.ts';
import { execute } from '../src/execution/suite.ts';
import { serve } from '../src/studio/server.ts';

const bytes = Buffer.from('fake movie');

async function setup(t, overrides = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'GothicVideo-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const report = { tests: [], run: 1 };
  const calls = [];
  let clip, rate, audio, audioOnly;
  const session = {
    async request(cmd) {
      calls.push(cmd);
      if (cmd.startsWith('startvideo ')) {
        const [, stem, fps, option] = cmd.split(' ');
        audioOnly = option === 'audio-only';
        audio = option === 'audio' || audioOnly;
        clip = join(folder, stem + (audioOnly ? '.m4a' : '.mp4'));
        rate = Number(fps);
        return true;
      }
      if (cmd === 'stopvideo') {
        await writeFile(clip, bytes);
        if (audioOnly)
          return { width: 0, height: 0, video: false, audio: true, fps: rate, frames: rate * 2 };
        return { width: 1920, height: 1080, fps: rate, frames: rate * 2, ...(audio && { audio }) };
      }
      if (cmd === 'shot') return Buffer.from('screenshot');
      if (cmd.startsWith('loadframes ')) {
        const targets = cmd.split(' ')[2];
        const percentages =
          targets === '-' ? [] : targets.split(',').map((p) => Math.min(98, Number(p)));
        return { state: { world: 'WORLD', frame: 3 }, percentages, draws: 19 };
      }
      if (cmd.startsWith('loadshot ')) return Buffer.from(cmd);
      return { world: 'WORLD', frame: 1 };
    },
    async close() {
      calls.push('close');
    },
  };
  const run = (fn) =>
    execute(
      { name: 'clip', fn },
      report,
      { url: import.meta.url, folder, screenshots: 'off', ...overrides },
      async () => session,
    );
  return { folder, calls, report, session, run };
}

test('newGame and load report real loading percentages and keep the ready state', async (t) => {
  const { run, calls, folder } = await setup(t, { screenshots: 'manual', slot: 7 });
  const result = await run(async ({ game }) => {
    const ready = await game.newGame({ loadingScreenshots: true });
    assert.equal(ready, game.current);
    assert.equal(ready.frame, 3);
    const shots = game.loadingScreenshots;
    assert.deepEqual(
      shots.map(({ target, percent }) => [target, percent]),
      [
        [0, 0],
        [50, 50],
        [100, 98],
      ],
    );
    for (const [i, shot] of shots.entries())
      assert.equal(await readFile(join(folder, shot.image), 'utf8'), 'loadshot ' + i);
    await game.load({ loadingScreenshots: [30, 70] });
    assert.deepEqual(
      game.loadingScreenshots.map((s) => s.target),
      [30, 70],
    );
    assert.equal(shots.length, 3);
    await game.load(1);
    assert.deepEqual(game.loadingScreenshots, []);
  });
  assert.equal(result.status, 'passed', result.error);
  assert.deepEqual(calls, [
    'loadframes 0 0,50,100',
    'loadshot 0',
    'loadshot 1',
    'loadshot 2',
    'loadframes 7 30,70',
    'loadshot 0',
    'loadshot 1',
    'load 1',
    'close',
  ]);
  assert.match(result.steps[3].image, /100-at-98/);
  assert.equal(result.steps[3].state, undefined);
});

test('loading video is opt-in and screenshot policy applies to the loading PNGs only', async (t) => {
  for (const screenshots of ['manual', 'all', 'off', 'failure']) {
    const { run, calls } = await setup(t, { screenshots });
    const enabled = screenshots === 'manual' || screenshots === 'all';
    const result = await run(async ({ game }) => {
      await game.startVideo('Load');
      await game.load(3, { loadingScreenshots: [50], recordLoading: true });
      assert.equal(game.loadingScreenshots.length, enabled ? 1 : 0);
      await game.stopVideo();
      await game.newGame({ loadingScreenshots: true });
    });
    assert.equal(result.status, 'passed', result.error);
    assert.ok(calls.includes('loadframes 3 ' + (enabled ? '50' : '-') + ' video'));
    assert.ok(calls.includes(enabled ? 'loadframes 0 0,50,100' : 'newgame'));
    assert.equal(calls.filter((s) => s.startsWith('loadshot ')).length, enabled ? 4 : 0);
  }
});

test('invalid capture requests never load a world and an old bridge cannot substitute gameplay', async (t) => {
  const game = new Game(
    async () => {
      throw Error('unexpected command');
    },
    (_, perform) => perform(),
  );
  for (const loadingScreenshots of [
    [],
    [101],
    [-1],
    [1.5],
    [1, 1],
    [10, 5],
    Array(9).fill(1),
    [0, undefined, 50],
    Array(3),
    null,
    'true',
  ])
    assert.throws(() => game.newGame({ loadingScreenshots }), RangeError);
  assert.throws(() => game.load(2, { recordLoading: 'true' }), TypeError);
  const { run, session } = await setup(t, { screenshots: 'manual' });
  session.request = async () => {
    throw Error('Too many arguments');
  };
  const result = await run(async ({ game }) =>
    game.newGame({ loadingScreenshots: true, recordLoading: true }),
  );
  assert.equal(result.status, 'failed');
  assert.match(result.error, /Update GothicTest.dll.*loading screen/);
  for (const response of [
    { frame: 4 },
    { state: {}, percentages: [0, 50] },
    { state: {}, percentages: [0, 50, 120] },
  ]) {
    const broken = new Game(
      async () => response,
      (_, perform) => perform(),
    );
    await assert.rejects(broken.newGame({ loadingScreenshots: true }));
    assert.equal(broken.current, undefined);
  }
});

test('named clips work with PNG capture disabled, before load and across multiple commands', async (t) => {
  const { run, calls } = await setup(t);
  const result = await run(async ({ game }) => {
    await game.startVideo('../Harbor 1');
    await game.newGame();
    await game.advance(80);
    assert.equal(await game.stopVideo(), '1-001--Harbor-1.mp4');
    await game.startVideo('../Harbor 1', { fps: 40 });
    await game.advance(80);
    assert.equal(await game.stopVideo(), '1-005--Harbor-1.mp4');
  });
  assert.equal(result.status, 'passed', result.error);
  assert.deepEqual(calls, [
    'startvideo 1-001--Harbor-1 60',
    'newgame',
    'advance 80',
    'stopvideo',
    'startvideo 1-005--Harbor-1 40',
    'advance 80',
    'stopvideo',
    'close',
  ]);
  assert.equal(result.steps[3].video, '1-001--Harbor-1.mp4');
  assert.equal(result.steps[3].videoInfo.frames, 120);
  assert.equal(result.steps[6].videoInfo.fps, 40);
  assert.equal(result.steps[6].videoInfo.audio, false);
});

test('audio is opt-in per clip at either rate, including cleanup and pre-load starts', async (t) => {
  const { run, calls } = await setup(t, { headed: true });
  const result = await run(async ({ game }) => {
    await game.startVideo('Opening', { audio: true });
    await game.newGame();
    await game.advance(80);
    await game.stopVideo();
    await game.startVideo('Quiet', { audio: false });
    await game.advance(80);
    await game.stopVideo();
    await game.startVideo('Steps', { audio: true, fps: 40 });
    await game.advance(80);
  });
  assert.equal(result.status, 'passed', result.error);
  assert.deepEqual(
    calls.filter((cmd) => cmd.startsWith('startvideo')),
    [
      'startvideo 1-001-Opening 60 audio',
      'startvideo 1-005-Quiet 60',
      'startvideo 1-008-Steps 40 audio',
    ],
  );
  assert.deepEqual(
    result.steps.filter((step) => step.video).map((step) => step.videoInfo.audio),
    [true, false, true],
  );
});

test('hidden audio is independent of the picture and Studio serves only recorded M4As', async (t) => {
  const { run, calls, folder, report } = await setup(t, { headed: false, headlessAudio: true });
  const result = await run(async ({ game }) => {
    await game.newGame();
    await game.startVideo('Voice', { video: false, fps: 40 });
    await game.advance(80);
    assert.match(await game.stopVideo(), /-Voice\.m4a$/);
    await game.startVideo('Both', { audio: true });
    await game.advance(80);
  });
  assert.equal(result.status, 'passed', result.error);
  assert.deepEqual(
    calls.filter((c) => c.startsWith('startvideo')),
    ['startvideo 1-002-Voice 40 audio-only', 'startvideo 1-005-Both 60 audio'],
  );
  const step = result.steps.find((s) => s.video);
  assert.deepEqual(step.videoInfo, {
    audio: true,
    video: false,
    width: 0,
    height: 0,
    fps: 40,
    frames: 80,
  });
  assert.match(result.steps.at(-1).video, /-Both\.mp4$/);
  const panel = await serve({ folder, report, archives: new Map() });
  t.after(panel.close);
  const url = panel.url + 'runs/1/';
  const response = await fetch(url + step.video, { headers: { Range: 'bytes=0-3' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-type'), 'audio/mp4');
  assert.equal(await response.text(), 'fake');
  assert.equal((await fetch(url + '1-002-private.m4a')).status, 404);
});

test('audio rejects a muted session, an old bridge or a missing track', async (t) => {
  const record = async ({ game }) => {
    await game.startVideo('Sound', { audio: true });
    await game.newGame();
    await game.advance(80);
    await game.stopVideo();
  };
  const hidden = await setup(t, { headed: false });
  assert.match((await hidden.run(record)).error, /--headed/);
  assert.deepEqual(hidden.calls, ['close']);
  const { run, session } = await setup(t, { headed: true });
  const request = session.request;
  session.request = async () => {
    throw Error('Expected startvideo NAME 40|60');
  };
  assert.match((await run(record)).error, /Update GothicTest.dll.*audio/);
  session.request = async (cmd) =>
    cmd === 'stopvideo' ? { width: 640, height: 480, fps: 60, frames: 120 } : request(cmd);
  const missing = await run(record);
  assert.match(missing.error, /audio track/);
  assert.equal(missing.steps.at(-1).video, undefined);
});

test('test cleanup saves a failed step with both its screenshot and video', async (t) => {
  const { run, calls } = await setup(t, { screenshots: 'failure' });
  const result = await run(async ({ game }) => {
    await game.load();
    await game.startVideo();
    await game.advance(2);
    throw Error('route interrupted');
  });
  assert.equal(result.status, 'failed');
  assert.match(result.error, /route interrupted/);
  assert.deepEqual(calls.slice(-3), ['shot', 'stopvideo', 'close']);
  assert.equal(result.steps.at(-1).video, '1-002-video.mp4');
  assert.ok(result.steps.at(-1).image);
});

test('invalid starts, duplicate starts, missing stops and old DLLs fail explicitly', async (t) => {
  const { run, calls, session } = await setup(t);
  const game = new Game(session.request, (_, perform) => perform());
  assert.throws(() => game.startVideo('bad', { fps: 30 }), /fps/);
  assert.throws(() => game.startVideo('bad', { audio: 'true' }), /audio/);
  assert.throws(() => game.startVideo('bad', { video: false, audio: false }), /video or audio/);
  assert.throws(() => game.startVideo('bad', { video: 'true' }), /video/);
  assert.throws(() => game.startVideo(' '), /name/);
  const missing = await run(({ game }) => game.stopVideo());
  assert.match(missing.error, /game.startVideo/);
  const duplicate = await run(async ({ game }) => {
    await game.newGame();
    await game.startVideo();
    await game.advance(1);
    await game.startVideo();
  });
  assert.match(duplicate.error, /already active/);
  assert.equal(calls.filter((cmd) => cmd === 'stopvideo').length, 1);
  for (const reason of ['Unknown command', 'Unexpected argument']) {
    session.request = async () => {
      throw Error(reason);
    };
    const old = await run(({ game }) => game.startVideo());
    assert.match(old.error, /Update GothicTest.dll/);
  }
});

test('an encoder failure preserves the scenario error without linking a missing clip', async (t) => {
  const { run, session } = await setup(t);
  const request = session.request;
  session.request = async (cmd) => (cmd === 'stopvideo' ? {} : request(cmd));
  const result = await run(async ({ game }) => {
    await game.startVideo();
    await game.load();
    throw Error('test failed');
  });
  assert.match(result.error, /test failed/);
  assert.match(result.error, /Invalid video response/);
  assert.equal(result.steps.at(-1).video, undefined);
});

test('Studio streams only reported MP4s and supports seeking in active and archived runs', async (t) => {
  const { folder, report, run } = await setup(t);
  const result = await run(async ({ game }) => {
    await game.load();
    await game.startVideo();
    await game.advance(80);
  });
  assert.equal(result.status, 'passed', result.error);
  const { video } = result.steps.at(-1);
  const archives = new Map();
  const panel = await serve({ folder, report, archives });
  t.after(panel.close);
  const url = panel.url + 'runs/1/' + video;
  const all = await fetch(url);
  assert.equal(all.headers.get('content-type'), 'video/mp4');
  assert.equal(await all.text(), bytes.toString());
  archives.set(1, { folder, media: new Set([video]) });
  report.run = 2;
  report.tests = [];
  const seek = (range) => fetch(url, { headers: { Range: 'bytes=' + range } });
  const part = await seek('2-4');
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 2-4/10');
  assert.equal(await part.text(), 'ke ');
  assert.equal(await (await seek('-5')).text(), 'movie');
  assert.equal((await seek('10-')).status, 416);
  assert.equal((await fetch(panel.url + 'runs/2/' + video)).status, 404);
  await writeFile(join(folder, '1-002-private.mp4'), bytes);
  assert.equal((await fetch(panel.url + 'runs/1/1-002-private.mp4')).status, 404);
});
