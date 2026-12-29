import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';
import { Navigation } from '../src/live/navigation.ts';
import { RouteMemory } from '../src/live/passages.ts';

const dir = (angle) => ({ x: Math.sin(angle), y: 0, z: Math.cos(angle) });
const point = (name, x, z, connections = [], anchor = true, visible = true) => ({
  name,
  pos: [x, 0, z],
  connections,
  visible,
  visited: false,
  technical: false,
  anchor,
});
const heroState = () => ({
  world: 'CITY',
  frame: 1,
  stateGeneration: 3,
  menuOpen: false,
  characterScreenOpen: false,
  consoleOpen: false,
  inventoryOpen: false,
  trade: false,
  dialog: false,
  hero: { hp: 30, x: 0, y: 0, z: 0, direction: dir(0), animations: [], weaponMode: 0 },
});
const info = {
  profile: 'fair.ini',
  policy: 'fair',
  fairMotor: true,
  localGeometry: true,
  passages: true,
  gameActions: true,
  combatEvents: true,
  perception: true,
  localWaypoints: true,
};

async function live(t, flags = {}) {
  const s = heroState(),
    calls = [];
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const env = {
    stamp: {},
    points: [],
    held: false,
    clear: true,
    turn: 0.24,
    ring: null,
    obstacle: null,
  };
  const bridge = async (cmd) => {
    calls.push({ cmd, held: env.held });
    const meta = {
      tick: s.frame,
      world: s.world,
      stateGeneration: s.stateGeneration,
      radius: 28,
      height: 172,
      step: 40,
      ...env.stamp,
    };
    if (cmd.startsWith('sense localwp ')) {
      assert.ok(cmd.length <= 128);
      return { ...meta, points: structuredClone(env.points), next: null };
    }
    if (cmd.startsWith('sense geometry ')) {
      const range = Number(cmd.split(' ')[2]);
      return {
        ...meta,
        range,
        hidden: 'PRIVATE',
        directions:
          env.ring ??
          Array.from({ length: 12 }, (_, i) => ({
            angle: i * 30,
            floor: 93,
            endFloor: i === 8 ? null : 94,
            distance: i === 8 ? 12 : range,
            obstacle: i === 8 ? 'solid' : null,
            id: 'npc:42',
            sector: 'PRIVATE',
          })),
      };
    }
    if (cmd.startsWith('sense corridor ')) {
      const [, , , , range, fan, access] = cmd.split(' ');
      assert.equal(access, '0');
      return {
        ...meta,
        range: +range,
        directions: (fan === '1' ? [0, 30, -30, 60, -60, 90, -90] : [0]).map((angle) => ({
          angle,
          obstacle: env.obstacle,
        })),
      };
    }
    if (cmd.startsWith('sense arc ')) return { ...meta, range: 135, clear: env.clear };
    if (cmd.startsWith('sense forward npc'))
      return {
        ...meta,
        hero: { hp: s.hero.hp, pos: [s.hero.x, 0, s.hero.z] },
        nearby: [],
        focus: null,
        dialog: null,
        blocked: { forward: false, left: false, right: false },
      };
    if (cmd === 'releasekeys') {
      env.held = false;
      return true;
    }
    if (cmd === 'keydown ACTION_FORWARD') env.held = true;
    else if (cmd === 'keyup ACTION_FORWARD') env.held = false;
    else if (cmd === 'key ACTION_TURN_RIGHT 1') {
      s.hero.direction = dir(env.turn);
      s.hero.z += 7;
      s.frame++;
    } else assert.ok(cmd === 'newgame' || cmd === 'advance 1', cmd);
    s.frame++;
    return structuredClone(s);
  };
  const control = new LiveControl({ ...info, ...flags }, bridge, '.', []);
  await control.frame('newgame');
  const send = (cmd) => control.execute(cmd);
  const frame = async () => {
    now += 65;
    await control.frame('advance 1');
  };
  return { send, control, s, calls, env, frame };
}

test('local geometry is opt-in, bounded to 350 cm and strips all contact metadata', async (t) => {
  const h = await live(t);
  const scan = await h.send('geometry 350');
  assert.equal(scan.tick, h.s.frame);
  assert.equal(scan.directions.length, 12);
  assert.deepEqual(scan.directions[8], {
    angle: 240,
    obstacle: 'solid',
    distance: 12,
    floor: 93,
    endFloor: null,
  });
  assert.doesNotMatch(JSON.stringify(scan), /PRIVATE|npc:42/);
  for (const cmd of [
    'geometry 351',
    'geometry 0',
    'geometry 200 90',
    'geometry nan',
    'face 2 3',
    'goto ROAD',
    'waypoints list all',
  ])
    await assert.rejects(h.send(cmd));
  assert.deepEqual(
    h.calls.map((x) => x.cmd),
    ['newgame', 'sense geometry 350'],
  );
  h.env.ring = scan.directions.slice(1);
  await assert.rejects(h.send('geometry'), /Missing/);
  h.env.ring = scan.directions;
  h.env.ring[8].obstacle = 'npc';
  await assert.rejects(h.send('geometry 350'), /Invalid/);
  h.env.stamp = { stateGeneration: 1 };
  await assert.rejects(h.send('geometry 250'), /Stale/);
  assert.throws(
    () => new LiveControl({ ...info, localGeometry: false }, async () => {}, '.', []),
    /geometry/,
  );
  assert.throws(
    () => new LiveControl({ ...info, policy: 'assisted' }, async () => {}, '.', []),
    /geometry/,
  );
  const legacy = new LiveControl({ ...info, fairMotor: false }, async () => heroState(), '.', []);
  await legacy.frame('newgame');
  await assert.rejects(legacy.execute('geometry'), /--fair-motor/);
});

test('a known anchor behind the cone can reconnect to a newly visible neighbor without exposing any other nodes', async (t) => {
  const h = await live(t);
  h.env.points = [point('KNOWN', 0, 10)];
  const [known] = (await h.send('waypoints list local')).points;
  assert.match(known.name, /^WP_[0-9A-F]{24}$/);
  h.s.hero.z = 75;
  await h.frame();
  h.env.points = [
    point('KNOWN', 0, 10, ['ROAD'], true, false),
    point('ROAD', 0, 490, ['KNOWN'], false),
  ];
  const page = await h.send('waypoints list local');
  assert.equal(h.calls.at(-1).cmd, 'sense localwp 1500 120 0,0,10');
  assert.doesNotMatch(JSON.stringify(page), /ROAD|KNOWN/);
  const [behind, road] = page.points;
  assert.equal(behind.visible, false);
  assert.equal(behind.anchor, true);
  assert.deepEqual(behind.adjacent, [{ name: road.name, heading: 0, distance: 480, rise: 0 }]);
  assert.deepEqual(
    (await h.send('route to ' + road.name)).points.map((p) => p.name),
    [known.name, road.name],
  );
  await h.frame();
  h.env.points.forEach((p) => {
    p.connections = [];
  });
  assert.equal((await h.send('route to ' + road.name)).available, false);
  assert.equal(
    h.calls.some((c) => /^sense (graph|route|replan|nearwp|findwp)/.test(c.cmd)),
    false,
  );
});

test('same-world reload uses a fresh generation and a newly measured origin, with no imported anchor permission', async (t) => {
  const h = await live(t);
  h.env.points = [point('A', 0, 0, ['B']), point('B', 0, 550, ['A'], false)];
  const end = (await h.send('waypoints list local')).points[1].name;
  assert.equal((await h.send('route to ' + end)).available, true);
  h.s.stateGeneration++;
  h.s.frame--;
  await h.frame();
  h.env.stamp = { stateGeneration: h.s.stateGeneration - 1 };
  await assert.rejects(h.send('route to ' + end), /Stale/);
  h.env.stamp = {};
  h.env.points[0].anchor = false;
  assert.equal((await h.send('route to ' + end)).available, false);
  h.env.points.push(point('HIDDEN', 0, 5, [], true, false));
  await h.frame();
  await assert.rejects(h.send('waypoints list local'), /Unobserved/);
  assert.equal((await h.send('waypoints export')).points.length, 2);
});

async function drive(t) {
  const h = await live(t);
  h.env.points = [
    point('START', 0, 0, ['MID']),
    point('MID', 0, 300, ['START', 'END']),
    point('END', 100, 540, ['MID'], false),
  ];
  const destination = (await h.send('waypoints list local')).points[2];
  const { actionId } = await h.send('navigate waypoint ' + destination.name);
  await h.control.tick();
  assert.ok(h.env.held);
  h.s.hero.z = 260;
  await h.frame();
  h.calls.length = 0;
  return { ...h, actionId };
}
test('moving correction uses one current native arc and a bound key. Stop exits the same action', async (t) => {
  const h = await drive(t);
  await h.control.tick();
  assert.equal(h.calls.filter((c) => c.cmd.startsWith('sense arc ')).length, 1);
  assert.ok(h.calls.some((c) => c.held && c.cmd === 'key ACTION_TURN_RIGHT 1'));
  assert.ok(!h.calls.some((c) => /keyup|^face|^goto|^sense route|^sense graph/.test(c.cmd)));
  const status = h.control.actionStatus(h.actionId);
  assert.equal(status.motor.heldTurns, 1);
  assert.equal(status.motor.stops, 0);
  assert.equal(status.motor.reason, 'held-turn');
  await h.send('stop');
  assert.equal(h.env.held, false);
  assert.equal(h.control.actionStatus(h.actionId).status, 'cancelled');
});
test('a blocked sweep releases forward before a turning pulse', async (t) => {
  const h = await drive(t);
  h.env.clear = false;
  await h.control.tick();
  assert.equal(h.env.held, false);
  assert.ok(h.calls.some((c) => c.cmd === 'releasekeys'));
  assert.equal(
    h.calls.some((c) => c.cmd.includes('TURN_RIGHT')),
    false,
  );
});
test('an old corridor sample after a load cannot authorize another key', async (t) => {
  const h = await drive(t);
  h.env.stamp = { stateGeneration: 2 };
  await h.control.tick();
  assert.equal(h.env.held, false);
  const status = h.control.actionStatus(h.actionId);
  assert.match(status.reason, /Stale/);
  assert.equal(
    h.calls.some((c) => c.cmd.includes('TURN_RIGHT')),
    false,
  );
});

test('a remote anchor, unknown endpoint or synthetic connection cannot authorize a route', async (t) => {
  const h = await live(t);
  h.env.points = [point('A', 0, 0), point('B', 0, 900)];
  await assert.rejects(h.send('waypoints list local'), /range/);
  h.env.points = [point('A', 0, 0, ['HIDDEN'])];
  await assert.rejects(h.send('waypoints list local'), /Invalid discovery graph/);
  assert.equal((await h.send('waypoints export')).points.length, 0);
  h.env.points = [point('A', 0, 0), point('B', 0, 310)];
  const end = (await h.send('waypoints list local')).points.at(-1);
  assert.equal((await h.send('route to ' + end.name)).available, false);
  assert.ok(h.calls.every((c) => !c.cmd.startsWith('key')));
});

test('loss of sight keeps only historical connections and never claims a current direction or anchor', async (t) => {
  const h = await live(t);
  h.env.points = [point('A', 0, 0, ['B']), point('B', 0, 600, ['A'], false)];
  const [a, b] = (await h.send('waypoints list local')).points;
  assert.equal((await h.send('route to ' + b.name)).available, true);
  await h.frame();
  // The door has closed. A requested hint cannot force either point into the reply.
  h.env.points = [];
  assert.deepEqual((await h.send('waypoints list local')).points, []);
  const remembered = (await h.send('waypoints list discovered')).points;
  assert.equal(remembered[0].name, a.name);
  assert.deepEqual(remembered[0].connections, [b.name]);
  assert.ok(remembered.every((p) => !p.visible && !p.anchor && p.adjacent.length === 0));
  assert.equal((await h.send('route to ' + b.name)).available, false);
  assert.ok(!h.calls.some((c) => /^sense (graph|route|replan|nearwp|findwp)/.test(c.cmd)));
});

test('a lost turn measurement cannot keep movement held', async (t) => {
  const h = await drive(t);
  h.env.clear = null;
  await h.control.tick();
  assert.equal(h.env.held, false);
  assert.ok(h.calls.some((c) => c.cmd === 'releasekeys'));
  assert.match(h.control.actionStatus(h.actionId).reason, /Missing steering arc/);
});

test('a long outgoing edge needs current clearance and a slow about-turn is progress only while improving', async (t) => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const nav = new Navigation({ type: 'waypoint', id: 'B', interact: false });
  let state = heroState();
  const ranges = [];
  let angle = 0;
  const driver = {
    fairMotor: true,
    state: () => state,
    routes: new RouteMemory(),
    request: async (cmd) => {
      if (cmd === 'sense route B')
        return {
          available: true,
          points: [
            { name: 'A', pos: [0, 0, 60], node: 1 },
            { name: 'B', pos: [0, 0, -1180], node: 2 },
          ],
        };
      if (cmd.startsWith('sense passage ')) {
        ranges.push(+cmd.split(' ')[4]);
        return {
          directions: [
            { angle: 0, obstacle: null },
            { angle: 30, obstacle: null },
          ],
        };
      }
      assert.match(cmd, /^face /);
      state = { ...state, hero: { ...state.hero, direction: dir(angle) } };
      return false;
    },
    forward: async () => {},
  };
  for (let i = 1; i <= 21; i++) {
    angle = i * 0.075;
    await nav.step(driver);
    now += 90;
  }
  assert.deepEqual(ranges.slice(0, 2), [60, 350]);
  assert.equal(nav.details.waypoint, 'B');
  assert.equal(nav.details.motor.detours, 0);
  now += 1500;
  for (let i = 0; i < 3; i++) {
    await nav.step(driver);
    now += 80;
  }
  assert.equal(nav.details.motor.detours, 1);
  assert.deepEqual(nav.details.navigation.attempts, [30]);
});

test('a cliff on a diagonal prevents cutting a known doorway corner even within waypoint tolerance', async () => {
  const state = heroState();
  state.hero.z = 260;
  const nav = new Navigation({ type: 'waypoint', id: 'END', interact: false });
  const calls = [];
  const driver = {
    fairMotor: true,
    state: () => state,
    routes: new RouteMemory(),
    request: async (cmd) => {
      calls.push(cmd);
      if (cmd === 'sense route END')
        return {
          available: true,
          points: [
            { name: 'CORNER', node: 1, pos: [0, 0, 300] },
            { name: 'END', node: 2, pos: [210, 0, 300] },
          ],
        };
      if (cmd.startsWith('sense passage '))
        return {
          directions: [
            {
              angle: 0,
              obstacle:
                +cmd.split(' ')[2] > 0
                  ? { kind: 'cliff', distance: 80, point: [80, 0, 260] }
                  : null,
            },
          ],
        };
      assert.equal(cmd, 'face 0 760');
      return true;
    },
    forward: async (active) => calls.push(active),
    hold: async () => {},
    press: async () => {},
  };
  await nav.step(driver);
  assert.equal(nav.details.waypoint, 'CORNER');
  assert.ok(calls.some((c) => typeof c === 'string' && c.startsWith('sense passage 982 ')));
  assert.equal(calls.at(-1), true);
});
