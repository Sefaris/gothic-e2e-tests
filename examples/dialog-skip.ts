import { strict as assert } from 'node:assert';
import { expect, test, type DialogueSkipResult } from '../src/index.ts';

// Original Gothic I and Gothic II openings, with GothicTest 0.1.22 or later.
test('skip one spoken line, then wait at the first response', async ({ game, engine }) => {
  await game.newGame();
  await expect(game.locator('dialogNpc')).toBe(engine === 'g1' ? 'PC_THIEF' : 'NONE_100_XARDAS', {
    timeout: 5000,
  });
  const first: DialogueSkipResult = await game.dialog.skip();
  assert.equal(first.skippedLines, 1);
  const menu = await game.dialog.skipAll();
  assert.ok(menu.selecting && menu.choices.length);
  assert.equal((await game.skipAll()).skippedLines, 0);
  assert.equal((await game.skip()).frame, menu.frame);
});
