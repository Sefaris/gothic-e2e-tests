import { test, type VideoOptions } from '../src/index.ts';

test('record gameplay and a still image', async ({ game }) => {
  await game.newGame();
  // Use --headed or --headless --headless-audio for both clips.
  const options = { fps: 60, audio: true } satisfies VideoOptions;
  await game.startVideo('Opening', options);
  await game.advance(80);
  await game.screenshot('Opening');
  const clip: string = await game.stopVideo();
  console.log(clip);
  await game.startVideo('Ambience', { video: false, fps: 40 });
  await game.advance(80);
  console.log(await game.stopVideo()); // Stereo AAC in an M4A file.
});
