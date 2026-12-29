import type { GameState, Request } from '../api/types.ts';
import { measuredPassage } from './passages.ts';

type Stamp = {
  tick: number;
  world: string;
  stateGeneration: number;
  range: number;
  radius: number;
  step: number;
  height: number;
};

type Direction = {
  angle: number;
  floor: number | null;
  endFloor: number | null;
  obstacle: 'cliff' | 'step' | 'solid' | 'slope' | null;
  distance: number;
};

function stamp(value: unknown, snapshot: GameState, range: number) {
  const { tick, world, stateGeneration, radius, step, height } = (value ?? {}) as Stamp;
  if (
    !Number.isSafeInteger(stateGeneration) ||
    stateGeneration <= 0 ||
    stateGeneration !== snapshot.stateGeneration ||
    world !== snapshot.world ||
    tick !== snapshot.frame ||
    (value as Stamp).range !== range ||
    ![radius, step, height].every((x) => Number.isFinite(x) && x > 0)
  )
    throw Error('Stale or invalid local geometry');
  return { tick, world, stateGeneration, range, radius, step, height };
}

// Local geometry is sampled atomically from the hero. Neither arbitrary origins
// nor object identities, private sectors or waypoint names are part of this API.
export async function localGeometry(raw: Request, state: () => GameState, range: number) {
  const before = state();
  const response = await raw('sense geometry ' + range);
  const meta = stamp(response, before, range);
  stamp(response, state(), range);
  const rows = (response as { directions: Direction[] }).directions;
  if (!Array.isArray(rows) || rows.length !== 12) throw Error('Missing local geometry');
  const directions = rows.map((row, index) => {
    const { angle, floor, endFloor, obstacle, distance } = row ?? {};
    if (
      angle !== index * 30 ||
      !Number.isFinite(distance) ||
      distance < 0 ||
      distance > range ||
      ![null, 'solid', 'step', 'slope', 'cliff'].includes(obstacle) ||
      (floor === null ? obstacle !== 'cliff' || distance !== 0 : !Number.isFinite(floor)) ||
      (obstacle === null ? !Number.isFinite(endFloor) || distance !== range : endFloor !== null)
    )
      throw Error('Invalid local geometry sample');
    return { angle, floor, endFloor, obstacle, distance };
  });
  return { ...meta, directions };
}

export async function clearArc(raw: Request, state: () => GameState, delta: number) {
  if (!Number.isInteger(delta) || Math.abs(delta) > 500) throw Error('Invalid steering arc');
  const before = state();
  const response = await raw('sense arc ' + delta);
  stamp(response, before, 135);
  stamp(response, state(), 135);
  const clear = (response as { clear: boolean }).clear;
  if (typeof clear !== 'boolean') throw Error('Missing steering arc');
  return clear;
}

export async function measuredCorridor(
  raw: Request,
  state: () => GameState,
  x: number,
  z: number,
  range: number,
  fan: number,
) {
  const before = state();
  const response = await raw(['sense corridor', x, z, range, fan, 0].join(' '));
  const meta = stamp(response, before, range);
  stamp(response, state(), range);
  const rows = measuredPassage(response).directions;
  const angles = fan ? [0, 30, -30, 60, -60, 90, -90] : [0];
  if (rows.length !== angles.length) throw Error('Incomplete corridor');
  const directions = rows.map(({ angle, obstacle: o }, i) => {
    if (angle !== angles[i]) throw Error('Unexpected corridor angle');
    if (!o) return { angle, obstacle: null };
    if (
      !['solid', 'private', 'step', 'cliff', 'slope'].includes(o.kind) ||
      !Number.isFinite(o.distance) ||
      o.distance < 0 ||
      o.distance > (angle ? 145 : range) + 1 ||
      !Array.isArray(o.point) ||
      o.point.length !== 3 ||
      !o.point.every(Number.isFinite) ||
      !Number.isFinite(o.rise)
    )
      throw Error('Invalid corridor obstruction');
    return {
      angle,
      obstacle: { kind: o.kind, point: o.point, distance: o.distance, rise: o.rise },
    };
  });
  return { ...meta, directions };
}
