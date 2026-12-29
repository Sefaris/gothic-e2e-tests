import type { Request, GameState } from '../api/types.ts';
import { randomUUID } from 'node:crypto';
import { Navigation, type Destination, type Driver, type Outcome } from './navigation.ts';
import { message } from '../errors.ts';
import { ActionMotion } from './combat-events.ts';
import type { Dialog } from './perception.ts';
import type { WatchInterruption } from './combat-watch.ts';

type Status = 'running' | 'cancelled' | Outcome['status'];
type Progress = {
  actionId: string;
  command: string;
  status: Status;
  reason: string | null;
  tick: number;
  moving: boolean;
};
export interface Operation {
  readonly details: object;
  step(driver: Driver): Promise<Outcome | undefined>;
  finish?(status: Exclude<Status, 'running'>, reason: string, state: GameState): void;
}
type RecordEntry = Progress &
  Partial<Navigation['details']> & { watchInterruption?: WatchInterruption };

export class LiveTasks {
  private readonly history = new Map<string, RecordEntry>();
  private active: Progress | undefined;
  private motion: ActionMotion | undefined;
  private navigation: Operation | undefined;
  private nextSkip = 0;
  private speaker: string | null = null;
  private deadline = 0;
  private latest: RecordEntry | undefined;
  get running() {
    return this.active?.actionId ?? null;
  }
  get guardedTravel() {
    // Explicit escape, combat and sequence emergency policies retain control.
    return /^(?:move forward |navigate |item pick |interact |follow )/.test(
      this.active?.command ?? '',
    );
  }
  get automating() {
    return !!this.navigation || !!this.speaker;
  }
  get skipping() {
    return !!this.speaker;
  }

  start(
    command: string,
    state: GameState,
    options: {
      operation?: Operation;
      destination?: Destination;
      speaker?: string;
      before?: GameState;
    } = {},
  ) {
    this.end('cancelled', 'Replaced', state);
    this.active = {
      actionId: randomUUID(),
      command,
      status: 'running',
      reason: null,
      tick: state.frame,
      moving: false,
    };
    if (options.before) {
      this.motion = new ActionMotion(command, options.before);
      this.motion.observe(state);
    }
    if (options.operation) this.navigation = options.operation;
    if (options.destination) this.navigation = new Navigation(options.destination);
    if (options.speaker) {
      this.speaker = options.speaker;
      this.nextSkip = 0;
      this.deadline = performance.now() + 120000;
    }
    return this.status();
  }
  status(id?: string): RecordEntry | { status: 'idle' } {
    if (id && this.active?.actionId !== id) {
      const result = this.history.get(id);
      if (!result) throw Error('Unknown or expired action ID');
      return result;
    }
    return this.active
      ? { ...this.active, ...this.navigation?.details, ...this.motion?.details }
      : (this.latest ?? { status: 'idle' });
  }
  end(
    status: Exclude<Status, 'running'>,
    reason: string,
    state: GameState,
    watchInterruption?: WatchInterruption,
  ) {
    if (!this.active) return;
    this.navigation?.finish?.(status, reason, state);
    this.motion?.observe(state);
    this.latest = {
      ...this.motion?.details,
      ...this.active,
      ...this.navigation?.details,
      moving: false,
      tick: state.frame,
      status,
      reason,
      ...(watchInterruption && { watchInterruption }),
    };
    this.history.set(this.active.actionId, this.latest);
    if (this.history.size > 64) this.history.delete(this.history.keys().next().value!);
    this.active = undefined;
    this.motion = undefined;
    this.navigation = undefined;
    this.speaker = null;
  }
  private async skip(request: Request): Promise<Outcome | undefined> {
    const now = performance.now();
    if (now < this.nextSkip) return;
    if (now > this.deadline) return { status: 'failed', reason: 'Dialogue timeout' };
    const d = (await request('sense dialog')) as Dialog | null;
    if (d && d.npc !== this.speaker)
      return { status: 'completed', reason: 'Dialogue partner changed' };
    if (!d || d.phase === 'choice' || d.phase === 'trade')
      return { status: 'completed', reason: d?.phase ?? 'Dialogue finished' };
    const skipped = await request('sense skip');
    this.nextSkip = now + (skipped ? 160 : 60);
  }
  async tick(driver: Driver, moving: () => boolean) {
    if (!this.active) return;
    this.motion?.observe(driver.state());
    this.active.tick = driver.state().frame;
    this.active.moving = moving();
    if (!this.automating) return;
    let result: Outcome | undefined;
    try {
      result = this.navigation
        ? await this.navigation.step(driver)
        : await this.skip(driver.request);
    } catch (error) {
      result = { status: 'failed', reason: message(error) };
    }
    if (result) {
      await driver.forward(false);
      this.end(result.status, result.reason, driver.state());
    } else {
      this.active.moving = moving();
    }
  }
}
