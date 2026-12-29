import type { Request } from '../api/types.ts';
import type { TransportTrace } from '../transport/trace.ts';
import type { LiveTasks } from './tasks.ts';

// Only count acknowledged input transitions. The route controller separately
// exposes the decisions that produced the requests. Neither proves displacement.
export class NavigationLog {
  private current?:
    | { id: string; target: string; corrections: number; stops: number; forward: boolean }
    | undefined;
  private readonly trace: TransportTrace | undefined;
  private readonly card: Request | undefined;
  private readonly tasks: LiveTasks;
  constructor(tasks: LiveTasks, trace: TransportTrace | undefined, card: Request | undefined) {
    this.tasks = tasks;
    this.trace = trace;
    this.card = card;
    trace?.bindAction(() => this.current?.id ?? tasks.running);
  }
  observe(request: Request): Request {
    if (!this.trace && !this.card) return request;
    return async (cmd) => {
      const result = await request(cmd);
      const n = this.current;
      if (n) {
        if (/^key ACTION_TURN_(LEFT|RIGHT) 1$|^face /.test(cmd)) n.corrections++;
        if (cmd === 'keydown ACTION_FORWARD') n.forward = true;
        if (
          n.forward &&
          (cmd === 'keyup ACTION_FORWARD' || (cmd === 'releasekeys' && result === true))
        ) {
          n.forward = false;
          n.stops++;
        }
      }
      return result;
    };
  }
  private async display(label: string) {
    // A diagnostic overlay must not retry or take ownership of movement.
    if (this.card) await this.card('commandcard ' + label.slice(0, 98)).catch(() => {});
  }
  async start(target: string, tick: number) {
    const id = this.tasks.running;
    if (!id || (!this.trace && !this.card)) return;
    this.current = { id, target, corrections: 0, stops: 0, forward: false };
    this.trace?.navigation(id, tick, 'begin', { target });
    await this.display('@nav navigate ' + target);
  }
  async sample(tick: number) {
    const n = this.current;
    if (!n) return;
    const s = this.tasks.status(n.id);
    if (s.status === 'idle') return;
    const end = s.status !== 'running';
    this.trace?.navigation(n.id, tick, end ? 'end' : 'step', {
      target: n.target,
      status: s.status,
      reason: s.reason,
      moving: s.moving,
      forwardHeld: n.forward,
      corrections: n.corrections,
      stops: n.stops,
      index: s.index,
      points: s.points,
      remaining: s.remaining,
      steering: s.steering,
      motor: s.motor,
    });
    if (end) {
      this.current = undefined;
      await this.display(
        '@end navigate ' +
          s.status +
          ' ' +
          n.corrections +
          ' turns ' +
          n.stops +
          ' stops ' +
          n.target,
      );
    }
  }
}
