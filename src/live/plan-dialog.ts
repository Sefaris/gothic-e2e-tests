import type { Decisions } from './decisions.ts';
import { bounded, identifier } from '../api/arguments.ts';
import { type Dialog, entityId } from './perception.ts';
import type { Driver, Outcome } from './navigation.ts';
import type { Operation } from './tasks.ts';

export interface Services {
  decisions: Decisions;
  checkpoint: (
    op: 'save' | 'load',
    slot: number,
  ) => Promise<{ saved?: boolean; restored?: boolean }>;
  frame: (command: string) => Promise<void>;
  combatEvents: boolean;
  acceptedTick: number;
  show: (step: string) => Promise<void>;
}
type Action =
  | { op: 'await'; speaker: string; script?: string }
  | { op: 'choose'; selector: string; snapshot?: string }
  | { op: 'skip' | 'verify' }
  | { op: 'save' | 'load'; slot: number };

export function parseDialogAction(words: string[]): Action | undefined {
  const [a, b, c, d] = words;
  if (a === 'await' && b === 'dialog' && c && words.length <= 4) {
    const speaker = c.startsWith('npc:') ? entityId(c) : identifier(c);
    return { op: 'await', speaker, ...(d && { script: identifier(d) }) };
  }
  if (
    a === 'dialog' &&
    b === 'choose' &&
    c &&
    words.length <= 4 &&
    (!d || /^snapshot=[1-9]\d{0,9}$/.test(d))
  )
    return {
      op: 'choose',
      selector: /^choice:\d{1,10}:\d{1,6}$/.test(c) ? c : identifier(c),
      ...(d && { snapshot: d }),
    };
  if (a === 'dialog' && b === 'verify' && words.length === 2) return { op: 'verify' };
  if (words.join(' ') === 'skip all' || words.join(' ') === 'dialog skip all')
    return { op: 'skip' };
  if (
    a === 'checkpoint' &&
    (b === 'load' || b === 'save') &&
    c &&
    /^\d+$/.test(c) &&
    words.length === 3
  )
    return { op: b, slot: bounded(Number(c), 20) };
}

export function matchesSpeaker(expected: string, d: Dialog) {
  return expected === d.npc || expected === d.instance?.toUpperCase();
}

// A script selector is valid only for the choice window this plan observed.
export class Conversation {
  speaker: string | undefined;
  snapshot: number | null | undefined;
  script: string | undefined;
  choice: string | undefined;
  bind(d: Dialog, script?: string) {
    this.speaker = d.npc;
    this.snapshot = d.phase === 'choice' ? d.snapshot : null;
    this.script = script;
  }
  reset() {
    this.speaker = undefined;
    this.snapshot = undefined;
    this.script = undefined;
    this.choice = undefined;
  }
}

export class DialogStep implements Operation {
  private next = 0;
  private result: object = {};
  private action: Action;
  private context: Conversation | undefined;
  private services: Services | undefined;
  constructor(action: Action, context?: Conversation, services?: Services) {
    this.action = action;
    this.context = context;
    this.services = services;
  }
  get details() {
    return this.result;
  }
  async step(driver: Driver): Promise<Outcome | undefined> {
    const ctx = this.context,
      svc = this.services,
      a = this.action;
    if (!ctx || !svc) throw Error('Missing Live decision context');
    const complete = (reason: string): Outcome => ({ status: 'completed', reason });
    const blocked = (reason: string): Outcome => ({ status: 'blocked', reason });
    if (a.op === 'save' || a.op === 'load') {
      await driver.hold();
      const checkpoint = await svc.checkpoint(a.op, a.slot);
      this.result = { checkpoint };
      if (a.op === 'load') ctx.reset();
      if (!(checkpoint.saved || checkpoint.restored)) return blocked('Checkpoint state mismatch');
      return complete(a.op === 'save' ? 'Checkpoint saved' : 'Checkpoint restored');
    }
    if (a.op === 'verify') {
      if (!ctx.choice) return blocked('No decision in this sequence');
      const verification = await svc.decisions.verify(driver.state(), driver.request);
      if (verification.choice.id !== ctx.choice) return blocked('Decision changed since choice');
      this.result = { verification };
      return complete('Decision effects sampled');
    }
    if (performance.now() < this.next) return;
    const d = (await driver.request('sense dialog')) as Dialog | null;
    if (a.op === 'await') {
      if (!d) return;
      if (!matchesSpeaker(a.speaker, d) || (ctx.speaker && ctx.speaker !== d.npc))
        return blocked('Unexpected dialogue partner');
      ctx.bind(d, a.script);
      if (d.phase === 'trade') return blocked('Trade opened');
      if (a.script) {
        if (d.phase !== 'choice') return;
        if (
          !d.snapshot ||
          d.options.filter((o) => o.script?.toUpperCase() === a.script).length !== 1
        )
          return blocked('Expected dialogue script unavailable or ambiguous');
      }
      this.result = { speaker: d.npc, phase: d.phase, snapshot: d.snapshot, script: a.script };
      return complete('Expected dialogue observed');
    }
    if (a.op === 'skip' && !ctx.speaker) {
      if (!d) return complete('No active dialogue');
      ctx.bind(d);
    }
    if (!ctx.speaker) return blocked('Use await dialog before selecting a reply');
    if (d && d.npc !== ctx.speaker) return blocked('Unexpected dialogue partner');
    if (ctx.snapshot && d && d.snapshot !== ctx.snapshot)
      return blocked('Dialogue snapshot expired');
    if (a.op === 'skip') {
      if (!d || d.phase === 'choice' || d.phase === 'trade') {
        if (d) ctx.bind(d, ctx.script);
        else {
          ctx.speaker = undefined;
          ctx.snapshot = undefined;
          ctx.script = undefined;
        }
        this.result = { phase: d?.phase ?? 'ended', snapshot: d?.snapshot ?? null };
        return complete('Stopped at ' + (d?.phase ?? 'dialogue end'));
      }
      this.next = performance.now() + ((await driver.request('sense skip')) ? 160 : 60);
      return;
    }
    if (a.op !== 'choose') throw Error('Unknown dialogue operation');
    if (
      !d ||
      d.phase !== 'choice' ||
      !ctx.snapshot ||
      d.snapshot !== ctx.snapshot ||
      (a.snapshot && a.snapshot !== 'snapshot=' + ctx.snapshot)
    )
      return blocked('Dialogue snapshot expired');
    const script = a.selector.startsWith('choice:')
      ? d.options.find((o) => o.id === a.selector)?.script?.toUpperCase()
      : a.selector;
    if (ctx.script && ctx.script !== script) return blocked('Unexpected dialogue script');
    const choice = await svc.decisions.choose(
      a.selector,
      'snapshot=' + ctx.snapshot,
      driver.state(),
      driver.request,
      ctx.speaker,
    );
    this.result = { speaker: ctx.speaker, snapshot: ctx.snapshot, choice };
    ctx.choice = choice.id;
    ctx.snapshot = undefined;
    ctx.script = undefined;
    await svc.frame('advance 1');
    return complete('Choice submitted');
  }
}
