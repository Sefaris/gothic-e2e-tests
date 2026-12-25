import assert from 'node:assert/strict';
import { test, type Locator } from '../src/index.ts';

// Run explicitly on a test copy with a bridge that exposes alpha statistics.
test('Read the last gameplay render without advancing it', async ({ game, engine }) => {
  await game.newGame();
  const count: Locator<number | null> = game.locator('numAlphaPolys');
  const limit: Locator<boolean | null> = game.locator('alphaLimitReached');
  const frame = await game.advance(1);
  assert.ok(frame.numAlphaPolys !== null && frame.numAlphaPolys >= 0);
  if (engine === 'g1') assert.equal(frame.alphaLimitReached, null);
  else assert.equal(typeof frame.alphaLimitReached, 'boolean');
  assert.equal(await count.value(), frame.numAlphaPolys);
  assert.equal(await limit.value(), frame.alphaLimitReached);
  assert.equal((await game.state()).frame, frame.frame);
});
