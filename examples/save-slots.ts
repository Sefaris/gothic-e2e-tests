import { strict as assert } from 'node:assert';
import { test, type SaveSlot } from '../src/index.ts';

// Use a disposable profile with a single writer. Finish the introduction first.
test('save to the first free regular slot and restore the hero', async ({ game }) => {
  const before = await game.load(1);
  const free: SaveSlot | undefined = (await game.saveSlots()).find(
    (s) => s.consistent && !s.occupied,
  );
  assert.ok(free);
  await game.overlay.set('checkpoint', 'Saving', { x: 100, y: 0, ttl: 2000 });
  await game.advance();
  const saved = await game.saveSlot(free.slot);
  assert.ok(saved.savedSlot?.revision);
  assert.equal((await game.saveSlots())[free.slot - 1]?.revision, saved.savedSlot.revision);
  await game.overlay.clear();
  const restored = await game.load(free.slot);
  assert.equal(restored.world, before.world);
  assert.equal(restored.hero.xp, saved.hero.xp);
});
