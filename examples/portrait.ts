import { test } from '../src/index.ts';

// Use a save with open space around the hero. The camera does not avoid walls.
test('capture the hero from a fixed angle', async ({ game }) => {
  await game.load();
  const { hero } = await game.waitForWorldReady();
  const { x, y, z } = hero;
  try {
    await game.camera.set({
      position: { x: x + 250, y: y + 80, z: z - 100 },
      target: { x, y: y + 15, z },
      fov: 65,
    });
    await game.hud.hide();
    await game.screenshot('Portrait');
  } finally {
    await game.camera.reset();
    await game.hud.show();
  }
});
