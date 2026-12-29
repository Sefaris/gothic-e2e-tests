import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { LiveControl } from '../src/live/control.ts';
import { runLive } from '../src/live/owner.ts';
import { connectLive } from '../src/live/ipc.ts';

// Only the labels, visible IDs, snapshot and frame are from the third
// archived menu. All bindings, balances and subsequent events are synthetic.
function bridge() {
  const commands = [];
  const info = {
    id: randomUUID(),
    pid: process.pid,
    window: 1,
    profile: 'Dummy.ini',
    policy: 'fair',
    perception: true,
    gameActions: true,
    maneuvers: true,
    localWaypoints: true,
    dialogHistory: true,
    dialogReceipts: true,
  };
  const state = {
    world: 'NEWWORLD',
    stateGeneration: 7,
    frame: 576,
    dialog: true,
    hero: { hp: 100, maxHp: 100, mana: 10, maxMana: 10, weaponMode: 0, x: 0, y: 0, z: 0 },
  };
  const data = {
    conversation: 2,
    cursor: 10,
    dialog: {
      phase: 'choice',
      npc: 'npc:42',
      name: 'Mika',
      snapshot: 3,
      condition: 'PRIVATE',
      instance: 'PRIVATE',
      options: [
        { id: 'choice:3:1', label: 'Czemu nie? Oto twoje 10 sztuk złota.', script: 'PRIVATE' },
        { id: 'choice:3:2', label: 'Muszę się zastanowić.', info: 'PRIVATE' },
      ],
    },
    currency: {
      kind: 'trade',
      unit: 'Złoto',
      amount: 12,
      source: 'inventory',
      instance: 'PRIVATE',
    },
    journal: [
      {
        id: 'quest:1',
        title: 'Example',
        section: 'mission',
        status: 'running',
        latest: 'Two',
        entries: ['Two', 'One'],
        flag: 'PRIVATE',
      },
    ],
    hidden: 'PRIVATE',
  };
  const events = [];
  const m = {
    commands,
    info,
    state,
    data,
    events,
    gap: false,
    change: () => {},
    ack: () => {},
    context: () => {},
  };
  m.request = async (command) => {
    commands.push(command);
    if (command === 'newgame' || command === 'load 1') return structuredClone(state);
    if (command === 'advance 1') {
      state.frame++;
      return structuredClone(state);
    }
    if (command === 'sense context') {
      const row = structuredClone({
        ...data,
        tick: state.frame,
        stateGeneration: state.stateGeneration,
        world: state.world,
      });
      m.context(row);
      return row;
    }
    if (command === 'sense dialog') return structuredClone(data.dialog);
    if (command === 'sense journal all') return structuredClone(data.journal);
    if (command === 'sense choose choice:3:2') return true;
    if (command.startsWith('sense choose ')) {
      const [, , id, generation, receiptId] = command.split(' ');
      assert.equal(id, 'choice:3:2');
      assert.equal(generation, String(state.stateGeneration));
      const seq = ++data.cursor;
      events.push({
        seq,
        tick: state.frame,
        conversation: data.conversation,
        type: 'choice',
        receiptId,
        choice: structuredClone(data.dialog.options[1]),
      });
      const ack = {
        seq,
        receiptId,
        stateGeneration: state.stateGeneration,
        conversation: data.conversation,
      };
      m.ack(ack);
      m.change();
      return ack;
    }
    if (command.startsWith('sense history ')) {
      const [, , after, limit] = command.split(' ').map(Number);
      const slice = events.filter((e) => e.seq > after).slice(0, limit);
      return structuredClone({
        next: slice.at(-1)?.seq ?? after,
        latest: data.cursor,
        gap: m.gap,
        events: slice,
      });
    }
    if (command === 'releasekeys') return true;
    throw Error('Unexpected request ' + command);
  };
  return m;
}
async function setup(extra = {}) {
  const m = bridge();
  const control = new LiveControl({ ...m.info, ...extra }, m.request, '.', []);
  await control.frame('newgame');
  return { ...m, m, control, send: (c) => control.execute(c) };
}
function choose(c, extra = '') {
  return 'dialog choose choice:3:2 snapshot=3 observation=' + c.observationId + extra;
}
const entries = (m) => m.commands.filter((c) => c.startsWith('sense choose ')).length;

test('one visible context, fresh recheck, immutable choice and separately observed effects', async () => {
  const { m, send, control } = await setup({ showCommands: true });
  const c = await send('dialog context');
  assert.equal(c.tick, 576);
  assert.equal(c.stateGeneration, control.state.stateGeneration);
  assert.equal(c.sessionId, m.info.id);
  assert.ok(c.sampledAt > 0);
  assert.equal(c.dialog.options[0].label, 'Czemu nie? Oto twoje 10 sztuk złota.');
  assert.deepEqual(c.journal[0].entries, ['Two', 'One']);
  assert.deepEqual(m.commands, ['newgame', 'sense context']);
  assert.doesNotMatch(JSON.stringify(c), /PRIVATE/);
  c.currency.amount = 999; // modifying a caller's copy cannot change the baseline
  m.change = () => {
    m.data.dialog = null;
    m.data.conversation = 0;
    m.state.dialog = false;
  };
  const ack = await send(choose(c, ' minBalance=12'));
  const r = ack.receipt;
  assert.equal(r.status, 'accepted');
  assert.equal(r.npc, 'npc:42');
  assert.equal(r.choice.label, 'Muszę się zastanowić.');
  assert.equal(ack.paid, null);
  assert.equal(r.observationId, c.observationId);
  assert.equal(r.preObservationId, ack.before.observationId);
  assert.equal(r.postObservationId, ack.post.observationId);
  assert.equal(
    new Set([r.observationId, r.preObservationId, r.postObservationId, r.actionId, r.receiptId])
      .size,
    5,
  );
  assert.equal(r.seq, 11);
  assert.throws(() => {
    r.choice.label = 'other';
  }, TypeError);
  const event = (await send('dialog history after=10 limit=10')).events[0];
  assert.equal(event.receiptId, r.receiptId);
  assert.equal(event.conversation, r.conversation);
  assert.equal(event.tick, r.tick);
  assert.doesNotMatch(JSON.stringify([event, ack]), /PRIVATE/);
  await assert.rejects(send(choose(c)), /consumed/);
  ack.before.currency.amount = 222;
  m.data.currency.amount = 2;
  m.data.journal[0].status = 'success';
  m.data.journal[0].entries.push('Older');
  const start = m.commands.length;
  const proof = await send('dialog verify ' + r.receiptId);
  assert.equal(proof.effects.currency.delta, -10);
  assert.equal(proof.effects.paid, null);
  assert.equal(proof.effects.journal[0].before.status, 'running');
  assert.equal(proof.effects.journal[0].after.status, 'success');
  assert.deepEqual(proof.effects.journal[0].after.entries, ['Two', 'One', 'Older']);
  assert.deepEqual(m.commands.slice(start), ['sense context', 'sense history 10 100']);
  assert.equal(entries(m), 1);
});

test('same snapshot and tick do not survive a reload, external ABA or another owner', async () => {
  for (const kind of [
    'load',
    'newgame',
    'generation',
    'world',
    'ABA',
    'regression',
    'load error',
  ]) {
    const { m, control, send } = await setup();
    const first = await send('dialog context');
    const ack = await send(choose(first));
    const next = await send('dialog context');
    if (kind === 'load') await control.frame('load 1');
    if (kind === 'newgame') await control.frame('newgame');
    if (kind === 'load error') await assert.rejects(control.frame('load 2'));
    if (['generation', 'world', 'ABA', 'regression'].includes(kind)) {
      if (kind === 'generation') m.state.stateGeneration++;
      if (kind === 'ABA') m.state.stateGeneration += 2;
      if (kind === 'world') m.state.world = 'OTHER';
      if (kind === 'regression') m.state.frame = 1;
      await control.frame('advance 1');
    }
    await assert.rejects(send(choose(next)), /unknown or consumed/);
    await assert.rejects(send('dialog verify ' + ack.receipt.receiptId), /expired/);
    assert.equal(entries(m), 1);
  }
  const a = await setup();
  const b = await setup();
  const c = await a.send('dialog context');
  await b.send('dialog context');
  await assert.rejects(b.send(choose(c)), /unknown/);
  const ack = await a.send(choose(c));
  await assert.rejects(b.send('dialog verify ' + ack.receipt.receiptId), /Unknown/);
  assert.equal(entries(b), 0);
});

test('stale menu, identity, skipped ticks, history, journal and balance fail before Enter', async () => {
  for (const mutate of [
    (d) => {
      d.dialog.options[1].label = 'changed';
    },
    (d) => {
      d.dialog.npc = 'npc:41';
    },
    (d) => {
      d.conversation++;
    },
    (d) => {
      d.cursor++;
    },
    (d) => {
      d.journal[0].entries[1] = 'Changed';
    },
    (d) => {
      d.currency.amount--;
    },
    (d) => {
      d.currency.unit = 'Ore';
    },
    (d) => {
      d.currency = null;
    },
    (d) => {
      d.dialog = null;
      d.conversation = 0;
    },
    (d) => {
      d.dialog.snapshot++;
    },
    (d) => {
      d.dialog.options[1].id = 'choice:3:1';
    },
    (d) => {
      d.journal.push(d.journal[0]);
    },
    (d) => {
      delete d.journal[0].entries;
    },
    (d) => {
      d.currency.amount = '12';
    },
    (d) => {
      d.tick++;
    },
    (d) => {
      d.world = 'OTHER';
    },
    (d) => {
      d.stateGeneration++;
    },
  ]) {
    const { send, m } = await setup();
    const sample = await send('dialog context');
    m.context = mutate;
    await assert.rejects(send(choose(sample)));
    assert.equal(entries(m), 0);
  }
  const { send, m, control } = await setup();
  const c = await send('dialog context');
  m.state.frame += 60;
  await control.frame('advance 1');
  await assert.rejects(send(choose(c)), /stale/);
  const c2 = await send('dialog context');
  await assert.rejects(send(choose(c2).replace('snapshot=3', 'snapshot=4')), /invalid/);
  const c3 = await send('dialog context');
  await assert.rejects(send(choose(c3, ' minBalance=13')), /insufficient/);
  assert.equal(entries(m), 0);
});

test('checkpoint response and cached state refer to the restored observation', async () => {
  const m = bridge();
  m.state.dialog = false;
  m.state.hero.animations = [];
  m.state.hero.xp = 1;
  const control = new LiveControl(
    m.info,
    async (command) => {
      if (command === 'sense checkpoint 1') return structuredClone(m.state);
      if (command === 'load 1') m.state.stateGeneration++;
      return m.request(command);
    },
    '.',
    [],
  );
  await control.frame('newgame');
  await control.execute('checkpoint save 1');
  const saved = control.state;
  const loaded = await control.execute('checkpoint load 1');
  assert.equal(loaded.restored, true);
  assert.equal(loaded.observation.stateGeneration, 8);
  assert.equal(loaded.observation.tick, saved.frame);
  assert.notEqual(loaded.observation.observationId, saved.observationId);
  assert.equal(loaded.observation.observationId, control.state.observationId);
  assert.deepEqual(loaded.observation, control.checkpointStatus.observation);
});

test('cached generation disappears at load start and old observations expire even on a paused tick', async (t) => {
  const m = bridge();
  const pending = Promise.withResolvers();
  const control = new LiveControl(
    m.info,
    (c) => (c === 'load 1' ? pending.promise : m.request(c)),
    '.',
    [],
  );
  await control.frame('newgame');
  const load = control.frame('load 1');
  assert.equal(control.state.stateGeneration, undefined);
  assert.equal(control.state.observationId, undefined);
  m.state.stateGeneration++;
  pending.resolve(structuredClone(m.state));
  await load;
  assert.equal(control.state.stateGeneration, 8);
  assert.ok(control.state.observationId);
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  const c = await control.execute('dialog context');
  assert.notEqual(c.observationId, control.state.observationId);
  time = 1201;
  await assert.rejects(control.execute(choose(c)), /stale/);
  assert.equal(entries(m), 0);
  m.state.consoleOpen = true;
  await control.frame('advance 1');
  await assert.rejects(control.execute('dialog context'), /obscured/);
});

test('only one correlated choice per evidence interval, with or without intervening lines', async () => {
  const { m, send } = await setup({ policy: 'assisted' });
  const line = () =>
    m.events.push({
      seq: ++m.data.cursor,
      type: 'line',
      conversation: m.data.conversation,
      tick: m.state.frame,
    });
  const c = await send('dialog context');
  assert.doesNotMatch(JSON.stringify(c), /PRIVATE/);
  m.change = line;
  const { receipt } = await send(choose(c));
  line();
  m.data.currency.unit = 'Ore';
  const proof = await send('dialog verify ' + receipt.receiptId);
  assert.equal(proof.effects.currency.delta, null);
  m.events.push({
    ...m.events[0],
    receiptId: randomUUID(),
    seq: ++m.data.cursor,
    tick: m.state.frame,
  });
  await assert.rejects(send('dialog verify ' + receipt.receiptId), /effects unknown/);
  assert.equal(entries(m), 1);
});

test('no balance means unknown, never a guessed zero or payment', async () => {
  const { send, m } = await setup();
  m.data.currency = null;
  const c = await send('dialog context');
  assert.equal(c.currency, null);
  await assert.rejects(send(choose(c, ' minBalance=1')), /unknown balance/);
  assert.equal(entries(m), 0);
  const { receipt } = await send(choose(await send('dialog context')));
  const proof = await send('dialog verify ' + receipt.receiptId);
  assert.equal(proof.effects.currency.delta, null);
  assert.equal(proof.effects.paid, null);
  assert.deepEqual(proof.effects.journal, []);
  assert.equal(entries(m), 1);
});

test('missing, corrupt or gapped history and transitions during Enter are never retried', async () => {
  for (const mutate of [
    (m) => {
      m.gap = true;
    },
    (m) => {
      m.events.length = 0;
    },
    (m) => {
      m.events[0].receiptId = randomUUID();
    },
    (m) => {
      m.events[0].conversation++;
    },
    (m) => {
      m.events[0].seq++;
    },
    (m) => {
      m.events[0].tick--;
    },
    (m) => {
      m.events[0].choice.label = 'other';
    },
    (m) => {
      m.state.stateGeneration++;
    },
    (m, ack) => {
      ack.receiptId = randomUUID();
    },
  ]) {
    const { send, m } = await setup();
    const c = await send('dialog context');
    m.ack = (ack) => mutate(m, ack);
    await assert.rejects(send(choose(c)), /outcome unknown/);
    await assert.rejects(send(choose(c)), /consumed/);
    assert.equal(entries(m), 1);
  }
  const { send, m } = await setup();
  const { receipt } = await send(choose(await send('dialog context')));
  m.gap = true;
  await assert.rejects(send('dialog verify ' + receipt.receiptId), /effects unknown/);
  m.gap = false;
  await assert.rejects(send('dialog verify ' + receipt.receiptId), /expired/);
});

test('legacy bridge keeps ordinary state and choice, never downgrades a bound command', async () => {
  const { send, m } = await setup({ dialogReceipts: false });
  await assert.rejects(send('dialog context'), /Update GothicTest/);
  await assert.rejects(
    send('dialog choose choice:3:2 snapshot=3 observation=' + randomUUID()),
    /unknown/,
  );
  assert.equal(entries(m), 0);
  assert.equal((await send('dialog state')).snapshot, 3);
  assert.equal((await send('dialog choose choice:3:2 snapshot=3')).snapshot, 3);
  assert.equal(entries(m), 1);
});

test('send CLI and attached client use the owner queue and one session, simulated engine', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gt-dialog-'));
  const old = process.env.GOTHIC_TEST_LIVE_DIR;
  process.env.GOTHIC_TEST_LIVE_DIR = join(root, 'ipc');
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  const m = bridge();
  const {
    pid,
    window,
    perception,
    maneuvers,
    localWaypoints,
    dialogHistory,
    dialogReceipts,
    gameActions,
  } = m.info;
  const done = runLive(
    'dialogtest',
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
      live: {
        pid,
        window,
        perception,
        maneuvers,
        localWaypoints,
        dialogHistory,
        dialogReceipts,
        gameActions,
      },
      request: m.request,
      close: async () => {},
    }),
  );
  t.after(async () => {
    controller.abort();
    try {
      await done;
    } finally {
      if (old === undefined) delete process.env.GOTHIC_TEST_LIVE_DIR;
      else process.env.GOTHIC_TEST_LIVE_DIR = old;
      await rm(root, { force: true, recursive: true });
    }
  });
  const launched = await Promise.race([ready.promise, done]);
  const cli = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [join(import.meta.dirname, '../src/run.ts'), 'send', 'dialogtest', ...args],
          { windowsHide: true, timeout: 10000 },
        )
      ).stdout,
    );
  const observed = await cli('dialog', 'context');
  assert.equal(observed.sessionId, launched.id);
  assert.doesNotMatch(JSON.stringify(observed), /PRIVATE/);
  const send = await connectLive('dialogtest', true);
  try {
    const c = await send('dialog context');
    const { receipt } = await send(choose(c));
    const proof = await cli('dialog', 'verify', receipt.receiptId);
    assert.equal(proof.receipt.receiptId, receipt.receiptId);
    assert.equal(proof.effects.paid, null);
    assert.equal(entries(m), 1);
  } finally {
    send.close();
  }
});
