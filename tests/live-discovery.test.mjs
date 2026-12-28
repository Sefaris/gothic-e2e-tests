import test from 'node:test';
import assert from 'node:assert/strict';
import { Exploration, pageOptions } from '../src/live/exploration.ts';
import { LiveControl } from '../src/live/control.ts';
import { DrawSlot } from '../src/live/draw-slot.ts';
import { startsAction } from '../src/live/ipc.ts';
import { Cast, loot } from '../src/live/player-actions.ts';

const state = {
  frame: 1,
  world: 'WORLD',
  hero: { x: 0, y: 0, z: 0, hp: 100, weaponMode: 0, aivar: [42] },
  focus: 'HIDDEN',
};
function node(name, x, connections = [], z = 0) {
  return { name, pos: [x, 0, z], visible: true, visited: x === 0, technical: false, connections };
}
const points = [
  node('A', 0, ['B', 'D']),
  node('B', 100, ['C']),
  node('C', 200),
  node('D', 90, ['C'], 90),
];
const page = { world: 'WORLD', tick: 1, points, next: null };
test('exploration pages, A* and route exclusions stay on discovered edges', async () => {
  const map = new Exploration('test');
  map.enter(state.world);
  await map.local(async () => page, 1);
  assert.deepEqual(
    map.route(state, 'C').points.map((p) => p.name),
    ['A', 'B', 'C'],
  );
  assert.deepEqual(
    map.route(state, '3', 1, '1:2').points.map((p) => p.name),
    ['A', 'D', 'C'],
  );
  assert.equal(map.route(state, 'SECRET').available, false);
  assert.equal(map.list(['waypoints', 'list', 'local', 'limit=1'], page).next, 1);
  assert.throws(() => pageOptions(['offset=-1']));
  assert.throws(() => pageOptions(['limit=101']));
  assert.throws(() => pageOptions(['limit=1', 'limit=2']));
  map.remember([{ id: 'npc:2', name: 'Teacher', pos: [0, 0, 0], type: 'npc', visible: true }], 1);
  assert.equal(map.search('teach')[0].lastSeen.waypoint, 'A');
  const saved = map.export();
  assert.ok(!JSON.stringify(saved).includes('Teacher'));
  const copy = new Exploration('test', saved);
  copy.enter('WORLD');
  assert.equal(copy.find('A', 5, [0, 0, 0])[0].visible, false);
  assert.throws(() => new Exploration('other', saved).enter('WORLD'));
  map.enter('OTHER');
  assert.deepEqual(map.search('teach'), []);
  assert.equal(map.route(state, 'A').available, false);
  map.enter('WORLD');
  assert.equal(map.find('A', 1, [0, 0, 0])[0].visible, false);
  assert.deepEqual(map.search('teach'), []);
  map.enter('OTHER');
  await assert.rejects(
    map.local(async () => ({ ...page, world: 'OTHER', points: [node('A', 1, ['HIDDEN'])] }), 1),
  );
});
test('fair policy also confines automatic scans, inspection and full graph commands', async () => {
  const calls = [];
  const request = async (c) => {
    calls.push(c);
    if (c === 'newgame') return state;
    if (c === 'sense localwp 1500 120') return page;
    if (c.startsWith('sense forward'))
      return {
        tick: 1,
        world: 'WORLD',
        hero: state.hero,
        nearby: [],
        focus: 'npc:9',
        events: [{ target: 'hero', source: 'npc:9' }],
      };
    throw Error('unexpected: ' + c);
  };
  const info = {
    policy: 'fair',
    profile: 'test',
    localWaypoints: true,
    perception: true,
    gameActions: true,
  };
  const control = new LiveControl(info, request, '', []);
  await control.frame('newgame');
  assert.equal(control.state.focus, null);
  assert.deepEqual(control.state.hero.aivar, []);
  for (const c of [
    'flags get X',
    'snapshot fields=flags',
    'waypoints list all',
    'nearby npc fov=360',
    'observe mode=all',
    'inspect npc:9 mode=all',
    'dialog inspect npc:9',
    'follow player',
    'raycast direction=back',
    'press F2',
  ])
    await assert.rejects(control.execute(c));
  assert.deepEqual(calls, ['newgame']);
  assert.deepEqual(await control.execute('waypoints find SECRET'), []);
  assert.equal((await control.execute('route to SECRET')).available, false);
  await assert.rejects(control.execute('inspect npc:9'));
  const o = await control.execute('observe');
  assert.equal(o.focus, null);
  assert.deepEqual(o.events, []);
  const debug = new LiveControl({ ...info, policy: 'assisted' }, async (c) => c, '', []);
  assert.equal(await debug.execute('waypoints list all offset=50'), 'sense graph 50 50');
});
test('a short fair scan discovers only waypoints in the same cone, including on repeated ticks', async () => {
  const calls = [];
  const request = async (c) => {
    calls.push(c);
    if (c === 'newgame') return state;
    if (c === 'sense forward all 350 45 20 0')
      return { tick: 1, world: 'WORLD', hero: state.hero, nearby: [] };
    if (c === 'sense localwp 350 45') return { ...page, points: [node('A', 0)] };
    if (c === 'sense localwp 1500 120') return page;
    throw Error('unexpected ' + c);
  };
  const host = new LiveControl(
    { policy: 'fair', profile: 'test', localWaypoints: true, perception: true },
    request,
    '',
    [],
  );
  await host.frame('newgame');
  await host.execute('observe radius=350 fov=45');
  const graph = await host.execute('waypoints export');
  assert.equal(graph.points.length, 1);
  assert.match(graph.points[0].name, /^WP_[0-9A-F]{24}$/);
  assert.deepEqual(graph.points[0].pos, [0, 0, 0]);
  assert.deepEqual(calls, ['newgame', 'sense forward all 350 45 20 0', 'sense localwp 350 45']);
  assert.equal((await host.execute('waypoints list local')).points.length, 4);
});
test('fair plans bind current choice IDs and reject script lookups before moving', async () => {
  const calls = [];
  const current = { ...state, dialog: true };
  const request = async (c) => {
    calls.push(c);
    if (c === 'newgame' || c === 'advance 1') return current;
    if (c === 'releasekeys') return true;
    if (c === 'sense dialog')
      return {
        npc: 'npc:2',
        instance: 'NAME',
        phase: 'choice',
        snapshot: 4,
        info: 'SECRET',
        options: [{ id: 'choice:4:2', label: 'Yes', script: 'SECRET' }],
      };
    if (c === 'sense journal all') return [];
    if (c === 'sense choose choice:4:2') {
      current.dialog = false;
      return true;
    }
    throw Error('unexpected ' + c);
  };
  const host = new LiveControl(
    { policy: 'fair', profile: 'test', maneuvers: true, perception: true },
    request,
    '',
    [],
  );
  await host.frame('newgame');
  const plan = (...steps) =>
    host.execute('sequence ' + JSON.stringify({ steps: steps.map((s) => ({ do: s })) }));
  await assert.rejects(
    plan('move forward 100', 'await dialog npc:2', 'dialog choose SECRET'),
    /assisted/,
  );
  await assert.rejects(plan('await dialog npc:2 SECRET'), /assisted/);
  assert.deepEqual(calls, ['newgame']);
  await plan('await dialog npc:2', 'dialog choose choice:3:2');
  await host.tick();
  assert.ok(!calls.some((c) => c.startsWith('sense choose')));
  await plan('await dialog npc:2', 'dialog choose choice:4:2');
  await host.tick();
  const status = host.actionStatus();
  assert.equal(status.status, 'completed');
  assert.equal(JSON.stringify(status).includes('SECRET'), false);
  assert.equal(calls.filter((c) => c === 'sense choose choice:4:2').length, 1);
});
test('an interaction in progress is not reported as an open chest and does not retry the key', async () => {
  const keys = [];
  const request = async (c) => {
    if (c === 'sense inspect mob:2') return { type: 'container', focused: true, visible: true };
    if (c === 'sense loot') return null;
    if (c === 'sense interacting mob:2') return true;
    throw Error('unexpected ' + c);
  };
  const opening = await loot(
    request,
    async (c) => {
      if (c.startsWith('key ')) keys.push(c);
    },
    'open',
    'mob:2',
  );
  assert.deepEqual(opening, { opened: false, pending: true, pane: null });
  assert.deepEqual(keys, ['key ACTION_INTERACT 1']);
});
test('loot transfer requires two-sided evidence and a matching selected stack', async () => {
  let moved = 0;
  const request = async (c) =>
    c === 'sense loot'
      ? {
          active: true,
          kind: 'container',
          selected: 'POTION',
          items: [{ instance: 'POTION', amount: 3 - moved }],
        }
      : [{ instance: 'POTION', amount: moved }];
  const transfer = async (key) => {
    assert.equal(key, 'key ACTION_USE 1');
    moved++;
  };
  await assert.rejects(loot(request, transfer, 'take', 'KEY'));
  assert.equal((await loot(request, async () => {}, 'take', 'POTION')).confirmed, false);
  assert.equal((await loot(request, transfer, 'take', 'POTION')).confirmed, true);
  let open = true;
  const closing = async (cmd) => (cmd === 'sense loot' && !open ? null : request(cmd));
  const close = async () => {
    open = false;
    moved++;
  };
  assert.equal((await loot(closing, close, 'take', 'POTION')).confirmed, false);
  open = true;
  const final = await loot(closing, close, 'take', 'POTION');
  assert.equal(final.confirmed, true);
  assert.equal(final.removed, null);
  assert.equal(final.evidence, 'last-stack-closed');
});
test('spell success requires a new hero cast for the selected spell', async () => {
  const action = new Cast();
  let frame = 1,
    casts = 2;
  const driver = {
    state: () => ({ frame }),
    hold: async () => {},
    request: async () => ({
      available: true,
      spell: 3,
      casts,
      mana: 20,
      castTick: frame,
      lastSpell: 3,
    }),
  };
  await action.step(driver);
  frame = 80;
  assert.equal(await action.step(driver), undefined);
  ++casts;
  assert.equal((await action.step(driver)).status, 'completed');
  const failed = new Cast();
  await failed.step(driver);
  frame += 161;
  assert.equal((await failed.step(driver)).status, 'failed');
});
test('a draw is ready only after the actual transition and can be interrupted', async () => {
  const keys = [];
  const h = { ...state.hero, animations: [], melee: 'SWORD', weaponMode: 5 };
  const s = { ...state, hero: h };
  const driver = { state: () => s };
  const action = new DrawSlot('melee', async (k) => keys.push(k));
  assert.equal(await action.step(driver), undefined);
  assert.deepEqual(keys, ['key 1 3']);
  h.weaponMode = 3;
  h.animations = [{ name: 'T_BOW_2_1H' }];
  for (let i = 0; i < 5; i++) {
    s.frame++;
    assert.equal(await action.step(driver), undefined);
  }
  h.animations = [{ name: 'S_1HRUN' }];
  for (let i = 0; i < 2; i++) {
    s.frame++;
    assert.equal(await action.step(driver), undefined);
  }
  s.frame++;
  assert.equal((await action.step(driver)).status, 'completed');
  assert.equal(action.details.ready, true);
  assert.equal(action.details.animationStarted, true);
  const ranged = new DrawSlot('ranged', async (k) => keys.push(k));
  assert.equal((await ranged.step(driver)).reason, 'missing equipment');
  h.ranged = 'BOW';
  const interrupted = new DrawSlot('ranged', async (k) => keys.push(k));
  await interrupted.step(driver);
  h.hp--;
  assert.equal((await interrupted.step(driver)).reason, 'interruption');
  s.menuOpen = true;
  assert.equal((await interrupted.step(driver)).reason, 'menu');
  for (const cmd of [
    'draw melee',
    'spell select 4',
    'spell cast',
    'loot open mob:1',
    'loot take APPLE',
  ])
    assert.equal(startsAction(cmd), true);
});
test('spell selection reads the registered key and rejects unbound entries', async () => {
  const book = { drawn: false, book: [{ instance: 'LIGHT', key: 6, selected: false, spell: 4 }] };
  const driver = {
    state: () => ({ ...state, hero: { ...state.hero, animations: [] } }),
    request: async () => book,
  };
  const keys = [];
  const select = () => new DrawSlot('spell', async (k) => keys.push(k), 'LIGHT');
  await select().step(driver);
  assert.deepEqual(keys, ['key SC_7 3']);
  book.book[0].key = null;
  assert.equal((await select().step(driver)).reason, 'unbound slot');
});
test('a late poll returns engine contacts even after death and reports gaps', async () => {
  const requests = [];
  const live = { ...state, hero: { ...state.hero, hp: 0 } };
  const request = async (c) => {
    requests.push(c);
    if (c === 'newgame' || c === 'advance 1') return live;
    if (c === 'sense contacts 1 1')
      return {
        cursor: 8,
        gap: true,
        events: [{ id: 8, target: 'hero', source: null, dead: true, evidence: 'engine' }],
      };
    throw Error('unexpected ' + c);
  };
  const host = new LiveControl(
    { policy: 'fair', maneuvers: true, combatCursor: true, profile: 'test' },
    request,
    '',
    [],
  );
  await host.frame('newgame');
  const end = await host.execute('combat state after=1');
  assert.equal(end.cursor, 8);
  assert.equal(end.gap, true);
  assert.equal(end.events[0].dead, true);
  live.menuOpen = true;
  await host.frame('advance 1');
  assert.equal((await host.execute('combat state after=8')).paused, true);
  assert.equal(requests.at(-1), 'advance 1');
});
test('journal uses the logical binding and stops before escaping another menu', async () => {
  const keys = [];
  const request = async (cmd) => {
    if (cmd === 'newgame') return state;
    if (cmd === 'releasekeys') return true;
    keys.push(cmd);
    if (cmd === 'key ACTION_JOURNAL 1')
      return {
        ...state,
        menuOpen: true,
        journalScreen: { name: 'MENU_LOG', journal: { focus: 'content' } },
      };
    if (cmd === 'key ESCAPE 1') return { ...state, menuOpen: true };
    throw Error('unexpected ' + cmd);
  };
  const host = new LiveControl(
    { policy: 'fair', liveJournal: true, perception: true, profile: 'test' },
    request,
    '',
    [],
  );
  await host.frame('newgame');
  assert.equal((await host.execute('journal state')).open, false);
  assert.equal((await host.execute('journal open')).open, true);
  assert.equal((await host.execute('journal open')).open, true);
  assert.equal((await host.execute('observe')).paused, true);
  assert.equal((await host.execute('journal close')).open, false);
  await assert.rejects(host.execute('journal close'), /Another screen/);
  assert.deepEqual(keys, ['key ACTION_JOURNAL 1', 'key ESCAPE 1']);
});
