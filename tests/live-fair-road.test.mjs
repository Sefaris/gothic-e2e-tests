import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';

const unknown = 'WP_' + 'F'.repeat(24);
const point = (name, z, connections = []) => ({
  name,
  pos: [0, 0, z],
  connections,
  visible: true,
  visited: z === 0,
  technical: false,
});

async function road() {
  const calls = [];
  const s = {
    world: 'WORLD',
    frame: 0,
    hero: { x: 0, y: 0, z: 0, direction: { x: 0, y: 0, z: 1 }, hp: 80, weaponMode: 0 },
  };
  const page = [point('START', 0, ['TURN']), point('TURN', 280, ['START']), point('ISLAND', 310)];
  const ui = { points: page, directions: [{ angle: 0, obstacle: null }], offset: 0 };
  const bridge = async (command) => {
    calls.push(command);
    if (command === 'releasekeys') return true;
    if (
      ['newgame', 'advance 1', 'keydown ACTION_FORWARD', 'keyup ACTION_FORWARD'].includes(command)
    ) {
      s.frame++;
      return structuredClone(s);
    }
    const base = { world: s.world, tick: s.frame + ui.offset };
    if (command.startsWith('sense localwp ')) {
      const radius = Number(command.split(' ')[2]);
      const points = structuredClone(
        ui.points.filter((p) => Math.abs(p.pos[2] - s.hero.z) <= radius),
      );
      for (const p of points)
        p.connections = p.connections.filter((name) => points.some((q) => q.name === name));
      return { ...base, points, next: null };
    }
    if (command === 'sense forward all 100 45 4 0')
      return {
        ...base,
        hero: { pos: [0, 0, s.hero.z], heading: 0, hp: s.hero.hp, weaponMode: 0 },
        blocked: { forward: false, left: false, right: false },
        nearby: [],
        focus: null,
        dialog: null,
      };
    if (command.startsWith('sense passage 0 0 '))
      return structuredClone({ radius: 25, height: 170, step: 40, directions: ui.directions });
    if (command === 'sense ray 0 100')
      return { hit: false, floor: 0, access: { sector: 'HIDDEN' } };
    throw Error('Unexpected bridge command: ' + command);
  };
  const host = new LiveControl(
    {
      policy: 'fair',
      profile: 'Dummy.ini',
      perception: true,
      gameActions: true,
      passages: true,
      localWaypoints: true,
      maneuvers: true,
    },
    bridge,
    '',
    [],
  );
  await host.frame('newgame');
  return { host, send: (c) => host.execute(c), ui, s, calls };
}

test('a short empty forward scan on flat ground is valid and stays in its cone', async () => {
  const { send, host, ui, calls } = await road();
  const view = await send('observe radius=100 fov=45 limit=4');
  assert.deepEqual(view.nearby, []);
  assert.equal(view.blocked.forward, false);
  assert.deepEqual(
    (await send('waypoints export')).points.map((p) => p.pos),
    [[0, 0, 0]],
  );
  assert.deepEqual(await send('raycast distance=100'), { hit: false, floor: 0, access: null });
  assert.deepEqual(calls, [
    'newgame',
    'sense forward all 100 45 4 0',
    'sense localwp 100 45',
    'sense ray 0 100',
  ]);
  ui.offset = -1;
  await host.frame('advance 1');
  await assert.rejects(send('observe radius=100 fov=45 limit=4'), /Stale observation/);
  for (const cmd of [
    'waypoints list all',
    'flag get HIDDEN',
    'teleport START',
    'observe mode=all',
    'observe fov=180',
  ])
    await assert.rejects(send(cmd));
  assert.equal(calls.at(-1), 'sense forward all 100 45 4 0');
});

test('passage reports the effective front range, never a clear road beyond the fair cap', async () => {
  const { send, host, calls, ui } = await road();
  for (const [request, range] of [
    [60, 60],
    [300, 300],
    [1500, 350],
  ]) {
    const scan = await send('passage ' + request);
    assert.equal(calls.at(-1), 'sense passage 0 0 ' + range + ' 1 0');
    assert.equal(scan.directions[0].obstacle, null);
    assert.equal(scan.forwardRange, range);
    assert.equal(scan.tick, host.state.frame);
    assert.equal(scan.world, 'WORLD');
  }
  ui.directions = [
    {
      angle: 0,
      obstacle: { kind: 'npc', id: 'npc:9', distance: 55, access: { sector: 'HIDDEN' } },
    },
  ];
  const obstacle = (await send('passage 60')).directions[0].obstacle;
  assert.equal(obstacle.kind, 'solid');
  assert.doesNotMatch(JSON.stringify(obstacle), /npc:9|HIDDEN/);
});

test('an absent forward measurement cannot be interpreted as a free passage', async () => {
  const { send, ui } = await road();
  for (const directions of [
    null,
    [],
    [null],
    [{ angle: 30, obstacle: null }],
    [{ angle: 0 }],
    [{ angle: 0, obstacle: false }],
  ]) {
    ui.directions = directions;
    await assert.rejects(send('passage 300'), /Missing passage measurement/);
  }
});

test('reading during a move preserves the action and reports held input separately from displacement', async () => {
  const { send, host, s, calls } = await road();
  const { actionId } = await send('move forward 5000');
  for (const z of [0, 0, 40]) {
    s.hero.z = z;
    await host.frame('advance 1');
    const view = await send('observe radius=100 fov=45 limit=4');
    const pass = await send('passage 100');
    assert.equal(view.hero.pos[2], z);
    for (const result of [view, pass]) {
      assert.equal(result.tick, s.frame);
      assert.equal(result.actionId, actionId);
      assert.equal(result.moving, 'FORWARD');
    }
  }
  assert.equal(host.actionStatus(actionId).status, 'running');
  assert.deepEqual(
    calls.filter((c) => /^(key|releasekeys)/.test(c)),
    ['keydown ACTION_FORWARD'],
  );
  await send('stop');
  const idle = await send('observe radius=100 fov=45 limit=4');
  assert.equal(idle.actionId, null);
  assert.equal(idle.moving, null);
});

test('fair routing distinguishes invalid IDs, unknown IDs, loss of a visible anchor and disconnected points', async () => {
  const { send, host, ui, calls } = await road();
  for (const name of ['TURN', 'WP_123', '2', unknown]) {
    const r = await send('route to ' + name);
    assert.equal(r.available, false);
    assert.deepEqual(r.points, []);
    assert.match(r.reason, name === unknown ? /Unknown fair waypoint/ : /Invalid fair waypoint/);
  }
  const [start, end, island] = (await send('waypoints list local')).points;
  assert.equal((await send('route to ' + island.name)).reason, 'No discovered route');
  ui.points = [point('START', 0)];
  await host.frame('advance 1');
  const remembered = await send('route to ' + end.name.toLowerCase());
  assert.deepEqual(
    remembered.points.map((p) => p.name),
    [start.name, end.name],
  );
  ui.points = [];
  await host.frame('advance 1');
  assert.match((await send('route to ' + end.name)).reason, /No visible waypoint/);
  assert.match((await send('route to ' + unknown + ' avoid=A:B')).reason, /Unknown fair waypoint/);
  assert.ok(calls.every((c) => /^(newgame|advance 1|sense localwp 1500 120)$/.test(c)));
});

test('bad fair destinations, including fallback steps, cannot replace active input', async () => {
  const { send, host, calls } = await road();
  const { actionId } = await send('move forward 5000');
  const move = { do: 'move forward 100' };
  const emergency = { when: { hpBelow: 20 }, retreat: [unknown] };
  for (const command of [
    'navigate waypoint START',
    'navigate waypoint ' + unknown,
    'escape ' + unknown,
    'combat retreat ' + unknown,
    ...[
      { steps: [move, { do: 'navigate waypoint ' + unknown }] },
      { steps: [move], emergency },
      { steps: [{ ...move, emergency }] },
      { steps: [{ ...move, onFailure: [unknown] }] },
    ].map((plan) => 'sequence ' + JSON.stringify(plan)),
  ]) {
    await assert.rejects(send(command), /fair waypoint/, command);
    assert.equal(host.actionStatus(actionId).status, 'running');
    assert.equal(host.state.moving, 'FORWARD');
  }
  assert.deepEqual(
    calls.filter((c) => !c.startsWith('sense localwp ')),
    ['newgame', 'keydown ACTION_FORWARD'],
  );
  await send('stop');
});
