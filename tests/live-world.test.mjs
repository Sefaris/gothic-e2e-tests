import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { LiveControl } from '../src/live/control.ts';
import { subscription } from '../src/live/perception.ts';

async function setup() {
  const commands = [];
  const hero = { hp: 40, x: 0, y: 120, z: 0, weaponMode: 0 };
  const state = { world: 'WORLD', hero, frame: 1 };
  const npc = {
    id: 'npc:7',
    type: 'npc',
    actions: ['interact npc:7'],
    visible: true,
    distance: 400,
    pos: [0, 120, 400],
  };
  const world = { dialog: null, nearby: [npc], hero, tick: 1 };
  const replies = new Map([
    ['sense inspect npc:7', npc],
    ['sense route GATE', { available: true, points: [{ name: 'GATE', pos: [0, 0, 500] }] }],
    ['sense inspect mob:1', { locked: true, actions: [] }],
    ['sense skip', true],
  ]);
  const request = async (command) => {
    commands.push(command);
    if (command.startsWith('sense scan ')) return world;
    if (command === 'sense dialog') return world.dialog;
    if (replies.has(command)) return replies.get(command);
    if (command.startsWith('sense ray')) return { hit: false, floor: 0 };
    if (command.startsWith('sense choose')) throw Error('Dialogue option expired');
    if (command.startsWith('sense inspect')) throw Error('Unknown or expired entity');
    return { ...state, frame: ++state.frame };
  };
  const control = new LiveControl({ gameActions: true, perception: true }, request, '.', []);
  await control.frame('state');
  commands.length = 0;
  return {
    commands,
    hero,
    world,
    replies,
    state,
    control,
    send: (command) => control.execute(command),
  };
}

test('live perception defaults to line of sight and bounds all native queries', async () => {
  const { commands, world, send } = await setup();
  assert.equal((await send('observe')).nearby, world.nearby);
  assert.equal((await send('nearby npc 800'))[0].id, 'npc:7');
  assert.ok((await send('actions')).includes('interact npc:7'));
  await send('nearby items 900 fov=360 limit=2 mode=all');
  await send('nearby mobs 1300');
  await send('inspect npc:7');
  await send('raycast direction=left distance=300');
  await send('waypoints find gate limit=4');
  await send('waypoints nearby 2000');
  await send('route to gate');
  assert.deepEqual(commands.splice(0), [
    'sense scan all 1500 120 20 0',
    'sense scan npc 800 120 20 0',
    'sense scan all 1500 120 20 0',
    'sense scan item 900 360 2 1',
    'sense scan mob 1300 120 20 0',
    'sense inspect npc:7',
    'sense ray -90 300',
    'sense findwp GATE 4',
    'sense nearwp 2000 20',
    'sense route GATE',
  ]);
  assert.deepEqual(subscription('observe subscribe rate=5 limit=1'), {
    interval: 200,
    query: 'observe limit=1',
  });
  for (const cmd of [
    'observe subscribe rate=0',
    'observe subscribe rate=11',
    'observe subscribe rate=2 rate=1',
  ])
    assert.throws(() => subscription(cmd));
  for (const bad of [
    'observe mode=hidden',
    'observe limit=101',
    'observe fov=361',
    'observe radius=0',
    'nearby all',
    'nearby npc 1 radius=1',
    'inspect npc:0',
    'inspect 0x11',
    'raycast direction=-181',
    'waypoints nearby 100001',
    'route to ../../start',
    'waypoints find gate extra',
    'navigate entity WP',
    'item pick npc:7',
    'item use CHEAT;',
    'dialog choose 1',
    'interact npc:1 quit',
    'skip 2',
  ])
    await assert.rejects(send(bad), undefined, bad);
  assert.deepEqual(commands, []);
});

test('one skip is scoped to speech, skip all yields to choices, trade, a new NPC and stop', async () => {
  const { world, send, control, commands, replies } = await setup();
  const speech = { npc: 'npc:7', phase: 'speech', options: [] };
  const choice = { ...speech, phase: 'choice', options: [{ id: 'choice:2:1', label: 'Stop' }] };
  assert.equal((await send('skip')).skipped, false);
  world.dialog = speech;
  assert.equal((await send('dialog skip')).skipped, true);
  assert.equal(commands.filter((cmd) => cmd === 'sense skip').length, 1);
  const task = await send('skip all');
  await control.tick();
  world.dialog = choice;
  await delay(175);
  await control.tick();
  const done = await send('action status ' + task.actionId);
  assert.equal(done.status, 'completed');
  assert.equal(done.reason, 'choice');
  assert.deepEqual(await send('actions'), ['dialog choose choice:2:1']);
  assert.equal((await send('skip all')).skipped, false);
  assert.equal(commands.filter((cmd) => cmd === 'sense skip').length, 2);
  assert.ok(!commands.some((cmd) => /key |^skip|^sense choose/.test(cmd)));
  await assert.rejects(send('dialog choose choice:1:1'), /expired/);
  replies.set('sense choose choice:2:1', true);
  await send('dialog choose choice:2:1');
  for (const boundary of [null, { ...speech, phase: 'trade' }, { ...speech, npc: 'npc:2' }]) {
    world.dialog = speech;
    const job = await send('dialog skip all');
    world.dialog = boundary;
    await control.tick();
    assert.equal((await send('action status ' + job.actionId)).status, 'completed');
  }
  world.dialog = speech;
  await send('skip all');
  await send('stop');
  await control.tick();
  assert.equal((await send('action status')).status, 'cancelled');
  assert.equal(commands.filter((cmd) => cmd === 'sense skip').length, 2);
});

test('navigation drives input without teleporting and releases on arrival, stop or obstruction', async () => {
  const { control, commands, hero, replies, send } = await setup();
  const task = await send('navigate waypoint gate');
  assert.deepEqual(commands, ['releasekeys']);
  assert.equal(task.status, 'running');
  await control.tick();
  assert.equal((await send('navigation status')).remaining, 500);
  assert.equal(commands.at(-1), 'keydown ACTION_FORWARD');
  hero.z = 480;
  await control.frame('advance 1');
  await delay(60);
  await control.tick();
  assert.equal((await send('action status ' + task.actionId)).status, 'completed');
  assert.equal(commands.at(-1), 'keyup ACTION_FORWARD');
  hero.z = 0;
  await control.frame('advance 1');
  const toNpc = await send('navigate entity npc:7');
  await control.tick();
  await send('stop');
  assert.equal((await send('navigation status ' + toNpc.actionId)).status, 'cancelled');
  for (const angle of [0, 30, -30, 60, -60, 90, -90])
    replies.set('sense ray ' + angle + ' 95', { hit: false, floor: null });
  await send('navigate waypoint gate');
  await control.tick();
  assert.equal((await send('navigation status')).status, 'blocked');
  assert.ok(!commands.some((c) => /^(goto|walk|teleport|give|setvar)\b/.test(c)));
  await send('interact mob:1');
  await control.tick();
  assert.match((await send('action status')).reason, /locked/);
  await send('item pick item:3');
  await control.tick();
  assert.equal((await send('action status')).status, 'failed');
  assert.ok(!commands.includes('key ACTION_INTERACT 1'));
});

test('inventory and journal reads, native item use and trade respect current game state', async () => {
  const { control, commands, state, send } = await setup();
  await send('item equip it01');
  await send('item use it02');
  await send('inventory list');
  await send('journal active');
  await assert.rejects(send('trade buy IT01 1'), /No active trade/);
  assert.deepEqual(commands, [
    'sense equip IT01',
    'sense use IT02',
    'sense inventory',
    'sense journal',
  ]);
  state.trade = {};
  await control.frame('state');
  await send('trade buy it01 3');
  assert.deepEqual(commands.slice(-2), ['buy IT01 3', 'stock']);
  await assert.rejects(send('trade sell it01 -1'));
});
