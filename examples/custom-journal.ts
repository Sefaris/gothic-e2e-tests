import { strict as assert } from 'node:assert';
import { expect, test } from '../src/index.ts';

// Adapt the two script names and the position to the mod under test.
test('a fifth journal tab opens its own panel', async ({ game }) => {
  await game.load();
  await expect(game.global('MY_NOTES_OPEN')).toBe(0, { timeout: 0 });
  await game.menu.journal();
  for (let i = 0; i < 4; ++i) await game.menu.press('DOWN');
  assert.equal(game.menuState?.item, 'MENU_ITEM_MY_NOTES');
  assert.equal(game.menuState?.journal?.tab, 'custom');
  await game.screenshot('Custom journal action');
  await game.menu.press('ENTER');
  assert.equal(game.menuState, undefined);
  await expect(game.global('MY_NOTES_OPEN')).toBe(1);
});
