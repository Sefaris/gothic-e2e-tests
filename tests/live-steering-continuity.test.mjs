import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SteeringContinuity } from '../src/live/steering-continuity.ts';
import { LiveControl } from '../src/live/control.ts';

const vector = (angle) => ({ x: Math.sin(angle), y: 0, z: Math.cos(angle) });
function helper() {
  const calls = [];
  let held = true;
  let time = 100;
  const state = {
    world: 'WORLD',
    stateGeneration: 1,
    frame: 10,
    sampledAt: time,
    menuOpen: false,
    characterScreenOpen: false,
    consoleOpen: false,
    inventoryOpen: false,
    trade: false,
    dialog: false,
    hero: { x: 0, y: 0, z: 0, direction: vector(0), hp: 80, weaponMode: 0 },
  };
  const env = { risk: true, obstacle: null, timedOut: false, invalid: false, move: 8, turn: 0.16 };
  const driver = {
    state: () => structuredClone(state),
    forwardHeld: () => held,
    now: () => time,
    clearRisk: async () => env.risk,
    request: async (command) => {
      calls.push(command);
      if (env.timedOut) time += 200;
      if (env.invalid) return { directions: [] };
      return { directions: [{ angle: 0, obstacle: env.obstacle }] };
    },
    turn: async (key) => {
      calls.push(key);
      assert.equal(held, true);
      state.frame += 2;
      state.hero.direction = vector(env.turn);
      state.hero.z += env.move;
    },
    stop: async () => {
      calls.push('releasekeys');
      held = false;
    },
  };
  return { calls, driver, state, env, steering: new SteeringContinuity(), held: () => held };
}

test('small correction keeps forward across one pulse and four measured headings; larger and aligned use old path', async () => {
  const h = helper();
  assert.equal(await h.steering.attempt(h.driver, 0.4), 'legacy');
  assert.equal(await h.steering.attempt(h.driver, 0.05), 'legacy');
  assert.deepEqual(h.calls, []);
  assert.equal(await h.steering.attempt(h.driver, 0.18), 'held-turn');
  assert.equal(h.held(), true);
  assert.equal(h.calls.filter((c) => c.startsWith('sense passage')).length, 4);
  assert.equal(h.calls.at(-1), 'ACTION_TURN_RIGHT');
  assert.ok(h.calls.slice(0, 4).every((c) => / 135 0 0$/.test(c)));
});

test('each physical obstruction, stale scan, danger and malformed data stop without a moving turn', async () => {
  for (const kind of ['wall', 'cliff', 'step', 'slope', 'closed-gate', 'npc', 'private']) {
    const h = helper();
    h.env.obstacle = { kind, point: [0, 0, 80], distance: 80 };
    assert.equal(await h.steering.attempt(h.driver, 0.18), 'stopped');
    assert.equal(h.held(), false);
    assert.ok(!h.calls.includes('ACTION_TURN_RIGHT'));
  }
  for (const flag of ['timedOut', 'invalid', 'risk']) {
    const h = helper();
    h.env[flag] = flag !== 'risk';
    if (flag === 'invalid')
      await assert.rejects(h.steering.attempt(h.driver, 0.18), /Missing passage/);
    else assert.equal(await h.steering.attempt(h.driver, 0.18), 'blocked');
    assert.equal(h.calls.at(-1), 'releasekeys');
  }
});

test('post-pulse missing progress, excessive displacement and unexpected turn permanently downgrade experiment', async () => {
  for (const [field, value] of [
    ['turn', 0],
    ['turn', 0.5],
    ['move', 60],
  ]) {
    const h = helper();
    h.env[field] = value;
    assert.equal(await h.steering.attempt(h.driver, 0.18), 'stopped');
    assert.equal(h.held(), false);
    assert.equal(
      await h.steering.attempt({ ...h.driver, forwardHeld: () => true }, 0.18),
      'legacy',
    );
  }
});

test('a measured arc budgets running travel per rendered tick, bounded by two floor probes', async () => {
  for (const [ticks, move, expected] of [
    [2, 60.65, 'held-turn'],
    [1, 60.65, 'stopped'],
    [2, 65, 'stopped'],
    [3, 10, 'stopped'],
  ]) {
    const h = helper();
    h.env.move = move;
    const batched = {
      ...h.driver,
      batchedArc: true,
      request: async (cmd) => {
        assert.equal(cmd, 'sense arc 180');
        return true;
      },
      turn: async (key) => {
        await h.driver.turn(key);
        h.state.frame += ticks - 2;
      },
    };
    assert.equal(await h.steering.attempt(batched, 0.18), expected);
    assert.equal(h.held(), expected === 'held-turn');
  }
});

test('old snapshot, modal and armed locomotion do not enable the experiment', async () => {
  for (const [field, value] of [
    ['stateGeneration', undefined],
    ['menuOpen', true],
    ['characterScreenOpen', true],
  ]) {
    const h = helper();
    h.state[field] = value;
    assert.equal(await h.steering.attempt(h.driver, 0.18), 'legacy');
    assert.deepEqual(h.calls, []);
  }
  const h = helper();
  h.state.hero.weaponMode = 1;
  assert.equal(await h.steering.attempt(h.driver, 0.18), 'legacy');
});

async function live(t, enabled) {
  const previous = process.env.GOTHIC_TEST_EXPERIMENTAL_STEERING;
  if (enabled) process.env.GOTHIC_TEST_EXPERIMENTAL_STEERING = '1';
  else delete process.env.GOTHIC_TEST_EXPERIMENTAL_STEERING;
  t.after(() => {
    if (previous === undefined) delete process.env.GOTHIC_TEST_EXPERIMENTAL_STEERING;
    else process.env.GOTHIC_TEST_EXPERIMENTAL_STEERING = previous;
  });
  let time = 1000;
  t.mock.method(performance, 'now', () => time);
  const state = {
    world: 'WORLD',
    frame: 1,
    stateGeneration: 1,
    menuOpen: false,
    characterScreenOpen: false,
    inventoryOpen: false,
    consoleOpen: false,
    trade: false,
    dialog: false,
    hero: { x: 0, y: 0, z: 0, direction: vector(0), hp: 80, weaponMode: 0, animations: [] },
  };
  const points = [
    {
      name: 'START',
      pos: [0, 0, 0],
      connections: ['BEND'],
      visible: true,
      visited: true,
      technical: false,
    },
    {
      name: 'BEND',
      pos: [0, 0, 300],
      connections: ['START', 'END'],
      visible: true,
      visited: false,
      technical: false,
    },
    {
      name: 'END',
      pos: [60, 0, 600],
      connections: ['BEND'],
      visible: true,
      visited: false,
      technical: false,
    },
  ];
  let held = false;
  const calls = [];
  const request = async (command) => {
    calls.push({ command, held });
    if (command.startsWith('sense localwp'))
      return { world: state.world, tick: state.frame, points: structuredClone(points), next: null };
    if (command.startsWith('sense passage')) return { directions: [{ angle: 0, obstacle: null }] };
    if (command.startsWith('sense forward npc'))
      return {
        world: state.world,
        tick: state.frame,
        hero: { hp: state.hero.hp, pos: [state.hero.x, 0, state.hero.z] },
        nearby: [],
        focus: null,
        dialog: null,
        blocked: { forward: false, left: false, right: false },
      };
    if (command === 'releasekeys') {
      held = false;
      return true;
    }
    if (command === 'keydown ACTION_FORWARD') held = true;
    if (command === 'keyup ACTION_FORWARD') held = false;
    if (command === 'key ACTION_TURN_RIGHT 1') {
      state.hero.direction = vector(0.16);
      if (held) state.hero.z += 8;
      state.frame++;
    }
    state.frame++;
    return structuredClone(state);
  };
  const control = new LiveControl(
    {
      policy: 'fair',
      profile: 'Dummy.ini',
      perception: true,
      gameActions: true,
      passages: true,
      localWaypoints: true,
      combatEvents: true,
    },
    request,
    '.',
    [],
  );
  await control.frame('newgame');
  const end = (await control.execute('waypoints list local')).points.find((p) => p.pos[2] === 600);
  const action = await control.execute('navigate waypoint ' + end.name);
  await control.tick();
  assert.equal(held, true);
  state.hero.z = 260;
  time += 100;
  await control.frame('advance 1');
  calls.length = 0;
  await control.tick();
  return { control, action, calls, held: () => held };
}

test('actual LiveControl fair navigation preserves single action across waypoint and overlapping key pulse only with opt-in', async (t) => {
  const h = await live(t, true);
  const pulse = h.calls.find((c) => c.command === 'key ACTION_TURN_RIGHT 1');
  assert.ok(pulse?.held);
  assert.ok(!h.calls.some((c) => c.command === 'keyup ACTION_FORWARD'));
  assert.equal(h.held(), true);
  assert.equal(h.control.actionStatus(h.action.actionId).steering, 'held-turn');
  assert.equal(h.control.actionStatus(h.action.actionId).status, 'running');
  await h.control.execute('stop');
  assert.equal(h.held(), false);
});

test('actual LiveControl default preserves ordinary release before turning', async (t) => {
  const h = await live(t, false);
  const pulse = h.calls.find((c) => c.command === 'key ACTION_TURN_RIGHT 1');
  assert.equal(pulse?.held, false);
  assert.ok(h.calls.some((c) => c.command === 'keyup ACTION_FORWARD'));
  assert.equal(h.control.actionStatus(h.action.actionId).steering, undefined);
  await h.control.execute('stop');
});
