import type { GameState } from '../api/types.ts';
import { bounded, identifier } from '../api/arguments.ts';
import { message } from '../errors.ts';
import { type Combat, Shot } from './combat.ts';
import { Navigation, type Outcome, type Driver } from './navigation.ts';
import { entityId, type Entity, type Observation } from './perception.ts';
import type { Operation } from './tasks.ts';
import {
  Conversation,
  DialogStep,
  matchesSpeaker,
  parseDialogAction,
  type Services,
} from './plan-dialog.ts';
import { ActionMotion, type CombatEvent, type Phase } from './combat-events.ts';
import type { Dialog } from './perception.ts';

type Condition = {
  hpBelow?: number;
  hpAtLeast?: number;
  item?: string;
  safe?: boolean;
  danger?: boolean;
  dialog?: boolean;
  guild?: number;
  armor?: string;
  phase?: { npc: string; is: Phase; animation?: string };
  event?: { type: CombatEvent['type']; source?: string; target: string };
};
type Emergency = { when: Condition; retreat: string[] };
type Step = {
  do: string;
  start?: Condition;
  until?: Condition;
  timeoutMs: number;
  emergency?: Emergency;
  onFailure?: string[];
  allowPrivate?: boolean;
  within?: number;
  requireAnimation?: boolean;
};
type Plan = { steps: Step[]; kevMs?: number; emergency?: Emergency };
type Status = Outcome['status'] | 'cancelled' | 'running';
type Report = {
  do: string;
  status: Status;
  reason?: string;
  startTick: number;
  endTick?: number;
  hp: number;
  endHp?: number;
  offsetMs: number;
  inputMs: number | null;
  inputTick?: number;
  animationMs: number | null;
  effectMs: number | null;
  durationMs?: number;
  result?: object;
  event?: CombatEvent;
  phase?: object;
};

function fields(v: unknown, keys: string[]): asserts v is Record<string, unknown> {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    !Object.keys(v).length ||
    Object.keys(v).some((k) => !keys.includes(k))
  )
    throw Error('Invalid sequence fields. Allowed: ' + keys.join(', '));
}
function condition(c: unknown) {
  fields(c, [
    'hpBelow',
    'hpAtLeast',
    'item',
    'safe',
    'danger',
    'dialog',
    'guild',
    'armor',
    'phase',
    'event',
  ]);
  for (const [k, v] of Object.entries(c)) {
    if (k === 'phase') {
      fields(v, ['npc', 'is', 'animation']);
      if (
        typeof v.npc !== 'string' ||
        !/^npc:[1-9]\d{0,9}$/.test(v.npc) ||
        !['wind-up', 'active', 'recovery'].includes(String(v.is)) ||
        typeof v.is !== 'string'
      )
        throw Error('Expected NPC and attack phase');
      if (v.animation !== undefined) identifier(v.animation as string);
    } else if (k === 'event') {
      fields(v, ['type', 'source', 'target']);
      if (
        !['hit', 'miss', 'parry', 'dodge', 'stagger', 'contact'].includes(String(v.type)) ||
        typeof v.type !== 'string'
      )
        throw Error('Expected combat event');
      for (const actor of v.source === undefined ? [v.target] : [v.source, v.target])
        if (typeof actor !== 'string' || !/^(hero|npc:[1-9]\d{0,9})$/.test(actor))
          throw Error('Expected hero or NPC ID');
    } else if (k === 'item' || k === 'armor') identifier(v as string);
    else if (['safe', 'danger', 'dialog'].includes(k)) {
      if (typeof v !== 'boolean') throw Error('Expected boolean for ' + k);
    } else bounded(v as number, 2147483647, 0);
  }
}
function waypoints(v: unknown): string[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > 24)
    throw Error('Expected 1–24 retreat waypoints');
  return v.map((w) => identifier(w));
}
function emergency(v: unknown) {
  fields(v, ['when', 'retreat']);
  condition(v.when);
  waypoints(v.retreat);
}

class Timed implements Operation {
  private motion: ActionMotion | undefined;
  get details() {
    return this.motion?.details ?? {};
  }
  observe(state: GameState) {
    this.motion?.observe(state);
  }
  private start = 0;
  private readonly key: string;
  private readonly duration: number;
  constructor(key: string, ms: number) {
    this.key = key;
    this.duration = ms;
  }
  async step(driver: Driver): Promise<Outcome | undefined> {
    const { dialog, inventoryOpen, consoleOpen, characterScreenOpen, menuOpen } = driver.state();
    if (this.key && (dialog || inventoryOpen || consoleOpen || characterScreenOpen || menuOpen))
      return { status: 'blocked', reason: 'Gameplay interrupted' };
    if (!this.start) {
      if (this.key) {
        this.motion = new ActionMotion(this.key === 'BACK' ? 'backstep' : this.key, driver.state());
        await driver.hold(this.key, /ATTACK|BLOCK/.test(this.key));
      }
      this.start = performance.now();
    }
    this.motion?.observe(driver.state());
    if (performance.now() - this.start >= this.duration)
      return { status: 'completed', reason: 'Duration elapsed' };
  }
}

class Pickup implements Operation {
  private readonly instance: string;
  private nav: Navigation | undefined;
  private readonly allowPrivate: boolean;
  constructor(instance: string, allowPrivate: boolean) {
    this.instance = instance;
    this.allowPrivate = allowPrivate;
  }
  get details() {
    return this.nav?.details ?? {};
  }
  async step(driver: Driver): Promise<Outcome | undefined> {
    if (!this.nav) {
      const scan = (await driver.request('sense scan item 2500 360 100 0')) as Observation;
      const item = scan.nearby.find((n: Entity) => n.visible && n.instance === this.instance);
      if (!item) return { status: 'blocked', reason: 'No visible ' + this.instance };
      this.nav = new Navigation({
        type: 'entity',
        id: entityId(item.id),
        interact: true,
        allowPrivate: this.allowPrivate,
      });
    }
    return this.nav.step(driver);
  }
}

function operation(step: Step, context?: Conversation, services?: Services): Operation {
  const { do: cmd, allowPrivate = false } = step;
  if (typeof cmd !== 'string' || cmd.length > 140 || typeof allowPrivate !== 'boolean')
    throw Error('Invalid sequence action');
  const words = cmd.toLowerCase().trim().split(/\s+/);
  const [verb, arg = '', value = ''] = words;
  if (step.within !== undefined) {
    if (verb !== 'navigate' || arg !== 'waypoint') throw Error('within requires a waypoint');
    bounded(step.within, 600, 65);
  }
  const dialog = parseDialogAction(words);
  if (dialog) return new DialogStep(dialog, context, services);
  if (verb === 'backstep' && words.length === 2)
    return new Timed('BACK', bounded(Number(arg), 60000));
  if (verb === 'wait' && words.length === 2) return new Timed('', bounded(Number(arg), 60000));
  if (verb === 'move' && words.length === 3 && ['forward', 'back', 'left', 'right'].includes(arg))
    return new Timed(arg.toUpperCase(), bounded(Number(value), 60000));
  if ((verb === 'attack' || verb === 'block') && words.length === 2)
    return new Timed(verb.toUpperCase(), bounded(Number(arg), 60000));
  if (verb === 'navigate' && words.length === 3 && (arg === 'waypoint' || arg === 'entity'))
    return new Navigation({
      type: arg,
      ...(step.within !== undefined && { distance: step.within }),
      id: arg === 'waypoint' ? identifier(value) : entityId(value),
      interact: false,
      allowPrivate,
    });
  if (verb === 'interact' && words.length === 2)
    return new Navigation({ type: 'entity', id: entityId(arg), interact: true, allowPrivate });
  if (verb === 'item' && arg === 'pick' && words.length === 3) {
    if (!value.includes(':')) return new Pickup(identifier(value), allowPrivate);
    if (value.startsWith('item:'))
      return new Navigation({ type: 'entity', id: entityId(value), interact: true, allowPrivate });
  }
  if (verb === 'ranged' && arg === 'shoot' && words.length === 3 && value.startsWith('npc:'))
    return new Shot(entityId(value));
  throw Error('Unsupported sequence action');
}

export function retreat(route: string[]): Plan {
  const path = waypoints(route);
  return {
    steps: path.map((w, i) => ({
      do: 'navigate waypoint ' + w,
      timeoutMs: 60000,
      ...(i === path.length - 1 && { until: { safe: true } }),
    })),
  };
}

export function parsePlan(source: string): Plan {
  if (source.length > 16384) throw Error('Sequence too long');
  const plan: unknown = JSON.parse(source);
  fields(plan, ['steps', 'kevMs', 'emergency']);
  if (plan.kevMs !== undefined) bounded(plan.kevMs as number, 3600000, 0);
  if (plan.emergency !== undefined) emergency(plan.emergency);
  if (!Array.isArray(plan.steps) || plan.steps.length < 1 || plan.steps.length > 32)
    throw Error('Expected 1–32 steps');
  let bound = false,
    chosen = false;
  for (const s of plan.steps) {
    fields(s, [
      'do',
      'start',
      'until',
      'timeoutMs',
      'emergency',
      'onFailure',
      'allowPrivate',
      'within',
      'requireAnimation',
    ]);
    if (
      s.requireAnimation !== undefined &&
      (typeof s.requireAnimation !== 'boolean' ||
        typeof s.do !== 'string' ||
        !/^(attack|move|block|backstep) /i.test(s.do))
    )
      throw Error('requireAnimation needs a movement or combat input');
    if (s.start !== undefined) condition(s.start);
    if (s.until !== undefined) condition(s.until);
    if (s.onFailure !== undefined) waypoints(s.onFailure);
    if (s.emergency !== undefined) emergency(s.emergency);
    if (s.timeoutMs === undefined) s.timeoutMs = 30000;
    bounded(s.timeoutMs as number, 1_800_000);
    operation(s as Step);
    const action = parseDialogAction((s.do as string).trim().toLowerCase().split(/\s+/));
    if (action?.op === 'await') bound = true;
    if (action?.op === 'load') {
      bound = false;
      chosen = false;
    }
    if (action?.op === 'choose') {
      if (!bound) throw Error('Use await dialog before selecting a reply');
      chosen = true;
    }
    if (action?.op === 'verify' && !chosen) throw Error('Use dialog choose before dialog verify');
  }
  return plan as Plan;
}

const elapsed = (from: number) => Math.round(performance.now() - from);
const animations = (s: GameState) =>
  s.hero.animations
    .filter((a) => !a.isFadingOut)
    .map((a) => a.name)
    .join('|');

/** A plan is interpreted by the single game owner. No sleep, IPC callback or
 * model round-trip occurs between an observed pickup and the first escape input. */
export class Sequence implements Operation {
  private readonly combat: Combat;
  private readonly world: string;
  private readonly context = new Conversation();
  private readonly services: Services | undefined;
  private readonly queuedAt: number;
  private readonly queueMs: number;
  private readonly plan: Plan;
  private steps: Step[];
  private index = 0;
  private reports: Report[] = [];
  private current: Report | undefined;
  private op: Operation | undefined;
  private since = 0;
  private firstAnimation = '';
  private triggered: string | null = null;
  private done: Outcome | undefined;
  private duration: number | undefined;
  constructor(plan: Plan, combat: Combat, world: string, queuedAt: number, services?: Services) {
    this.services = services;
    this.plan = plan;
    this.steps = plan.steps;
    this.queuedAt = queuedAt;
    this.queueMs = elapsed(queuedAt);
    this.world = world;
    this.combat = combat;
  }
  get details() {
    return {
      sequence: {
        step: this.index + 1,
        total: this.steps.length,
        originalSteps: this.plan.steps.length,
        emergency: this.triggered,
        kevMs: this.plan.kevMs ?? null,
        queueMs: this.queueMs,
        elapsedMs: this.duration ?? elapsed(this.queuedAt),
        reports: this.reports,
        current: this.current ?? null,
      },
      ...this.op?.details,
    };
  }
  private async matches(c: Condition, driver: Driver) {
    const { hero, dialog } = driver.state();
    if (
      (c.hpBelow !== undefined && hero.hp >= c.hpBelow) ||
      (c.hpAtLeast !== undefined && hero.hp < c.hpAtLeast) ||
      (c.dialog !== undefined && !!dialog !== c.dialog) ||
      (c.guild !== undefined && hero.guild !== c.guild) ||
      (c.armor !== undefined && hero.armor !== identifier(c.armor))
    )
      return false;
    if (c.item !== undefined) {
      const inventory = (await driver.request('sense inventory')) as {
        instance: string;
        amount: number;
      }[];
      if (!inventory.some((s) => s.instance === identifier(c.item!) && s.amount > 0)) return false;
    }
    if (c.phase || c.event) {
      if (!this.services?.combatEvents)
        throw Error('Update GothicTest.dll for attack windows and combat events');
      if (
        dialog ||
        driver.state().inventoryOpen ||
        driver.state().consoleOpen ||
        driver.state().characterScreenOpen ||
        driver.state().menuOpen
      )
        return false;
      const view = await this.combat.sample(driver.request, true);
      if (c.phase) {
        const n = view.visible.find((n) => n.id === c.phase!.npc);
        if (
          !n ||
          n.dead ||
          n.phase !== c.phase.is ||
          (c.phase.animation && n.animation?.toUpperCase() !== identifier(c.phase.animation))
        )
          return false;
        if (this.current)
          this.current.phase = {
            npc: n.id,
            tick: view.tick,
            phase: n.phase,
            source: n.phaseSource,
            animation: n.animation,
            frame: n.frame,
          };
      }
      if (c.event) {
        const after =
          c === this.steps[this.index]?.start ? this.reports.at(-1)?.startTick : undefined;
        const min = after ?? this.current?.inputTick ?? this.current?.startTick ?? view.tick;
        const e = view.events.find(
          (e) =>
            e.tick > min &&
            e.type === c.event!.type &&
            e.target === c.event!.target &&
            (!c.event!.source || e.source === c.event!.source),
        );
        if (!e) return false;
        if (this.current) this.current.event = e;
      }
    }
    if (c.safe !== undefined || c.danger !== undefined) {
      const current = driver.state();
      if (
        current.characterScreenOpen ||
        current.menuOpen ||
        current.consoleOpen ||
        current.inventoryOpen ||
        current.dialog
      )
        return false;
      const sample = await this.combat.sample(driver.request, true);
      if (
        (c.safe !== undefined && sample.safe !== c.safe) ||
        (c.danger !== undefined && !!sample.danger.length !== c.danger)
      )
        return false;
    }
    return true;
  }
  private record(status: Status, reason: string, state: GameState) {
    const r = this.current;
    if (!r) return;
    Object.assign(r, {
      status,
      reason,
      endTick: state.frame,
      endHp: state.hero.hp,
      durationMs: elapsed(this.since),
      result: this.op?.details,
    });
    this.reports.push(r);
    this.current = undefined;
    this.done = undefined;
    this.op = undefined;
  }
  finish(status: Status, reason: string, state: GameState) {
    this.record(status, reason, state);
    this.duration = elapsed(this.queuedAt);
  }
  private async escape(route: string[], reason: string, driver: Driver) {
    this.record('blocked', reason, driver.state());
    this.steps = retreat(route).steps;
    this.triggered = reason;
    this.index = 0;
    await driver.hold();
  }
  async step(driver: Driver): Promise<Outcome | undefined> {
    const state = driver.state();
    if (state.world !== this.world || state.hero.hp <= 0)
      return { status: 'failed', reason: 'Hero died or changed world' };
    // Allow same-tick handoff, but bound work so stop always gets a turn.
    for (let budget = 0; budget < 3; budget++) {
      const s = this.steps[this.index]!;
      if (!this.current) {
        this.since = performance.now();
        this.current = {
          do: s.do,
          status: 'running',
          startTick: driver.state().frame,
          hp: driver.state().hero.hp,
          offsetMs: elapsed(this.queuedAt),
          inputMs: null,
          animationMs: null,
          effectMs: null,
        };
      }
      const report = this.current;
      const alarm = s.emergency ?? this.plan.emergency;
      if (!this.triggered && alarm && (await this.matches(alarm.when, driver))) {
        await this.escape(alarm.retreat, 'Emergency condition met', driver);
        continue;
      }
      let result: Outcome | undefined;
      if (elapsed(this.since) >= s.timeoutMs)
        result = { status: 'failed', reason: 'Step timed out' };
      else {
        if (!this.op) {
          if (s.start && !(await this.matches(s.start, driver))) return;
          this.op = operation(s, this.context, this.services);
          await this.services?.show(s.do);
        }
        const input = () => {
          if (report.inputMs === null) {
            report.inputMs = elapsed(this.since);
            report.inputTick = driver.state().frame;
            this.firstAnimation = animations(driver.state());
          }
        };
        try {
          if (this.op instanceof Timed) this.op.observe(driver.state());
          if (
            !this.done &&
            (!s.until?.event || report.inputMs !== null || /^wait /i.test(s.do)) &&
            this.op instanceof Timed &&
            s.until &&
            (await this.matches(s.until, driver))
          )
            this.done = { status: 'completed', reason: 'Condition met' };
          if (
            !this.done &&
            this.op instanceof Navigation &&
            !this.op.target.interact &&
            driver.state().dialog
          ) {
            const next = this.steps[this.index + 1];
            const expected = next && parseDialogAction(next.do.trim().toLowerCase().split(/\s+/));
            if (expected?.op === 'await') {
              const d = (await driver.request('sense dialog')) as Dialog | null;
              if (!d || !matchesSpeaker(expected.speaker, d))
                return {
                  status: 'blocked',
                  reason: 'Unexpected dialogue partner during navigation',
                };
              this.context.bind(d);
              this.done = {
                status: 'completed',
                reason: 'Expected dialogue interrupted navigation',
              };
            }
          }
          if (!this.done)
            this.done = await this.op.step({
              ...driver,
              forward: (move) => {
                if (move) input();
                return driver.forward(move);
              },
              hold: (key, combat) => {
                if (key) input();
                return driver.hold(key, combat);
              },
              press: () => {
                input();
                return driver.press();
              },
            });
          if (
            report.inputMs !== null &&
            report.animationMs === null &&
            (this.op instanceof Timed
              ? 'animationTriggered' in this.op.details && this.op.details.animationTriggered
              : animations(driver.state()) !== this.firstAnimation)
          )
            report.animationMs = elapsed(this.since) - report.inputMs;
          result = this.done;
          if (!result) return;
          if (result.status === 'completed' && s.until && !(await this.matches(s.until, driver))) {
            await driver.hold();
            if (s.until.safe)
              result = { status: 'blocked', reason: 'Destination unsafe or unconfirmed' };
            else return;
          }
        } catch (error) {
          result = { status: 'failed', reason: message(error) };
        }
      }
      if (
        result.status === 'completed' &&
        s.requireAnimation &&
        !(this.op?.details as { animationTriggered?: boolean })?.animationTriggered
      )
        result = { status: 'blocked', reason: 'Requested animation not observed' };
      if (result.status !== 'completed') {
        if (!this.triggered && s.onFailure) {
          await this.escape(s.onFailure, result.reason, driver);
          continue;
        }
        return result;
      }
      report.effectMs = elapsed(this.since);
      this.record(result.status, result.reason, driver.state());
      if (this.index + 1 === this.steps.length)
        return this.triggered
          ? { status: 'blocked', reason: 'Emergency retreat completed' }
          : { status: 'completed', reason: 'Sequence completed' };
      this.index++;
      if (
        !s.do.startsWith('navigate ') ||
        !this.steps[this.index]!.do.startsWith('navigate ') ||
        this.steps[this.index]!.start
      )
        await driver.hold();
    }
  }
}
