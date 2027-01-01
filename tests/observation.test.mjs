import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/index.ts';
import { bridgeInfo } from '../src/transport/bridge-info.ts';
import { fairRequest } from '../src/live/fair.ts';
import { heroSummary } from '../src/live/inventory-ui.ts';
import { query } from '../src/live/perception.ts';
import { inspectPair } from '../examples/npc-frame.ts';

const hello = { protocol: 1, bridgeVersion: '0.1.26', npcFrame: 1, appearance: 1 };
const equipped = {
  armor: 'ARMOR',
  belt: 'BELT',
  weaponMode: 3,
  melee: null,
  ranged: 'BOW',
  leftHand: null,
  rightHand: 'SWORD',
  weaponState: { mode: 'melee', equippedMelee: 'SWORD', equippedRanged: 'BOW', drawn: 'SWORD' },
  hp: 48,
  maxHp: 52,
  oneHanded: 33,
  twoHanded: 22,
  bow: 11,
  crossbow: 10,
  hitChance: [0, 33, 22, 11, 10],
  active: true,
  bodyState: 12,
  animations: [],
  slots: {},
  x: 50,
  y: 55,
  z: 40,
};
function batch(epoch = 1) {
  return {
    schema: 1,
    world: 'WORLD',
    frame: 101,
    stateGeneration: epoch,
    npcs: ['A', 'B'].map((instance, i) => ({
      instance,
      instanceId: 314 + i,
      npcId: 40 + i,
      runtimeId: 'npc:' + (epoch * 10 + i),
      aiState: 'ZS_SLEEP',
      mobUse: 'using',
      character: structuredClone(equipped),
      actualMob: {
        runtimeId: 'mob:' + (epoch * 10 + i + 2),
        vobName: 'BED_' + instance,
        visual: 'BEDHIGH',
        occupied: true,
        state: 1,
        targetState: 1,
      },
    })),
  };
}

test('one classic request per pair, rebind on a same-world load without carrying identities', async () => {
  let reply = batch();
  const calls = [];
  const bridge = bridgeInfo(hello, false);
  const game = new Game(
    async (command) => {
      calls.push(command);
      return reply;
    },
    assert.fail,
    { bridge: () => bridge },
  );
  const { snapshot: first, actors } = await inspectPair(game, 'a', 'b');
  assert.deepEqual(calls, ['npcframe A B']);
  assert.equal(first.sessionId, bridge.sessionId);
  assert.deepEqual(
    actors.map((a) => [a.npcId, a.aiState, a.actualMob.vobName]),
    [
      [40, 'ZS_SLEEP', 'BED_A'],
      [41, 'ZS_SLEEP', 'BED_B'],
    ],
  );
  assert.equal(actors[0].character.weaponState.drawn, 'SWORD');
  assert.equal(actors[0].character.belt, 'BELT');
  await assert.rejects(inspectPair(game, 'a', 'b', first), /new generation/);
  reply = batch(2);
  const { snapshot: second } = await inspectPair(game, 'a', 'b', first);
  assert.notEqual(first.npcs[0].actualMob.runtimeId, second.npcs[0].actualMob.runtimeId);
  reply.npcs[0].actualMob = reply.npcs[1].actualMob;
  const shared = await game.npcFrame('a', 'b');
  assert.equal(shared.npcs[0].actualMob.runtimeId, shared.npcs[1].actualMob.runtimeId);
  Object.assign(reply.npcs[0], { aiState: null, mobUse: 'unknown', actualMob: null });
  const uncertain = await game.npcFrame('a', 'b');
  assert.equal(uncertain.npcs[0].actualMob, null);
  reply.npcs[0].character.active = false;
  reply.npcs[0].runtimeId = null;
  assert.equal((await game.npcFrame('a', 'b')).npcs[0].runtimeId, null);
});

test('legacy, Live and malformed frames cannot provide classic proof', async () => {
  assert.throws(() => bridgeInfo({ protocol: 2 }, false), /Incompatible/);
  assert.equal(bridgeInfo({ protocol: 1 }, false).bridgeVersion, null);
  assert.equal(bridgeInfo(hello, true).bridgeVersion, '0.1.26');
  for (const bridge of [
    bridgeInfo(hello, true),
    bridgeInfo({ protocol: 1 }, false),
    bridgeInfo({ ...hello, npcFrame: 2 }, false),
  ]) {
    const game = new Game(assert.fail, assert.fail, { bridge: () => bridge });
    await assert.rejects(game.npcFrame('A'), /schema 1/);
  }
  let reply;
  const game = new Game(async () => reply, assert.fail, { bridge: () => bridgeInfo(hello, false) });
  for (const args of [[], ['A', 'a'], ['A B'], ['A'.repeat(80), 'B'.repeat(50)]])
    await assert.rejects(game.npcFrame(...args), /identifier|distinct/);
  for (const change of [
    (s) => (s.stateGeneration = 0),
    (s) => (s.schema = 2),
    (s) => (s.frame = NaN),
    (s) => (s.npcs[0].actualMob = null),
    (s) => (s.npcs[0].instance = 'C'),
    (s) => (s.npcs[0].actualMob.occupied = 'yes'),
    (s) => (s.npcs[0].runtimeId = s.npcs[1].runtimeId),
    (s) => (s.npcs[0].character.belt = 1),
    (s) => (s.npcs[1].mobUse = 'none'),
  ]) {
    reply = batch();
    change(reply);
    await assert.rejects(game.npcFrame('A', 'B'), /Invalid NPC/);
  }
});

test('fair projection keeps visible equipment and animation evidence without private fields', async () => {
  const style = {
    level: 'fighter',
    source: 'HUMANS_1HST1',
    animation: 'S_1HATTACK',
    confidence: 'estimated',
    skill: 76,
  };
  const npc = {
    ...equipped,
    ...batch().npcs[0],
    type: 'npc',
    id: 'npc:2',
    visible: true,
    distance: 70,
    actions: [],
    animations: [{ name: 'S_1HATTACK', isFadingOut: false }],
    appearance: { armor: 'A.MDM', drawn: 'W.3DS', style, instance: 'X' },
  };
  const raw = async (command) => {
    assert.equal(command, 'sense forward npc 1500 120 20 0');
    return {
      tick: 1,
      world: 'W',
      hero: {},
      nearby: [npc, { ...npc, id: 'npc:3', visible: false }],
    };
  };
  const request = fairRequest(
    raw,
    { local: async () => {}, remember() {} },
    () => ({ frame: 1, world: 'W' }),
    assert.fail,
  );
  const scan = async () => (await request('sense scan npc 2000 160 20 0')).nearby;
  const rows = await scan();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].appearance.style, null);
  assert.equal(rows[0].animations[0].name, 'S_1HATTACK');
  npc.oneHanded = 80;
  npc.hitChance = [0, 80, 22, 11, 10];
  npc.appearance.style = { ...style, level: 'master', source: 'HUMANS_1HST2' };
  assert.deepEqual(await scan(), rows);
  assert.equal(rows[0].appearance.armor, 'A.MDM');
  assert.equal(rows[0].bodyState, 12);
  assert.doesNotMatch(
    JSON.stringify(rows),
    /skill|instance|npcId|character|hitChance|oneHanded|aiState|actualMob|belt|weaponState|SWORD/,
  );
  npc.animations[0].isFadingOut = true;
  assert.equal((await scan())[0].appearance.style, null);
  npc.animations[0].isFadingOut = false;
  npc.weaponMode = 4;
  assert.equal((await scan())[0].appearance.style, null);
  await assert.rejects(request('npcframe A'), /assisted/);
  npc.visible = false;
  assert.deepEqual(await scan(), []);
  const game = new Game(
    async () => ({ hero: equipped, world: 'W', frame: 1 }),
    (_, run) => run(),
  );
  const { hero: own } = await game.newGame();
  assert.equal(heroSummary({ hero: own }).belt, 'BELT');
  assert.deepEqual(
    [own.belt, own.oneHanded, own.twoHanded, own.bow, own.crossbow],
    ['BELT', 33, 22, 11, 10],
  );
});

test('actions do not advertise movement or combat through a known document or menu', async () => {
  for (const modal of [
    { document: { supported: true, open: true } },
    { document: { supported: false, open: null } },
    { menuOpen: true, inventoryOpen: true },
    { characterScreenOpen: true, consoleOpen: true },
    { trade: 'gold' },
  ])
    assert.deepEqual(await query(['actions'], assert.fail, { hero: equipped, ...modal }), [
      'get_state',
    ]);
  const available = await query(
    ['actions'],
    async () => ({ nearby: [], tick: 1, hero: equipped }),
    { hero: equipped, document: { supported: true, open: false } },
  );
  assert.ok(available.includes('attack'));
});
