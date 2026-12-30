import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/api/game.ts';

const speech = { frame: 1, dialog: true, dialogNpc: 'NPC', selecting: false, trade: null };
function scenario(replies, playback = {}) {
  const commands = [];
  const game = new Game(
    async (command) => {
      commands.push(command);
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      assert.ok(reply, 'unexpected request: ' + command);
      if (command !== 'skipline' || 'skipped' in reply) return reply;
      return { skipped: true, state: reply };
    },
    async (_, fn) => fn(),
    playback,
  );
  game.current = speech;
  return { game, commands };
}

test('manual talk, one line, full skip and manual choice remain separate steps', async () => {
  const { game, commands } = scenario(
    [
      speech,
      { ...speech, frame: 3 },
      { ...speech, frame: 11 },
      { ...speech, frame: 15, selecting: true },
      { ...speech, frame: 19 },
      { frame: 26, dialog: false, dialogNpc: null },
    ],
    { headed: true, skipDialogs: () => false },
  );
  await game.dialog.talk('npc', { wait: false });
  assert.equal((await game.dialog.skip()).frame, 3);
  const all = await game.dialog.skipAll();
  assert.ok(all.selecting);
  assert.equal(all.skippedLines, 2);
  assert.equal((await game.skip()).skippedLines, 0);
  await game.dialog.choose('farewell', { wait: false });
  assert.equal((await game.skipAll()).dialog, false);
  assert.deepEqual(commands, [
    'talk NPC',
    'skipline',
    'skipline',
    'skipline',
    'choose FAREWELL',
    'skipline',
  ]);
});
test('one skip waits through silent frames and counts only confirmed stops', async () => {
  const { game, commands } = scenario([
    { skipped: false, state: { ...speech, frame: 9 } },
    { skipped: true, state: { ...speech, frame: 10 } },
  ]);
  const result = await game.skip();
  assert.equal(result.skippedLines, 1);
  assert.equal(result.frame, 10);
  assert.deepEqual(commands, ['skipline', 'skipline']);
  const silent = scenario([{ skipped: false, state: { ...speech, frame: 3, selecting: true } }]);
  assert.equal((await silent.game.skip()).skippedLines, 0);
  for (const bad of [
    { skipped: 1, state: speech },
    { skipped: true, state: { ...speech, frame: 12 } },
    { skipped: false },
  ]) {
    const invalid = scenario([bad]);
    await assert.rejects(invalid.game.skip(), /Invalid/);
    assert.equal(invalid.game.current.frame, 1);
  }
});
test('skipAll returns at either trade type, a choice, conversation end or another speaker', async () => {
  for (const boundary of [
    { trade: 'barter' },
    { trade: 'gold' },
    { selecting: true },
    { dialog: false },
    { dialogNpc: 'OTHER' },
  ]) {
    const { game, commands } = scenario([{ ...speech, frame: 5, ...boundary }]);
    assert.equal((await game.skipAll()).frame, 5);
    if (!boundary.dialogNpc) {
      await game.skip();
      await game.skipAll();
    }
    assert.deepEqual(commands, ['skipline']);
  }
});
test('reject menus, missing state, cancellation, stale frames and incompatible bridges', async () => {
  const { game, commands } = scenario([]);
  game.menuState = { name: 'MENU_MAIN' };
  await assert.rejects(game.skipAll(), /gameplay/);
  delete game.menuState;
  delete game.current;
  await assert.rejects(game.skip(), /gameplay/);
  assert.deepEqual(commands, []);
  const stopped = scenario([], { stopped: () => true });
  await assert.rejects(stopped.game.dialog.skipAll(), /Stopped/);
  assert.deepEqual(stopped.commands, []);
  await assert.rejects(scenario([speech]).game.skipAll(), /progress/);
  const old = scenario([Error('Unknown command')]);
  await assert.rejects(old.game.skip(), /0\.1\.22/);
  assert.deepEqual(old.commands, ['skipline']);
  await assert.rejects(scenario([Error('disconnected')]).game.skipAll(), /disconnected/);
});
