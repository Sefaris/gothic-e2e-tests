import assert from 'node:assert/strict';
import { test } from '../src/index.ts';

// Use a disposable save with a living hero, clear sky and solid ground.
// The test moves the hero up to trigger fall damage. It never writes a save.
test('Esc selects the native menu mode before and after a lethal fall', async ({ game }) => {
  await game.load();
  const { hero, frame } = await game.advance(40);
  assert.ok(hero.hp > 0);
  const alive = await game.menu.escape();
  await game.screenshot('Alive');
  assert.equal(alive.inGame, true);
  await game.menu.press('ESC');
  assert.equal((await game.state()).frame, frame);

  await game.gotoPosition({
    x: Math.round(hero.x),
    y: Math.round(hero.y) + 5500,
    z: Math.round(hero.z),
  });
  const fallen = await game.advance(230);
  assert.equal(fallen.hero.hp, 0);
  const dead = await game.menu.escape();
  await game.screenshot('After death');
  assert.equal(dead.inGame, false);
  // Stock menu scripts use this symbol. Check the target profile for overrides.
  assert.equal(dead.item, 'MENUITEM_MAIN_NEWGAME');
});
