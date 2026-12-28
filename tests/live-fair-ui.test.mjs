import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LiveControl } from '../src/live/control.ts';
import { runLive } from '../src/live/owner.ts';
import { connectLive, startsAction } from '../src/live/ipc.ts';
import { verifyInventory } from '../examples/live-inventory.ts';
import { Exploration } from '../src/live/exploration.ts';

function mock() {
  const commands = [];
  const state = {
    world: 'WORLD',
    frame: 0,
    inventoryOpen: false,
    characterScreenOpen: false,
    hero: {
      hp: 88,
      maxHp: 100,
      mana: 11,
      maxMana: 20,
      weaponMode: 0,
      melee: 'SWORD',
      ranged: null,
      armor: null,
      x: 0,
      y: 0,
      z: 0,
    },
  };
  const info = {
    policy: 'fair',
    profile: 'Dummy.ini',
    gameActions: true,
    maneuvers: true,
    perception: true,
    localWaypoints: true,
    liveInventoryCursor: true,
  };
  const item = { instance: 'APPLE', name: 'Jabłko', amount: 3, requirements: [], equipped: false };
  const ui = {
    pane: 'closed',
    selected: item,
    category: null,
    nearby: [],
    tickOffset: 0,
    hold: false,
    onOpen: () => {},
    action: () => {},
  };
  const request = async (c) => {
    commands.push(c);
    if (c === 'sense inventory') return ui.selected?.amount ? [structuredClone(ui.selected)] : [];
    if (c === 'key 2 3') state.hero.weaponMode = 3;
    if (c === 'sense cursor')
      return structuredClone({
        tick: state.frame + ui.tickOffset,
        pane: ui.pane,
        open: state.inventoryOpen,
        active: ui.pane === 'hero',
        selected: ui.selected,
        category: ui.category,
      });
    if (c.startsWith('sense forward '))
      return structuredClone({
        tick: state.frame + ui.tickOffset,
        world: state.world,
        hero: state.hero,
        nearby: ui.nearby,
        events: [],
        cursor: 7,
      });
    if (c === 'sense localwp 1500 120')
      return { tick: state.frame, world: state.world, points: [] };
    if (c === 'releasekeys') return true;
    if (c === 'key ACTION_INVENTORY 1' && !ui.hold) {
      state.inventoryOpen = !state.inventoryOpen;
      ui.pane = state.inventoryOpen ? 'hero' : 'closed';
      if (state.inventoryOpen) ui.onOpen();
    } else if (c === 'key RIGHT 1' && !ui.hold) {
      if (ui.category !== null) ui.category++;
      ui.selected = { ...item, instance: 'PEAR', name: 'Gruszka' };
    } else if (c === 'key ACTION_INTERACT 1') ui.action();
    else if (
      !/^(?:newgame|load 1|advance 1|key 2 3|key ACTION_INVENTORY 1|key RIGHT 1|keydown ACTION_FORWARD|keyup ACTION_FORWARD)$/.test(
        c,
      )
    )
      throw Error('Unexpected command ' + c);
    state.frame++;
    return structuredClone(state);
  };
  return { commands, state, ui, info, request, item };
}

async function setup(cap = {}) {
  const m = mock();
  const control = new LiveControl({ ...m.info, ...cap }, m.request, '.', []);
  await control.frame('newgame');
  const send = async (c) => (c === 'get_state' ? control.state : control.execute(c));
  return { ...m, control, send, step: () => control.frame('advance 1') };
}

function npc(id = 'npc:1', extra = {}) {
  return {
    type: 'npc',
    id,
    visible: true,
    distance: 880,
    hostile: true,
    targetingHero: false,
    attacking: false,
    moving: false,
    routine: true,
    dead: false,
    hp: 30,
    pos: [0, 0, 880],
    ...extra,
  };
}

test('fair watch uses one FOV scan per sampled tick and leaves movement to stop', async (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const { commands, send, step, ui, state, control } = await setup();
  ui.nearby = [npc('npc:9', { hostile: false, distance: 60 }), npc('npc:8', { visible: false })];
  const initial = await send('combat watch');
  assert.equal(initial.risk, 'clear');
  assert.equal(initial.hero.hp, 88);
  assert.equal(initial.sampledAt, now);
  assert.deepEqual(initial.contacts, []);
  assert.equal(initial.cursor, 7);
  assert.deepEqual(await send('npc find npc:8'), []);
  assert.equal((await send('npc find npc:9'))[0].lastSeen.tick, initial.tick);
  assert.deepEqual((await send('waypoints export')).points, []);
  await send('combat watch');
  assert.deepEqual(commands, ['newgame', 'sense forward npc 1500 120 100 0']);
  const move = await send('move forward 5000');
  ui.nearby = [npc(), npc('npc:2', { attacking: true, targetingHero: true })];
  await step();
  const danger = await send('combat watch');
  assert.equal(danger.actionId, move.actionId);
  assert.equal(danger.risk, 'unsafe');
  assert.deepEqual(danger.danger, ['npc:1', 'npc:2']);
  assert.equal(control.state.moving, 'FORWARD');
  await send('stop');
  assert.equal(commands.at(-1), 'releasekeys');
  assert.equal((await send('action status ' + move.actionId)).status, 'cancelled');
  ui.nearby = [npc('npc:1', { visible: false, pos: [99999, 0, 123] })];
  now += 7000;
  await step();
  const lost = await send('combat watch');
  assert.equal(lost.risk, 'unknown');
  assert.equal(lost.safe, false);
  assert.equal(lost.lost[0].ageMs, 7000);
  assert.equal(lost.lost[0].tick, danger.tick);
  assert.equal(lost.lost[0].seenAt, danger.sampledAt);
  assert.ok(!JSON.stringify(lost).includes('99999'));
  assert.ok(!('pos' in lost.lost[0]));
  assert.equal((await send('combat state')).safe, false);
  await assert.rejects(send('inventory open'), /danger/);
  state.hero.hp = 68;
  await step();
  const damaged = await send('combat watch');
  assert.equal(damaged.risk, 'unsafe');
  assert.deepEqual(damaged.lastDamage, { at: now, tick: state.frame, hpBefore: 88, hpAfter: 68 });
  state.characterScreenOpen = true;
  await step();
  const paused = await send('combat watch');
  assert.equal(paused.safe, null);
  assert.equal(paused.paused, true);
  assert.equal(commands.at(-1), 'advance 1');
  state.characterScreenOpen = false;
  state.hero.hp = 12;
  await control.frame('load 1');
  const reset = await send('combat watch');
  assert.equal(reset.risk, 'clear');
  assert.equal(reset.lastDamage, null);
  assert.deepEqual(reset.lost, []);
  assert.equal(commands.filter((c) => c.startsWith('sense localwp')).length, 0);
});

test('lost danger remains unknown across watch toggles and cannot authorize movement', async (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const { ui, control, state, step, send, commands } = await setup();
  ui.nearby = [npc()];
  await send('combat watch');
  await send('combat off');
  ui.nearby = [];
  now += 7000;
  await step();
  const view = await send('combat state');
  assert.equal(view.dangerPresent, null);
  assert.equal(view.risk, 'unknown');
  const plan = await send(
    'sequence ' + JSON.stringify({ steps: [{ do: 'move forward 100', start: { danger: false } }] }),
  );
  await control.tick();
  assert.ok(!commands.includes('keydown ACTION_FORWARD'));
  await send('cancel ' + plan.actionId);
  now += 9000;
  await step();
  assert.equal((await send('combat watch')).risk, 'clear');
  state.hero.hp -= 5;
  await step();
  assert.equal((await send('combat state')).dangerPresent, true);
});

test('fair watch does not mark a capped view clear or a stale sample current', async () => {
  const { ui, send, step } = await setup();
  ui.nearby = Array.from({ length: 100 }, (_, i) => npc('npc:' + i, { hostile: false }));
  assert.equal((await send('combat watch')).risk, 'unknown');
  ui.tickOffset = -1;
  await step();
  await assert.rejects(send('combat watch'), /Stale/);
});

test('an interrupted open leaves no owned pane and never dismisses a replacement UI', async () => {
  for (const dialog of [false, true]) {
    const { ui, state, send, commands } = await setup();
    ui.onOpen = () => {
      state.hero.hp--;
      state.dialog = dialog;
    };
    await assert.rejects(verifyInventory(send, 'APPLE', 'hp', []), /interrupted/);
    assert.ok(!commands.includes('key ACTION_INTERACT 1'));
    assert.equal(commands.filter((c) => c === 'key ACTION_INVENTORY 1').length, dialog ? 1 : 2);
    assert.equal(state.inventoryOpen, dialog);
  }
});

test('inventory read has no input and does not expose a foreign selection', async () => {
  const { send, commands, ui, state, step } = await setup();
  const closed = await send('inventory state');
  assert.equal(closed.open, false);
  assert.equal(closed.selected, null);
  assert.equal(closed.hero.mana, 11);
  assert.deepEqual(commands, ['newgame', 'sense cursor']);
  state.inventoryOpen = true;
  await step();
  for (const pane of ['loot', 'container', 'trade', 'external', 'inactive', 'interaction']) {
    ui.pane = pane;
    assert.equal((await send('inventory state')).selected, null);
    for (const cmd of ['inventory open', 'inventory close', 'inventory press right tick=2'])
      await assert.rejects(send(cmd), /Unavailable/);
  }
  state.trade = 'gold';
  ui.pane = 'hero';
  await step();
  assert.equal((await send('inventory state')).pane, 'trade');
  assert.equal(commands.at(-1), 'advance 1');
  for (const cmd of ['inventory select APPLE', 'item use APPLE', 'item equip APPLE'])
    await assert.rejects(send(cmd), /assisted/);
  assert.ok(!commands.some((c) => c.startsWith('key') || c === 'sense inventory'));
  const old = await setup({ liveInventoryCursor: false });
  await assert.rejects(old.send('inventory state'), /Update GothicTest/);
  assert.deepEqual(old.commands, ['newgame']);
});

for (const category of [null, 1])
  test('bound toggle and guarded arrow, category ' + category, async () => {
    const { send, commands, ui } = await setup();
    ui.category = category;
    const opened = await send('inventory open');
    assert.equal(opened.active, true);
    assert.equal(opened.changed, true);
    assert.equal((await send('inventory open')).changed, false);
    const view = await send('inventory state');
    assert.equal(view.selected.name, 'Jabłko');
    assert.equal(view.category, category);
    const moved = await send('inventory press right tick=' + view.tick);
    assert.equal(moved.status, 'moved');
    assert.equal(moved.after.selected.instance, 'PEAR');
    assert.equal(moved.after.category, category === null ? null : 2);
    ui.hold = true;
    const next = await send('inventory state');
    assert.equal((await send('inventory press right tick=' + next.tick)).status, 'unchanged');
    ui.hold = false;
    assert.equal((await send('inventory close')).open, false);
    assert.equal((await send('inventory close')).changed, false);
    assert.equal(commands.filter((c) => c === 'key ACTION_INVENTORY 1').length, 2);
    assert.equal(commands.filter((c) => c === 'key RIGHT 1').length, 2);
  });

test('one bound action needs explicit current instance, valid requirements and fresh receipt', async () => {
  const { send, commands, ui, state, item, step } = await setup();
  await send('inventory open');
  const action = async () =>
    'inventory press action APPLE tick=' + (await send('inventory state')).tick;
  item.instance = 'PERMANENT_BONUS';
  await assert.rejects(send(await action()), /Wrong selected/);
  item.instance = 'APPLE';
  const changed = await action();
  item.amount--;
  await assert.rejects(send(changed), /Stale/);
  item.requirements = [{ attribute: 4, value: 70, met: false }];
  const blocked = await send(await action());
  assert.equal(blocked.status, 'blocked');
  assert.deepEqual(blocked.unmet, item.requirements);
  item.requirements = [];
  ui.action = () => {
    item.amount--;
    state.hero.hp += 10;
  };
  const valid = await action();
  const result = await send(valid);
  assert.equal(result.status, 'sent');
  assert.equal(result.before.selected.amount - result.after.selected.amount, 1);
  assert.equal(result.after.hero.hp - result.before.hero.hp, 10);
  await assert.rejects(send(valid), /Stale/);
  assert.equal(commands.filter((c) => c === 'key ACTION_INTERACT 1').length, 1);
  const hurt = await action();
  state.hero.hp--;
  await step();
  await assert.rejects(send(hurt), /Stale/);
  state.dialog = true;
  await step();
  await assert.rejects(send('inventory close'), /dialog/);
  assert.equal(commands.at(-1), 'advance 1');
});

test('inventory pulse is not equip proof, failed toggle is bounded and stale views fail closed', async () => {
  const { send, commands, ui, item, state } = await setup();
  ui.hold = true;
  await assert.rejects(send('inventory open'), /did not open/);
  assert.equal(commands.filter((c) => c === 'key ACTION_INVENTORY 1').length, 1);
  ui.hold = false;
  await send('inventory open');
  item.instance = 'SWORD';
  item.equipped = true;
  const pulse = async () =>
    send('inventory press action SWORD tick=' + (await send('inventory state')).tick);
  const noEffect = await pulse();
  assert.equal(noEffect.status, 'sent');
  assert.equal(noEffect.before.hero.melee, noEffect.after.hero.melee);
  ui.action = () => {
    item.equipped = !item.equipped;
    state.hero.melee = item.equipped ? 'SWORD' : null;
  };
  assert.equal((await pulse()).after.hero.melee, null);
  assert.equal((await pulse()).after.hero.melee, 'SWORD');
  ui.tickOffset = -1;
  await assert.rejects(send('inventory state'), /Stale/);
  assert.equal(startsAction('inventory press action SWORD tick=9'), true);
  assert.equal(startsAction('inventory state'), false);
});

test('known edges start from the canonical node even when only the anchor is currently visible', async () => {
  const map = new Exploration('LOCAL');
  map.enter('NW');
  const a = {
    name: 'A',
    pos: [0, 0, 0],
    visited: true,
    connections: ['B'],
    visible: true,
    technical: false,
  };
  const b = { ...a, name: 'B', pos: [0, 0, 100], connections: [], visited: false };
  await map.local(async () => ({ world: 'NW', tick: 1, points: [a, b] }), 1);
  await map.local(async () => ({ world: 'NW', tick: 2, points: [{ ...a, connections: [] }] }), 2);
  const state = { hero: { x: 0, y: 0, z: 0 } };
  assert.deepEqual(
    map.route(state, 'A').points.map((p) => p.node),
    [1],
  );
  assert.deepEqual(
    map.route(state, 'B').points.map((p) => p.node),
    [1, 2],
  );
  assert.equal(map.route(state, 'B', undefined, '1:2').available, false);
  assert.equal(map.route(state, 'C').available, false);
});

test('invalid map rows, foreign metadata and broken edges are rejected atomically', async () => {
  const map = new Exploration('LOCAL');
  map.enter('NW');
  const a = { name: 'A', pos: [0, 0, 0], visited: true, connections: [] };
  const valid = { ...a, visible: true, technical: false };
  const invalid = { ...valid, name: 'HIDDEN', technical: true };
  await assert.rejects(
    map.local(async () => ({ world: 'NW', tick: 1, points: [valid, invalid] }), 1),
    /Invalid/,
  );
  assert.deepEqual(map.export().points, []);
  const file = { ...map.export(), points: [a] };
  for (const saved of [
    { ...file, flags: {} },
    { ...file, points: [invalid] },
    { ...file, points: [{ ...a, connections: ['HIDDEN'] }] },
  ])
    assert.throws(() => new Exploration('LOCAL', saved).enter('NW'));
  const restored = new Exploration('LOCAL', file);
  restored.enter('NW');
  assert.deepEqual(restored.export(), file);
});

test('explicit mapped weapon digit still requires observed mode and stable frames', async () => {
  const { send, commands, step, control } = await setup({ playerActions: true });
  await assert.rejects(send('draw melee key=F2'));
  const action = await send('draw melee key=2');
  for (let i = 0; i < 4; i++) {
    await step();
    await control.tick();
  }
  const report = await send('action status ' + action.actionId);
  assert.equal(report.status, 'completed');
  assert.equal(report.weaponMode, 3);
  assert.equal(report.ready, true);
  assert.equal(report.key, 2);
  assert.equal(commands.filter((c) => c === 'key 2 3').length, 1);
});

test('acceptance client bounds the route, requires evidence and closes only its own pane', async () => {
  const { send, commands, ui, state, item } = await setup();
  await assert.rejects(verifyInventory(send, 'APPLE', 'hp', Array(33).fill('right')), /32/);
  ui.hold = false;
  await assert.rejects(
    verifyInventory(send, 'PERMANENT_BONUS', 'hp', ['right', 'right']),
    /did not move/,
  );
  assert.equal(state.inventoryOpen, false);
  assert.ok(!commands.includes('key ACTION_INTERACT 1'));
  ui.action = () => {
    state.hero.mana += 3;
    ui.selected.amount--;
  };
  const mana = await verifyInventory(send, 'PEAR', 'mana', []);
  assert.equal(mana.remaining, mana.amount - 1);
  assert.equal(state.inventoryOpen, false);
  ui.selected = item;
  ui.action = () => {
    state.hero.hp += 10;
    item.amount--;
  };
  const hp = await verifyInventory(send, 'APPLE', 'hp', []);
  assert.equal(hp.remaining, hp.amount - 1);
  assert.equal(state.inventoryOpen, false);
  item.instance = 'SWORD';
  item.equipped = true;
  ui.action = () => {
    item.equipped = !item.equipped;
    state.hero.melee = item.equipped ? 'SWORD' : null;
  };
  await send('inventory open');
  assert.equal((await verifyInventory(send, 'SWORD', 'melee', [])).after.hero.melee, null);
  assert.equal((await verifyInventory(send, 'SWORD', 'melee', [])).after.hero.melee, 'SWORD');
  assert.equal(state.inventoryOpen, true);
  item.equipped = false;
  item.instance = 'HEAVY';
  item.requirements = [{ attribute: 4, value: 99, met: false }];
  assert.equal((await verifyInventory(send, 'HEAVY', 'blocked', [])).unmet[0].value, 99);
  assert.equal(commands.filter((c) => c === 'key ACTION_INTERACT 1').length, 4);
});

test('G1 consumption settles before closing and cleanup failure retains the proof', async () => {
  for (const fail of [false, true]) {
    const { send, commands, item, state, ui } = await setup();
    let active = 0;
    let closes = 0;
    ui.action = () => {
      state.hero.hp += 6;
      item.amount--;
      active = 2;
    };
    const delayed = async (c) => {
      if (c === 'get_state') {
        const animations = [{ name: 'IDLE', layer: 1 }];
        if (active > 0) {
          animations.push({ name: 'FOOD', layer: 2 });
          active--;
        }
        return { hero: { animations } };
      }
      if (c === 'inventory close') {
        closes++;
        assert.equal(active, 0);
        if (fail) throw Error('Inventory did not close');
      }
      return send(c);
    };
    const result = verifyInventory(delayed, 'APPLE', 'hp', []);
    if (fail)
      await assert.rejects(result, (e) => {
        assert.match(e.message, /Do not repeat/);
        assert.equal(e.cause.message, 'Inventory did not close');
        assert.equal(e.proof.after.hero.hp - e.proof.before.hero.hp, 6);
        assert.equal(e.proof.remaining, e.proof.amount - 1);
        return true;
      });
    else assert.equal((await result).confirmed, true);
    assert.equal(state.inventoryOpen, fail);
    assert.equal(closes, 1);
    assert.equal(commands.filter((c) => c === 'key ACTION_INTERACT 1').length, 1);
  }
});

test('send CLI, owner queue, real local IPC, simulated world only', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gt-watch-'));
  const directory = process.env.GOTHIC_TEST_LIVE_DIR;
  process.env.GOTHIC_TEST_LIVE_DIR = join(root, 'ipc');
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  const { request, info, ui, commands, state } = mock();
  const spells = [
    { index: 0, instance: 'SCROLL', key: 4, spell: 23, selected: true },
    { index: 1, instance: 'RUNE', key: 5, spell: 21, selected: false },
  ];
  state.hero.animations = [];
  const input = async (c) => {
    if (c === 'sense passage 0 0 100 1 0') {
      commands.push(c);
      return { radius: 25, height: 170, step: 40, directions: [{ angle: 0, obstacle: null }] };
    }
    if (c === 'sense localwp 100 45') {
      commands.push(c);
      return { tick: state.frame, world: state.world, points: [], next: null };
    }
    if (c === 'sense forward all 100 45 4 0') {
      commands.push(c);
      return {
        tick: state.frame,
        world: state.world,
        hero: { pos: [0, 0, state.frame], heading: 0, weaponMode: 0, hp: state.hero.hp },
        blocked: { forward: false, left: false, right: false },
        nearby: [],
        focus: null,
        dialog: null,
      };
    }
    if (c === 'sense spell')
      return structuredClone({ book: spells, drawn: state.hero.weaponMode === 7 });
    if (c === 'key SC_6 3') {
      commands.push(c);
      spells[0].selected = false;
      spells[1].selected = true;
      state.hero.weaponMode = 7;
      state.frame += 4;
      return structuredClone(state);
    }
    return request(c);
  };
  const done = runLive(
    'offline',
    {
      game: root,
      out: root,
      gameLanguage: 'en',
      profile: 'Dummy.ini',
      sync: '',
      newGame: true,
      headed: false,
      policy: 'fair',
    },
    controller.signal,
    ready.resolve,
    async () => ({
      live: { ...info, passages: true, playerActions: true, pid: process.pid, window: 1 },
      request: input,
      close: async () => {},
    }),
  );
  t.after(async () => {
    controller.abort();
    try {
      await done;
    } finally {
      if (directory === undefined) delete process.env.GOTHIC_TEST_LIVE_DIR;
      else process.env.GOTHIC_TEST_LIVE_DIR = directory;
      await rm(root, { force: true, recursive: true });
    }
  });
  const launched = await Promise.race([ready.promise, done]);
  assert.equal(launched.combatWatch, true);
  assert.equal(launched.liveInventoryCursor, true);
  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(import.meta.dirname, '../src/run.ts'), 'send', 'offline', ...args],
      { windowsHide: true, timeout: 10000 },
    );
    return JSON.parse(stdout);
  };
  assert.equal((await cli('inventory', 'state')).open, false);
  assert.equal((await cli('combat', 'watch')).risk, 'clear');
  assert.equal((await cli('inventory', 'open')).changed, true);
  const pane = await cli('inventory', 'state');
  assert.equal(pane.selected.instance, 'APPLE');
  const moved = await cli('inventory', 'press', 'right', 'tick=' + pane.tick);
  assert.equal(moved.after.selected.instance, 'PEAR');
  assert.equal((await cli('inventory', 'close')).changed, true);
  const send = await connectLive('offline', true);
  try {
    const move = await send('move forward 30000');
    const view = await cli('observe', 'radius=100', 'fov=45', 'limit=4');
    assert.equal(view.actionId, move.actionId);
    assert.equal(view.moving, 'FORWARD');
    const passage = await cli('passage', '100');
    assert.equal(passage.forwardRange, 100);
    assert.equal(passage.actionId, move.actionId);
    assert.ok(passage.tick > view.tick);
    await assert.rejects(cli('navigate', 'waypoint', 'WP_123'), /Invalid fair waypoint/);
    assert.equal((await send('action status ' + move.actionId)).status, 'running');
    const stream = new AbortController();
    const samples = [];
    await send.subscribe(
      'observe subscribe rate=10 radius=100 fov=45 limit=4',
      stream.signal,
      (value) => {
        samples.push(value);
        if (samples.length === 2) stream.abort();
      },
    );
    assert.equal(samples.length, 2);
    assert.ok(samples[1].hero.pos[2] > samples[0].hero.pos[2]);
    assert.ok(samples.every((s) => s.actionId === move.actionId && s.moving === 'FORWARD'));
    ui.nearby = [npc()];
    const warning = await send('combat watch');
    assert.equal(warning.risk, 'unsafe');
    assert.equal(warning.actionId, move.actionId);
    state.hero.hp -= 20;
    await send('stop');
    assert.equal((await send('action status ' + move.actionId)).status, 'cancelled');
    assert.equal((await send('combat watch')).lastDamage.hpAfter, 68);
    assert.ok(commands.includes('releasekeys'));
    assert.equal(commands.includes('sense localwp 1500 120'), false);
    const measure = async (cmds) => {
      const ms = [];
      let bytes = 0;
      const n = 20;
      for (let i = 0; i < n; i++) {
        const start = performance.now();
        const results = [];
        for (const c of cmds) results.push(await send(c));
        ms.push(performance.now() - start);
        bytes += Buffer.byteLength(JSON.stringify(results));
      }
      ms.sort((a, b) => a - b);
      return {
        commands: cmds,
        n,
        p50ms: +ms[9].toFixed(2),
        p95ms: +ms[18].toFixed(2),
        meanBytes: Math.round(bytes / n),
      };
    };
    const combined = await measure(['combat watch']);
    const separate = await measure(['get_state', 'combat state', 'observe']);
    t.diagnostic(
      JSON.stringify({ bridge: 'simulated', transport: 'Live IPC', combined, separate }),
    );
  } finally {
    send.close();
  }
  const cycle = await cli('spell', 'cycle', 'next');
  let action = await cli('action', 'status', cycle.actionId);
  for (let n = 0; n < 3 && action.status === 'running'; n++)
    action = await cli('action', 'status', cycle.actionId);
  assert.equal(action.status, 'completed', JSON.stringify(action));
  assert.equal(action.selected, 'RUNE');
  assert.equal(action.ready, true);
  assert.equal(commands.filter((c) => c === 'key SC_6 3').length, 1);
  assert.equal((await cli('waypoints', 'export')).format, 'gothic-discovery-2');
});
