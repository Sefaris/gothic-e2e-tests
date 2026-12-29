import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { GameState, Request } from '../api/types.ts';
import { readContext, type DialogContext } from './dialog-context.ts';
import type { LiveInfo } from './ipc.ts';

type Menu = NonNullable<DialogContext['dialog']>;
type Receipt = Readonly<{
  receiptId: string;
  actionId: string;
  status: 'accepted';
  sessionId: string;
  stateGeneration: number;
  world: string;
  conversation: number;
  npc: string;
  snapshot: number;
  choice: Readonly<Menu['options'][number]>;
  observationId: string;
  preObservationId: string;
  postObservationId: string;
  tick: number;
  after: number;
  seq: number;
}>;

function sameState(a: DialogContext, b: DialogContext) {
  return (
    a.sessionId === b.sessionId &&
    a.world === b.world &&
    a.stateGeneration === b.stateGeneration &&
    b.tick >= a.tick &&
    b.cursor >= a.cursor
  );
}

function changes(before: DialogContext, after: DialogContext) {
  const prior = new Map(before.journal.map((t) => [t.id, t]));
  const current = new Map(after.journal.map((t) => [t.id, t]));
  const journal = [];
  for (const id of new Set([...prior.keys(), ...current.keys()])) {
    const a = prior.get(id) ?? null;
    const b = current.get(id) ?? null;
    if (a && b && (a.title !== b.title || a.section !== b.section))
      throw Error('Journal identity changed');
    if (!isDeepStrictEqual(a, b)) journal.push({ id, before: a, after: b });
  }
  const a = before.currency;
  const b = after.currency;
  return {
    currency: {
      before: a,
      after: b,
      delta: a && b && a.unit === b.unit ? b.amount - a.amount : null,
    },
    journal,
    // Observed differences do not establish cause, payment or a reward.
    paid: null,
  };
}

async function confirm(request: Request, receipt: Receipt, sample: DialogContext) {
  const page = (await request('sense history ' + receipt.after + ' 100')) as {
    gap: boolean;
    latest: number;
    next: number;
    events: {
      seq: number;
      conversation: number;
      tick: number;
      type: string;
      receiptId?: string;
      choice?: { id: string; label: string };
    }[];
  };
  if (
    page?.gap !== false ||
    page.latest !== sample.cursor ||
    !Array.isArray(page.events) ||
    page.next !== receipt.after + page.events.length ||
    page.next !== page.latest ||
    page.events.some(
      (event, i) =>
        event.seq !== receipt.after + i + 1 ||
        event.conversation !== receipt.conversation ||
        !Number.isSafeInteger(event.tick) ||
        event.tick < receipt.tick ||
        event.tick > sample.tick ||
        (event.type === 'choice' && event.seq !== receipt.seq),
    ) ||
    page.events.filter((e) => e.receiptId === receipt.receiptId).length !== 1
  )
    throw Error('Dialogue history gap or ambiguous receipt');
  const event = page.events[receipt.seq - receipt.after - 1];
  if (
    !event ||
    event.type !== 'choice' ||
    event.receiptId !== receipt.receiptId ||
    event.tick !== receipt.tick ||
    event.conversation !== receipt.conversation ||
    event.choice?.id !== receipt.choice.id ||
    event.choice.label !== receipt.choice.label
  )
    throw Error('Unconfirmed dialogue receipt');
}

// Owned by one serialized Live session. No client-supplied before/after state.
export class DialogReceipts {
  private pending?: { sample: DialogContext; issued: number };
  private readonly accepted = new Map<
    string,
    { receipt: Receipt; before: DialogContext; post: DialogContext }
  >();

  invalidate() {
    delete this.pending;
    this.accepted.clear();
  }

  async context(info: LiveInfo, state: GameState, request: Request) {
    delete this.pending;
    const issued = performance.now();
    const sample = await readContext(info, state, request);
    if (sample.dialog?.phase === 'choice') this.pending = { sample, issued };
    return structuredClone(sample);
  }

  async choose(
    words: string[],
    info: LiveInfo,
    state: () => GameState,
    request: Request,
    beforeDispatch: () => void,
    advance: () => Promise<void>,
  ) {
    const pending = this.pending;
    if (!pending || words[4] !== 'observation=' + pending.sample.observationId)
      throw Error('Dialogue rejected: unknown or consumed observation');
    delete this.pending;
    const original = pending.sample;
    const menu = original.dialog!;
    const choice = menu.options.find((o) => o.id === words[2]);
    const minimum = words[5];
    if (
      !choice ||
      words[3] !== 'snapshot=' + menu.snapshot ||
      !menu.snapshot ||
      words.length > 6 ||
      (minimum !== undefined && !/^minbalance=[1-9]\d{0,8}$/.test(minimum))
    )
      throw Error('Dialogue rejected: invalid choice, snapshot or minimum balance');
    const before = await readContext(info, state(), request);
    if (
      !sameState(original, before) ||
      before.tick - original.tick > 60 ||
      performance.now() - pending.issued > 1200 ||
      original.conversation !== before.conversation ||
      original.cursor !== before.cursor ||
      !isDeepStrictEqual(menu, before.dialog) ||
      !isDeepStrictEqual(original.currency, before.currency) ||
      !isDeepStrictEqual(original.journal, before.journal)
    )
      throw Error('Dialogue rejected: stale observation');
    if (minimum && (!before.currency || before.currency.amount < Number(minimum.slice(11))))
      throw Error('Dialogue rejected: insufficient or unknown balance');

    const receiptId = randomUUID();
    const actionId = randomUUID();
    beforeDispatch();
    try {
      const ack = (await request(
        ['sense choose', choice.id, before.stateGeneration, receiptId].join(' '),
      )) as {
        receiptId: string;
        stateGeneration: number;
        conversation: number;
        seq: number;
      };
      if (
        ack?.receiptId !== receiptId ||
        ack.stateGeneration !== before.stateGeneration ||
        ack.conversation !== before.conversation ||
        !Number.isSafeInteger(ack.seq) ||
        ack.seq <= before.cursor
      )
        throw Error('Invalid acknowledgement');
      await advance();
      const post = await readContext(info, state(), request);
      if (!sameState(before, post)) throw Error('Generation changed during choice');
      const receipt: Receipt = Object.freeze({
        receiptId,
        actionId,
        status: 'accepted',
        sessionId: before.sessionId,
        stateGeneration: before.stateGeneration,
        world: before.world,
        conversation: before.conversation,
        npc: menu.npc,
        snapshot: menu.snapshot,
        choice: Object.freeze({ ...choice }),
        observationId: original.observationId,
        preObservationId: before.observationId,
        postObservationId: post.observationId,
        tick: before.tick,
        after: before.cursor,
        seq: ack.seq,
      });
      await confirm(request, receipt, post);
      if (this.accepted.size >= 16) this.accepted.delete(this.accepted.keys().next().value!);
      this.accepted.set(receiptId, { receipt, before, post });
      return { receipt, before: structuredClone(before), post: structuredClone(post), paid: null };
    } catch {
      this.invalidate();
      // The engine might already have handled Enter. Never retry.
      throw Error(
        'Dialogue outcome unknown; inspect history before another choice. Receipt ' + receiptId,
      );
    }
  }

  async verify(id: string, info: LiveInfo, state: GameState, request: Request) {
    const record = this.accepted.get(id);
    if (!record) throw Error('Unknown or expired dialogue receipt');
    const { receipt, before, post } = record;
    try {
      const sample = await readContext(info, state, request);
      if (!sameState(post, sample)) throw Error('Expired dialogue generation');
      await confirm(request, receipt, sample);
      return structuredClone({ receipt, sample, effects: changes(before, sample) });
    } catch {
      this.accepted.delete(id);
      throw Error('Dialogue effects unknown: generation, evidence or history changed');
    }
  }
}
