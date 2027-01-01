import { identifier } from '../api/arguments.ts';
import { keyboardKey } from '../api/keys.ts';
import type { GameState, Request } from '../api/types.ts';

interface Driver {
  state(): GameState;
  request: Request;
  frame(command: string): Promise<void>;
  busy(): boolean;
  hurt(): boolean;
  safe(): Promise<boolean>;
}

interface Cursor {
  tick: number;
  pane: string;
  open: boolean;
  active: boolean;
  category: number | null;
  selected: {
    instance: string;
    name: string;
    amount: number;
    equipped: boolean;
    requirements: { attribute: number; value: number; met: boolean | null }[];
  } | null;
}

export function heroSummary({ hero }: GameState) {
  const { hp, maxHp, mana, maxMana, melee, ranged, armor, weaponMode, x, y, z } = hero;
  return {
    hp,
    maxHp,
    mana,
    maxMana,
    melee,
    ranged,
    armor,
    weaponMode,
    ...(hero.weaponState && { weaponState: hero.weaponState }),
    ...(hero.belt !== undefined && { belt: hero.belt }),
    pos: [x, y, z],
  };
}

async function cursor(driver: Driver) {
  const s = driver.state();
  const modal = s.trade
    ? 'trade'
    : s.dialog
      ? 'dialog'
      : s.menuOpen
        ? 'menu'
        : s.characterScreenOpen
          ? 'character-screen'
          : s.consoleOpen
            ? 'console'
            : !(s.hero.hp > 0)
              ? 'incapacitated'
              : null;
  const row: Cursor = modal
    ? {
        tick: s.frame,
        pane: modal,
        open: !!s.inventoryOpen,
        active: false,
        category: null,
        selected: null,
      }
    : ((await driver.request('sense cursor')) as Cursor);
  if (
    !row ||
    row.tick !== s.frame ||
    row.open !== s.inventoryOpen ||
    typeof row.pane !== 'string' ||
    typeof row.open !== 'boolean' ||
    row.active !== (row.pane === 'hero') ||
    (row.active && !row.open) ||
    (row.pane === 'closed' && row.open)
  )
    throw Error('Stale or inconsistent inventory pane');
  const item = row.active ? row.selected : null;
  if (
    (row.active && row.category !== null && !Number.isSafeInteger(row.category)) ||
    (item !== null &&
      (!item ||
        typeof item.instance !== 'string' ||
        !item.instance ||
        typeof item.name !== 'string' ||
        !Number.isSafeInteger(item.amount) ||
        item.amount <= 0 ||
        typeof item.equipped !== 'boolean' ||
        !Array.isArray(item.requirements) ||
        !item.requirements.every(
          (r) =>
            r &&
            Number.isInteger(r.attribute) &&
            Number.isInteger(r.value) &&
            (r.met === null || typeof r.met === 'boolean'),
        )))
  )
    throw Error('Invalid inventory selection');
  return {
    tick: row.tick,
    world: s.world,
    sampledAt: Date.now(),
    open: row.open,
    pane: row.pane,
    active: row.active,
    category: row.active ? row.category : null,
    selected: item,
    hero: heroSummary(s),
  };
}

type View = Awaited<ReturnType<typeof cursor>>;
function focus(v: View) {
  return JSON.stringify([
    v.world,
    v.pane,
    v.category,
    v.selected,
    v.hero.hp,
    v.hero.mana,
    v.hero.melee,
    v.hero.ranged,
    v.hero.armor,
    v.hero.weaponMode,
  ]);
}

// The owner serializes all reads and pulses. No direct cursor writes, item
// operations, grid guesses, or key retries. Only an explicit state read arms a pulse.
export class InventoryUI {
  private observed?: { tick: number; focus: string; at: number };
  invalidate() {
    delete this.observed;
  }

  async execute(words: string[], driver: Driver) {
    const [op, key] = words;
    const receipt = this.observed;
    this.invalidate();
    const before = await cursor(driver);
    if (op === 'state' && words.length === 1) {
      if (before.active && !driver.hurt() && !driver.busy())
        this.observed = { tick: before.tick, focus: focus(before), at: performance.now() };
      return before;
    }
    if (driver.busy()) throw Error('Stop active input first');
    if (!before.active && before.pane !== 'closed')
      throw Error('Unavailable inventory pane: ' + before.pane);
    if ((op === 'open' || op === 'close') && words.length === 1) {
      const open = op === 'open';
      if (open === before.active) return { ...before, changed: false };
      if (open && (driver.hurt() || !(await driver.safe())))
        throw Error('Inventory blocked: danger or unknown safety');
      await driver.frame('key ACTION_INVENTORY 1');
      for (let i = 0; i < 8; i++) {
        const view = await cursor(driver);
        if (view.world !== before.world) throw Error('Inventory interrupted by world change');
        if (open && driver.hurt()) {
          // The caller needs ownership evidence for cleanup even on interruption.
          if (view.active) return { ...view, changed: true, status: 'interrupted' };
          throw Error('Inventory interrupted by HP loss');
        }
        if (open ? view.active : view.pane === 'closed') return { ...view, changed: true };
        if (!['hero', 'closed', 'inactive'].includes(view.pane))
          throw Error('Inventory interrupted: ' + view.pane);
        if (i < 7) await driver.frame('advance 1');
      }
      throw Error('Inventory did not ' + op);
    }
    const action = key === 'action';
    if (
      op !== 'press' ||
      !key ||
      (!action && !['up', 'down', 'left', 'right'].includes(key)) ||
      words.length !== (action ? 4 : 3) ||
      !/^tick=\d+$/.test(words.at(-1)!)
    )
      throw Error(
        'Expected inventory state|open|close or inventory press <direction>|action INSTANCE tick=N',
      );
    if (
      !before.active ||
      driver.hurt() ||
      !receipt ||
      words.at(-1) !== 'tick=' + receipt.tick ||
      receipt.tick > before.tick ||
      before.tick - receipt.tick > 80 ||
      performance.now() - receipt.at > 2000 ||
      receipt.focus !== focus(before)
    )
      throw Error('Stale inventory focus: read inventory state');
    if (action) {
      const item = before.selected;
      if (!item || item.instance.toUpperCase() !== identifier(words[2]!))
        throw Error('Wrong selected inventory item');
      const unmet = item.requirements.filter((r) => r.met !== true);
      if (!item.equipped && unmet.length)
        return { status: 'blocked', reason: 'requirements', unmet, before };
    }
    await driver.frame('key ' + (action ? 'ACTION_INTERACT' : keyboardKey(key)) + ' 1');
    const after = await cursor(driver);
    const interrupted =
      driver.hurt() ||
      after.world !== before.world ||
      (!after.active && !(action && after.pane === 'closed'));
    const moved =
      after.category !== before.category || after.selected?.instance !== before.selected?.instance;
    // A pulse is not proof of consumption or equipment. The caller must
    // verify the eventual slot or stack and resource changes separately.
    return {
      status: interrupted ? 'interrupted' : action ? 'sent' : moved ? 'moved' : 'unchanged',
      before,
      after,
    };
  }
}
