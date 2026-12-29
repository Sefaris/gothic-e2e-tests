import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LiveControl } from '../src/live/control.ts';
import { TransportTrace } from '../src/transport/trace.ts';
import { runLive } from '../src/live/owner.ts';

async function fixture(flags = {}, trace) {
  const calls = [];
  const state = {
    world: 'WORLD',
    frame: 1,
    stateGeneration: 7,
    physicalMouseActive: false,
    hero: { hp: 30, guild: 2, xp: 4, level: 1, x: 0, y: 0, z: 0, animations: [] },
  };
  const env = { mismatch: false, stale: false, refuse: false };
  const request = async (c) => {
    calls.push(c);
    if (c === 'releasekeys' || c.startsWith('commandcard ') || c.startsWith('face ')) return true;
    if (c.startsWith('sense physicalmouse ')) {
      if (c.endsWith('on') && env.refuse) throw Error('foreground');
      if (!c.endsWith('status')) state.physicalMouseActive = c.endsWith('on');
      return { physicalMouseActive: state.physicalMouseActive };
    }
    if (c === 'sense journal all') return [];
    if (c === 'load 2') {
      if (!env.stale) state.stateGeneration++;
      if (env.mismatch) state.hero.hp--;
    }
    if (c.startsWith('sense route '))
      return { available: true, points: [{ name: 'GATE', node: 1, pos: [0, 0, 500] }] };
    if (c.startsWith('sense ray ')) return { hit: false, floor: 0 };
    state.frame++;
    return structuredClone(state);
  };
  const control = new LiveControl(
    {
      id: 's',
      headed: true,
      policy: 'fair',
      perception: true,
      gameActions: true,
      maneuvers: true,
      dialogReceipts: true,
      ...flags,
    },
    trace ? (c) => trace.run('bridge', c, () => request(c)) : request,
    '.',
    [],
    undefined,
    trace,
  );
  await control.frame('newgame');
  return { control, calls, state, env, send: (c) => control.execute(c) };
}

test('mouse handoff is opt-in, releases inputs, keeps IPC and suspends on lost focus', async () => {
  for (const flags of [{}, { physicalMouse: true, headed: false }]) {
    const f = await fixture(flags);
    await assert.rejects(f.send('mouse physical on'), /allow-physical/);
    assert.deepEqual(f.calls, ['newgame']);
  }
  const { control, send, calls, state } = await fixture({ physicalMouse: true });
  await send('move forward 1000');
  const first = control.state.actionId;
  assert.deepEqual(await send('mouse physical on'), { mode: 'active', physicalMouseActive: true });
  assert.equal(control.actionStatus(first).status, 'cancelled');
  assert.deepEqual(calls.slice(-2), ['releasekeys', 'sense physicalmouse on']);
  for (const cmd of [
    'mouse click Left',
    'mouse move 10 20',
    'attack',
    'sequence {}',
    'press Enter',
    'move forward 200',
    'checkpoint load 2',
  ])
    await assert.rejects(send(cmd), /handoff/);
  assert.equal((await send('mouse physical status')).mode, 'active');
  await control.frame('advance 1');
  assert.equal(control.state.mouseHandoff, 'active');
  state.physicalMouseActive = false;
  await control.frame('advance 1');
  assert.equal(control.state.mouseHandoff, 'suspended');
  await assert.rejects(send('move forward 200'), /handoff/);
  await send('stop');
  assert.equal(control.state.mouseHandoff, 'off');
  await send('move forward 100');
  assert.notEqual(control.state.actionId, first);
  await send('mouse physical on');
  assert.equal((await send('mouse physical off')).physicalMouseActive, false);
  assert.equal(control.state.session.id, 's');
});

test('refused physical device remains suspended until acknowledged off', async () => {
  const { env, control, send } = await fixture({ physicalMouse: true });
  env.refuse = true;
  await assert.rejects(send('mouse physical on'), /foreground/);
  assert.equal(control.state.mouseHandoff, 'suspended');
  await assert.rejects(send('attack'), /handoff/);
  await send('mouse physical off');
  assert.equal(control.state.mouseHandoff, 'off');
});

test('regular checkpoint replay is pinned to this session and detects stale generations and restore mismatch', async () => {
  const { send, env, calls, control } = await fixture();
  const { checkpointId } = await send('checkpoint save 2');
  assert.match(checkpointId, /^[\da-f-]{36}$/);
  const command = 'checkpoint load 2 receipt=' + checkpointId;
  const other = await fixture();
  await other.send('checkpoint save 2');
  await assert.rejects(other.send(command), /checkpoint receipt/);
  assert(!other.calls.includes('load 2'));
  await assert.rejects(send(command + 'a'), /checkpoint receipt/);
  assert(!calls.includes('load 2'));
  const first = await send(command);
  assert.equal(first.restored, true);
  assert.equal(first.generationChanged, true);
  assert.equal(first.observation.sessionId, 's');
  const replay = await send(command);
  assert.equal(replay.checkpointId, checkpointId);
  assert.notEqual(first.replayId, replay.replayId);
  assert.equal(replay.previousGeneration, first.observation.stateGeneration);
  env.stale = true;
  assert.equal((await send(command)).restored, false);
  assert.equal(control.checkpointStatus.status, 'mismatch');
  env.stale = false;
  env.mismatch = true;
  assert.equal((await send(command)).hpDelta, -1);
  assert.equal(control.checkpointStatus.restored, false);
  assert.equal(calls.filter((x) => x.startsWith('sense checkpoint')).length, 1);
});

test('unsupported live options reject before launch and before world load', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gate-test-'));
  const old = process.env.GOTHIC_TEST_LIVE_DIR;
  process.env.GOTHIC_TEST_LIVE_DIR = join(dir, 'ipc');
  t.after(async () => {
    if (old === undefined) delete process.env.GOTHIC_TEST_LIVE_DIR;
    else process.env.GOTHIC_TEST_LIVE_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const calls = [];
  const start = async () => ({
    live: { localWaypoints: true },
    request: async (c) => calls.push(c),
    close: async () => {},
  });
  const run = (options) =>
    runLive(
      'gates',
      { game: dir, out: dir, sync: '', gameLanguage: 'en', profile: 'fake.ini', ...options },
      new AbortController().signal,
      () => assert.fail(),
      start,
    );
  await assert.rejects(run({ policy: 'assisted', fairMotor: true }), /fair Live/);
  await assert.rejects(run({ allowPhysicalMouse: true, headed: false }), /headed/);
  await assert.rejects(run({ allowPhysicalMouse: true, headed: true }), /Update GothicTest/);
  await assert.rejects(run({ fairMotor: true }), /Update GothicTest/);
  assert.deepEqual(calls, []);
});

test('navigation emits one card with a final update, bounded detail and paired input trace', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'navigation-log-'));
  const file = join(dir, 'log.jsonl');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const trace = new TransportTrace({ file, alias: 'owner', session: 's', mode: 'summary' });
  const { send, control, calls } = await fixture(
    { policy: 'assisted', showCommands: true, navigationCards: true },
    trace,
  );
  const action = await send('navigate waypoint GATE');
  await control.tick();
  await send('stop');
  assert.equal(control.actionStatus(action.actionId).status, 'cancelled');
  await trace.close();
  const cards = calls.filter((x) => x.startsWith('commandcard '));
  assert.equal(cards.length, 3);
  assert.match(cards[0], /^commandcard @nav navigate /);
  assert.match(cards[1], /^commandcard @end navigate cancelled 1 turns 1 stops /);
  assert.equal(cards[2], 'commandcard stop');
  const rows = (await readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);
  const motion = rows.filter((r) => r.source === 'navigation');
  assert.deepEqual(
    motion.map((r) => r.event),
    ['begin', 'step', 'end'],
  );
  assert(motion.every((r) => r.actionId === action.actionId));
  const down = rows.filter((r) => r.command === 'keydown ACTION_FORWARD');
  assert.equal(down.length, 2);
  assert(down.every((r) => r.activeActionId === action.actionId));
  assert.equal(motion.at(-1).summary.stops, 1);
});

test('raw fair trace never retains unfiltered bridge replies or freeform plan text', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'fair-log-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'log.jsonl');
  const trace = new TransportTrace({
    file,
    alias: 'bot',
    session: 'test',
    mode: 'raw',
    fair: true,
  });
  await trace.run('bridge', 'sense forward npc 600 90 12 0', async () => ({
    nearby: [{ name: 'GHOST_123', instance: 'SECRET_MOB' }],
  }));
  await trace.run('client', '   sequence {"name":"personal plan"}', async () => true);
  await trace.run('client', '   type personal text', async () => true);
  await trace.close();
  const raw = await readFile(file, 'utf8');
  assert.doesNotMatch(raw, /GHOST_123|SECRET_MOB|personal/);
  assert.match(raw, /withheld-before-fair-filter/);
});
