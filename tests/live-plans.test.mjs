import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';
import { CombatEvents } from '../src/live/combat-events.ts';
import { parsePlan } from '../src/live/sequence.ts';

function anim(name, frame = 0, isFadingOut = false) {
  return { name, frame, frameCount: 12, layer: 1, isFadingOut };
}
async function setup(t, showCommands = false) {
  let clock = 400;
  t.mock.method(performance, 'now', () => clock);
  const calls = [];
  const state = {
    world: 'NW',
    hero: { hp: 30, x: 1, y: 2, z: 3, xp: 5, guild: 2, animations: [] },
    frame: 15,
  };
  const enemy = {
    id: 'npc:4',
    instance: 'WOLF',
    type: 'npc',
    visible: true,
    hp: 20,
    animations: [],
    phase: null,
    animation: 'T_FISTATTACK',
    target: 'hero',
  };
  const choice = {
    npc: 'npc:2',
    instance: 'SPEAKER',
    phase: 'choice',
    snapshot: 1,
    options: [{ script: 'DIA_YES', id: 'choice:1:3' }],
  };
  const env = { events: [], choice };
  const request = async (c) => {
    calls.push(c);
    if (c.startsWith('sense scan'))
      return {
        tick: state.frame,
        world: state.world,
        hero: state.hero,
        nearby: [enemy],
        events: env.events,
      };
    if (c === 'sense dialog') return env.choice;
    if (c === 'sense journal all') return [];
    if (c.startsWith('sense choose')) {
      state.hero.xp += 75;
      env.choice = null;
      state.dialog = false;
      return true;
    }
    if (c.startsWith('sense route'))
      return { available: true, points: [{ name: 'TOWN', pos: [1, 2, 500] }] };
    if (c.startsWith('sense ray')) return { hit: false, floor: 0 };
    if (c === 'releasekeys' || c.startsWith('commandcard ')) return true;
    return structuredClone({ ...state, frame: ++state.frame });
  };
  const control = new LiveControl(
    { maneuvers: true, gameActions: true, combatEvents: true, perception: true, showCommands },
    request,
    '.',
    [],
  );
  const send = (c) => control.execute(c);
  const tick = async (ms = 50) => {
    clock += ms;
    await control.frame('state');
    await control.tick();
    return send('action status');
  };
  const plan = (steps) =>
    send(
      'sequence ' +
        JSON.stringify({ steps: steps.map((s) => (typeof s === 'string' ? { do: s } : s)) }),
    );
  await tick();
  return { tick, plan, env, enemy, state, send, control, calls };
}
test('automatic dialogue releases navigation and chooses one script in a fresh window', async (t) => {
  const { plan, state, tick, calls } = await setup(t);
  await plan([
    'navigate waypoint TOWN',
    'await dialog SPEAKER DIA_YES',
    'dialog choose DIA_YES',
    'skip all',
    'dialog verify',
  ]);
  await tick();
  state.dialog = true;
  await tick();
  const job = await tick();
  assert.equal(job.status, 'completed');
  assert.ok(calls.indexOf('keyup ACTION_FORWARD') < calls.indexOf('sense choose choice:1:3'));
  assert.equal(job.sequence.reports.at(-1).result.verification.xpDelta, 75);
});
test('a different speaker, stale snapshot or missing option never sends Enter', async (t) => {
  const { plan, state, tick, calls, env } = await setup(t);
  state.dialog = true;
  await plan(['navigate waypoint TOWN', 'await dialog npc:3', 'dialog choose DIA_YES']);
  assert.equal((await tick()).status, 'blocked');
  await plan(['await dialog npc:2 DIA_NO', 'dialog choose DIA_YES']);
  assert.equal((await tick()).status, 'blocked');
  await plan(['await dialog npc:2 DIA_YES', 'wait 100', 'dialog choose DIA_YES']);
  await tick();
  env.choice.snapshot = 2;
  assert.equal((await tick(160)).status, 'blocked');
  assert.ok(!calls.some((c) => c.startsWith('sense choose')));
});
test('combat phase triggers one backstep and only a fresh confirmed hit permits the second strike', async (t) => {
  const { plan, enemy, tick, env, calls, state } = await setup(t);
  const hit = { source: 'hero', type: 'hit', target: enemy.id };
  await plan([
    { do: 'backstep 125', start: { phase: { npc: enemy.id, is: 'wind-up' } } },
    { do: 'attack 120', until: { event: hit }, requireAnimation: true },
    'attack 160',
  ]);
  await tick();
  assert.ok(!calls.includes('keydown ACTION_BACK'));
  enemy.phase = 'wind-up';
  await tick();
  assert.ok(calls.includes('keydown ACTION_BACK'));
  enemy.phase = 'active';
  env.events = [{ ...hit, tick: 1 }];
  await tick(160);
  state.hero.animations = [anim('T_1HATTACK')];
  await tick(180);
  const count = () => calls.filter((c) => c === 'keydown ACTION_ATTACK').length;
  assert.equal(count(), 1);
  env.events = [{ ...hit, tick: state.frame + 1, evidence: 'engine' }];
  const second = await tick();
  assert.equal(count(), 2);
  assert.equal(second.sequence.reports[1].event.type, 'hit');
  assert.equal(second.sequence.reports[1].result.animationTriggered, true);
  assert.equal((await tick(230)).status, 'completed');
});
test('input does not prove a swing when hero is staggered or an old channel is fading', async (t) => {
  const { plan, tick, send, state } = await setup(t);
  await send('attack 130');
  state.hero.animations = [anim('T_STUMBLE'), anim('S_ATTACK', 5, true)];
  const press = await tick(150);
  assert.equal(press.animationTriggered, false);
  await plan([{ do: 'attack 120', requireAnimation: true }]);
  await tick();
  assert.equal((await tick(200)).status, 'blocked');
});
test('an inferred miss or dodge requires visible actors and an uninterrupted attack window', () => {
  for (const expected of ['miss', 'dodge', 'hit', 'lost']) {
    const events = new CombatEvents();
    const npc = {
      type: 'npc',
      id: 'npc:4',
      target: 'hero',
      visible: true,
      hp: 30,
      animation: 'S_ATTACK',
    };
    const sample = (tick, phase, extra = {}) =>
      events.record({
        tick,
        nearby: [{ ...npc, phase }],
        hero: { hp: 30, animations: expected === 'dodge' ? [anim('T_JUMPB')] : [] },
        events: [],
        ...extra,
      });
    sample(1, 'wind-up');
    sample(2, 'active', expected === 'lost' ? { nearby: [] } : {});
    const result = sample(
      3,
      'recovery',
      expected === 'hit'
        ? { events: [{ tick: 2, type: 'hit', target: 'hero', source: npc.id }] }
        : {},
    );
    if (expected === 'lost') assert.equal(result.length, 0);
    else {
      assert.equal(result.length, 1);
      assert.equal(result[0].type, expected);
    }
  }
});
test('checkpoint verification reports actual HP and refuses to call a mismatch restored', async (t) => {
  const { plan, tick, state, send } = await setup(t);
  await plan(['checkpoint save 5', 'wait 200', 'checkpoint load 5']);
  await tick();
  state.hero.hp = 1;
  const job = await tick(210);
  assert.equal(job.status, 'blocked');
  const status = await send('checkpoint status');
  assert.equal(status.status, 'mismatch');
  assert.equal(status.hpDelta, -29);
  assert.equal(status.actual.hp, 1);
});
test('only opt-in commands and started plan steps create cards, never polls or JSON', async (t) => {
  const { plan, tick, calls, send } = await setup(t, true);
  await send('combat state');
  await send('action status');
  await send('press B');
  await plan(['wait 100', 'attack 250']);
  await tick();
  await tick(110);
  assert.deepEqual(
    calls.filter((c) => c.startsWith('commandcard')),
    ['commandcard press B', 'commandcard wait 100', 'commandcard attack 250'],
  );
});
test('invalid phase and event selectors fail during plan validation', () => {
  for (const start of [
    { phase: { is: 'wind-up', npc: 'mob:2' } },
    { phase: { is: 'unknown', npc: 'npc:2' } },
    { event: { type: 'hit', target: 'any' } },
  ])
    assert.throws(() => parsePlan(JSON.stringify({ steps: [{ do: 'wait 50', start }] })));
});
