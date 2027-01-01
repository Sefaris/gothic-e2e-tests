import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';
import { closeDocument, readDocument } from '../src/live/document.ts';
import { fairCommand } from '../src/live/fair.ts';
import { Decisions } from '../src/live/decisions.ts';
const open = {
  supported: true,
  open: true,
  top: true,
  closeable: true,
  kind: 'manager',
  revision: 2,
  stateGeneration: 7,
  tick: 10,
  movementLocked: true,
};
const closed = {
  ...open,
  open: false,
  top: false,
  closeable: false,
  kind: null,
  revision: null,
  movementLocked: false,
};
const active = {
  stateGeneration: 7,
  tick: 10,
  world: 'NEWWORLD',
  bodyState: 16,
  standing: false,
  status: 'active',
  pointerPresent: true,
  owner: 'hero',
  mobId: 'mob:2',
  occupied: true,
  state: 1,
  targetState: 1,
  releaseRequested: false,
  releaseSupported: true,
  baseDownAnimationAvailable: true,
  mobReleaseTraceSupported: true,
  logicalDownReads: 10,
  logicalDownFrames: 5,
  logicalDownSeconds: 0.1,
};
const idle = {
  ...active,
  bodyState: 0,
  status: 'idle',
  pointerPresent: false,
  owner: null,
  mobId: null,
  occupied: null,
  state: null,
  targetState: null,
  releaseRequested: false,
  standing: true,
};
const frame = {
  frame: 10,
  stateGeneration: 7,
  world: 'NEWWORLD',
  hero: { hp: 40, bodyState: 16 },
  document: open,
};
test('document snapshot exact generation and top, unknown not false, stale and foreign rejected before input', async () => {
  assert.equal((await readDocument(async () => open, frame)).revision, 2);
  await assert.rejects(
    readDocument(async () => ({ ...open, tick: 11 }), frame),
    /stale/,
  );
  for (const sample of [
    closed,
    { ...open, top: false, closeable: false },
    {
      ...open,
      supported: false,
      open: null,
      top: null,
      closeable: false,
      kind: null,
      revision: null,
      movementLocked: null,
    },
    { ...open, revision: 3 },
  ]) {
    let writes = 0;
    await assert.rejects(
      closeDocument(
        async () => sample,
        () => frame,
        async () => {
          writes++;
        },
        2,
        7,
      ),
    );
    assert.equal(writes, 0);
  }
  await assert.rejects(
    closeDocument(
      async () => open,
      () => ({ ...frame, dialog: true }),
      async () => {},
      2,
      7,
    ),
    /modal/,
  );
  assert.throws(() => fairCommand(['document', 'state']), /assisted/);
});
test('known document denies standalone save before write, unknown or closed preserves other existing checks', async () => {
  const decisions = new Decisions();
  let writes = 0;
  await assert.rejects(
    decisions.checkpoint(
      'save',
      3,
      () => ({ ...frame, hero: { hp: 40, bodyState: 0 } }),
      async () => {
        writes++;
      },
      async () => {
        writes++;
      },
    ),
    /document/,
  );
  assert.equal(writes, 0);
  await assert.rejects(
    decisions.checkpoint(
      'save',
      3,
      () => ({ ...frame, document: closed, menuOpen: true, hero: { hp: 40, bodyState: 0 } }),
      async () => {
        writes++;
      },
      async () => {
        writes++;
      },
    ),
    /menus/,
  );
  assert.equal(writes, 0);
});
test('modal hints read the current screen without sending keys or hidden actions', async () => {
  async function modal(sample, features = {}) {
    const calls = [];
    const control = new LiveControl(
      {
        id: 's',
        policy: 'fair',
        perception: true,
        gameActions: true,
        documentModal: true,
        ...features,
      },
      async (c) => {
        calls.push(c);
        return { ...frame, document: closed, ...sample };
      },
      '.',
      [],
    );
    await control.frame('advance 1');
    const hints = await control.execute('actions');
    assert.deepEqual(calls, ['advance 1']);
    return { control, calls, hints };
  }
  for (const sample of [
    { menuOpen: true },
    { characterScreenOpen: true, menuOpen: true },
    { characterScreenOpen: true },
  ]) {
    const { control, calls, hints } = await modal(sample);
    assert.deepEqual(hints, ['get_state', 'press esc']);
    await control.execute(hints[1]);
    assert.ok(calls.includes('key ESCAPE 1'));
  }
  const log = { menuOpen: true, journalScreen: { name: 'MENU_LOG', journal: {} } };
  assert.deepEqual((await modal(log, { liveJournal: true })).hints, ['get_state', 'journal close']);
  const worldView = { paused: true, showPlayerStatus: false };
  assert.deepEqual(
    (await modal({ ...log, worldView }, { liveJournal: true, worldView: 1 })).hints,
    ['get_state', 'journal close'],
  );
  assert.deepEqual(
    (await modal({ characterScreenOpen: true, worldView }, { worldView: 1 })).hints,
    ['get_state', 'press esc'],
  );
  assert.deepEqual(
    (
      await modal(
        {
          document: { ...closed, supported: false, open: null, top: null, movementLocked: null },
          worldView,
        },
        { worldView: 1, liveShot: true },
      )
    ).hints,
    ['get_state', 'shot', 'observe'],
  );
  for (const [sample, features] of [
    [{ document: open }, {}],
    [{ document: { ...closed, tick: 9 } }, {}],
    [{ document: undefined }, {}],
    [{ document: open }, { policy: 'assisted', documentModal: false }],
    [{ document: open, menuOpen: true }, { policy: 'assisted' }],
    ...[
      { tick: 9 },
      { stateGeneration: 8 },
      { top: false },
      { closeable: false },
      { revision: null },
    ].map((change) => [{ document: { ...open, ...change } }, { policy: 'assisted' }]),
  ])
    assert.deepEqual((await modal(sample, features)).hints, ['get_state']);
  assert.deepEqual((await modal({ trade: 'gold' }, { policy: 'assisted' })).hints, [
    'trade stock',
    'trade close',
  ]);
});

test('actual LiveControl closes verified bookstand doc with one native close, then releases MOB and saves only when standing', async () => {
  const commands = [];
  let doc = open,
    mob = active,
    held = false;
  const state = {
    frame: 10,
    stateGeneration: 7,
    world: 'NEWWORLD',
    hero: {
      hp: 40,
      x: 0,
      y: 0,
      z: 0,
      guild: 0,
      xp: 25,
      level: 0,
      animations: [],
      weaponMode: 0,
      bodyState: 16,
    },
    document: open,
  };
  const request = async (c) => {
    commands.push(c);
    if (c === 'sense document') return { ...doc, tick: state.frame };
    if (c === 'sense mobstate') return { ...mob, tick: state.frame };
    if (c === 'sense journal all') return [];
    if (c === 'releasekeys') {
      if (held) {
        held = false;
        mob = idle;
        state.hero.bodyState = 0;
      }
      return true;
    }
    if (c.startsWith('sense documentclose ')) {
      assert.equal(c, `sense documentclose 2 7 ${state.frame}`);
      doc = closed;
    }
    if (c === 'keydown ACTION_BACK') {
      held = true;
      mob = { ...active, status: 'transition', targetState: 0, releaseRequested: true };
    }
    if (c === 'sense checkpoint 3')
      state.savedSlot = { slot: 3, occupied: true, consistent: true, revision: 'mock-revision' };
    state.frame++;
    state.document = { ...doc, tick: state.frame };
    return { ...state, hero: { ...state.hero } };
  };
  const control = new LiveControl(
    {
      id: 'session-en',
      perception: true,
      policy: 'assisted',
      maneuvers: true,
      mobInteraction: true,
      documentModal: true,
      saveSlots: true,
      gameActions: true,
    },
    request,
    '.',
    [],
  );
  control.watch = async () => ({ safe: true });
  await control.frame('state');
  await assert.rejects(control.execute('checkpoint save 3'), /document/);
  await assert.rejects(control.execute('mob release mob:2 generation=7'), /document/);
  await assert.rejects(
    control.execute('document close revision=2 generation=7 session=foreign'),
    /session/,
  );
  assert.equal(commands.filter((c) => c.startsWith('sense documentclose')).length, 0);
  const d = await control.execute('document state');
  assert.equal(d.sessionId, 'session-en');
  const count = commands.length;
  const hints = await control.execute('actions');
  assert.deepEqual(hints, [
    'get_state',
    'document close revision=2 generation=7 session=session-en',
  ]);
  assert.equal(commands.length, count);
  const result = await control.execute(hints[1]);
  assert.equal(result.proof, true);
  assert.equal(result.after.movementLocked, false);
  await assert.rejects(control.execute('checkpoint save 3'), /MOB/);
  const release = await control.execute('mob release mob:2 generation=7');
  assert.equal(release.proof, true);
  await control.execute('checkpoint save 3');
  assert.equal(commands.filter((c) => c.startsWith('sense documentclose')).length, 1);
  assert.equal(commands.filter((c) => c === 'keydown ACTION_BACK').length, 1);
  assert.equal(commands.filter((c) => c === 'sense checkpoint 3').length, 1);
});
