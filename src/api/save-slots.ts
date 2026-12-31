import type { Request, SaveSlot } from './types.ts';

export async function saveSlots(request: Request): Promise<readonly SaveSlot[]> {
  const rows = await request('saveslots');
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 20 ||
    !rows.every(
      (row: SaveSlot, i) =>
        row?.slot === i + 1 &&
        typeof row.occupied === 'boolean' &&
        typeof row.consistent === 'boolean' &&
        (row.occupied && row.consistent
          ? typeof row.revision === 'string' && row.revision.length > 0
          : row.revision === null),
    )
  )
    throw Error('Invalid save slot metadata');
  return rows as SaveSlot[];
}
