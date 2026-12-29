import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';
import { gameplay } from '../src/api/character.ts';
import { runLive } from '../src/live/owner.ts';
import { connectLive } from '../src/live/ipc.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const hostile = {
  id: 'npc:1',
  name: 'Unknown',
  type: 'npc',
  visible: true,
  hp: 20,
  hostile: true,
  routine: true,
  attacking: false,
  targetingHero: false,
  pos: [0, 0, 1018],
  distance: 1018,
  actions: [],
};
async function setup(policy = 'fair') {
  const commands = [];
  const now = {
    world: 'WORLD',
    frame: 1,
    stateGeneration: 1,
    hero: {
      hp: 30,
      x: 0,
      y: 0,
      z: 0,
      animations: [],
      weaponMode: 3,
      melee: null,
      rightHand: 'SWORD',
      weaponState: { mode: 'melee', equippedMelee: 'SWORD', equippedRanged: null, drawn: 'SWORD' },
    },
  };
  const scene = { nearby: [], events: [], cursor: 0, offset: 0, historyOffset: 0, release: true };
  const request = async (c) => {
    commands.push(c);
    if (c === 'releasekeys') return scene.release;
    if (c === 'sense forward npc 1500 120 100 0' || c === 'sense scan npc 3000 360 100 0')
      return structuredClone({
        world: now.world,
        tick: now.frame + scene.offset,
        nearby: scene.nearby,
        hero: now.hero,
        events: scene.events,
        cursor: scene.cursor,
      });
    if (c.startsWith('sense contacts ')) {
      const after = Number(c.split(' ')[2]);
      assert.equal(c.split(' ')[3], policy === 'fair' ? '1' : '0');
      return {
        tick: now.frame + scene.historyOffset,
        cursor: scene.cursor,
        gap: after + 1 < (scene.events[0]?.id ?? scene.cursor + 1),
        events: scene.events.filter((e) => e.id > after),
      };
    }
    if (
      !/^(?:newgame|advance 1|keydown ACTION_(?:FORWARD|ATTACK|BACK)|keyup ACTION_ATTACK)$/.test(c)
    )
      throw Error('Unexpected request: ' + c);
    now.frame++;
    return structuredClone(now);
  };
  const host = new LiveControl(
    {
      maneuvers: true,
      policy,
      gameActions: true,
      perception: true,
      combatCursor: true,
      id: 'owner-1',
      profile: 'Dummy.ini',
    },
    request,
    '.',
    [],
  );
  await host.frame('newgame');
  const step = async () => {
    await host.frame('advance 1');
    await host.tick();
  };
  const send = (c) => host.execute(c, performance.now() - 20);
  return { host, now, scene, commands, send, step, request };
}

test(
  'one attached IPC connection catches a one-frame threat without client polling',
  { timeout: 10000 },
  async (t) => {
    const { request, scene, commands } = await setup();
    const root = await mkdtemp(join(tmpdir(), 'gt-precontact-'));
    const previous = process.env.GOTHIC_TEST_LIVE_DIR;
    process.env.GOTHIC_TEST_LIVE_DIR = join(root, 'ipc');
    const controller = new AbortController();
    const ready = Promise.withResolvers(),
      released = Promise.withResolvers();
    let forward = false;
    const done = runLive(
      'precontact',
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
          pid: process.pid,
          window: 1,
          maneuvers: true,
          gameActions: true,
          perception: true,
          localWaypoints: true,
          combatCursor: true,
        },
        request: async (c) => {
          const reply = await request(c);
          if (c === 'keydown ACTION_FORWARD') {
            forward = true;
            scene.nearby = [hostile];
          } else if (c.startsWith('sense forward')) scene.nearby = [];
          else if (c === 'releasekeys' && forward) {
            forward = false;
            released.resolve();
          }
          return reply;
        },
        close: async () => {},
      }),
    );
    t.after(async () => {
      controller.abort();
      try {
        await done;
      } finally {
        if (previous === undefined) delete process.env.GOTHIC_TEST_LIVE_DIR;
        else process.env.GOTHIC_TEST_LIVE_DIR = previous;
        await rm(root, { force: true, recursive: true });
      }
    });
    const info = await Promise.race([ready.promise, done]);
    assert.equal(info.combatWatch, true);
    assert.equal(info.combatPreContact, true);
    const send = await connectLive('precontact', true);
    try {
      const watch = await send('combat watch radius=1200 interrupt=on');
      const action = await send('move forward 5000');
      await Promise.race([released.promise, done]);
      const result = await send('action status ' + action.actionId);
      assert.equal(result.status, 'interrupted');
      assert.equal(result.watchInterruption.kind, 'pre-contact');
      const late = await send('combat watch after=' + watch.cursor);
      assert.equal(late.actionId, null);
      assert.equal(late.contacts.length, 0);
      assert.equal(late.lastWarning.tick, result.watchInterruption.tick);
      assert.equal(late.lastInterruption.actionId, action.actionId);
      assert.equal(late.sessionId, info.id);
      assert.equal(commands.filter((c) => c === 'keydown ACTION_FORWARD').length, 1);
      assert.ok(commands.includes('sense contacts 0 1'));
    } finally {
      send.close();
    }
  },
);
for (const policy of ['fair', 'assisted']) {
  test(
    policy + ' detects pre-contact in the owner loop and retains the receipt across polls',
    async () => {
      const { host, now, commands, send, scene, step } = await setup(policy);
      scene.nearby = [{ ...hostile, hostile: false, distance: 32 }];
      const arm = await send('combat watch radius=1200 interrupt=on');
      assert.equal(arm.safe, true);
      assert.deepEqual(arm.watchSettings, { radius: 1200, interrupt: true });
      assert.equal(arm.sessionId, 'owner-1');
      assert.equal(arm.stateGeneration, 1);
      assert.equal(arm.hero.melee, null);
      assert.equal(arm.hero.weaponState.equippedMelee, 'SWORD');
      assert.equal(arm.hero.weaponState.drawn, 'SWORD');
      assert.ok(arm.timing.queuedMs >= 19);
      const a = await send('move forward 5000');
      scene.nearby = [{ ...hostile, distance: 1400 }];
      await step();
      assert.equal(host.actionStatus(a.actionId).status, 'running');
      scene.nearby = [hostile];
      await step();
      const seen = now.frame;
      assert.equal(commands.at(-1), 'releasekeys');
      assert.equal(host.state.moving, null);
      const action = await send('action status ' + a.actionId);
      assert.equal(action.status, 'interrupted');
      assert.equal(action.watchInterruption.kind, 'pre-contact');
      assert.equal(action.watchInterruption.tick, seen);
      assert.equal(action.watchInterruption.released, true);
      assert.equal(action.watchInterruption.distance, 1018);
      await assert.rejects(send('move forward 5000'), /pre-contact/);
      await assert.rejects(send('navigate entity npc:1'), /pre-contact/);
      await assert.rejects(send('item pick item:3'), /pre-contact/);
      await assert.rejects(send('follow npc:1'), /pre-contact/);
      assert.equal(commands.filter((c) => c === 'keydown ACTION_FORWARD').length, 1);
      const report = await send('combat watch');
      assert.equal(report.contacts[0].preContact, true);
      assert.equal(report.risk, 'unsafe');
      assert.equal(report.timing.scanMs >= 0, true);
      assert.equal(
        commands.filter((c) => c.startsWith('sense forward') || c.startsWith('sense scan')).length,
        3,
      );
      scene.nearby = [];
      await step();
      const lost = await send('combat watch');
      assert.equal(lost.lastWarning.tick, seen);
      assert.equal(lost.lastWarning.distance, 1018);
      assert.equal(lost.risk, 'unknown');
      now.stateGeneration++;
      await step();
      const reset = await send('combat watch');
      assert.equal(reset.lastWarning, null);
      assert.equal(reset.lastInterruption, null);
      assert.equal(reset.risk, 'clear');
    },
  );
  test(
    policy + ' watch after=N reuses the native contact history including gaps and lethal hits',
    async () => {
      const { now, scene, send, commands, step } = await setup(policy);
      const entry = await send('combat watch radius=1200');
      assert.equal(entry.cursor, 0);
      scene.cursor = 5;
      scene.events = [2, 3, 4, 5].map((id, i) => ({
        id,
        tick: now.frame + 1,
        source: 'hero',
        target: 'npc:1',
        type: 'hit',
        evidence: 'engine',
        attackId: id,
        comboIndex: i,
        hpBefore: 20 - i * 5,
        hpAfter: 15 - i * 5,
        dead: i === 3,
        knockout: false,
        timestamp: Date.now(),
      }));
      await step();
      const report = await send('combat watch after=1');
      assert.equal(report.events.length, 4);
      assert.equal(report.events.at(-1).dead, true);
      assert.equal(report.events.at(-1).hpAfter, 0);
      assert.equal(report.gap, false);
      assert.equal((await send('combat watch after=0')).gap, true);
      assert.deepEqual((await send('combat watch after=5')).events, []);
      scene.historyOffset = -1;
      await assert.rejects(send('combat watch after=1'), /Stale/);
      assert.equal(commands.filter((c) => c.startsWith('sense contacts')).length, 4);
    },
  );
}
test('legacy passive watch remains passive and combat inputs and retreat remain available', async () => {
  const { host, scene, send, step } = await setup();
  scene.nearby = [hostile];
  const baseline = await send('combat watch');
  assert.equal(baseline.risk, 'clear');
  const move = await send('move forward 3000');
  await step();
  assert.equal(host.state.moving, 'FORWARD');
  const armed = await send('combat watch interrupt=on radius=1018');
  assert.equal(armed.interruptedActionId, move.actionId);
  const a = await send('attack');
  await step();
  assert.equal(host.actionStatus(a.actionId).status, 'running');
  await send('move back 5000');
  await step();
  assert.equal(host.state.moving, 'BACK');
  await send('combat off');
  assert.equal(host.state.combatWatch, 'off');
  assert.deepEqual((await send('combat watch')).watchSettings, { interrupt: false, radius: 0 });
});
test('a trade, dialogue or menu is a suspended scan and not a hostile alert', async () => {
  for (const [field, reason] of [
    ['dialog', 'dialog'],
    ['trade', 'trade'],
    ['inventoryOpen', 'inventory'],
    ['menuOpen', 'menu'],
    ['characterScreenOpen', 'character-screen'],
    ['consoleOpen', 'console'],
  ]) {
    const { host, now, commands, send, step } = await setup();
    await send('combat watch interrupt=on');
    const move = await send('move forward 5000');
    now[field] = true;
    if (field === 'trade') now.dialog = true;
    const before = commands.length;
    await step();
    const scan = await send('combat watch after=0');
    assert.equal(scan.reason, reason);
    assert.equal(scan.safe, null);
    assert.equal(scan.risk, 'unknown');
    assert.equal(scan.paused, true);
    assert.equal(scan.lastWarning, null);
    assert.equal(scan.timing.scanMs, null);
    assert.deepEqual(commands.slice(before), ['advance 1', 'releasekeys']);
    const action = host.actionStatus(move.actionId);
    assert.equal(action.status, 'blocked');
    assert.equal(action.watchInterruption.kind, 'ui');
    now[field] = false;
    now.dialog = false;
    await step();
    assert.equal((await send('combat watch')).safe, true);
  }
});
test('HP loss alone interrupts without attributing an unseen attacker, neutral and downed actors do not', async () => {
  const { host, now, scene, send, step } = await setup();
  scene.nearby = [
    { ...hostile, distance: 50, hostile: false },
    { ...hostile, id: 'npc:2', knockout: true },
    { ...hostile, id: 'npc:3', dead: true },
    { ...hostile, id: 'npc:4', visible: false },
  ];
  const report = await send('combat watch radius=1500 interrupt=on');
  assert.deepEqual(report.contacts, []);
  const a = await send('navigate entity npc:1');
  now.hero.hp -= 5;
  await step();
  const stopped = host.actionStatus(a.actionId);
  assert.equal(stopped.status, 'interrupted');
  assert.equal(stopped.watchInterruption.kind, 'hp-loss');
  assert.equal(stopped.watchInterruption.damage.hpAfter, 25);
  assert.equal(stopped.watchInterruption.id, undefined);
  assert.equal((await send('combat watch')).lastWarning, null);
});
test('bad configuration, stale scans or missing release acknowledgement cannot report success', async () => {
  const { host, scene, send, step } = await setup();
  for (const bad of [
    'radius=1501',
    'radius=off',
    'radius=1 radius=1',
    'interrupt=true',
    'after=-1',
    'after=2147483648',
    'mode=all',
  ]) {
    await assert.rejects(send('combat watch ' + bad));
  }
  assert.equal(host.state.combatWatch, 'off');
  await send('combat watch radius=1200 interrupt=on');
  const a = await send('move forward 5000');
  scene.nearby = [hostile];
  scene.release = false;
  await step();
  assert.equal(host.actionStatus(a.actionId).status, 'failed');
  assert.equal(host.actionStatus(a.actionId).watchInterruption, undefined);
  scene.release = true;
  scene.offset = -1;
  await host.frame('advance 1');
  await assert.rejects(send('combat watch'), /Stale/);
});
test('optional equipment distinguishes empty legacy slots and invalid receipts', () => {
  const old = gameplay({ hero: { melee: null, weaponMode: 0 } });
  assert.equal(old.hero.weaponState, undefined);
  assert.throws(() => gameplay({ hero: { weaponState: { mode: 'damage' } } }), /Invalid weapon/);
  assert.throws(
    () => gameplay({ hero: { weaponState: { mode: 'melee', drawn: 5 } } }),
    /Invalid equipped/,
  );
});
test('assisted interrupt-only guard reports recent HP loss even without a warning radius', async () => {
  const { host, now, send, step } = await setup('assisted');
  await send('combat watch interrupt=on');
  const action = await send('move forward 5000');
  now.hero.hp--;
  await step();
  assert.equal((await send('combat watch')).risk, 'unsafe');
  assert.equal(host.actionStatus(action.actionId).status, 'interrupted');
});
