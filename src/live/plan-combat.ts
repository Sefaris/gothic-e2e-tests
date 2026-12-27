import { bounded } from '../api/arguments.ts';
import type { Combat } from './combat.ts';
import type { CombatEvent } from './combat-events.ts';

export type EventFilter = {
  type: CombatEvent['type'];
  source?: string;
  target: string;
  attackId?: number;
};

type Incoming = { type: 'attack'; source: string; afterAttackId: number };
export type Interrupt = 'hit' | 'stagger' | (EventFilter & { type: 'hit' | 'stagger' }) | Incoming;

export function checkEvent(value: Record<string, unknown>) {
  if (
    typeof value.type !== 'string' ||
    !['hit', 'miss', 'parry', 'dodge', 'stagger', 'contact'].includes(value.type)
  )
    throw Error('Expected combat event');
  for (const actor of value.source === undefined ? [value.target] : [value.source, value.target])
    if (typeof actor !== 'string' || !/^(hero|npc:[1-9]\d{0,9})$/.test(actor))
      throw Error('Expected hero or NPC ID');
  if (value.attackId !== undefined) bounded(value.attackId as number, 0xffffffff);
}

export function matchesEvent(event: CombatEvent, filter: EventFilter) {
  return (
    event.type === filter.type &&
    event.target === filter.target &&
    (!filter.source || event.source === filter.source) &&
    (filter.attackId === undefined || event.attackId === filter.attackId)
  );
}

type View = Awaited<ReturnType<Combat['sample']>>;

// Each scope has its own lower bound. Never react to history that was already
// present when the plan (or a step-specific subscription) became active.
export function interruption(view: View, filters: Interrupt[] | undefined, after: number) {
  if (!filters || view.tick <= after) return;
  for (const event of view.events) {
    if (event.tick <= after || event.tick > view.tick) continue;
    if (
      filters.some((f) =>
        typeof f === 'string'
          ? event.type === f && event.target === 'hero'
          : f.type !== 'attack' && matchesEvent(event, f),
      )
    )
      return event;
  }
  for (const filter of filters) {
    if (typeof filter === 'string' || filter.type !== 'attack') continue;
    const npc = view.visible.find((n) => n.id === filter.source);
    if (
      !npc ||
      npc.dead ||
      npc.target !== 'hero' ||
      !npc.attackId ||
      npc.attackId <= filter.afterAttackId ||
      (npc.phase !== 'wind-up' && npc.phase !== 'active')
    )
      continue;
    return {
      type: 'attack' as const,
      tick: view.tick,
      source: npc.id,
      target: 'hero',
      attackId: npc.attackId,
      phase: npc.phase,
      phaseSource: npc.phaseSource,
      frame: npc.frame,
      hitFrame: npc.hitFrame,
      comboIndex: npc.comboIndex,
      animation: npc.animation,
    };
  }
}
