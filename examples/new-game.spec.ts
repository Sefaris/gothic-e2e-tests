import { describe, expect, it } from '../src/index.ts';

describe('New game', () => {
  it('enters the starting world with a living hero', async ({ game }) => {
    const start = await game.newGame();
    await expect(game.locator('hero.hp')).toBeGreaterThan(0);
    await game.advance(20);
    await expect(game.locator('frame')).toBeGreaterThan(start.frame);
  });
});
