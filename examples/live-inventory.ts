// Acceptance client for a disposable copy. The caller approves one specific
// item and expected effect. The client never chooses what to eat or wear.
import { setTimeout as delay } from 'node:timers/promises';
import { identifier } from '../src/api/arguments.ts';
import type { CharacterAnimation } from '../src/api/types.ts';

type Read = (command: string) => Promise<unknown>;
type Equipment = 'melee' | 'ranged' | 'armor';
type Effect = 'hp' | 'mana' | Equipment | 'cursor' | 'blocked';
interface View {
  active: boolean;
  pane: string;
  world: string;
  tick: number;
  selected: {
    instance: string;
    amount: number;
    equipped: boolean;
    requirements: { met: boolean | null }[];
  } | null;
  hero: {
    hp: number;
    mana: number;
    maxHp: number;
    maxMana: number;
    weaponMode: number | null;
  } & Record<Equipment, string | null>;
}
interface Stack {
  instance: string;
  amount: number;
}
interface Pulse {
  status: string;
  before: View;
  after?: View;
  unmet?: unknown[];
}

async function activeAnimations(send: Read) {
  const { hero } = (await send('get_state')) as {
    hero: { animations?: readonly CharacterAnimation[] };
  };
  return (hero.animations ?? []).filter((a) => !a.isFadingOut).map((a) => a.layer + ':' + a.name);
}

export async function verifyInventory(send: Read, name: string, effect: Effect, path: string[]) {
  const instance = identifier(name);
  if (
    !['hp', 'mana', 'melee', 'ranged', 'armor', 'cursor', 'blocked'].includes(effect) ||
    !Array.isArray(path) ||
    path.length > 32 ||
    !path.every((dir) => ['up', 'down', 'left', 'right'].includes(dir))
  )
    throw Error('Expected one effect and up to 32 arrow keys');
  const read = () => send('inventory state') as Promise<View>;
  const count = async () => {
    const rows = (await send('inventory list')) as Stack[];
    const stacks = rows.filter((s) => s.instance === instance);
    if (stacks.some((s) => !Number.isSafeInteger(s.amount) || s.amount <= 0))
      throw Error('Invalid item amount');
    return stacks.reduce((sum, s) => sum + s.amount, 0);
  };
  const initial = await read();
  if (!initial.active && initial.pane !== 'closed') throw Error('Unexpected inventory context');
  if (initial.hero.weaponMode !== 0) throw Error('Put away weapons before this test');
  const check = (v: View) => {
    if (v.world !== initial.world || v.hero.hp < initial.hero.hp || !v.active)
      throw Error('Inventory interrupted');
  };
  let opened = false;
  let baseline: string[] | undefined;
  const attempt = async () => {
    if (!initial.active) {
      const result = (await send('inventory open')) as View & { changed: boolean; status?: string };
      opened = result.changed;
      if (!opened || result.status === 'interrupted') throw Error('Inventory interrupted');
      check(result);
    }
    let view = await read();
    check(view);
    for (const dir of path) {
      if (view.selected?.instance === instance) break;
      const moved = (await send('inventory press ' + dir + ' tick=' + view.tick)) as Pulse;
      if (moved.status !== 'moved') throw Error('Cursor did not move');
      view = await read();
      check(view);
    }
    if (view.selected?.instance !== instance) throw Error('Requested item not reached');
    if (effect === 'cursor') return { instance, effect, confirmed: true, view };
    const resource = effect === 'hp' || effect === 'mana';
    const amount = resource ? await count() : null;
    const idle = resource && opened ? await activeAnimations(send) : undefined;
    const selected = await read();
    check(selected);
    if (
      selected.selected?.instance !== instance ||
      selected.selected.equipped !== view.selected.equipped ||
      selected.selected.amount !== view.selected.amount
    )
      throw Error('Changed inventory selection');
    if (
      resource &&
      (!amount || selected.hero[effect] >= selected.hero[effect === 'hp' ? 'maxHp' : 'maxMana'])
    )
      throw Error('Resource change cannot be tested');
    if (
      effect === 'blocked' &&
      (selected.selected.equipped || !selected.selected.requirements.some((r) => r.met === false))
    )
      throw Error('Expected an item with unmet requirements');
    if (
      !resource &&
      effect !== 'blocked' &&
      (selected.hero[effect] === instance) !== selected.selected.equipped
    )
      throw Error('Ambiguous equipment slot');
    const pulse = (await send(
      'inventory press action ' + instance + ' tick=' + selected.tick,
    )) as Pulse;
    if (effect === 'blocked') {
      if (pulse.status !== 'blocked' || !pulse.unmet?.length)
        throw Error('Expected unmet requirements');
      return { instance, effect, confirmed: true, unmet: pulse.unmet };
    }
    if (pulse.status !== 'sent') throw Error('Item action ' + pulse.status);
    baseline = idle;
    const before = pulse.before;
    for (let i = 0; i < 32; i++) {
      if (i) await delay(80);
      const after = await read();
      if (
        after.world !== before.world ||
        after.hero.hp < before.hero.hp ||
        (!after.active && after.pane !== 'closed')
      )
        throw Error('Item verification interrupted');
      if (resource) {
        if (after.hero[effect] > before.hero[effect]) {
          const remaining = await count();
          if (remaining === amount! - 1)
            return { instance, effect, confirmed: true, before, after, amount, remaining };
          if (remaining !== amount) break;
        }
      } else {
        const was = before.hero[effect],
          now = after.hero[effect];
        if (was === instance ? now === null : now === instance)
          return { instance, effect, confirmed: true, before, after };
      }
    }
    throw Error('Item effect unconfirmed, do not repeat');
  };
  const closeOwnedPane = async () => {
    if (!opened) return;
    // Food may take effect before G1 accepts the inventory key again.
    // Wait for new channels to finish. Never replay a use or toggle.
    const idle = baseline;
    for (let i = 0; i <= 32; i++) {
      if (i) await delay(100);
      const last = await read();
      if (!last.active || last.world !== initial.world) return;
      if (!idle || (await activeAnimations(send)).every((a) => idle.includes(a))) {
        await send('inventory close');
        return;
      }
    }
    throw Error('Item animation still active');
  };
  const proof = await attempt().catch(async (failure: unknown) => {
    try {
      await closeOwnedPane();
    } catch (cause) {
      throw new AggregateError([failure, cause], 'Inventory verification and cleanup failed', {
        cause,
      });
    }
    throw failure;
  });
  try {
    await closeOwnedPane();
  } catch (cause) {
    throw Object.assign(
      new Error('Item effect verified, cleanup failed. Do not repeat', { cause }),
      { proof },
    );
  }
  return proof;
}
