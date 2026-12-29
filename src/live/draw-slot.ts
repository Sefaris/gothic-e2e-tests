import type { Driver, Outcome } from './navigation.ts';
import type { Operation } from './tasks.ts';
import { keyboardKey } from '../api/keys.ts';

type Slot = 'melee' | 'ranged' | 'spell';
export type SpellEntry = {
  instance: string | null;
  selected: boolean;
  key: number | null;
  spell: number;
  index?: number;
};
export type SpellBook = {
  book: SpellEntry[];
  drawn: boolean;
  selectorOpen?: boolean;
  selectorMoving?: boolean;
  key3Held?: boolean;
};
// Slot indices are only meaningful until the next change of book contents.
// The selected flag itself is expected to change while switching.
export function sameBook(before: SpellEntry[], after: SpellEntry[]) {
  return (
    before.length === after.length &&
    before.every((entry, i) => {
      const now = after[i];
      return (
        now &&
        entry.index === now.index &&
        entry.instance === now.instance &&
        entry.spell === now.spell &&
        entry.key === now.key
      );
    })
  );
}
function matches(slot: Slot, mode: number | null) {
  return slot === 'melee'
    ? mode === 2 || mode === 3 || mode === 4
    : slot === 'ranged'
      ? mode === 5 || mode === 6
      : mode === 7;
}

/** One physical hotkey followed by a measured transition. */
export class DrawSlot implements Operation {
  private slot: Slot;
  private choice: string | undefined;
  private frame: (cmd: string) => Promise<void>;
  private start = -1;
  private initialHP = 0;
  private world = '';
  private lastTick = -1;
  private stable = 0;
  private desired: SpellEntry | undefined;
  private cycle: 'next' | 'previous' | undefined;
  private initialBook?: SpellEntry[];
  private initial = new Set<string>();
  private started = false;
  private pressed = false;
  details: object = { ready: false, animationStarted: false };
  constructor(
    slot: Slot,
    frame: (cmd: string) => Promise<void>,
    choice?: string,
    cycle?: 'next' | 'previous',
  ) {
    this.slot = slot;
    if (slot !== 'spell' && choice !== undefined && !/^[0-9]$/.test(choice))
      throw Error('Expected physical slot digit');
    this.choice = choice?.toUpperCase();
    this.cycle = cycle;
    this.frame = frame;
  }
  async step(driver: Driver): Promise<Outcome | undefined> {
    const s = driver.state(),
      h = s.hero,
      mode = h.weaponMode;
    const active = h.animations.filter((a) => !a.isFadingOut);
    const blocked = (reason: string): Outcome => ({ status: 'blocked', reason });
    if (
      s.characterScreenOpen ||
      s.menuOpen ||
      s.inventoryOpen ||
      s.dialog ||
      s.consoleOpen ||
      s.trade
    )
      return blocked('menu');
    if (
      h.hp <= 0 ||
      (this.start >= 0 && (s.world !== this.world || h.hp < this.initialHP)) ||
      active.some((a) => /STUMBLE|GOTHIT|STAGGER/.test(a.name))
    )
      return blocked('interruption');
    if (s.frame === this.lastTick) return;
    this.lastTick = s.frame;
    this.details = {
      slot: this.slot,
      weaponMode: mode,
      animationStarted: this.started,
      ready: false,
    };
    const book =
      this.slot === 'spell' ? ((await driver.request('sense spell')) as SpellBook) : undefined;
    const selected = book?.book.find((b) => b.selected);
    if (this.start < 0) {
      this.world = s.world;
      this.start = s.frame;
      this.initialHP = h.hp;
      this.initial = new Set(active.map((a) => a.name));
      if (book && this.cycle) {
        const entries = book.book;
        if (entries.length < 2) return blocked('no other spell');
        if (
          !selected?.instance ||
          selected.index === undefined ||
          entries.filter((e) => e.selected).length !== 1
        )
          return blocked('ambiguous selection');
        this.initialBook = entries.map((e) => ({ ...e }));
        const delta = this.cycle === 'next' ? 1 : -1;
        this.desired =
          entries[(entries.indexOf(selected) + delta + entries.length) % entries.length];
        const key = this.desired?.key;
        if (
          !this.desired?.instance ||
          this.desired.index === undefined ||
          key == null ||
          (key !== 0 && key < 4)
        )
          return blocked('unbound slot');
        if (
          entries.filter((e) => e.key === key).length !== 1 ||
          new Set(entries.map((e) => e.index)).size !== entries.length
        )
          return blocked('ambiguous spell');
        this.desired = { ...this.desired };
      } else if (book) {
        const matches = book.book.filter((b) =>
          this.choice
            ? b.instance === this.choice || (b.key !== null && String(b.key) === this.choice)
            : b.selected,
        );
        if (matches.length > 1) return blocked('ambiguous spell');
        this.desired = matches[0] ?? (!this.choice ? book.book[0] : undefined);
        if (!this.desired) return blocked('missing equipment');
      } else if (
        !matches(this.slot, mode) &&
        !(this.slot === 'melee'
          ? (h.weaponState?.equippedMelee ?? h.melee)
          : (h.weaponState?.equippedRanged ?? h.ranged))
      )
        return blocked('missing equipment');
    }
    const previous = this.initialBook?.find((e) => e.selected);
    if (
      this.initialBook &&
      book &&
      (!sameBook(this.initialBook, book.book) ||
        book.book.filter((entry) => entry.selected).length > 1 ||
        (!this.pressed && selected?.index !== previous?.index))
    )
      return blocked('spellbook changed');
    const transition = active.some((a) =>
      /DRAW|UNDRAW|REMOVEWEAPON|_2_(?:1H|2H|BOW|CBOW|MAG)|(?:1H|2H|BOW|CBOW|MAG)_2_/.test(a.name),
    );
    const correct =
      matches(this.slot, mode) &&
      (!book ||
        (book.drawn &&
          !book.selectorMoving &&
          selected?.key === this.desired?.key &&
          selected?.index === this.desired?.index &&
          selected?.spell === this.desired?.spell &&
          selected?.instance === this.desired?.instance));
    if (
      this.pressed &&
      active.some((a) => !this.initial.has(a.name) && /DRAW|1H|2H|BOW|MAG|RUNE/.test(a.name))
    )
      this.started = true;
    this.stable = correct && !transition && (!this.cycle || this.pressed) ? this.stable + 1 : 0;
    const ready = this.stable >= 3;
    // ZenGin exposes GAME_WEAPON as a toggle. A custom hotkey is an
    // explicit physical digit, and only the observed mode confirms success.
    const key =
      this.slot === 'spell'
        ? this.desired?.key
        : this.choice !== undefined
          ? Number(this.choice)
          : this.slot === 'melee'
            ? 1
            : 2;
    this.details = {
      slot: this.slot,
      key: key ?? null,
      weaponMode: mode,
      animationStarted: this.started,
      ready,
      selected: selected?.instance ?? null,
      ...(this.cycle && { previous: previous?.instance, cycle: this.cycle }),
    };
    if (ready) return { status: 'completed', reason: 'Weapon mode confirmed' };
    if (s.frame - this.start > 100)
      return blocked(transition ? 'transition' : 'input not accepted');
    if (!this.pressed && !correct && !transition) {
      // A book entry without a verified hotkey cannot be selected here.
      if (key === null || key === undefined || !Number.isInteger(key) || key < 0 || key > 9)
        return blocked('unbound slot');
      this.pressed = true;
      await this.frame('key ' + keyboardKey(String(key)) + ' 3');
    }
  }
}
