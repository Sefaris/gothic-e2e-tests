import type { Game, PointerReceipt, PointerSurface } from '../src/index.ts';

/** Use only when the chosen UI is already open and focused. Capture before authorizing a click. */
export async function inspectPointer(
  game: Game,
  surface: PointerSurface,
  dx: number,
  dy: number,
): Promise<PointerReceipt> {
  const result = await game.virtualMouse.move(surface, dx, dy);
  console.log('Virtual mouse', result.polls);
  await game.screenshot('Pointer after isolated move');
  if (!result.readsComplete) throw Error('Pointer motion was not read during this render');
  return result;
}
