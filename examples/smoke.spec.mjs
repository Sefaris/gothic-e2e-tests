import { beforeEach, describe, it, expect } from '../src/index.ts';

describe('Saved game', () => {
  beforeEach(async ({ game }) => {
    await game.load();
  });

  it('restores the hero after movement', async ({ game }) => {
    const start = await game.state();
    await expect(game.locator('hero.hp')).toBeGreaterThan(0);
    await game.advance(30);
    await game.pause('Before moving');
    await game.keyboard.press('W', { frames: 45 });
    await game.screenshot('After moving');
    await game.load();
    await expect(game.locator('world')).toBe(start.world);
    await expect(game.locator('hero.hp')).toBe(start.hero.hp);
  });
});
