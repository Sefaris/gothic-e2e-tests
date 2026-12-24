import { expect, test } from '../src/index.ts';

// Start from a playable save outside dialogue. Reserve slot 10 for disposable test saves.
test('Save and restore a checkpoint', async ({ game, engine }) => {
  await game.load();
  const currency = engine === 'g1' ? 'ITMINUGGET' : 'ITMI_GOLD';
  const count = await game.item(currency).value();
  const checkpoint = await game.saveSlot(10);
  await game.giveItem(currency, 1);
  await expect(game.item(currency)).toBe(count + 1);
  await game.load(10);
  await expect(game.locator('world')).toBe(checkpoint.world);
  await expect(game.item(currency)).toBe(count);
});
