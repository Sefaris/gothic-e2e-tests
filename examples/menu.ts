import { describe, test } from '../src/index.ts';
import { strict as assert } from 'node:assert';

describe('Title screen', () => {
  test('start a new game from the stock title menu', async ({ game, engine }) => {
    const menu = await game.menu.open();
    assert.equal(menu.item, 'MENUITEM_MAIN_NEWGAME');
    const { started } = await game.menu.press('ENTER');
    assert.ok(started);
    assert.equal(started, game.current);
    const { hero } = await game.waitForWorldReady();
    assert.equal(hero.hitChance.length, engine === 'g2' ? 5 : 0);
    assert.ok(hero.animations.every((animation) => typeof animation.isFadingOut === 'boolean'));
    await game.screenshot('Opening scene');
  });

  test('inspect the menu without loading a world', async ({ game, engine }) => {
    const first = await game.menu.open();
    assert.equal(first.name, 'MENU_MAIN');
    await game.screenshot('Title');
    const second = await game.menu.press('ArrowDown');
    assert.notEqual(second.item, first.item);
    await game.menu.advance(8);
    await game.screenshot('Next item');
    // The stock Classic title menu can ignore the wheel.
    const back = await game.menu.press('WHEELUP');
    if (engine === 'g2') assert.equal(back.item, first.item);
    assert.equal((await game.menu.press('WHEELDOWN')).item, second.item);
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

test('Read the journal in a loaded game', async ({ game }) => {
  await game.load();
  const { journal } = await game.menu.journal();
  assert.equal(journal.focus, 'tabs');
  await game.screenshot('Journal');
  if (journal.count > 0) {
    await game.menu.press('ENTER');
    const page = await game.menu.press('ENTER');
    assert.equal(page.journal?.focus, 'content');
    assert.equal(page.journal.title, journal.title);
    assert.equal(page.journal.content, journal.content);
    await game.screenshot('Selected topic');
    await game.menu.press('ESC');
    await game.menu.press('ESC');
  }
  assert.equal((await game.menu.press('ESC')).name, '');
});
