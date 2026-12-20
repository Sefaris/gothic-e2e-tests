import { test, expect } from '../src/index.ts';

test('Open and close the inventory', async ({ game }) => {
  await game.load(1);
  await game.advance(60);
  const gold = await game.item('ItMi_Gold').value();
  await game.keyboard.press('Tab');
  await expect(game.locator('inventoryOpen')).toBe(true);
  await game.advance(20);
  await game.screenshot('Inventory');
  await game.pause('Before closing');
  await game.keyboard.press('Tab');
  await expect(game.locator('inventoryOpen')).toBe(false);
  await expect(game.item('ItMi_Gold')).toBe(gold);
});
