import { strict as assert } from 'node:assert';
import { expect, test, type Key } from '../src/index.ts';

// Use an idle save with the default status key and test mode disabled.
test('only the correct code enables the F2 console', async ({ game }) => {
  await game.load();
  const press = async (...keys: Key[]) => {
    for (const key of keys) await game.keyboard.press(key);
  };
  const mode = game.locator('testMode');
  const consoleOpen = game.locator('consoleOpen');
  const now = { timeout: 0 };
  await expect(mode).toBe(false, now);
  await press('B', 'M', 'A', 'R', 'V', 'I', 'V', 'B', 'F2');
  await expect(mode).toBe(false, now);
  await expect(consoleOpen).toBe(false, now);

  await press('B', 'M', 'A', 'R', 'V', 'I', 'N', 'B');
  assert.equal((await game.state()).game_testmode, 1);
  await expect(mode).toBe(true, now);
  await expect(consoleOpen).toBe(false, now);
  await press('F2');
  await expect(consoleOpen).toBe(true, now);
  await game.screenshot('F2 console');
  await press('Escape');
  await expect(consoleOpen).toBe(false, now);
  await press('B', '4', '2', 'B');
  await expect(mode).toBe(false, now);
});
