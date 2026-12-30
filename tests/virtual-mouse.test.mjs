import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/api/game.ts';
function poll(id, dx = 0, dy = 0, left = false, reads = 1) {
  return {
    id,
    dx,
    dy,
    left,
    leftReads: 1,
    deviceReads: 1,
    inputUpdates: 1,
    positionReads: reads,
    focused: true,
    isolated: true,
    inputProcessed: true,
  };
}
function receipt(surface, polls, frame = 3731) {
  return {
    surface,
    paused: surface !== 'world',
    physicalBefore: true,
    restored: true,
    released: true,
    polls,
    state:
      surface === 'menu'
        ? { name: 'EDITOR', item: 'HP', label: 'Health', inGame: true }
        : { frame, world: 'TEST' },
  };
}
function session(responses = [], headed = true) {
  const commands = [];
  const game = new Game(
    async (command) => {
      commands.push(command);
      const reply = responses.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    },
    async (_, run) => run(),
    { headed },
  );
  game.current = { frame: 3730, world: 'TEST' };
  return { game, commands };
}

test('paused single motion distinguishes a pumped frame from an actual getter read', async () => {
  const unread = receipt('paused', [poll(11, 17, 0, false, 0)]);
  const { game, commands } = session([unread, receipt('paused', [poll(12, -17, 8)], 3732)]);
  const result = await game.virtualMouse.move('paused', 17, 0);
  assert.equal(result.polls[0].positionRead, false);
  assert.equal(result.readsComplete, false);
  assert.equal(result.paused, true);
  assert.equal(game.current.frame, 3731);
  const next = await game.virtualMouse.move('paused', -17, 8);
  assert.equal(next.readsComplete, true);
  assert.equal(next.polls[0].positionRead, true);
  assert.deepEqual(commands, ['virtualmouse paused move 17 0', 'virtualmouse paused move -17 8']);
});

test('world drag and click are single commands with ordered down, motion and release', async () => {
  const { game, commands } = session([
    receipt(
      'world',
      [poll(1, 0, 0, true), poll(2, -248, -56, true), poll(3, 28, -25, true), poll(4)],
      3734,
    ),
    receipt('world', [poll(5, 0, 0, true), poll(6)], 3736),
  ]);
  assert.equal(
    (
      await game.virtualMouse.drag('world', [
        [-248, -56],
        [28, -25],
      ])
    ).readsComplete,
    true,
  );
  assert.equal((await game.virtualMouse.click('world')).released, true);
  assert.equal(game.current.frame, 3736);
  assert.deepEqual(commands, [
    'virtualmouse world drag -248 -56 28 -25',
    'virtualmouse world click',
  ]);
});

test('an unread drag stops with an explicit release and keeps the remaining path unsent', async () => {
  const { game } = session([
    receipt('paused', [poll(1, 0, 0, true), poll(2, 17, 0, true, 0), poll(3)], 3733),
  ]);
  const result = await game.virtualMouse.drag('paused', [
    [17, 0],
    [4, 5],
  ]);
  assert.ok(result.released && !result.readsComplete);
  assert.equal(result.polls.at(-1).left, false);
});

test('menu moves preserve the world frame and reject stale IDs and changed menus', async () => {
  const first = receipt('menu', [poll(45, 16, 0)]);
  const { game } = session([
    first,
    first,
    { ...receipt('menu', [poll(46, 16, 0)]), state: { ...first.state, name: 'OTHER' } },
  ]);
  game.menuState = { name: 'EDITOR', item: null, label: null, inGame: true };
  const moved = await game.virtualMouse.move('menu', 16, 0);
  assert.equal(moved.state, game.menuState);
  assert.equal(game.menuState.item, 'HP');
  assert.equal(game.current.frame, 3730);
  await assert.rejects(game.virtualMouse.move('menu', 16, 0), /Stale/);
  await assert.rejects(game.virtualMouse.move('menu', 16, 0), /state changed/);
  assert.equal(game.menuState.name, 'EDITOR');
});

test('fail closed on malformed samples, missing release, lost focus and wrong frame', async () => {
  const base = receipt('paused', [poll(1, 17, 0)]);
  for (const bad of [
    { restored: false },
    { released: false },
    { paused: false },
    { surface: 'world' },
    { polls: [] },
    { state: { frame: 3730 } },
    ...['focused', 'isolated', 'inputProcessed', 'dx', 'left', 'id', 'positionReads'].map((k) => ({
      polls: [{ ...base.polls[0], [k]: k === 'left' ? true : false }],
    })),
  ]) {
    const { game } = session([{ ...base, ...bad }]);
    await assert.rejects(game.virtualMouse.move('paused', 17, 0));
    assert.equal(game.current.frame, 3730);
  }
  for (const samples of [
    [poll(1, 0, 0, true), poll(2)],
    [poll(1, 0, 0, true), poll(3, 17, 0, true), poll(4)],
    [poll(1, 0, 0, true), poll(2, 17, 0, true), poll(3, 0, 0, true)],
  ]) {
    const { game } = session([receipt('paused', samples, 3730 + samples.length)]);
    await assert.rejects(game.virtualMouse.drag('paused', [[17, 0]]));
  }
});
test('bounds, surface and headed mode are checked locally, never fall back to physical input', async () => {
  const { game, commands } = session();
  for (const moves of [
    [],
    [[1]],
    [[1, 2, 3]],
    [[1, 1.5]],
    [[NaN, 0]],
    [[1, -32769]],
    Array(7).fill([0, 1]),
  ])
    await assert.rejects(game.virtualMouse.drag('world', moves));
  await assert.rejects(game.virtualMouse.move('world', 32768, 0));
  await assert.rejects(game.virtualMouse.click('live'));
  await assert.rejects(game.virtualMouse.click('menu'));
  const hidden = session([], false);
  await assert.rejects(hidden.game.virtualMouse.move('world', 1, 0), /headed/);
  assert.deepEqual(hidden.commands, []);
  assert.deepEqual(commands, []);
  const old = session([Error('Unknown command')]);
  await assert.rejects(old.game.virtualMouse.click('world'), /does not support/);
  assert.deepEqual(old.commands, ['virtualmouse world click']);
});
