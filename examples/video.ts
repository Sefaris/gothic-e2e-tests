import { test, type VideoOptions } from '../src/index.ts';

test('record gameplay and a still image', async ({ game }) => {
  await game.newGame();
  // Use --headed for game audio. Omit audio for silent or headless recordings.
  const options = { fps: 60, audio: true } satisfies VideoOptions;
  await game.startVideo('Opening', options);
  await game.advance(80);
  await game.screenshot('Opening');
  const clip: string = await game.stopVideo();
  console.log(clip);
});
