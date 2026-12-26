import assert from 'node:assert/strict';
import { test, type Locator } from '../src/index.ts';

// Use an idle save with stock currency and Tab bound to inventory.
test('Read the inventory cursor and hold a modifier across steps', async ({ game, engine }) => {
  await game.load();
  await game.advance(40);
  const instance = engine === 'g1' ? 'ITMINUGGET' : 'ITMI_GOLD';
  await game.giveItem(instance, 1);
  await game.keyboard.press('Tab');
  await game.waitFor((state) => state.inventoryOpen);
  await game.inventory.select(instance);
  assert.equal(await game.inventory.selected(), instance);
  await game.keyboard.press('Tab');
  await game.waitFor((state) => !state.inventoryOpen);

  const slots = (await game.state()).hero.slots;
  const modelFrame: Locator<number> = game.locator('hero.animations.0.frame');
  await game.keyboard.down('Shift');
  try {
    await game.press('W', { frames: 8 });
    await game.mouse.move(12, -3);
    const before = await game.mouse.wheel('down');
    const after = await game.mouse.wheel('up');
    assert.equal(after.frame, before.frame + 1);
    const state = await game.advance(6);
    assert.ok(state.hero.direction && state.cameraDirection);
    assert.equal(await modelFrame.value(), state.hero.animations[0]?.frame);
    assert.deepEqual(state.hero.slots, slots);
  } finally {
    await game.keyboard.up('Shift');
  }
});
