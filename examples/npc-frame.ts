import type { Game, NpcFrame, ObservedNpc } from '../src/index.ts';

/** Read a pair on a loaded classic test frame, optionally after a reload of the same world. */
export async function inspectPair(game: Game, a: string, b: string, previous?: NpcFrame) {
  const snapshot = await game.npcFrame(a, b);
  if (
    previous &&
    (snapshot.sessionId !== previous.sessionId ||
      snapshot.world !== previous.world ||
      snapshot.stateGeneration <= previous.stateGeneration)
  )
    throw Error('Expected a new generation of the same world');
  const actors = [a, b].map((symbol): ObservedNpc => {
    const rows = snapshot.npcs.filter((row) => row.instance === symbol.toUpperCase());
    if (rows.length !== 1 || !rows[0]?.character.active)
      throw Error('Expected one active match per symbol');
    return rows[0];
  });
  return { snapshot, actors, belt: game.current?.hero.belt, bow: game.current?.hero.bow };
}
