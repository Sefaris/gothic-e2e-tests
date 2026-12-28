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
  return items.reduce((n, i) => n + (i.instance === instance ? i.amount : 0), 0);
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

export async function loot(
  request: Request,
  frame: (command: string) => Promise<void>,
  op: string,
  id: string,
) {
  const read = async () => (await request('sense loot')) as Pane | null;
  const before = await read();
  if (op === 'state') return before;
  if (op === 'open') {
    if (before) throw Error('Loot already open');
    const target = (await request('sense inspect ' + id)) as Entity;
    if (
      !target.visible ||
      !target.focused ||
      !(
        target.type === 'container' ||
        (target.type === 'npc' && target.dead === true && !target.knockout)
      )
    )
      throw Error('Focus a corpse or container first');
    await frame('key ACTION_INTERACT 1');
    let pane = await read();
    // Opening a corpse or chest can first start an interaction animation.
    for (let i = 0; !pane && i < 8; i++) {
      await frame('advance 1');
      pane = await read();
    }
    // A chest can take several seconds to open. Let Live keep ticking while
    // clients poll the pane, without pressing the interact key again.
    const pending =
      !pane && target.type === 'container' && (await request('sense interacting ' + id)) === true;
    if (pane && pane.kind !== (target.type === 'npc' ? 'corpse' : 'container'))
      throw Error('Unexpected loot pane');
    return { opened: !!pane, pending, pane };
  }
  if (!before?.active || !before.selected || before.selected !== id)
    throw Error('Select this item in the open loot pane first');
  if (
    (before.kind !== 'container' && before.kind !== 'corpse') ||
    (before.transfer !== undefined &&
      before.transfer !== 'action' &&
      !(before.transfer === 'action-right' && before.kind === 'corpse'))
  )
    throw Error('Unexpected loot transfer');
  if (amount(before.items, id) <= 0) throw Error('Missing selected loot stack');
  const owned = async () => amount((await request('sense inventory')) as Stack[], id);
  const old = await owned();
  await frame(before.transfer === 'action-right' ? 'key ACTION_USE+RIGHT 1' : 'key ACTION_USE 1');
  const after = await read();
  const gained = (await owned()) - old;
  const removed =
    after?.kind === before.kind ? amount(before.items, id) - amount(after.items, id) : null;
  // Gothic closes an emptied pane immediately. A vanished pane alone proves
  // nothing. Require the exact full amount of its only remaining stack.
  const emptied =
    after === null &&
    before.items.length === 1 &&
    before.items[0]?.instance === id &&
    before.items[0].amount === gained;
  const confirmed = gained > 0 && (removed === gained || emptied);
  return {
    instance: id,
    gained,
    removed,
    confirmed,
    evidence: !confirmed ? null : emptied ? 'last-stack-closed' : 'matching-deltas',
  };
}
