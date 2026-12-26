import { strict as assert } from 'node:assert';
import { test, type LoadingScreenshot } from '../src/index.ts';

// Use manual or all screenshots. The last draw can be below 100%.
function checkFrames(shots: readonly LoadingScreenshot[]) {
  assert.deepEqual(
    shots.map((shot) => shot.target),
    [0, 50, 100],
  );
  assert.ok(shots.every((shot) => shot.image.endsWith('.png')));
  for (const shot of shots) console.log(shot.percent, shot.image);
}

test('capture the loading screen before entering the first world', async ({ game }) => {
  await game.newGame({ loadingScreenshots: true });
  checkFrames(game.loadingScreenshots);
});

// Point the project slot at an existing test save.
test('capture loading an existing save as PNGs and a clip', async ({ game, slot }) => {
  await game.startVideo('Load', { fps: 40 });
  await game.load(slot, { loadingScreenshots: [0, 50, 100], recordLoading: true });
  await game.stopVideo();
  checkFrames(game.loadingScreenshots);
});
