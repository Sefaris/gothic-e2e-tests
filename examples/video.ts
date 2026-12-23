import { test, type VideoOptions } from '../src/index.ts';

test('record gameplay and a still image', async ({ game }) => {
  await game.newGame();
  const options = { fps: 60 } satisfies VideoOptions;
  await game.startVideo('Opening', options);
  await game.advance(80);
  await game.screenshot('Opening');
  const clip: string = await game.stopVideo();
  console.log(clip);
});
