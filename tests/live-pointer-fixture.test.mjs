import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveControl } from '../src/live/control.ts';
import { Game } from '../src/api/game.ts';
import { pointerCommand, pointerReply } from '../src/api/virtual-mouse.ts';
import { fixtureReceipt } from '../src/api/test-fixture.ts';
import { fairCommand } from '../src/live/fair.ts';

const frame = {
  world: 'WORLD',
  frame: 10,
  stateGeneration: 7,
  hero: { hp: 40, x: 0, y: 120, z: 0, weaponMode: 0 },
};
const poll = {
  id: 1,
  dx: 4,
  dy: -2,
  left: false,
  positionReads: 1,
  leftReads: 0,
  deviceReads: 1,
  inputUpdates: 1,
  focused: false,
  isolated: true,
  inputProcessed: true,
};
const receipt = {
  surface: 'world',
  scope: 'owned-live',
  sessionOwned: true,
  paused: false,
  physicalBefore: false,
  restored: true,
  released: true,
  polls: [poll],
  state: { ...frame, frame: 11 },
};
test('background receipt is accepted only for an explicitly owned Live scope', () => {
  const plan = pointerCommand('world', 'move', [[4, -2]]);
  const result = pointerReply(receipt, plan, 0, true);
  assert.equal(result.polls[0].focused, false);
  assert.equal(result.readsComplete, true);
  assert.throws(() => pointerReply(receipt, plan, 0), /receipt/);
  assert.throws(() => pointerReply({ ...receipt, sessionOwned: false }, plan, 0, true), /receipt/);
  assert.equal(
    pointerReply({ ...receipt, polls: [{ ...poll, positionReads: 0 }] }, plan, 0, true)
      .readsComplete,
    false,
  );
});
test('Live owned pointer sends one bounded native gesture and updates real generation/frame', async () => {
  const calls = [];
  const control = new LiveControl(
    { policy: 'assisted', virtualPointer: 1 },
    async (c) => {
      calls.push(c);
      return c === 'state' ? frame : receipt;
    },
    '.',
    [],
  );
  await control.frame('state');
  const result = await control.execute('virtualmouse world move 4 -2');
  assert.equal(result.readsComplete, true);
  assert.equal(result.state.frame, 11);
  assert.deepEqual(calls, ['state', 'virtualmouse world move 4 -2']);
  await assert.rejects(control.execute('virtualmouse world move 32768 -2'), /range/i);
  await assert.rejects(control.execute('virtualmouse world move 4 -2'), /Stale|mismatch/i);
  assert.throws(() => fairCommand(['virtualmouse', 'world', 'click']), /assisted/);
});
test('missing virtual pointer capability refuses before native input', async () => {
  const calls = [];
  const control = new LiveControl(
    { policy: 'assisted' },
    async (c) => {
      calls.push(c);
      return frame;
    },
    '.',
    [],
  );
  await control.frame('state');
  await assert.rejects(control.execute('virtualmouse world click'), /--virtual-pointer/);
  assert.deepEqual(calls, ['state']);
});
const fixture = {
  schema: 1,
  fixture: 'practice-loot',
  status: 'accepted',
  generation: 7,
  frame: 11,
  proof: false,
};
test('fixture acknowledgment never counts as gameplay proof', () => {
  assert.deepEqual(fixtureReceipt(fixture, 'practice-loot', 7, 11), fixture);
  for (const data of [
    { ...fixture, proof: true },
    { ...fixture, generation: 8 },
    { ...fixture, frame: 10 },
    { ...fixture, fixture: 'other' },
  ])
    assert.throws(() => fixtureReceipt(data, 'practice-loot', 7, 11), /receipt/);
  assert.throws(() => fairCommand(['testfixture', 'practice-loot']), /assisted/);
});
test('classic fixture with explicit bridge support performs one action then independently reads state', async () => {
  const calls = [];
  const game = new Game(
    async (c) => {
      calls.push(c);
      return c === 'state' ? { ...frame, frame: 11 } : fixture;
    },
    async (_, run) => run(),
    { bridge: () => ({ testFixture: 1 }) },
  );
  game.current = frame;
  assert.deepEqual(await game.testFixture('practice-loot'), fixture);
  assert.deepEqual(calls, ['testfixture practice-loot', 'state']);
  assert.equal(game.current.frame, 11);
  await assert.rejects(game.testFixture('call arbitrary'), /Invalid fixture/);
});
test('Live fixture preserves unsupported result and never substitutes arbitrary action', async () => {
  const calls = [];
  let tick = 10;
  const control = new LiveControl(
    { policy: 'assisted', testFixture: 1 },
    async (c) => {
      calls.push(c);
      if (c === 'state') return { ...frame, frame: tick };
      tick++;
      return { ...fixture, status: 'unsupported' };
    },
    '.',
    [],
  );
  await control.frame('state');
  const result = await control.execute('testfixture practice-loot');
  assert.equal(result.status, 'unsupported');
  assert.equal(result.proof, false);
  assert.deepEqual(calls, ['state', 'testfixture practice-loot', 'state']);
});
