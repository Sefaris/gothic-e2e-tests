import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';
import { startsAction } from '../src/live/ipc.ts';
import { parsePlan } from '../src/live/sequence.ts';
import { Shot } from '../src/live/combat.ts';
import { setTimeout as delay } from 'node:timers/promises';

async function setup() {
  const commands = [];
  const npc = {
    id: 'npc:2',
    visible: true,
    hostile: true,
    targetingHero: true,
    moving: true,
    hp: 30,
    distance: 250,
    pos: [0, 0, 250],
    type: 'npc',
    actions: [],
  };
  const state = {
    frame: 1,
    hero: { hp: 30, x: 0, y: 0, z: 0, guild: 0, xp: 50, animations: [], weaponMode: 0 },
    world: 'NW',
  };
  const dialog = {
    phase: 'choice',
    npc: 'npc:2',
    snapshot: 2,
    options: [
      { id: 'choice:2:1', info: 'A', script: 'A_NO' },
      { id: 'choice:2:2', info: 'A', script: 'A_YES' },
      { id: 'choice:2:3', info: null, script: null },
    ],
  };
  const replies = new Map([
    ['sense dialog', dialog],
    ['sense journal all', []],
    ['sense inspect npc:2', npc],
    ['sense scan npc 3000 360 100 0', { tick: 1, world: 'NW', nearby: [npc] }],
  ]);
  const request = async (c) => {
    commands.push(c);
    if (replies.has(c)) return replies.get(c);
    if (c.startsWith('sense route '))
      return { available: true, points: [{ name: 'GATE', pos: [0, 0, 500] }] };
    if (c.startsWith('sense ray')) return { hit: false, floor: 0 };
    return { ...state, frame: ++state.frame };
  };
  const control = new LiveControl(
    { maneuvers: true, gameActions: true, perception: true },
    request,
    '.',
    [],
  );
  const tick = async () => {
    await control.frame('state');
    await control.tick();
  };
  await tick();
  return {
    commands,
    npc,
    state,
    dialog,
    replies,
    send: (c) => (c === 'get_state' ? control.state : control.execute(c)),
    tick,
    control,
  };
}
const plan = (steps, extra = {}) => 'sequence ' + JSON.stringify({ steps, ...extra });

test('Combat Watch pauses on character screen, keeps input alive and resumes after closing', async (t) => {
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  const { state, send, tick, commands } = await setup();
  const scans = () => commands.filter((c) => c.startsWith('sense scan')).length;
  state.characterScreenOpen = false;
  await send('combat state');
  state.characterScreenOpen = true;
  await send('press B');
  time += 250;
  await tick();
  assert.equal((await send('get_state')).combatWatch, 'paused');
  const paused = await send('combat state');
  assert.equal(paused.reason, 'character-screen');
  assert.equal(paused.safe, null);
  assert.equal(scans(), 1);
  assert.ok(!commands.includes('releasekeys'));
  await send('stop');
  for (const k of 'marvin') {
    await send('press ' + k);
    time += 120;
    await tick();
  }
  assert.equal(scans(), 1);
  state.characterScreenOpen = false;
  await send('press B');
  await tick();
  assert.equal(scans(), 2);
  assert.equal((await send('get_state')).combatWatch, 'active');
  state.consoleOpen = true;
  time += 250;
  await tick();
  assert.equal(scans(), 2);
  await send('combat off');
  state.consoleOpen = false;
  await tick();
  assert.equal(scans(), 2);
  assert.equal((await send('get_state')).combatWatch, 'off');
});

test('legacy status loop rejects sense and releasekeys without ending the owner loop', async (t) => {
  let time = 0,
    screen = false;
  t.mock.method(performance, 'now', () => time);
  const commands = [];
  const request = async (c) => {
    commands.push(c);
    if (c === 'key B 1') screen = !screen;
    if (screen && (c.startsWith('sense ') || c === 'releasekeys'))
      throw Error('Close the character screen first');
    if (c.startsWith('sense ')) return { nearby: [], world: 'NW', tick: time };
    return { frame: time, world: 'NW', hero: { hp: 30 } };
  };
  const control = new LiveControl({ maneuvers: true }, request, '.', []);
  await control.frame('state');
  await control.execute('combat state');
  await control.execute('press B');
  time = 300;
  await control.tick();
  assert.equal(control.state.controlError, null);
  assert.equal(control.state.combatWatch, 'paused');
  const before = commands.length;
  await control.frame('advance 1');
  await control.tick();
  assert.equal(commands.length, before + 1);
  await control.execute('down M');
  await control.execute('stop');
  assert.equal(commands.at(-1), 'keyup M');
  await control.execute('press B');
  time = 650;
  await control.tick();
  assert.equal(control.state.combatWatch, 'active');
  assert.equal(control.state.controlError, null);
  assert.ok(commands.at(-1).startsWith('sense scan'));
});

test('entire sequence is checked before accepting input and replaces no action on error', async () => {
  const { send, commands } = await setup();
  const current = await send('move forward 5000');
  for (const bad of [
    { do: 'flag set A 1' },
    { do: 'move forward 100', until: { unknown: true } },
    { do: 'wait 1', timeoutMs: 0 },
    { do: 'interact npc:0' },
    { do: 'wait 1', onFailure: [] },
  ]) {
    await assert.rejects(send(plan([{ do: 'attack 50' }, bad])));
  }
  assert.equal((await send('action status')).actionId, current.actionId);
  assert.ok(!commands.includes('releasekeys'));
  assert.throws(() => parsePlan(JSON.stringify({ steps: Array(33).fill({ do: 'wait 1' }) })));
  for (const c of [
    'sequence {}',
    'combat retreat EXIT',
    'escape EXIT',
    'follow npc:2',
    'ranged shoot npc:2',
  ])
    assert.ok(startsAction(c));
});

test('same tick handoff, guards, telemetry, immediate stop and retained partial result', async () => {
  const { send, tick, state, commands } = await setup();
  const job = await send(
    plan(
      [
        { do: 'wait 1', start: { hpAtLeast: 40 }, until: { guild: 2 } },
        { do: 'move forward 5000' },
      ],
      { kevMs: 137 },
    ),
  );
  await tick();
  state.hero.hp = 41;
  await tick();
  await delay(5);
  await tick();
  assert.ok(!commands.includes('keydown ACTION_FORWARD'));
  state.hero.guild = 2;
  await tick();
  assert.equal(commands.at(-1), 'keydown ACTION_FORWARD');
  const stopped = await send('stop');
  assert.equal(commands.at(-1), 'releasekeys');
  assert.equal(stopped.moving, null);
  const p = await send('action status ' + job.actionId);
  assert.equal(p.status, 'cancelled');
  assert.equal(p.sequence.kevMs, 137);
  assert.deepEqual(
    p.sequence.reports.map((r) => r.status),
    ['completed', 'cancelled'],
  );
  assert.ok(p.sequence.reports[1].inputMs >= 0);
});

test('emergency takes over locally and does not report original goal as completed', async () => {
  const { send, tick, state, commands, npc } = await setup();
  await send(
    plan([{ do: 'move back 5000', emergency: { when: { hpBelow: 20 }, retreat: ['GATE'] } }]),
  );
  await tick();
  state.hero.hp = 19;
  await tick();
  assert.ok(commands.indexOf('keyup ACTION_BACK') < commands.indexOf('keydown ACTION_FORWARD'));
  npc.dead = true;
  state.hero.z = 500;
  await delay(60);
  await tick();
  const p = await send('action status');
  assert.equal(p.status, 'blocked');
  assert.match(p.reason, /retreat completed/);
  assert.equal(p.sequence.reports[1].status, 'completed');
  assert.equal((await send('get_state')).moving, null);
});
test('timeout releases movement and an unsafe endpoint is not success', async () => {
  const { send, tick, state } = await setup();
  await send(plan([{ do: 'move left 5000', timeoutMs: 2 }]));
  await tick();
  await delay(6);
  await tick();
  assert.equal((await send('action status')).status, 'failed');
  assert.equal((await send('get_state')).moving, null);
  state.hero.z = 500;
  await send('escape GATE');
  await tick();
  assert.equal((await send('action status')).status, 'blocked');
});
test('combat tracks visible pursuit, attack, loss, reappearance and confirmed death', async () => {
  const { send, npc, replies, tick } = await setup();
  for (const d of ['pursuing', 'attacking']) {
    assert.equal((await send('combat state')).visible[0].disposition, d);
    npc.attacking = true;
  }
  await send('follow npc:2 200');
  await tick();
  assert.equal((await send('action status')).escort.hp, 30);
  const view = replies.get('sense scan npc 3000 360 100 0');
  view.nearby = [];
  assert.equal((await send('combat state')).lost[0].status, 'lost');
  npc.dead = true;
  view.nearby = [npc];
  assert.equal((await send('combat state')).visible[0].disposition, 'dead');
});
test('stale windows, shared info, ambiguous scripts, missing scripts and outcome checks', async () => {
  const { send, commands, dialog, state, tick, replies } = await setup();
  await assert.rejects(send('dialog choose A_YES snapshot=1'), /expired/);
  await assert.rejects(send('dialog choose choice:1:2'), /expired/);
  dialog.options.push(dialog.options[1]);
  await assert.rejects(send('dialog choose A_YES snapshot=2'), /ambiguous/);
  assert.ok(!commands.some((c) => c.startsWith('sense choose')));
  dialog.options.pop();
  await send('dialog choose A_YES snapshot=2');
  assert.ok(commands.includes('sense choose choice:2:2'));
  state.hero.guild = 2;
  state.hero.xp += 100;
  replies.set('sense journal all', [{ title: 'Guard', status: 'done' }]);
  await tick();
  const effect = await send('dialog verify');
  assert.equal(effect.xpDelta, 100);
  assert.equal(effect.guild.after, 2);
  assert.equal(effect.journal.length, 1);
  await send('dialog choose choice:2:3');
  assert.ok(commands.includes('sense choose choice:2:3'));
});
test('separate regular checkpoint cannot target slot zero or load an unrelated slot', async () => {
  const { send, state, commands } = await setup();
  await assert.rejects(send('checkpoint save 0'));
  await assert.rejects(send('checkpoint load 1'));
  await send('checkpoint save 7');
  await send('press F5');
  state.hero.guild = 2;
  assert.equal((await send('checkpoint load 7')).restored, false);
  assert.ok(commands.includes('sense checkpoint 7') && commands.includes('load 7'));
});
test('a dialogue interrupt releases the current hold and prevents subsequent attacks', async () => {
  const { send, tick, commands, state } = await setup();
  await send(plan([{ do: 'move forward 5000' }, { do: 'attack 300' }]));
  await tick();
  state.dialog = true;
  await tick();
  assert.equal((await send('action status')).status, 'blocked');
  assert.equal(commands.at(-1), 'keyup ACTION_FORWARD');
  assert.ok(!commands.includes('keydown ACTION_ATTACK'));
});

test('approaching a nearby NPC brakes before acquiring focus in a crowd', async (t) => {
  let clock = 20000;
  t.mock.method(performance, 'now', () => clock);
  const { send, tick, commands, npc } = await setup();
  Object.assign(npc, {
    focused: false,
    distance: 195,
    pos: [0, 0, 195],
    actions: ['interact npc:2'],
  });
  await send('interact npc:2');
  await tick();
  assert.ok(commands.includes('face 0 195'));
  assert.ok(!commands.includes('keydown ACTION_FORWARD'));
  npc.focused = true;
  clock += 700;
  await tick();
  assert.ok(commands.includes('sense ready npc:2'));
  assert.equal(commands.at(-1), 'key ACTION_INTERACT 1');
});

test('a late conversation after 100 frames is recognized without a second press', async (t) => {
  let clock = 20000;
  t.mock.method(performance, 'now', () => clock);
  const { send, tick, commands, npc, state } = await setup();
  Object.assign(npc, {
    focused: true,
    distance: 140,
    pos: [0, 0, 140],
    actions: ['interact npc:2'],
  });
  await send('interact npc:2');
  await tick();
  clock += 700;
  await tick();
  state.frame += 100;
  clock += 3000;
  await tick();
  assert.equal((await send('action status')).status, 'running');
  state.dialog = true;
  clock += 100;
  await tick();
  assert.equal((await send('action status')).status, 'completed');
  assert.equal(commands.filter((c) => c === 'key ACTION_INTERACT 1').length, 1);
});

test('pickup hands control to retreat only after inventory increased', async () => {
  const { send, tick, replies, commands } = await setup();
  const item = {
    id: 'item:7',
    type: 'item',
    instance: 'AXE',
    visible: true,
    focused: true,
    actions: ['item pick item:7'],
    distance: 80,
    pos: [0, 0, 80],
  };
  replies.set('sense scan item 2500 360 100 0', { nearby: [item] });
  replies.set('sense inspect item:7', item);
  replies.set('sense inventory', []);
  await send(
    plan([{ do: 'item pick AXE', until: { item: 'AXE' } }, { do: 'navigate waypoint GATE' }]),
  );
  await tick();
  await delay(320);
  await tick();
  assert.ok(commands.includes('key ACTION_INTERACT 1'));
  assert.ok(!commands.includes('keydown ACTION_FORWARD'));
  replies.set('sense inventory', [{ instance: 'AXE', amount: 1 }]);
  await delay(140);
  await tick();
  assert.equal(commands.at(-1), 'keydown ACTION_FORWARD');
  const { sequence } = await send('action status');
  assert.equal(sequence.reports[0].endTick, sequence.current.startTick);
});
test('private rooms are avoided unless an explicit navigation step allows entry', async () => {
  const { send, tick, replies, commands } = await setup();
  for (const a of [0, 30, -30, 60, -60, 90, -90])
    replies.set('sense ray ' + a + ' 95', {
      hit: false,
      floor: 0,
      access: { entering: true, sector: 'SMITH' },
    });
  await send('navigate waypoint GATE');
  await tick();
  assert.match((await send('action status')).reason, /Private room/);
  assert.ok(!commands.includes('keydown ACTION_FORWARD'));
  await send(plan([{ do: 'navigate waypoint GATE', allowPrivate: true }]));
  await tick();
  assert.equal(commands.at(-1), 'keydown ACTION_FORWARD');
});
test('no ranged input on empty ammo, hidden targets or native range rejection', async () => {
  for (const bad of [{ ammo: 0 }, { hp: null }, { inRange: false }]) {
    const { send, tick, replies, commands } = await setup();
    replies.set('sense ranged npc:2', {
      weapon: 'bow',
      loaded: false,
      ammoId: 123,
      ammo: 2,
      hp: 20,
      inRange: true,
      focused: true,
      ...bad,
    });
    await send('ranged shoot npc:2');
    await tick();
    assert.equal((await send('action status')).status, 'blocked');
    assert.ok(!commands.some((c) => c.startsWith('keydown ')));
  }
});
test('NPC follow reports a fight and blocks on loss of contact', async () => {
  const { send, tick, npc, replies } = await setup();
  const view = replies.get('sense scan npc 3000 360 100 0');
  npc.enemy = 'npc:3';
  view.nearby.push({ ...npc, id: 'npc:3', enemy: 'npc:2', attacking: true });
  await send('follow npc:2 200');
  await tick();
  assert.equal((await send('action status')).escort.threats[0].id, 'npc:3');
  view.nearby = [];
  await delay(125);
  await tick();
  const report = await send('action status');
  assert.equal(report.status, 'blocked');
  assert.equal(report.escort.visible, false);
  assert.equal(report.escort.last.status, 'lost');
  assert.equal((await send('get_state')).moving, null);
});
for (const classic of [true, false])
  for (const weapon of ['bow', 'crossbow']) {
    test('ranged confirmation ' + weapon + ' classic=' + classic, async () => {
      const keys = [];
      const aim = {
        weapon,
        classic,
        ammoId: 123,
        ammo: 2,
        loaded: true,
        aiming: false,
        focused: true,
        inRange: true,
        hp: 30,
        projectile: false,
        didShoot: false,
      };
      const driver = {
        state: () => ({ hero: { hp: 50, animations: [] } }),
        request: async (c) =>
          c.startsWith('sense inspect') ? { visible: true, hp: 30, pos: [0, 0, 10] } : { ...aim },
        hold: async (k) => keys.push(k),
      };
      const shot = new Shot('npc:9');
      await shot.step(driver);
      await delay(110);
      await shot.step(driver);
      assert.deepEqual(keys, classic ? ['USE', 'SHOOT'] : ['USE']);
      aim.loaded = false;
      await shot.step(driver);
      assert.equal(shot.details.shot.released, false);
      aim.projectile = true;
      await shot.step(driver);
      assert.equal(keys.at(-1), undefined);
      aim.projectile = false;
      aim.loaded = true;
      aim.hp = 5;
      await delay(410);
      assert.equal(await shot.step(driver), undefined);
      aim.ammo = 1;
      assert.equal((await shot.step(driver)).status, 'completed');
      assert.equal(shot.details.shot.consumed, 1);
      assert.equal(shot.details.shot.impact, 'target-hp-dropped');
    });
  }
