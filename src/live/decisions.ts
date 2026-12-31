import { mobBodyBlocked } from './mob-interaction.ts';
import { knownDocumentOpen } from './document.ts';
import type { GameState, Request } from '../api/types.ts';
import { randomUUID } from 'node:crypto';
import { saveSlots } from '../api/save-slots.ts';
import { identifier } from '../api/arguments.ts';
import type { Dialog } from './perception.ts';

type Topic = { title: string; section: string; status: string; latest: string | null };
async function capture(state: GameState, request: Request) {
  const { guild, xp, armor, hp, level, x, y, z } = state.hero;
  const topics = (await request('sense journal all')) as Topic[];
  const journal = topics.map(({ title, section, status, latest }) => ({
    title,
    section,
    status,
    latest,
  }));
  return { world: state.world, guild, xp, armor, hp, level, x, y, z, journal };
}
type Baseline = Awaited<ReturnType<typeof capture>>;
function effects(before: Baseline, after: Baseline) {
  const journal = after.journal.filter(
    (t) =>
      !before.journal.some(
        (b) =>
          t.title === b.title &&
          b.section === t.section &&
          b.status === t.status &&
          b.latest === t.latest,
      ),
  );
  return {
    guild: { before: before.guild, after: after.guild },
    xpDelta: after.xp - before.xp,
    armor: after.armor,
    journal,
  };
}

/** Observe consequences separately, including rewards applied after the last spoken line. */
export class Decisions {
  private baseline: { choice: Dialog['options'][number]; before: Baseline } | undefined;
  private readonly slots = new Map<
    number,
    { id: string; baseline: Baseline; revision: string | null }
  >();
  requireCheckpoint(slot: number, receipt: string) {
    if (this.slots.get(slot)?.id !== receipt)
      throw Error('Unknown or stale checkpoint receipt in this Live session');
  }
  invalidateChoice() {
    this.baseline = undefined;
  }
  async choose(
    value: string,
    snapshot: string | undefined,
    state: GameState,
    request: Request,
    speaker?: string,
  ) {
    const dialog = (await request('sense dialog')) as Dialog | null;
    if (!dialog || dialog.phase !== 'choice') throw Error('No active dialogue choice');
    if (speaker && dialog.npc !== speaker) throw Error('Dialogue partner changed');
    if (
      snapshot !== undefined &&
      (!/^snapshot=\d+$/.test(snapshot) || snapshot !== 'snapshot=' + dialog.snapshot)
    )
      throw Error('Dialogue snapshot expired');
    const byId = /^choice:\d{1,10}:\d{1,6}$/.test(value);
    if (!byId && !snapshot)
      throw Error('Select a choice ID or SCRIPT snapshot=N from dialog state');
    const script = byId ? null : identifier(value);
    const options = dialog.options.filter((o) =>
      byId ? o.id === value : o.script?.toUpperCase() === script,
    );
    if (options.length !== 1) throw Error('Dialogue option expired, unknown or ambiguous');
    const choice = options[0]!;
    if (!/^choice:\d{1,10}:\d{1,6}$/.test(choice.id)) throw Error('Invalid choice ID');
    const before = await capture(state, request);
    // The engine rechecks the ID against its current view immediately before Enter.
    await request('sense choose ' + choice.id);
    this.baseline = { choice, before };
    return choice;
  }
  async verify(state: GameState, request: Request) {
    if (!this.baseline) throw Error('No previous Live decision');
    const { choice, before } = this.baseline;
    if (before.world !== state.world) throw Error('World changed since decision');
    return {
      choice,
      ...effects(before, await capture(state, request)),
      dialog: await request('sense dialog'),
    };
  }
  async checkpoint(
    op: string,
    slot: number,
    state: () => GameState,
    request: Request,
    frame: (command: string) => Promise<void>,
    verifyFiles = false,
    overwrite = false,
  ) {
    if (op === 'save') {
      const current = state();
      if (
        current.characterScreenOpen ||
        current.menuOpen ||
        current.dialog ||
        current.inventoryOpen ||
        current.consoleOpen ||
        current.hero.hp <= 0
      )
        throw Error('Checkpoint save requires a living hero outside menus and dialogue');
      if (knownDocumentOpen(current)) throw Error('Close the document before saving');
      if (mobBodyBlocked(current.hero.bodyState))
        throw Error('Checkpoint save requires the hero to finish MOB interaction');
      if (overwrite && !verifyFiles) throw Error('Update GothicTest.dll for explicit overwrite');
      await frame('sense checkpoint ' + slot + (overwrite ? ' overwrite' : ''));
      // A new write retires the old receipt even if the following read fails.
      this.slots.delete(slot);
      const metadata = state().savedSlot;
      if (
        verifyFiles &&
        (metadata?.slot !== slot ||
          !metadata.occupied ||
          !metadata.consistent ||
          !metadata.revision)
      )
        throw Error('Save not confirmed. Inspect checkpoint slots before retry');
      const saved = await capture(state(), request);
      const checkpointId = randomUUID();
      this.slots.set(slot, {
        id: checkpointId,
        baseline: saved,
        revision: metadata?.revision ?? null,
      });
      return {
        checkpointId,
        slot,
        saved: true,
        ...(metadata && { metadata }),
        guild: saved.guild,
        xp: saved.xp,
        hp: saved.hp,
        world: saved.world,
        frame: state().frame,
      };
    }
    const existing = this.slots.get(slot);
    if (!existing) throw Error('Expected a checkpoint created by this Live session');
    const { id: checkpointId, baseline: saved } = existing;
    if (existing.revision) {
      const current = (await saveSlots(request))[slot - 1];
      if (!current?.consistent || current.revision !== existing.revision)
        throw Error('Checkpoint changed on disk. Refusing stale replay');
    }
    const previousGeneration = state().stateGeneration;
    this.baseline = undefined;
    await frame('load ' + slot);
    const loaded = await capture(state(), request);
    const delta = effects(saved, loaded);
    const distance = Math.hypot(saved.x - loaded.x, saved.y - loaded.y, saved.z - loaded.z);
    const currentGeneration = state().stateGeneration;
    const generationChanged =
      previousGeneration === undefined
        ? null
        : Number.isSafeInteger(currentGeneration) &&
          currentGeneration! > 0 &&
          currentGeneration !== previousGeneration;
    const restored =
      generationChanged !== false &&
      distance <= 150 &&
      loaded.world === saved.world &&
      loaded.level === saved.level &&
      loaded.hp === saved.hp &&
      loaded.guild === saved.guild &&
      !delta.xpDelta &&
      loaded.armor === saved.armor &&
      !delta.journal.length &&
      loaded.journal.length === saved.journal.length;
    const { journal: topics, ...actual } = loaded;
    return {
      slot,
      checkpointId,
      replayId: randomUUID(),
      previousGeneration: previousGeneration ?? null,
      generationChanged,
      restored,
      distance,
      hpDelta: loaded.hp - saved.hp,
      ...delta,
      actual: {
        ...actual,
        topics: topics.length,
        frame: state().frame,
        bodyState: state().hero.bodyState,
        animations: state().hero.animations.map((a) => a.name),
        weaponMode: state().hero.weaponMode,
      },
    };
  }
}
