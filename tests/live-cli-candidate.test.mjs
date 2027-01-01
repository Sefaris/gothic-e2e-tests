import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runLive } from '../src/live/owner.ts';
const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/run.ts', import.meta.url));
test('real CLI processes share one fair mock owner across physical handoff, geometry and replay', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'candidate-live-'));
  const env = process.env.GOTHIC_TEST_LIVE_DIR;
  process.env.GOTHIC_TEST_LIVE_DIR = join(dir, 'ipc');
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  let active = false,
    frame = 0,
    generation = 8;
  const calls = [];
  const stack = { instance: 'APPLE', amount: 2 };
  let taken = false,
    generic = false,
    panel = true;
  const slots = [1, 2].map((slot) => ({ slot, occupied: false, consistent: true, revision: null }));
  const main = runLive(
    'owner',
    {
      game: dir,
      out: dir,
      profile: 'Test.ini',
      sync: '',
      newGame: true,
      gameLanguage: 'en',
      headed: true,
      policy: 'fair',
      fairMotor: true,
      allowPhysicalMouse: true,
      traceMode: 'raw',
    },
    controller.signal,
    ready.resolve,
    async (opts) => {
      assert(opts.allowPhysicalMouse && opts.headed && opts.live);
      return {
        live: {
          pid: 41,
          window: 1,
          gameActions: true,
          maneuvers: true,
          passages: true,
          localWaypoints: true,
          combatEvents: true,
          physicalMouse: true,
          playerActions: true,
          lootSource: 1,
          worldView: 1,
          publicModal: 1,
          liveShot: true,
          dialogReceipts: true,
          debugOverlay: true,
          saveSlots: true,
          localGeometry: true,
          perception: true,
        },
        request: async (c) =>
          opts.transportTrace.run('bridge', c, async () => {
            calls.push(c);
            if (c === 'releasekeys') return true;
            if (c === 'saveslots') return slots;
            if (c === 'shot') return Buffer.from('mock-image');
            if (c === 'sense loot 1')
              return {
                tick: frame,
                stateGeneration: generation,
                paneRevision: generic ? 2 : 1,
                ...(taken
                  ? { kind: 'closed', source: null }
                  : {
                      kind: 'container',
                      source: generic ? null : { type: 'container', runtimeId: 'mob:3' },
                      active: true,
                      selected: 'APPLE',
                      items: [stack],
                    }),
              };
            if (c === 'sense inventory')
              return Array.from({ length: Number(taken) + Number(generic) }, () => stack);
            if (c === 'overlay set tag 100 0 0 FFFFFF Łuk') return true;
            if (c === 'sense geometry 150')
              return {
                range: 150,
                world: 'WORLD',
                tick: frame,
                stateGeneration: generation,
                radius: 22,
                height: 180,
                step: 25,
                directions: Array.from({ length: 12 }, (_, i) => ({
                  angle: i * 30,
                  distance: 150,
                  obstacle: null,
                  floor: 5,
                  endFloor: 5,
                  sector: 'UNSEEN_GARDEN',
                })),
              };
            if (c.startsWith('sense physicalmouse ')) {
              if (!c.endsWith('status')) active = c.endsWith('on');
              return { physicalMouseActive: active };
            }
            if (c === 'sense journal all') return [];
            if (c === 'load 2' || c === 'newgame') generation++;
            else if (c === 'key ESCAPE 1') panel = false;
            else if (c === 'key ACTION_USE 1') taken = true;
            else if (c.startsWith('sense checkpoint 2')) {
              assert.equal(
                c,
                slots[1].occupied ? 'sense checkpoint 2 overwrite' : 'sense checkpoint 2',
              );
              slots[1] = { slot: 2, occupied: true, consistent: true, revision: String(frame) };
            } else assert.equal(c, 'advance 1');
            return {
              ...(c.startsWith('sense checkpoint') && { savedSlot: slots[1] }),
              world: 'WORLD',
              frame: ++frame,
              stateGeneration: generation,
              physicalMouseActive: active,
              worldView: { paused: false, showPlayerStatus: !panel },
              publicModal: panel
                ? { tick: frame, stateGeneration: generation, backKey: 'esc' }
                : null,
              hero: { hp: 30, guild: 2, xp: 4, level: 1, x: 0, y: 0, z: 0, animations: [] },
            };
          }),
        close: async () => {},
      };
    },
  );
  t.after(async () => {
    controller.abort();
    await main;
    if (env === undefined) delete process.env.GOTHIC_TEST_LIVE_DIR;
    else process.env.GOTHIC_TEST_LIVE_DIR = env;
    await rm(dir, { recursive: true, force: true });
  });
  const info = await Promise.race([
    ready.promise,
    main.then(() => assert.fail('Owner stopped before handshake')),
  ]);
  const send = async (...cmd) =>
    JSON.parse(
      (
        await exec(process.execPath, [cli, 'send', 'owner', ...cmd], {
          cwd: dir,
          windowsHide: true,
          timeout: 12000,
        })
      ).stdout,
    );
  const capabilities = await send('info');
  assert.equal(capabilities.id, info.id);
  for (const key of ['fairMotor', 'combatPreContact', 'localGeometry', 'physicalMouse'])
    assert.equal(capabilities[key], true, key);
  assert.equal(capabilities.lootSource, 1);
  assert.equal(capabilities.worldView, 1);
  assert.equal(capabilities.publicModal, 1);
  assert.equal(capabilities.liveShot, true);
  assert.deepEqual(await send('actions'), ['get_state', 'shot', 'observe', 'press esc']);
  const diagnostic = await send('observe');
  assert.equal(diagnostic.reason, 'public-modal');
  assert.equal(diagnostic.publicModal.tick, diagnostic.tick);
  assert.equal(await readFile((await send('shot')).file, 'utf8'), 'mock-image');
  assert(!calls.some((c) => c.startsWith('key ')));
  const released = await send('press', 'esc');
  assert.equal(released.publicModal, null);
  assert.equal(released.closed, undefined);
  const pane = await send('loot', 'state');
  assert.equal(pane.source.runtimeId, 'mob:3');
  const receipt = await send(
    'loot',
    'take',
    'APPLE',
    'source=mob:3',
    'generation=' + pane.stateGeneration,
  );
  assert.equal(receipt.sourceVerified, true);
  assert.equal(receipt.evidence, 'last-stack-closed');
  assert.ok(receipt.tick > receipt.beforeTick);
  generic = true;
  taken = false;
  const plain = await send('loot', 'take', 'APPLE');
  assert.deepEqual(
    [plain.source, plain.afterSource, plain.sourceVerified, plain.confirmed],
    [null, null, false, true],
  );
  assert.deepEqual(
    [plain.inventoryBefore, plain.inventoryAfter, plain.paneBefore, plain.paneAfter],
    [2, 4, 2, null],
  );
  assert.equal(plain.evidence, 'last-stack-closed');
  const scan = await send('geometry', '150');
  assert.equal(scan.directions.length, 12);
  assert(!JSON.stringify(scan).includes('UNSEEN_GARDEN'));
  const take = await send('mouse', 'physical', 'on');
  assert.equal(take.physicalMouseActive, true);
  assert.equal((await send('get_state')).mouseHandoff, 'active');
  await send('mouse', 'physical', 'off');
  await send('checkpoint', 'save', '2');
  assert.equal((await send('checkpoint', 'slots'))[1].occupied, true);
  const saved = await send('checkpoint', 'save', '2', 'overwrite=true');
  const replay = await send('checkpoint', 'load', '2', 'receipt=' + saved.checkpointId);
  assert.equal(replay.observation.sessionId, info.id);
  assert.equal(replay.generationChanged, true);
  assert.equal(replay.restored, true);
  assert.equal((await send('checkpoint', 'status')).replayId, replay.replayId);
  assert.equal(await send('overlay', 'set', 'tag', 'x=100', 'ttl=0', 'Łuk'), true);
  const fresh = await send('newgame');
  assert.equal(fresh.sessionId, info.id);
  assert.equal((await send('newgame', 'status')).stateHash, fresh.stateHash);
  await send('quit');
  await main;
  assert.equal(active, false);
  assert.equal(calls.filter((c) => c === 'load 2').length, 1);
  assert(!calls.some((c) => /^(face |goto |sense (?:graph|route|replan) |setglobal )/.test(c)));
  const trace = await readFile(info.traceFile, 'utf8');
  assert(!trace.includes('UNSEEN_GARDEN'));
  assert(!trace.includes('Łuk'));
  assert(trace.includes('sense geometry 150'));
});
