import type { DocumentModalState, GameState, Request } from '../api/types.ts';

export function knownDocumentOpen(state: GameState) {
  return state.document?.supported === true && state.document.open === true;
}
export async function readDocument(
  request: Request,
  frame: GameState,
): Promise<DocumentModalState> {
  const d = (await request('sense document')) as DocumentModalState;
  if (!currentDocument(d, frame)) throw Error('Invalid or stale document state');
  return d;
}
export function currentDocument(d: DocumentModalState, frame: GameState) {
  return !(
    !d ||
    d.stateGeneration !== frame.stateGeneration ||
    !Number.isSafeInteger(d.stateGeneration) ||
    d.stateGeneration <= 0 ||
    d.tick !== frame.frame ||
    typeof d.supported !== 'boolean' ||
    typeof d.closeable !== 'boolean' ||
    (d.supported
      ? typeof d.open !== 'boolean' ||
        typeof d.top !== 'boolean' ||
        typeof d.movementLocked !== 'boolean'
      : d.open !== null || d.top !== null || d.movementLocked !== null || d.closeable) ||
    (d.open === true
      ? !['manager', 'legacy'].includes(d.kind!) ||
        !Number.isSafeInteger(d.revision) ||
        d.revision! <= 0
      : d.kind !== null || d.revision !== null || d.top === true || d.closeable) ||
    (d.closeable && d.top !== true)
  );
}
export async function closeDocument(
  request: Request,
  frame: () => GameState,
  advance: (command: string) => Promise<void>,
  revision: number,
  generation: number,
) {
  const before = frame();
  if (
    before.hero.hp <= 0 ||
    before.dialog ||
    before.trade ||
    before.inventoryOpen ||
    before.menuOpen ||
    before.characterScreenOpen ||
    before.consoleOpen
  )
    throw Error('Another modal owns the game');
  const doc = await readDocument(request, before);
  if (
    !doc.supported ||
    doc.open !== true ||
    !doc.closeable ||
    doc.top !== true ||
    doc.revision !== revision ||
    doc.stateGeneration !== generation
  )
    throw Error('Document changed, unsupported, or not topmost');
  await advance(`sense documentclose ${revision} ${generation} ${doc.tick}`);
  const after = frame();
  const observed = await readDocument(request, after);
  const proof =
    observed.supported &&
    observed.open === false &&
    observed.movementLocked === false &&
    after.world === before.world &&
    after.stateGeneration === generation &&
    after.hero.hp === before.hero.hp &&
    !after.dialog &&
    !after.trade &&
    !after.inventoryOpen &&
    !after.menuOpen &&
    !after.characterScreenOpen &&
    !after.consoleOpen;
  return { proof, status: proof ? 'closed' : 'unverified', before: doc, after: observed };
}
