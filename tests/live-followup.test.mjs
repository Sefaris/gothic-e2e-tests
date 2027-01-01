import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';
import { startsAction } from '../src/live/ipc.ts';

// Only simulate the transport. Every action goes through the serialized Live owner.
async function session(policy = 'fair', saved, features = {}) {
  const calls = [];
  const hero = {
    hp: 40,
    maxHp: 40,
    weaponMode: 0,
    melee: 'AXE',
    ranged: 'BOW',
    x: 0,
    y: 0,
    z: 0,
    direction: { x: 0, y: 0, z: 1 },
    animations: [],
  };
  const state = { world: 'WORLD', frame: 0, hero, inventoryOpen: false };
  const book = {
    drawn: false,
    selectorOpen: false,
    selectorMoving: false,
    key3Held: false,
    manaCost: null,
    book: [
      {
        index: 0,
        instance: 'ITSC_INSTANTFIREBALL',
        spell: 23,
        key: 4,
        slot: 1,
        kind: 'scroll',
        selected: true,
      },
      {
        index: 1,
        instance: 'ITSC_LIGHTHEAL',
        spell: 21,
        key: 5,
        slot: 2,
        kind: 'scroll',
        selected: false,
      },
    ],
  };
  const points = ['SPAWN_OW_MEATBUG_01_01', 'SPAWN_TOTURIAL_CHICKEN_2_2'].map((name, i, a) => ({
    name,
    pos: [0, 0, i * 240],
    visited: !i,
    technical: false,
    visible: true,
    connections: [a[1 - i]],
  }));
  const ui = { nearby: [], loot: null, inventory: [], events: [], onKey: () => {} };
  const request = async (c) => {
    calls.push(c);
    if (c === 'sense spell') return structuredClone(book);
    if (c === 'sense loot') return structuredClone(ui.loot);
    if (c === 'sense loot 1')
      return structuredClone({
        tick: state.frame,
        stateGeneration: state.stateGeneration,
        source: null,
        ...(ui.loot ?? { kind: 'closed' }),
      });
    if (c === 'sense inventory') return structuredClone(ui.inventory);
    if (c === 'sense ray 0 95') return { hit: false, floor: 0 };
    if (c === 'stock') return { offer: [], request: [] };
    if (c === 'sense contacts 0 1') return { cursor: 1, gap: false, events: ui.events };
    if (c.startsWith('sense localwp ') || c === 'sense graph 0 50')
      return structuredClone({ world: state.world, tick: state.frame, points, next: null });
    if (c.startsWith('sense forward ') || c.startsWith('sense scan '))
      return structuredClone({
        world: state.world,
        tick: state.frame,
        hero,
        nearby: ui.nearby,
        events: ui.events,
        cursor: ui.events.length,
        dialog: null,
      });
    if (c === 'releasekeys') {
      book.key3Held = false;
      return true;
    }
    if (c === 'keydown 3') book.key3Held = true;
    else if (c === 'keyup 3') book.key3Held = false;
    else if (c.startsWith('key ')) ui.onKey(c);
    else if (c.startsWith('sense modalback ')) ui.onModalBack(c);
    else if (
      ![
        'advance 1',
        'newgame',
        'offer APPLE 1',
        'request BEER 1',
        'keydown ACTION_ATTACK',
        'keydown ACTION_FORWARD',
        'keyup ACTION_FORWARD',
      ].includes(c)
    )
      throw Error('Unexpected ' + c);
    state.frame++;
    return structuredClone(state);
  };
  const host = new LiveControl(
    {
      policy,
      profile: 'Test.ini',
      playerActions: true,
      ...features,
      perception: true,
      localWaypoints: true,
      gameActions: true,
      maneuvers: true,
      combatCursor: true,
      liveInventoryCursor: true,
    },
    request,
    '',
    [],
    saved,
  );
  await host.frame('newgame');
  const step = async (count = 1) => {
    for (let i = 0; i < count; i++) {
      await host.frame('advance 1');
      await host.tick();
    }
    return host.actionStatus();
  };
  function select(index) {
    hero.weaponMode = 7;
    book.drawn = true;
    for (const entry of book.book) entry.selected = entry.index === index;
  }
  return { calls, host, step, send: (c) => host.execute(c), select, state, book, hero, points, ui };
}

test('fair discovery migrates names before lookup, route, actor memory and export', async () => {
  const debug = await session('assisted');
  const raw = (await debug.send('waypoints list all')).points;
  await debug.send('waypoints list');
  const old = await debug.send('waypoints export');
  assert.equal(old.format, 'gothic-discovery-1');
  assert.equal(old.points[0].name, raw[0].name);
  const a = await session('fair', old);
  const migrated = await a.send('waypoints export');
  const [start, end] = migrated.points;
  assert.equal(migrated.format, 'gothic-discovery-2');
  assert.match(start.name, /^WP_[0-9A-F]{24}$/);
  assert.deepEqual(start.connections, [end.name]);
  assert.deepEqual(await a.send('waypoints find SPAWN'), []);
  assert.equal((await a.send('route to ' + raw[1].name)).available, false);
  const route = await a.send('route to ' + end.name);
  assert.deepEqual(
    route.points.map((p) => p.name),
    [start.name, end.name],
  );
  a.ui.nearby = [
    { type: 'npc', name: 'Bob', id: 'npc:2', visible: true, distance: 250, pos: [0, 0, 250] },
  ];
  await a.send('observe');
  const actor = (await a.send('npc find bob'))[0];
  assert.equal(actor.lastSeen.waypoint, end.name);
  for (const cmd of [
    'waypoints list local',
    'waypoints list discovered',
    'waypoints export',
    'npc find bob',
  ])
    assert.doesNotMatch(JSON.stringify(await a.send(cmd)), /SPAWN|MEATBUG|CHICKEN/);
  assert.deepEqual(await a.send('waypoints export'), migrated);
  await assert.rejects(a.send('waypoints list all'), /assisted/);
  assert.ok(!a.calls.some((c) => /^sense (graph|route|findwp)/.test(c)));
  const b = await session('fair', migrated);
  await b.send('waypoints list');
  assert.deepEqual(await b.send('waypoints export'), migrated);
  assert.deepEqual(await b.send('npc find bob'), []);
  await assert.rejects(session('fair', { ...old, format: migrated.format }), /fair waypoint/);
  await assert.rejects(session('fair', { ...migrated, world: 'OTHER' }), /world/);
  await assert.rejects(session('fair', { ...migrated, flags: { X: 1 } }), /map/);
});

test('fair escape checks fresh endpoint safety, including a lost threat', async () => {
  const a = await session();
  const home = (await a.send('waypoints list')).points[0].name;
  a.ui.nearby = [
    { type: 'npc', id: 'npc:7', distance: 220, visible: true, hostile: true, pos: [0, 0, 220] },
  ];
  assert.equal((await a.send('combat watch')).risk, 'unsafe');
  a.ui.nearby = [];
  await a.send('escape ' + home);
  const lost = await a.step();
  assert.equal(lost.status, 'blocked', JSON.stringify(lost));
  assert.match(lost.reason, /unsafe|unconfirmed/);
  const b = await session();
  await b.send('escape ' + home);
  const clear = await b.step();
  assert.equal(clear.status, 'completed', JSON.stringify(clear));
  assert.ok(![...a.calls, ...b.calls].some((c) => /^sense route|^face |^teleport/.test(c)));
});

test('fair escape starts on a learned edge and stop cancels the sole movement owner', async () => {
  const { send, step, calls, host } = await session();
  const dest = (await send('waypoints list')).points[1].name;
  const { actionId } = await send('escape ' + dest);
  const status = await step();
  assert.equal(status.moving, true, JSON.stringify(status));
  assert.ok(calls.includes('keydown ACTION_FORWARD'));
  await send('stop');
  assert.equal(calls.at(-1), 'releasekeys');
  assert.equal(host.actionStatus(actionId).status, 'cancelled');
  await step();
  assert.equal(calls.filter((c) => c === 'keydown ACTION_FORWARD').length, 1);
});

test('G1 plunder needs a corpse, an active pane, the selected stack and an observed gain', async () => {
  const { ui, calls, send } = await session();
  const animal = {
    type: 'npc',
    id: 'npc:27',
    hp: 0,
    dead: true,
    knockout: false,
    visible: true,
    focused: true,
    distance: 73,
    pos: [0, 0, 73],
  };
  ui.nearby = [animal];
  const stack = { instance: 'ITFOMUTTONRAW', amount: 1 };
  ui.onKey = (c) => {
    if (c === 'key ACTION_INTERACT 1')
      ui.loot = {
        kind: 'corpse',
        transfer: 'action-right',
        active: true,
        selected: stack.instance,
        items: [stack],
      };
    if (c === 'key ACTION_USE+RIGHT 1') {
      ui.inventory = [stack];
      ui.loot = null;
    }
  };
  const legacy = await send('loot open npc:27');
  assert.equal(legacy.opened, true);
  assert.equal(legacy.sourceVerified, false);
  const pane = await send('loot state');
  assert.deepEqual([pane.source, pane.tick, pane.stateGeneration], [null, null, null]);
  await assert.rejects(send('loot take ITFOMUTTONRAW source=npc:27 generation=1'), /Update/);
  await assert.rejects(send('loot take BEER'), /Select/);
  ui.loot.active = false;
  await assert.rejects(send('loot take ITFOMUTTONRAW'), /Select/);
  ui.loot.active = true;
  ui.loot.transfer = 'unknown';
  await assert.rejects(send('loot take ITFOMUTTONRAW'), /Unexpected loot transfer/);
  ui.loot.transfer = 'action-right';
  const r = await send('loot take ITFOMUTTONRAW');
  assert.equal(r.sourceVerified, false);
  assert.equal(r.source, null);
  assert.equal(r.evidence, 'last-stack-closed');
  assert.equal(r.gained, 1);
  assert.deepEqual(
    calls.filter((c) => c.startsWith('key ')),
    ['key ACTION_INTERACT 1', 'key ACTION_USE+RIGHT 1'],
  );
  await send('loot open npc:27');
  assert.equal((await send('loot take ITFOMUTTONRAW')).confirmed, false);
});

async function plunder(chest = false) {
  const mock = await session('fair', undefined, { lootSource: 1 });
  const { ui, state, step } = mock;
  state.stateGeneration = 3;
  await step();
  const type = chest ? 'container' : 'npc';
  const id = chest ? 'mob:27' : 'npc:27';
  ui.nearby = [
    {
      type,
      id,
      dead: !chest,
      knockout: false,
      visible: true,
      focused: true,
      distance: 70,
      pos: [0, 0, 70],
      actions: [],
    },
  ];
  const pane = (runtimeId = id, amount = 1) => ({
    kind: chest ? 'container' : 'corpse',
    active: true,
    selected: 'APPLE',
    source: runtimeId === null ? null : { runtimeId, type },
    items: [{ instance: 'APPLE', amount }],
  });
  const other = chest ? 'mob:28' : 'npc:28';
  const take = 'loot take APPLE source=' + id + ' generation=3';
  const open = 'loot open ' + id;
  return { ...mock, pane, id, other, take, open };
}

test('an active unscoped pane accounts for items without authenticating an owner', async () => {
  for (const chest of [false, true])
    for (const revision of [undefined, 7])
      for (const close of [false, true]) {
        const { ui, pane, send, calls, state, take } = await plunder(chest);
        const stamp = revision ? { paneRevision: revision } : {};
        ui.loot = { ...pane(null, 2), ...stamp, ...(!chest && { transfer: 'action-right' }) };
        ui.inventory = [{ instance: 'APPLE', amount: 4 }];
        const before = state.frame;
        await assert.rejects(send(take), /source/);
        ui.onKey = () => {
          ui.inventory = [{ instance: 'APPLE', amount: close ? 6 : 5 }];
          ui.loot = { ...(close ? { kind: 'closed' } : pane(null)), ...stamp };
        };
        const receipt = await send('loot take APPLE');
        assert.equal(receipt.confirmed, true);
        assert.equal(receipt.sourceVerified, false);
        assert.deepEqual([receipt.source, receipt.afterSource], [null, null]);
        assert.deepEqual(
          [receipt.inventoryBefore, receipt.inventoryAfter, receipt.gained],
          [4, close ? 6 : 5, close ? 2 : 1],
        );
        assert.deepEqual(
          [receipt.paneBefore, receipt.paneAfter, receipt.removed],
          [2, close ? null : 1, close ? null : 1],
        );
        assert.deepEqual(
          [receipt.beforeTick, receipt.tick, receipt.stateGeneration],
          [before, state.frame, 3],
        );
        assert.ok(receipt.tick > before);
        assert.deepEqual(
          [receipt.beforeRevision, receipt.paneRevision],
          [revision ?? null, revision ?? null],
        );
        assert.equal(receipt.evidence, close ? 'last-stack-closed' : 'matching-deltas');
        assert.deepEqual(
          calls.filter((c) => c.startsWith('key ')),
          [chest ? 'key ACTION_USE 1' : 'key ACTION_USE+RIGHT 1'],
        );
      }
});

test('generic take requires a classified active pane and the actual selected stack before input', async () => {
  const { ui, pane, send, calls } = await plunder();
  for (const bad of [
    { kind: 'unknown' },
    { kind: 'closed' },
    { active: false },
    { active: 'true' },
    { selected: 'BEER' },
    { items: [] },
    { items: [{ instance: 'APPLE', amount: 0 }] },
    { items: [{ instance: 'APPLE', amount: 1.5 }] },
    { paneRevision: 0 },
    { source: undefined },
    { tick: 0 },
  ]) {
    ui.loot = { ...pane(null), ...bad };
    await assert.rejects(send('loot take APPLE'));
  }
  assert.deepEqual(
    calls.filter((c) => c.startsWith('key ')),
    [],
  );
});

test('a change in pane, kind, owner evidence or quantity cannot confirm generic take', async () => {
  for (const change of [
    'swap',
    'lost-revision',
    'swap-close',
    'kind',
    'owner',
    'gain',
    'short',
    'extra',
    'stale',
    'reload',
  ]) {
    const { ui, pane, send, state, calls } = await plunder();
    ui.loot = { ...pane(null, 2), paneRevision: 5 };
    if (change === 'extra') ui.loot.items.push({ instance: 'BEER', amount: 1 });
    ui.onKey = () => {
      ui.inventory = [
        { instance: 'APPLE', amount: ['gain', 'extra', 'swap-close'].includes(change) ? 2 : 1 },
      ];
      ui.loot = { ...pane(change === 'owner' ? undefined : null), paneRevision: 5 };
      if (['short', 'extra', 'swap-close'].includes(change))
        ui.loot = { kind: 'closed', paneRevision: 5 };
      if (change.startsWith('swap')) ui.loot.paneRevision++;
      if (change === 'lost-revision') delete ui.loot.paneRevision;
      if (change === 'kind') ui.loot.kind = 'container';
      if (change === 'stale') ui.loot.tick = state.frame;
      if (change === 'reload') state.stateGeneration++;
    };
    const transfer = send('loot take APPLE');
    if (change === 'stale' || change === 'reload') await assert.rejects(transfer, /Stale/);
    else {
      const r = await transfer;
      assert.deepEqual(
        [r.confirmed, r.sourceVerified, r.evidence, r.source],
        [false, false, null, null],
      );
      if (change !== 'gain') assert.equal(r.removed, null);
    }
    assert.equal(calls.filter((c) => c.startsWith('key ')).length, 1);
  }
});

test('a replacement before final closure invalidates even a scoped receipt', async () => {
  const { ui, pane, send, take } = await plunder(true);
  ui.loot = { ...pane(), paneRevision: 9 };
  ui.onKey = () => {
    ui.inventory = [{ instance: 'APPLE', amount: 1 }];
    ui.loot = { kind: 'closed', paneRevision: 10 };
  };
  const r = await send(take);
  assert.deepEqual([r.confirmed, r.sourceVerified, r.evidence], [false, false, null]);
});

test('HUD visibility alone leaves actions, perception, movement and actual combat risk intact', async () => {
  for (const policy of ['fair', 'assisted']) {
    const { state, send, host, calls, hero, ui, step } = await session(policy, undefined, {
      worldView: 1,
    });
    hero.weaponMode = 3;
    state.characterScreenOpen = false;
    state.menuOpen = false;
    state.worldView = { paused: false, showPlayerStatus: true };
    await step();
    const ordinary = await send('actions');
    assert(ordinary.includes('attack') && ordinary.includes('move forward 250'));
    state.worldView.showPlayerStatus = false;
    await step();
    assert.equal(host.state.worldView.showPlayerStatus, false);
    assert.deepEqual(await send('actions'), ordinary);
    assert.equal((await send('observe')).tick, state.frame);
    assert.equal((await send('combat watch interrupt=on radius=1200')).safe, true);
    const move = await send('move forward 5000');
    await step();
    assert.equal(host.actionStatus(move.actionId).status, 'running');
    assert.equal(host.state.moving, 'FORWARD');
    assert(calls.includes('keydown ACTION_FORWARD'));
    ui.nearby = [
      {
        type: 'npc',
        id: 'npc:2',
        name: 'Enemy',
        distance: 700,
        hostile: true,
        hp: 30,
        visible: true,
        actions: [],
        pos: [0, 0, 700],
      },
    ];
    await step();
    assert.equal(host.actionStatus(move.actionId).watchInterruption.kind, 'pre-contact');
    assert.equal((await send('combat watch')).risk, 'unsafe');
    assert.equal((await send('observe')).nearby[0].id, 'npc:2');
    await send('attack');
    assert(calls.includes('keydown ACTION_ATTACK'));
    await send('stop');
    state.worldView.showPlayerStatus = true;
    await step();
    assert.deepEqual(await send('actions'), ordinary);
    assert.equal(host.state.combatWatch, 'active');
  }
});

test('unidentified pause offers supported diagnostics without inventing back or closure', async () => {
  for (const policy of ['fair', 'assisted'])
    for (const liveShot of [false, true]) {
      const { state, send, host, calls } = await session(policy, undefined, {
        worldView: 1,
        liveShot,
      });
      state.menuOpen = false;
      state.characterScreenOpen = false;
      const diagnostics = liveShot ? ['get_state', 'shot', 'observe'] : ['get_state', 'observe'];
      for (const showPlayerStatus of [true, false]) {
        state.worldView = { paused: true, showPlayerStatus };
        await host.frame('advance 1');
        const count = calls.length;
        assert.deepEqual(await send('actions'), diagnostics);
        const observed = await send('observe');
        assert.equal(observed.reason, 'unknown-screen');
        assert.deepEqual(observed.worldView, state.worldView);
        assert.equal(observed.tick, state.frame);
        const scan = await send('combat state');
        assert.deepEqual([scan.safe, scan.paused, scan.reason], [null, true, 'unknown-screen']);
        assert.equal((await send('combat watch')).risk, 'unknown');
        assert.equal(calls.length, count);
      }
      await send('press esc');
      assert.equal(calls.filter((c) => c === 'key ESCAPE 1').length, 1);
      assert.deepEqual(await send('actions'), diagnostics);
      state.menuOpen = true;
      await host.frame('advance 1');
      assert.deepEqual(await send('actions'), ['get_state', 'press esc']);
      state.menuOpen = false;
      state.worldView.paused = false;
      await host.frame('advance 1');
      assert((await send('actions')).includes('move forward 250'));
    }
});

test('public input capture and Back require a current report, never a hidden HUD or previous key', async () => {
  for (const policy of ['fair', 'assisted']) {
    const { state, send, host, calls, ui } = await session(policy, undefined, {
      worldView: 1,
      publicModal: 1,
      liveShot: true,
    });
    state.stateGeneration = 3;
    state.worldView = { paused: false, showPlayerStatus: false };
    const diagnostic = ['get_state', 'shot', 'observe'];
    const panel = (backKey, overrides = {}) => ({
      tick: state.frame + 1,
      stateGeneration: 3,
      backKey,
      ...overrides,
    });
    state.publicModal = panel(null);
    await host.frame('advance 1');
    assert.deepEqual(await send('actions'), diagnostic);
    assert.equal((await send('combat state')).reason, 'public-modal');
    state.publicModal = panel('esc');
    await host.frame('advance 1');
    const withBack = [...diagnostic, 'press esc'];
    assert.deepEqual(await send('actions'), withBack);
    assert.deepEqual((await send('observe')).publicModal, state.publicModal);
    assert(!calls.some((c) => c.startsWith('key ')));
    ui.onKey = () => {
      state.publicModal = panel('esc');
    };
    const after = await send('press esc');
    assert.equal(after.publicModal.tick, state.frame);
    assert.equal(after.closed, undefined);
    assert.deepEqual(await send('actions'), withBack);
    state.menuOpen = true;
    state.publicModal = panel('esc');
    await host.frame('advance 1');
    assert.deepEqual(await send('actions'), diagnostic);
    state.menuOpen = false;
    for (const value of [
      () => state.publicModal,
      () => panel('esc', { stateGeneration: 2 }),
      () => panel('enter'),
      () => null,
    ]) {
      state.publicModal = value();
      await host.frame('advance 1');
      assert.equal(host.state.publicModal, null);
      assert.ok((await send('actions')).includes('move forward 250'));
    }
    assert.equal(calls.filter((c) => c === 'key ESCAPE 1').length, 1);
  }
  const old = await session();
  old.state.stateGeneration = 1;
  old.state.publicModal = { tick: old.state.frame + 1, stateGeneration: 1, backKey: 'esc' };
  await old.step();
  assert.ok((await old.send('actions')).includes('move forward 250'));
});

test('open never verifies another focused corpse or chest of the same kind or a generic panel', async () => {
  for (const chest of [true, false])
    for (const generic of [false, true]) {
      const { ui, pane, send, other, open, take, calls } = await plunder(chest);
      ui.onKey = () => {
        ui.loot = pane(generic ? null : other);
      };
      const reply = await send(open);
      assert.equal(reply.opened, false);
      assert.equal(reply.sourceVerified, false);
      assert.equal((await send('loot state')).source?.runtimeId ?? null, generic ? null : other);
      await assert.rejects(send('loot take APPLE'), /source/);
      await assert.rejects(send(take), /source/);
      assert.deepEqual(
        calls.filter((c) => c.startsWith('key ')),
        ['key ACTION_INTERACT 1'],
      );
    }
});

test('same item deltas cannot authenticate a switched or lost source', async () => {
  for (const chest of [true, false])
    for (const lost of [false, true]) {
      const { ui, pane, send, other, open, take, id } = await plunder(chest);
      ui.onKey = () => {
        ui.loot = pane(id, 2);
      };
      assert.equal((await send(open)).sourceVerified, true);
      ui.onKey = () => {
        ui.inventory = [{ instance: 'APPLE', amount: 1 }];
        ui.loot = pane(lost ? null : other);
      };
      const r = await send(take);
      assert.equal(r.confirmed, false);
      assert.equal(r.sourceVerified, false);
      assert.equal(r.afterSource?.runtimeId ?? null, lost ? null : other);
      assert.equal(r.removed, null);
      assert.equal(r.evidence, null);
    }
});

test('generation, tick, world and explicit constraints are checked on both sides of input', async () => {
  const { ui, pane, send, open, take, state, step, calls } = await plunder();
  ui.onKey = () => {
    ui.loot = pane();
  };
  assert.equal((await send(open)).opened, true);
  ui.loot.tick = state.frame - 1;
  await assert.rejects(send(take), /Stale/);
  ui.loot = pane();
  state.stateGeneration++;
  await step();
  await assert.rejects(send(take), /expired/);
  await assert.rejects(send('loot take APPLE'), /expired/);
  assert.equal(calls.filter((c) => c.startsWith('key ACTION_USE')).length, 0);
  for (const change of ['world', 'stateGeneration', 'tick', 'unknown']) {
    const m = await plunder();
    m.ui.loot = m.pane();
    m.ui.onKey = () => {
      m.ui.inventory = [{ instance: 'APPLE', amount: 1 }];
      m.ui.loot = null;
      if (change === 'world') m.state.world = 'NEW';
      if (change === 'stateGeneration') m.state.stateGeneration++;
      if (change === 'tick') m.ui.loot = { kind: 'closed', tick: m.state.frame };
      if (change === 'unknown') m.ui.loot = { kind: 'unknown' };
    };
    await assert.rejects(m.send(m.take), /Stale|Unknown/);
    assert.equal(m.calls.filter((c) => c.startsWith('key ACTION_USE')).length, 1);
  }
});

test('verified transfer requires matching source or stamped closure with exact sole gain', async () => {
  for (const chest of [true, false])
    for (const result of ['partial', 'last', 'short', 'extra']) {
      const { ui, pane, send, open, take, id, state } = await plunder(chest);
      ui.onKey = () => {
        ui.loot = pane(id, 2);
      };
      const observed = await send(open);
      assert.equal(observed.opened, true);
      assert.equal(observed.pane.tick, state.frame);
      if (result === 'extra') ui.loot.items.push({ instance: 'BEER', amount: 1 });
      ui.onKey = () => {
        ui.inventory = [
          { instance: 'APPLE', amount: result === 'last' || result === 'extra' ? 2 : 1 },
        ];
        ui.loot = result === 'partial' ? pane() : null;
      };
      const r = await send(take);
      assert.equal(r.confirmed, ['partial', 'last'].includes(result));
      assert.deepEqual(r.source, observed.pane.source);
      assert.equal(r.stateGeneration, 3);
      assert.equal(r.beforeTick, observed.pane.tick);
      assert.equal(r.tick, state.frame);
      assert.equal(
        r.evidence,
        result === 'partial' ? 'matching-deltas' : result === 'last' ? 'last-stack-closed' : null,
      );
    }
});

test('knockout is neither a threat nor a corpse, event survives a late poll', async () => {
  const { ui, send, calls } = await session();
  ui.nearby = [
    {
      type: 'npc',
      id: 'npc:1',
      visible: true,
      focused: true,
      pos: [0, 0, 100],
      distance: 100,
      hostile: true,
      dead: false,
      knockout: true,
      hp: 1,
    },
  ];
  ui.events = [
    {
      id: 1,
      tick: 1,
      type: 'hit',
      source: 'hero',
      target: 'npc:1',
      hpBefore: 6,
      hpAfter: 1,
      dead: false,
      knockout: true,
      evidence: 'engine',
    },
  ];
  const scan = await send('combat state after=0');
  assert.equal(scan.visible[0].disposition, 'knockout');
  assert.equal(scan.visible[0].danger, false);
  assert.deepEqual(scan.events, ui.events);
  await assert.rejects(send('loot open npc:1'), /corpse/);
  ui.nearby[0].hp = 0;
  ui.nearby[0].knockout = false;
  await assert.rejects(send('loot open npc:1'), /corpse/);
  assert.ok(!calls.includes('key ACTION_INTERACT 1'));
});

test('spell cycle uses the observed digit, requires three distinct confirmations and supports slot 0', async () => {
  for (const [command, key, wire] of [
    ['spell cycle', 5, 'SC_6'],
    ['spell cycle previous', 0, 'SC_11'],
  ]) {
    const { book, send, select, calls, step, host } = await session();
    Object.assign(book.book[1], { key, slot: key === 0 ? 7 : 2, kind: 'rune' });
    assert.ok(startsAction(command));
    await send(command);
    await step();
    assert.equal(calls.at(-1), 'key ' + wire + ' 3');
    select(1);
    await step();
    await host.tick();
    await host.tick();
    assert.equal(host.actionStatus().status, 'running');
    const result = await step(2);
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.selected, 'ITSC_LIGHTHEAL');
    assert.equal(result.ready, true);
    assert.equal((await send('spell state')).manaCost, null);
  }
});

test('cycle does not invent an unbound key, accept a duplicate or claim an ignored switch', async () => {
  for (const key of [null, 4, 3]) {
    const { book, send, calls, step } = await session();
    book.book[1].key = key;
    await send('spell cycle next');
    assert.equal((await step()).status, 'blocked');
    assert.ok(!calls.some((c) => c.startsWith('key ')));
  }
  const { send, step, state } = await session();
  await send('spell cycle');
  await step();
  state.frame += 101;
  assert.equal((await step()).status, 'blocked');
});

test('3 + Up waits for an observed settled selector, then releases 3 and verifies selection', async () => {
  const { book, send, step, select, calls } = await session();
  await send('spell cycle up');
  await step();
  assert.equal(book.key3Held, true);
  select(0);
  await step();
  book.selectorOpen = true;
  book.selectorMoving = true;
  await step();
  assert.ok(!calls.includes('key UP 1'));
  book.selectorMoving = false;
  await step();
  assert.equal(book.key3Held, false);
  assert.deepEqual(
    calls.filter((c) => c.startsWith('key')),
    ['keydown 3', 'key UP 1', 'keyup 3'],
  );
  select(1);
  const result = await step(3);
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.equal(result.arrowSent, true);
  assert.equal(result.displacementXZ, 0);
});

test('a forward step with the old selection reports displacement and never confirms a cycle', async () => {
  const { book, send, step, select, calls, state } = await session();
  await send('spell cycle up');
  await step();
  select(0);
  book.selectorOpen = true;
  await step();
  state.hero.x += 105;
  state.frame += 101;
  const result = await step();
  assert.equal(result.status, 'blocked');
  assert.equal(result.ready, false);
  assert.equal(result.displacementXZ, 105);
  assert.equal(calls.filter((c) => c === 'key UP 1').length, 1);
  assert.equal(book.key3Held, false);
});

test('changing the registered book mid-action never counts as a successful cycle', async () => {
  for (const command of ['spell cycle next', 'spell cycle up']) {
    const { book, send, select, step } = await session();
    await send(command);
    await step();
    book.book[1].instance = 'OTHER_RUNE';
    select(1);
    const result = await step();
    assert.equal(result.status, 'blocked');
    assert.equal(result.reason, 'spellbook changed');
    assert.equal(book.key3Held, false);
  }
});

test('3 + Up never walks blindly or leaves a held digit after stop, injury, timeout or old DLL', async () => {
  for (const reason of ['stop', 'injury', 'timeout', 'old']) {
    const { book, send, step, calls, state, host } = await session();
    if (reason === 'old') delete book.selectorMoving;
    await send('spell cycle up');
    await step();
    if (reason === 'stop') await send('stop');
    if (reason === 'timeout') state.frame += 101;
    if (reason === 'injury') state.hero.hp--;
    await step();
    assert.equal(book.key3Held, false, reason);
    assert.ok(!calls.includes('key UP 1'));
    if (reason === 'old') assert.ok(!calls.includes('keydown 3'));
    assert.equal(
      host.actionStatus().status,
      reason === 'stop' ? 'cancelled' : reason === 'injury' ? 'interrupted' : 'blocked',
    );
  }
});

test('custom ranged shortcut is verified against the observed mode', async () => {
  const { send, step, calls, hero } = await session();
  await send('draw ranged key=8');
  await step();
  assert.equal(calls.at(-1), 'key SC_9 3');
  hero.weaponMode = 3;
  assert.equal((await step(3)).status, 'running');
  hero.weaponMode = 5;
  assert.equal((await step(3)).ready, true);
});

test('barter stays isolated from the hero cursor and direct offers remain assisted', async () => {
  for (const policy of ['fair', 'assisted']) {
    const { state, send, step, calls } = await session(policy);
    state.trade = 'barter';
    state.inventoryOpen = true;
    await step();
    const cursor = await send('inventory state');
    assert.equal(cursor.pane, 'trade');
    assert.equal(cursor.selected, null);
    if (policy === 'fair') {
      await send('press Right');
      assert.equal(calls.at(-1), 'key RIGHT 1');
      await assert.rejects(send('inventory press right'));
      assert.ok(!calls.includes('stock'));
    }
    for (const c of ['trade offer APPLE', 'trade request BEER']) {
      if (policy === 'fair') await assert.rejects(send(c), /assisted/);
      else await send(c);
    }
    assert.equal(calls.includes('offer APPLE 1'), policy === 'assisted');
    assert.equal(calls.includes('request BEER 1'), policy === 'assisted');
  }
});

test('scoped modal Back consumes exactly one current request; does not claim closure', async () => {
  const { state, send, host, calls, ui } = await session('assisted', undefined, {
    worldView: 1,
    publicModal: 1,
    liveShot: true,
    virtualPointer: 1,
  });
  state.stateGeneration = 3;
  state.worldView = { paused: false, showPlayerStatus: false };
  const panel = () => ({
    tick: state.frame + 1,
    stateGeneration: 3,
    backKey: 'esc',
    backMethod: 'scoped',
  });
  state.publicModal = panel();
  await host.frame('advance 1');
  assert.ok((await send('actions')).includes('press esc'));
  let requests = 0;
  ui.onModalBack = (c) => {
    const tick = state.frame;
    assert.equal(c, `sense modalback 3 ${tick}`);
    state.modalBack = {
      consumed: true,
      proof: false,
      stateGeneration: 3,
      fromTick: tick,
      tick: tick + 1,
    };
    if (++requests === 1) state.publicModal = panel();
    else {
      state.publicModal = null;
      state.worldView = { paused: false, showPlayerStatus: true };
    }
  };
  const first = await send('press ESC');
  assert.equal(first.publicModal.backMethod, 'scoped');
  assert.equal(first.modalBack.proof, false);
  assert.equal(first.closed, undefined);
  const second = await send('press esc');
  assert.equal(second.publicModal, null);
  assert.equal(second.modalBack.proof, false);
  assert.equal(requests, 2);
  assert.equal(calls.filter((c) => c.startsWith('key ')).length, 0);
  state.publicModal = panel();
  state.worldView = { paused: false, showPlayerStatus: false };
  await host.frame('advance 1');
  ui.onModalBack = () => {
    state.publicModal = panel();
    state.modalBack = { consumed: false };
  };
  await assert.rejects(send('press esc'), /not verified/);
});
