import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';
import { canPick, WitnessedNames } from '../src/live/perception.ts';

function actor(n, name = 'Citizen') {
  return {
    id: 'npc:' + n,
    type: 'npc',
    name,
    instance: 'PRIVATE' + n,
    pos: [0, 0, 110],
    visible: true,
    distance: 110,
    focused: false,
    actions: ['interact npc:' + n],
  };
}

function item(n, placement = 'ground') {
  return {
    id: 'item:' + n,
    type: 'item',
    instance: 'FOOD',
    name: 'Food',
    pos: [0, 0, 107],
    visible: true,
    distance: 107,
    focused: true,
    // Intentionally keep a stale positive offer when a hand replaces ground.
    actions: ['item pick item:' + n],
    placement,
    available: placement === 'ground',
    held: placement === 'held',
    attached: ['held', 'equipped', 'attached'].includes(placement),
    ground: placement === 'ground',
  };
}

async function setup(t, policy, objects) {
  let clock = 20000;
  t.mock.method(performance, 'now', () => clock);
  const state = {
    world: 'WORLD',
    frame: 1,
    stateGeneration: 1,
    hero: {
      hp: 100,
      x: 0,
      y: 0,
      z: 0,
      weaponMode: 0,
      animations: [],
      direction: { x: 0, y: 0, z: 1 },
    },
  };
  const ctx = { ready: true, inventory: [], dialog: null };
  const calls = [];
  async function request(command) {
    calls.push(command);
    if (command === 'newgame' || command === 'load 1') return { ...state };
    if (command === 'advance 20') return { ...state, frame: (state.frame += 20) };
    if (command === 'key ACTION_INTERACT 1') return { ...state, frame: ++state.frame };
    if (command === 'releasekeys' || command.startsWith('face ')) return true;
    if (command === 'sense inventory') return ctx.inventory;
    if (command === 'sense dialog') return ctx.dialog;
    if (command.startsWith('sense history ')) return ctx.history;
    if (command === 'sense journal all') return [];
    if (command.startsWith('sense localwp '))
      return { world: state.world, tick: state.frame, points: [], next: null };
    if (/^sense (?:scan|forward) /.test(command)) {
      const kind = command.split(' ')[2];
      return {
        hero: state.hero,
        world: state.world,
        tick: state.frame,
        dialog: ctx.dialog,
        nearby: objects.filter((e) => kind === 'all' || kind === e.type).map((e) => ({ ...e })),
      };
    }
    if (command.startsWith('sense inspect ')) {
      const row = objects.find((e) => e.id === command.split(' ')[2]);
      if (!row?.visible) throw Error('Entity is no longer visible');
      return { ...row };
    }
    if (command.startsWith('sense ready ')) return ctx.ready;
    throw Error('Unexpected request ' + command);
  }
  const control = new LiveControl(
    {
      policy,
      profile: 'test',
      localWaypoints: true,
      dialogHistory: true,
      perception: true,
      maneuvers: true,
      gameActions: true,
    },
    request,
    '',
    [],
  );
  await control.frame('newgame');
  return {
    control,
    calls,
    ctx,
    state,
    send: (cmd) => control.execute(cmd),
    tick: (dt = 100) => {
      clock += dt;
      return control.tick();
    },
    presses: () => calls.filter((c) => c === 'key ACTION_INTERACT 1'),
  };
}

for (const policy of ['assisted', 'fair']) {
  test(
    policy + ' rejects held, stored, equipped and animated items even with stale offers',
    async (t) => {
      const objects = [item(33, 'held')];
      const { send, tick, presses, calls } = await setup(t, policy, objects);
      for (const place of ['held', 'attached', 'equipped', 'container', 'unknown']) {
        objects[0] = { ...item(33, place), available: true };
        assert.deepEqual((await send('nearby items'))[0].actions, []);
        assert.equal((await send('inspect item:33')).available, false);
        assert.deepEqual((await send('inspect item:33')).actions, []);
        assert.ok(!(await send('actions')).includes('item pick item:33'));
        await send('item pick item:33');
        await tick();
        assert.equal((await send('action status')).status, 'blocked');
      }
      objects[0] = { ...item(33), ownership: 'restricted' };
      const row = (await send('observe')).nearby[0];
      assert.deepEqual(row.actions, []);
      if (policy === 'fair') assert.equal('ownership' in row, false);
      await send('interact item:33');
      await tick();
      assert.equal((await send('action status')).status, 'blocked');
      assert.deepEqual(presses(), []);
      assert.ok(!calls.some((c) => c.startsWith('sense ready')));
    },
  );
  test(policy + ' cancels when a pickup target enters a hand or drops out of focus', async (t) => {
    const objects = [item(33)];
    const { send, tick, presses, ctx } = await setup(t, policy, objects);
    await send('item pick item:33');
    await tick();
    objects[0] = item(33, 'held');
    await tick(350);
    assert.match((await send('action status')).reason, /unavailable/);
    objects[0] = { ...item(33), focused: false };
    await send('item pick item:33');
    await tick();
    await tick(1300);
    assert.match((await send('action status')).reason, /not in focus/);
    objects[0] = item(33);
    ctx.ready = false;
    await send('item pick item:33');
    await tick();
    await tick(350);
    assert.match((await send('action status')).reason, /readiness unconfirmed/);
    assert.deepEqual(presses(), []);
  });
  test(
    policy + ' sequence skips the held duplicate and requires a real inventory delta',
    async (t) => {
      const objects = [item(33, 'held'), item(34)];
      const { send, tick, presses, calls, ctx } = await setup(t, policy, objects);
      await send('sequence ' + JSON.stringify({ steps: [{ do: 'item pick FOOD' }] }));
      await tick();
      await tick(350);
      assert.equal(presses().length, 1);
      assert.ok(calls.includes('sense ready item:34'));
      assert.ok(!calls.includes('sense ready item:33'));
      assert.equal((await send('action status')).status, 'running');
      ctx.inventory = [{ instance: 'FOOD', amount: 1 }];
      await tick(160);
      assert.equal((await send('action status')).status, 'completed');
    },
  );
  test(policy + ' allows a new pickup once the object was visibly dropped', async (t) => {
    const objects = [item(33, 'held')];
    const { send, tick, presses, ctx } = await setup(t, policy, objects);
    await send('item pick item:33');
    await tick();
    assert.equal((await send('action status')).status, 'blocked');
    objects[0] = item(33);
    const fresh = await send('inspect item:33');
    assert.equal(fresh.available, true);
    await send(fresh.actions[0]);
    await tick();
    await tick(350);
    assert.equal(presses().length, 1);
    assert.equal((await send('action status')).status, 'running');
    ctx.inventory = [{ instance: 'FOOD', amount: 1 }];
    await tick(160);
    assert.equal((await send('action status')).status, 'completed');
  });
  test(policy + ' never retries after the original item becomes attached', async (t) => {
    const objects = [item(33)];
    const { send, tick, presses, control } = await setup(t, policy, objects);
    await send('item pick item:33');
    await tick();
    await tick(350);
    assert.equal(presses().length, 1);
    await control.frame('advance 20');
    objects[0] = item(33, 'attached');
    await tick(200);
    assert.equal(presses().length, 1);
    assert.equal((await send('action status')).status, 'blocked');
  });
  test(policy + ' counts only distinct witnessed labels and never hides new answers', async (t) => {
    const objects = [actor(1), { ...actor(2), visible: false }];
    const { send, control, ctx } = await setup(t, policy, objects);
    for (let i = 0; i < 2; ++i) {
      const o = await send('observe');
      assert.equal(o.nearby[0].displayName, 'Citizen');
      assert.equal(o.nearby[0].sharedDisplayNameCount, 1);
      assert.equal(o.nearby[0].ambientLikely, null);
      if (policy === 'fair') assert.ok(!JSON.stringify(o).includes('PRIVATE'));
    }
    objects[1] = actor(2);
    const rows = await send('nearby npc');
    assert.deepEqual(
      rows.map((e) => e.sharedDisplayNameCount),
      [2, 2],
    );
    assert.deepEqual(
      rows.map((e) => e.ambientLikely),
      [true, true],
    );
    assert.ok((await send('actions')).includes('interact npc:1'));
    objects.pop();
    const inspected = await send('inspect npc:1');
    assert.equal(inspected.sharedDisplayNameCount, 2);
    ctx.dialog = {
      phase: 'choice',
      npc: 'npc:1',
      options: [{ id: 'choice:20:3', label: 'New task' }],
    };
    assert.deepEqual(await send('actions'), ['dialog choose choice:20:3']);
    ctx.dialog = null;
    await control.frame('load 1');
    assert.equal((await send('inspect npc:1')).sharedDisplayNameCount, 1);
  });
  test(
    policy + ' dialogue roles retain text and receipts without feeding label counts',
    async (t) => {
      const { send, ctx } = await setup(t, policy, [actor(1)]);
      const choice = { id: 'choice:3:1', label: 'New task', script: 'PRIVATE_TASK' };
      ctx.dialog = {
        instance: 'PRIVATE1',
        npc: 'npc:1',
        name: 'Citizen',
        speaker: 'PRIVATE1',
        options: [choice],
      };
      ctx.history = {
        next: 4,
        events: [
          { seq: 1, type: 'start', participant: 'PRIVATE1', name: 'Citizen' },
          {
            seq: 2,
            type: 'line',
            participant: 'PRIVATE1',
            speaker: 'PRIVATE1',
            text: 'Good morning',
            id: 'PRIVATE_VOICE',
          },
          {
            seq: 3,
            type: 'line',
            participant: 'PRIVATE1',
            speaker: 'PRIVATE_HERO',
            text: 'Hello',
            id: null,
          },
          { seq: 4, type: 'choice', participant: 'PRIVATE1', choice, receiptId: 'receipt:4' },
        ],
      };
      const dialog = await send('dialog state');
      const view = await send('observe');
      const history = await send('dialog history');
      assert.equal(view.nearby[0].sharedDisplayNameCount, 1);
      assert.equal(dialog.name, 'Citizen');
      assert.equal(dialog.options[0].id, choice.id);
      assert.equal(history.next, 4);
      assert.equal(history.events[1].text, 'Good morning');
      assert.equal(history.events[3].receiptId, 'receipt:4');
      assert.equal(history.events[3].choice.label, choice.label);
      if (policy === 'fair') {
        assert.equal(dialog.speaker, 'partner');
        assert.equal(history.events[2].speaker, 'hero');
        assert.equal(history.events[1].id, 'line:2');
        assert.ok(!JSON.stringify({ dialog, view, history }).includes('PRIVATE'));
      } else {
        assert.deepEqual(history, ctx.history);
        assert.deepEqual(dialog, ctx.dialog);
      }
    },
  );
}

test('no estimated placement on partial data and no double-counting from multiple scans', () => {
  const legacy = {
    type: 'item',
    id: 'item:1',
    instance: 'FOOD',
    visible: true,
    actions: ['item pick item:1'],
  };
  assert.ok(canPick(legacy));
  for (const patch of [
    { held: null },
    { placement: 'ground' },
    { ground: true },
    { available: true },
    { held: false },
  ]) {
    assert.equal(canPick({ ...legacy, ...patch }), false);
  }
  const seen = new WitnessedNames();
  const names = seen.annotate([actor(1, 'A'), actor(1, 'A'), actor(2, 'B'), actor(3, '')]);
  assert.deepEqual(
    names.map((e) => e.sharedDisplayNameCount),
    [1, 1, 1, null],
  );
  assert.equal(names[3].displayName, null);
  assert.equal(seen.annotate([actor(2, 'A')])[0].sharedDisplayNameCount, 2);
  assert.equal(seen.annotate([actor(1, 'B')])[0].sharedDisplayNameCount, 1);
});
