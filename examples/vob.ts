import type { Game, VobState } from '../src/index.ts';

/** Compare two samples of a visible looping effect in a loaded world. */
export async function inspectMotion(game: Game, name: string) {
  const object = game.vob(name);
  const before: VobState | null = await object.value();
  await game.advance(5);
  const after = await object.value();
  return (
    before?.frame != null &&
    after?.frame != null &&
    before.animation === after.animation &&
    before.frame !== after.frame
  );
}
