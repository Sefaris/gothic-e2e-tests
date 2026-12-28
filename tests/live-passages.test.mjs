import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';

const first = { name: 'START', node: 1, pos: [0, 0, 0] };
const dest = { name: 'GATE', node: 2, pos: [0, 0, 600] };
const bypass = { name: 'WEST', node: 3, pos: [-350, 0, 180] };
const wall = { kind: 'wall', point: [25, 80, 74], distance: 74 };
const angles = [0, 30, -30, 60, -60, 90, -90];
async function setup(t) {
  let time = 5000;
  t.mock.method(performance, 'now', () => time);
  const hero = { hp: 40, x: 0, y: 0, z: 0, animations: [] };
  const state = { hero, frame: 1, world: 'WORLD' };
  const commands = [];
  const env = {
    front: wall,
    free: [30, -30, 60, -60, 90, -90],
    alternate: [first, bypass, dest],
    door: null,
  };
  const request = async (command) => {
    commands.push(command);
    if (command.startsWith('sense route ')) return { available: true, points: [first, dest] };
    if (command.startsWith('sense passage ')) {
      const fan = command.split(' ')[5] === '1';
      return {
        radius: 24,
        directions: (fan ? angles : [0]).map((angle) => ({
          angle,
          obstacle: angle ? (env.free.includes(angle) ? null : wall) : env.front,
        })),
      };
    }
    if (command.startsWith('sense replan '))
      return {
        available: env.alternate.length > 0,
        points: env.alternate,
        reason: 'No traversable WayNet route',
      };
    if (command.startsWith('sense barrier ')) return env.door;
    return { ...state, frame: ++state.frame };
  };
  const control = new LiveControl(
    { maneuvers: true, passages: true, perception: true, gameActions: true },
    request,
    '.',
    [],
  );
  const tick = async (ms = 100) => {
    time += ms;
    await control.frame('state');
    await control.tick();
    return control.execute('action status');
  };
  await tick();
  return { commands, hero, state, env, tick, send: (c) => control.execute(c) };
}

test('probe the entire approach, try three different measured directions then follow A*', async (t) => {
  const { commands, hero, env, tick, send } = await setup(t);
  await send('navigate waypoint GATE');
  for (let i = 0; i < 3; i++) {
    const job = await tick(500);
    assert.equal(job.status, 'running');
    assert.deepEqual(job.navigation.attempts, [30, -30, 60].slice(0, i + 1));
  }
  assert.ok(commands.some((c) => /^sense passage 0 1000 [5-6]\d\d 0 0$/.test(c)));
  const rerouted = await tick(500);
  assert.equal(commands.at(-1), 'sense replan 1 2 1:2');
  assert.deepEqual(rerouted.navigation.alternativeRoute, ['START', 'WEST', 'GATE']);
  assert.equal(rerouted.moving, false);
  env.front = null;
  assert.equal((await tick()).waypoint, 'WEST');
  hero.x = -350;
  hero.z = 180;
  assert.equal((await tick()).waypoint, 'GATE');
  hero.x = 0;
  hero.z = 600;
  const finished = await tick();
  assert.equal(finished.status, 'completed');
  assert.equal(finished.diversions.length, 1);
  assert.equal(commands.at(-1), 'keyup ACTION_FORWARD');
});

test('stall probes six angles, uses only a clear direction and never repeats it', async (t) => {
  const { commands, env, tick, send } = await setup(t);
  env.front = null;
  env.free = [-90];
  env.alternate = [];
  await send('navigate waypoint GATE');
  await tick();
  const stalled = await tick(1600);
  assert.deepEqual(stalled.navigation.availableDirections, [-90]);
  assert.deepEqual(stalled.navigation.attempts, [-90]);
  assert.ok(commands.includes('face -500 0'));
  await tick(450);
  const job = await tick(1600);
  assert.equal(job.status, 'blocked');
  assert.equal(job.navigation.collision, null);
  assert.equal(job.navigation.distanceToGoal, 600);
  assert.deepEqual(job.navigation.edge, { from: 'START', to: 'GATE' });
  assert.equal(job.navigation.alternativeRoute, null);
  assert.equal(job.moving, false);
});

test('blocked doors are never opened, their state invalidates a cut before expiry', async (t) => {
  const { commands, env, tick, send } = await setup(t);
  env.front = env.door = {
    ...wall,
    id: 'mob:2',
    kind: 'door',
    locked: true,
    state: 0,
    canInteract: false,
  };
  env.alternate = [];
  await send('navigate waypoint GATE');
  const job = await tick();
  assert.equal(job.status, 'blocked');
  assert.equal(job.navigation.obstacle.locked, true);
  assert.deepEqual(job.navigation.collision, wall.point);
  assert.equal((await send('route to GATE')).available, false);
  env.door = { ...env.door, locked: false, state: 1 };
  assert.equal((await send('route to GATE')).available, true);
  assert.equal(commands.filter((c) => c.startsWith('sense barrier')).length, 2);
  assert.ok(!commands.some((c) => /^(key|face|goto|place|interact)/.test(c)));
});

test('cuts expire and are isolated across worlds and load sessions', async (t) => {
  const { env, state, tick, send } = await setup(t);
  env.free = [];
  env.alternate = [];
  for (const reset of ['time', 'world']) {
    await send('navigate waypoint GATE');
    assert.equal((await tick()).status, 'blocked');
    assert.equal((await send('route to GATE')).available, false);
    if (reset === 'world') state.world = 'OTHER';
    await tick(reset === 'time' ? 31000 : 100);
    assert.equal((await send('route to GATE')).available, true);
  }
});

test('no automatic private entry or input when all passages are blocked', async (t) => {
  const { commands, env, tick, send } = await setup(t);
  env.front = { ...wall, kind: 'private', access: { sector: 'FORGE' } };
  env.alternate = [];
  await send(
    'sequence ' +
      JSON.stringify({ steps: [{ do: 'navigate waypoint GATE' }, { do: 'attack 200' }] }),
  );
  const job = await tick();
  assert.equal(job.status, 'blocked');
  assert.match(job.reason, /FORGE/);
  assert.equal(job.sequence.reports.length, 1);
  assert.equal(job.sequence.reports[0].result.navigation.obstacle.kind, 'private');
  assert.ok(!commands.some((c) => c.startsWith('key')));
});

test('closed gate stays excluded on an unknown reading and an open mover clears it', async (t) => {
  const { commands, env, tick, send } = await setup(t);
  env.front = { ...wall, id: 'gate:2', kind: 'closed-gate', locked: false, state: 2 };
  env.alternate = [];
  await send('navigate waypoint GATE');
  const original = await tick();
  assert.equal(original.status, 'blocked');
  assert.deepEqual(original.navigation.attempts, []);
  assert.equal((await send('route to GATE')).available, false);
  await send('navigate waypoint GATE');
  const second = await tick();
  assert.equal(second.status, 'blocked');
  assert.deepEqual(second.navigation.edge, original.navigation.edge);
  assert.equal(commands.filter((c) => c.startsWith('sense passage')).length, 2);
  env.door = { ...env.front, kind: 'mover', state: 0 };
  assert.equal((await send('route to GATE')).available, true);
});

test('directed route previews avoid the same edge both ways and leave the plan unchanged', async (t) => {
  const { send, commands } = await setup(t);
  const original = await send('route to GATE');
  const result = await send('route to GATE avoid=gate:start');
  assert.deepEqual(result.points, [first, bypass, dest]);
  assert.equal(commands.at(-1), 'sense replan 1 2 1:2');
  assert.deepEqual(await send('route to GATE'), original);
  await assert.rejects(send('route to GATE avoid=GATE:WEST'), /not on the current route/);
  await assert.rejects(send('route to GATE avoid=GATE:START:WEST'), /Expected avoid/);
});

test('NPC blocks expire early, so movement can resume after the crowd clears', async (t) => {
  const { env, tick, send } = await setup(t);
  env.front = { ...wall, kind: 'npc', id: 'npc:5' };
  env.free = [];
  env.alternate = [];
  await send('navigate waypoint GATE');
  assert.equal((await tick()).status, 'blocked');
  await tick(3000);
  assert.equal((await send('route to GATE')).available, false);
  await tick(600);
  assert.equal((await send('route to GATE')).available, true);
});

test('unsafe support, steps and occupied VOBs block input if no detour is clear', async (t) => {
  const { commands, env, tick, send } = await setup(t);
  env.free = [];
  env.alternate = [];
  for (const kind of ['step', 'slope', 'cliff', 'occupied-vob']) {
    env.front = { ...wall, kind };
    await send('navigate waypoint GATE');
    const job = await tick();
    assert.equal(job.status, 'blocked');
    assert.equal(job.navigation.obstacle.kind, kind);
    assert.deepEqual(job.navigation.availableDirections, []);
    assert.equal(job.navigation.alternativeRoute, null);
    await tick(31000);
  }
  assert.ok(!commands.some((c) => c.startsWith('keydown')));
});

test('standalone passage preview is read only and bounded', async (t) => {
  const { send, commands } = await setup(t);
  const result = await send('passage 300');
  assert.equal(result.directions.length, 7);
  assert.equal(commands.at(-1), 'sense passage 0 0 300 1 0');
  assert.equal((await send('passage 1500')).forwardRange, 1500);
  assert.equal(commands.at(-1), 'sense passage 0 0 1500 1 0');
  await assert.rejects(send('passage 1501'));
});
