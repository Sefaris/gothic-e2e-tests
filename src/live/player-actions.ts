import type { Request } from '../api/types.ts';
import type { Driver, Outcome } from './navigation.ts';
import type { Entity } from './perception.ts';
import type { Operation } from './tasks.ts';

interface Spell {
  casts: number;
  castTick: number;
  lastSpell: number;
  spell: number | null;
  mana: number;
  available: boolean;
  range: number | null;
}
interface Stack {
  instance: string;
  amount: number;
}
interface Pane {
  kind: 'corpse' | 'container';
  transfer?: 'action' | 'action-right';
  active: boolean;
  selected: string | null;
  items: Stack[];
}
function amount(items: Stack[], instance: string) {
  if (!Array.isArray(items)) throw Error('Invalid loot stacks');
  let total = 0;
  for (const item of items) {
    if (
      !item ||
      typeof item.instance !== 'string' ||
      !Number.isSafeInteger(item.amount) ||
      item.amount < 0
    )
      throw Error('Invalid loot stack');
    if (item.instance === instance) total += item.amount;
  }
  if (!Number.isSafeInteger(total)) throw Error('Invalid loot total');
  return total;
}

export class Cast implements Operation {
  private before?: Spell;
  private started = 0;
  private held = false;
  private target: string | undefined;
  details: object = { confirmed: false };
  constructor(target?: string) {
    this.target = target;
  }
  async step(driver: Driver): Promise<Outcome | undefined> {
    const sample = (await driver.request('sense spell')) as Spell;
    if (!this.before) {
      if (!sample.available || sample.spell === null) throw Error('Draw an available spell first');
      if (this.target) {
        const e = (await driver.request('sense inspect ' + this.target)) as Entity;
        if (!e.visible || !e.focused || (sample.range !== null && e.distance > sample.range))
          throw Error('Spell target not focused or out of range');
      }
      this.before = sample;
      this.started = driver.state().frame;
      await driver.hold('ATTACK', true);
      this.held = true;
      return;
    }
    const age = driver.state().frame - this.started;
    const confirmed =
      sample.casts > this.before.casts &&
      sample.lastSpell === this.before.spell &&
      sample.castTick >= this.started;
    this.details = {
      confirmed,
      spell: this.before.spell,
      castTick: confirmed ? sample.castTick : null,
      manaSpent: this.before.mana - sample.mana,
    };
    if (confirmed) return { status: 'completed', reason: 'Engine accepted hero spell cast' };
    if (this.held && age >= 16) {
      await driver.hold();
      this.held = false;
    }
    if (age > 160) return { status: 'failed', reason: 'No confirmed spell cast' };
  }
}

interface LootSource {
  runtimeId: string;
  type: 'npc' | 'container';
}
interface Stamp {
  paneRevision?: number;
  tick: number;
  stateGeneration: number;
}
type Sample = Stamp &
  ((Pane & { source: LootSource | null }) | { kind: 'closed' | 'unknown'; source: null });

export interface LootContext {
  state: () => { frame: number; stateGeneration?: number; world: string };
  // A constraint only. Never copy a requested or remembered ID into a sample.
  expected?: { id: string; generation: number; world: string };
}

function validSource(sample: Sample) {
  const { source, kind } = sample;
  if (source === null) return true;
  if (typeof source?.runtimeId !== 'string') return false;
  return kind === 'container'
    ? source?.type === 'container' && /^mob:[1-9]\d{0,9}$/.test(source.runtimeId)
    : kind === 'corpse' && source?.type === 'npc' && /^npc:[1-9]\d{0,9}$/.test(source.runtimeId);
}

export async function loot(
  request: Request,
  frame: (command: string) => Promise<void>,
  op: string,
  id: string,
  context?: LootContext,
  target?: { id: string; generation: number },
) {
  if (target && !context) throw Error('Update GothicTest.dll for verified loot sources');
  const start = context?.state();
  const stamp: { tick: number; revision: number | null } = { tick: -1, revision: null };
  const read = async () => {
    if (!context) {
      const pane = (await request('sense loot')) as Pane | null;
      return pane && { ...pane, source: null, tick: null, stateGeneration: null };
    }
    const sample = (await request('sense loot 1')) as Sample;
    const state = context.state();
    if (
      !sample ||
      !Number.isSafeInteger(sample.tick) ||
      sample.tick <= stamp.tick ||
      sample.tick !== state.frame ||
      !Number.isSafeInteger(sample.stateGeneration) ||
      sample.stateGeneration <= 0 ||
      sample.stateGeneration !== state.stateGeneration ||
      state.stateGeneration !== start?.stateGeneration ||
      state.world !== start.world
    )
      throw Error('Stale loot sample or generation changed');
    stamp.tick = sample.tick;
    if (sample.kind === 'unknown' || !validSource(sample))
      throw Error('Unknown loot pane or source');
    if (
      sample.paneRevision !== undefined &&
      (!Number.isSafeInteger(sample.paneRevision) ||
        sample.paneRevision < (sample.kind === 'closed' ? 0 : 1))
    )
      throw Error('Invalid loot pane revision');
    stamp.revision = sample.paneRevision ?? null;
    if (sample.kind === 'closed') return null;
    if (sample.kind !== 'container' && sample.kind !== 'corpse') throw Error('Invalid loot pane');
    return sample;
  };
  const before = await read();
  if (op === 'state') return before;
  if (op === 'open') {
    if (before) throw Error('Loot already open');
    const entity = (await request('sense inspect ' + id)) as Entity;
    if (
      (context && entity.id !== id) ||
      !entity.visible ||
      !entity.focused ||
      !(
        entity.type === 'container' ||
        (entity.type === 'npc' && entity.dead === true && !entity.knockout)
      )
    )
      throw Error('Focus a corpse or container first');
    if (context)
      context.expected = { id, generation: start!.stateGeneration!, world: start!.world };
    await frame('key ACTION_INTERACT 1');
    let pane = await read();
    // Interaction can start an animation. Poll without pressing the key twice.
    for (let i = 0; !pane && i < 8; i++) {
      await frame('advance 1');
      pane = await read();
    }
    const pending =
      !pane && entity.type === 'container' && (await request('sense interacting ' + id)) === true;
    if (!pane) return { opened: false, pending, pane };
    if (pane.kind !== (entity.type === 'npc' ? 'corpse' : 'container'))
      throw Error('Unexpected loot pane');
    const sourceVerified = pane.source?.runtimeId === id && pane.source.type === entity.type;
    // Legacy opened describes the UI only. It never authenticates the target.
    return { opened: !context || sourceVerified, sourceVerified, pending, pane };
  }
  if (before?.active !== true || !before.selected || before.selected !== id)
    throw Error('Select this item in the open loot pane first');
  const expected = target ?? context?.expected;
  if (
    context &&
    expected &&
    (before.source?.runtimeId !== expected.id ||
      before.stateGeneration !== expected.generation ||
      (!target && context.expected?.world !== start?.world))
  )
    throw Error('Loot source unknown, changed or expired');
  if (
    (before.kind !== 'container' && before.kind !== 'corpse') ||
    (before.transfer !== undefined &&
      before.transfer !== 'action' &&
      !(before.transfer === 'action-right' && before.kind === 'corpse'))
  )
    throw Error('Unexpected loot transfer');
  const beforeRevision = stamp.revision;
  const beforeAmount = amount(before.items, id);
  if (beforeAmount <= 0) throw Error('Missing selected loot stack');
  const owned = async () => amount((await request('sense inventory')) as Stack[], id);
  const old = await owned();
  // Keep the same constraint for a subsequent take, even if the pane switches mid-input.
  if (context && before.source)
    context.expected = {
      id: before.source.runtimeId,
      generation: before.stateGeneration,
      world: start!.world,
    };
  await frame(before.transfer === 'action-right' ? 'key ACTION_USE+RIGHT 1' : 'key ACTION_USE 1');
  const after = await read();
  const { tick, revision } = stamp;
  const inventoryAfter = await owned();
  const gained = inventoryAfter - old;
  const afterAmount = after ? amount(after.items, id) : null;
  // A generic receipt accounts only for this item. Neither two null owners
  // nor equality of the opaque pane revision authenticates an NPC or chest.
  const same =
    beforeRevision === revision &&
    after?.kind === before.kind &&
    (!context ||
      (after.source?.runtimeId === before.source?.runtimeId &&
        after.source?.type === before.source?.type));
  const removed = same && afterAmount !== null ? beforeAmount - afterAmount : null;
  const emptied =
    beforeRevision === revision &&
    after === null &&
    before.items.length === 1 &&
    before.items[0]?.instance === id &&
    before.items[0].amount === gained;
  const confirmed = gained > 0 && (removed === gained || emptied);
  if (context && after === null && confirmed) delete context.expected;
  return {
    instance: id,
    gained,
    removed,
    confirmed,
    sourceVerified: !!before.source && (same || emptied),
    inventoryBefore: old,
    inventoryAfter,
    paneBefore: beforeAmount,
    paneAfter: afterAmount,
    beforeRevision,
    paneRevision: revision,
    source: before.source,
    afterSource: after?.source ?? null,
    tick: context ? tick : null,
    beforeTick: before.tick,
    stateGeneration: before.stateGeneration,
    evidence: !confirmed ? null : emptied ? 'last-stack-closed' : 'matching-deltas',
  };
}
