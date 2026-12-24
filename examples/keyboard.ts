import { strict as assert } from 'node:assert';
import { test } from '../src/index.ts';

// Use a safe, idle save with fists or a melee weapon and Gothic I controls.
test('Ctrl and Up start a forward attack together', async ({ game }) => {
  await game.load();
  await game.advance(30);
  await game.keyboard.press('Space', { frames: 2 });
  const ready = await game.advance(65);
  assert.equal(ready.hero.bodyState, 0); // BS_STAND
  const attack = await game.press(['Ctrl', 'Up'], { frames: 6 });
  assert.equal(attack.frame, ready.frame + 7);
  assert.equal(attack.hero.bodyState, 26); // BS_HIT in both games
  assert.equal((await game.advance(80)).hero.bodyState, 0);
});
