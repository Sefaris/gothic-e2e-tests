import { sameBook, type SpellBook, type SpellEntry } from './draw-slot.ts';
import type { Driver, Outcome } from './navigation.ts';
import type { Operation } from './tasks.ts';

// Physical selector test. The normal "spell cycle" uses the registered
// digit instead. Let LiveTasks own the hold so stop also releases 3.
export class SpellGesture implements Operation {
  private initial?: SpellEntry;
  private entries: SpellEntry[] = [];
  private start = 0;
  private lastTick = -1;
  private hp = 0;
  private world = '';
  private arrow?: { tick: number; x: number; z: number };
  private stable = 0;
  private resultIndex?: number;
  private readonly frame: (cmd: string) => Promise<void>;
  details: object = { cycle: 'up', ready: false };

  constructor(frame: (cmd: string) => Promise<void>) {
    this.frame = frame;
  }

  async step(driver: Driver): Promise<Outcome | undefined> {
    const s = driver.state();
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
    if (s.hero.hp <= 0 || (this.initial && (s.world !== this.world || s.hero.hp < this.hp)))
      return { status: 'interrupted', reason: 'world or HP changed' };
    if (s.frame === this.lastTick) return;
    this.lastTick = s.frame;
    const book = (await driver.request('sense spell')) as SpellBook;
    const choices = book.book.filter((e) => e.selected);
    const selected = choices[0];
    this.details = {
      cycle: 'up',
      previous: this.initial?.instance ?? null,
      selected: selected?.instance ?? null,
      key: selected?.key ?? null,
      selectorOpen: book.selectorOpen ?? null,
      selectorMoving: book.selectorMoving ?? null,
      key3Held: book.key3Held ?? null,
      arrowSent: !!this.arrow,
      arrowTick: this.arrow?.tick ?? null,
      displacementXZ: this.arrow
        ? Math.hypot(s.hero.x - this.arrow.x, s.hero.z - this.arrow.z)
        : null,
      ready: false,
    };
    if (book.book.length < 2) return blocked('no other spell');
    if (
      typeof book.selectorOpen !== 'boolean' ||
      typeof book.selectorMoving !== 'boolean' ||
      typeof book.key3Held !== 'boolean'
    )
      return blocked('selector observation unavailable');
    if (
      !selected?.instance ||
      selected.index === undefined ||
      choices.length !== 1 ||
      new Set(book.book.map((e) => e.index)).size !== book.book.length
    )
      return blocked('ambiguous selection');
    if (!this.initial) {
      if (book.key3Held || book.selectorOpen || book.selectorMoving || s.hero.weaponMode !== 0)
        return blocked('start with empty hands and a closed selector');
      this.initial = { ...selected };
      this.entries = book.book.map((e) => ({ ...e }));
      this.world = s.world;
      this.hp = s.hero.hp;
      this.start = s.frame;
      await driver.hold('3', true);
      return;
    }
    if (!sameBook(this.entries, book.book)) return blocked('spellbook changed');
    if (s.frame - this.start > 100)
      return blocked(this.arrow ? 'unchanged selection' : 'selector did not open');
    const changed = selected.index !== this.initial.index;
    if (!this.arrow) {
      if (!book.key3Held) return blocked('3 released');
      if (changed) return blocked('selection changed before arrow');
      if (!book.selectorOpen || book.selectorMoving || !book.drawn || s.hero.weaponMode !== 7)
        return;
      await this.frame('key UP 1');
      this.arrow = { tick: s.frame, x: s.hero.x, z: s.hero.z };
      this.details = { ...this.details, arrowSent: true, arrowTick: s.frame };
      await driver.hold();
      return;
    }
    const ready =
      changed && !book.key3Held && !book.selectorMoving && book.drawn && s.hero.weaponMode === 7;
    this.stable = ready ? (this.resultIndex === selected.index ? this.stable + 1 : 1) : 0;
    this.resultIndex = selected.index;
    if (this.stable < 3) return;
    this.details = { ...this.details, ready: true };
    return { status: 'completed', reason: 'Spell selection changed after 3 + Up' };
  }
}
