import type { Combat } from './combat.ts';
import type { CombatEvent } from './combat-events.ts';

export interface WatchOptions {
  radius: number;
  interrupt: boolean;
}

// Parse the entire request before mutating the background watch.
export function watchOptions(parts: string[], current: WatchOptions, cursor: boolean) {
  const options = { ...current };
  let after: number | undefined;
  const seen = new Set<string>();
  for (const part of parts) {
    const pair = /^(radius|interrupt|after)=(on|off|\d{1,10})$/.exec(part);
    if (!pair || seen.has(pair[1]!)) throw Error('Invalid or duplicate combat watch option');
    seen.add(pair[1]!);
    const value = pair[2]!;
    if (pair[1] === 'interrupt') {
      if (value !== 'on' && value !== 'off') throw Error('Expected interrupt=on|off');
      options.interrupt = value === 'on';
    } else if (pair[1] === 'radius') {
      if (!Number.isInteger(+value) || +value > 1500) throw Error('Expected radius=0..1500');
      options.radius = +value;
    } else {
      if (!cursor) throw Error('Update GothicTest.dll for combat cursors');
      if (!Number.isInteger(+value) || +value > 2147483647) throw Error('Invalid combat cursor');
      after = +value;
    }
  }
  return { options, after };
}

export type WatchScan =
  Awaited<ReturnType<Combat['sample']>> | { paused: boolean; reason: string; safe: null };

// Keep the native event cursor in the same frame and visibility domain as the
// compact scan. A truncated page must never be treated as a fresh "no hit".
export function watchHistory(value: unknown, tick: number, scan: WatchScan) {
  const h = value as { tick: number; cursor: number; gap: boolean; events: CombatEvent[] };
  if (
    !h ||
    h.tick !== tick ||
    !Number.isSafeInteger(h.cursor) ||
    h.cursor < 0 ||
    ('cursor' in scan && scan.cursor !== undefined && scan.cursor !== h.cursor) ||
    typeof h.gap !== 'boolean' ||
    !Array.isArray(h.events) ||
    h.events.length > 256 ||
    h.events.some(
      (event) =>
        !event ||
        !Number.isSafeInteger(event.tick) ||
        event.tick > tick ||
        typeof event.id !== 'number' ||
        !Number.isSafeInteger(event.id) ||
        event.id < 1 ||
        event.id > h.cursor ||
        event.evidence !== 'engine',
    )
  )
    throw Error('Stale or malformed combat history');
  return { cursor: h.cursor, gap: h.gap, events: h.events };
}

export function travelHazard(scan: WatchScan, combat: Combat, tick: number) {
  if ('paused' in scan) {
    return scan.reason === 'dead'
      ? { kind: 'incapacitated', tick }
      : { kind: 'ui', reason: scan.reason, tick };
  }
  // Sample only the current frame. The retained warning may be historical.
  if (scan.tick !== tick || performance.now() - scan.time + scan.scanMs > 250)
    return { kind: 'stale', tick };
  if (combat.hurt) return { kind: 'hp-loss', tick, damage: combat.lastDamage };
  const contact = combat.lastWarning;
  if (scan.danger.length && contact?.tick === tick) return contact;
  return null;
}

export type WatchInterruption = NonNullable<ReturnType<typeof travelHazard>> & {
  actionId: string;
  observedAt: number;
  releasedAt: number;
  released: true;
};
