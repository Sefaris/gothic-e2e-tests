import assert from 'node:assert/strict';
import { test } from '../src/index.ts';

// For mods that consume right-click on the title screen and keep the original Options item.
test('Right-click stays on the title screen and returns from Options', async ({ game }) => {
  const title = await game.menu.open();
  assert.equal(title.name, 'MENU_MAIN');
  const stillOpen = await game.menu.press('RMB');
  assert.equal(stillOpen.name, title.name);
  assert.equal(stillOpen.item, title.item);
  assert.equal(stillOpen.scene?.actor, title.scene?.actor);
  await game.screenshot('Title after right-click');

  let selection = stillOpen;
  for (let i = 0; i < 16 && selection.item !== 'MENUITEM_MAIN_OPTIONS'; ++i)
    selection = await game.menu.press('DOWN');
  assert.equal(selection.item, 'MENUITEM_MAIN_OPTIONS');
  assert.equal((await game.menu.press('LMB')).name, 'MENU_OPTIONS');
  const back = await game.menu.press('RMB');
  assert.equal(back.name, title.name);
  assert.equal(back.item, selection.item);
  assert.equal(game.menuState?.name, title.name);
  await game.screenshot('Returned to Options item');
});
