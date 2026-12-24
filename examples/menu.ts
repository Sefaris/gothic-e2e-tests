import { describe, test } from '../src/index.ts';
import { strict as assert } from 'node:assert';

describe('Title screen', () => {
  test('inspect the menu without loading a world', async ({ game }) => {
    const first = await game.menu.open();
    assert.equal(first.name, 'MENU_MAIN');
    await game.screenshot('Title');
    const second = await game.menu.press('DOWN');
    assert.notEqual(second.item, first.item);
    await game.menu.advance(8);
    await game.screenshot('Next item');
    assert.equal(game.current, undefined);
  });

  // Both original games use these symbols. Mods can replace their menu scripts.
  test('return from Options to the same selection', async ({ game }) => {
    await game.menu.open();
    await game.menu.press('DOWN');
    const selection = await game.menu.press('DOWN');
    assert.equal(selection.item, 'MENUITEM_MAIN_OPTIONS');
    assert.equal((await game.menu.press('ENTER')).name, 'MENU_OPTIONS');
    const restored = await game.menu.press('ESC');
    assert.equal(restored.name, selection.name);
    assert.equal(restored.item, selection.item);
  });
});
