import type { GameState, Request } from '../api/types.ts';
import { canPick, type Entity, type Position } from './perception.ts';

import { PassageController, type RouteMemory, type Point, type Route } from './passages.ts';
import type { SteeringResult } from './steering-continuity.ts';
interface Ray {
  hit: boolean;
  distance: number;
  floor: number | null;
  access?: { entering: boolean; sector: string } | null;
}
interface Stack {
  instance: string;
  amount: number;
}
export type Destination = {
  type: 'entity' | 'waypoint';
  id: string;
  interact: boolean;
  distance?: number;
  allowPrivate?: boolean;
};
export type Outcome = {
  status: 'completed' | 'blocked' | 'failed' | 'interrupted';
  reason: string;
};
export type Driver = {
  routes?: RouteMemory;
  state: () => GameState;
  request: Request;
  forward: (move: boolean) => Promise<void>;
  continueSteering?: (heading: number) => Promise<SteeringResult>;
  fairMotor?: boolean;
  forwardHeld?: () => boolean;
  press: () => Promise<void>;
  hold: (key?: string, combat?: boolean) => Promise<void>;
};

function distance(a: Position, b: Position) {
  return Math.hypot(a[0] - b[0], a[2] - b[2]);
}

export class Navigation {
  readonly target: Destination;
  private points: Point[] = [];
  private readonly passages = new PassageController();
  private index = 0;
  private world = '';
  private lastEntity?: Entity;
  private next = 0;
  private best = Infinity;
  private bestTurnError = Infinity;
  private progress = 0;
  private readonly rayTurns = new Set<number>();
  private checked = 0;
  private interactionAt = 0;
  private interactionTick = 0;
  private retried = false;
  private settling = 0;
  private steppingBack = 0;
  private backedOff = false;
  private nudges = 0;
  private count = 0;
  private detour = 0;
  private detourUntil = 0;
  private started = performance.now();
  private remaining: number | null = null;
  private steering: SteeringResult | undefined;
  private generation: number | undefined;
  private motor?: {
    corrections: number;
    heldTurns: number;
    stops: number;
    detours: number;
    replans: number;
    corners: number;
    reason: string;
  };

  constructor(target: Destination) {
    this.target = target;
  }

  get details() {
    return {
      ...this.passages.details,
      target: this.target.id,
      waypoint: this.points[this.index]?.name ?? null,
      index: this.index,
      points: this.points.length,
      remaining: this.remaining,
      ...(this.steering && { steering: this.steering }),
      ...(this.motor && { motor: { ...this.motor } }),
    };
  }

  private async amount(request: Request) {
    const inv = (await request('sense inventory')) as Stack[];
    return inv
      .filter((s) => s.instance === this.lastEntity?.instance)
      .reduce((n, s) => n + s.amount, 0);
  }

  private async result(driver: Driver, now: number): Promise<Outcome | undefined> {
    const state = driver.state(),
      kind = this.target.id.split(':')[0];
    if (kind === 'item') {
      if ((await this.amount(driver.request)) > this.count)
        return { status: 'completed', reason: 'Item collected' };
      // A sprint can carry the hero past the object while entering idle.
      // Retry only once, on a fresh focus check, with no pickup in progress.
      if (
        !this.retried &&
        state.frame - this.interactionTick >= 12 &&
        state.hero.animations.every((a) => a.isFadingOut || /^S_(RUN|WALK|STAND)$/.test(a.name))
      ) {
        this.retried = true;
        const item = (await driver.request('sense inspect ' + this.target.id)) as Entity;
        if (
          item.id !== this.target.id ||
          item.instance !== this.lastEntity?.instance ||
          !canPick(item)
        )
          return { status: 'blocked', reason: 'Item unavailable for pickup' };
        if (!item.focused) {
          await driver.request('face ' + Math.round(item.pos[0]) + ' ' + Math.round(item.pos[2]));
          this.interactionAt = 0;
          this.settling = now;
          return;
        }
        const ready = await driver.request('sense ready ' + item.id);
        if (item.placement !== undefined && ready !== true)
          return { status: 'blocked', reason: 'Item readiness unconfirmed' };
        await driver.press();
      }
    } else if (kind === 'npc') {
      if (state.dialog) {
        const d = (await driver.request('sense dialog')) as { npc: string } | null;
        if (d?.npc === this.target.id)
          return { status: 'completed', reason: 'Conversation started' };
        return { status: 'failed', reason: 'Different conversation started' };
      }
      if (
        !this.retried &&
        state.frame - this.interactionTick >= 100 &&
        state.hero.animations.every((a) => a.isFadingOut || /^S_(RUN|WALK|STAND)$/.test(a.name))
      ) {
        this.retried = true;
        this.interactionAt = 0;
        this.settling = 0;
        this.checked = 0;
        this.progress = now;
        this.best = Infinity;
        // The retry has no active deadline until the next interaction.
        return;
      }
    } else if (await driver.request('sense interacting ' + this.target.id)) {
      return { status: 'completed', reason: 'Interaction started' };
    } else {
      const current = (await driver.request('sense inspect ' + this.target.id)) as Entity;
      if (current.state !== this.lastEntity?.state)
        return { status: 'completed', reason: 'Object changed state' };
    }
    // A preaching NPC can finish a long reaction before opening the choice view.
    if (now - this.interactionAt > (kind === 'npc' ? 12000 : 4000))
      return { status: 'failed', reason: 'Game did not accept interaction' };
  }

  private async plan(driver: Driver, pos: Position): Promise<Outcome | undefined> {
    const { type, id } = this.target;
    const path = type === 'waypoint' ? 'sense route ' + id : 'sense approach ' + id;
    if (type === 'entity') {
      const object = (await driver.request('sense inspect ' + id)) as Entity;
      if (this.target.interact && id.startsWith('item:') && (object.id !== id || !canPick(object)))
        return { status: 'blocked', reason: 'Item unavailable for pickup' };
      this.lastEntity = object;
      if (this.target.interact && !object.actions.length)
        return {
          status: 'blocked',
          reason: object.locked
            ? 'Object is locked'
            : object.occupied
              ? 'Object is occupied'
              : 'Target unavailable',
        };
      if (object.distance < 900 && Math.abs(pos[1] - object.pos[1]) < 165) return;
    }
    const raw = (await driver.request(path)) as Route;
    const route = driver.routes
      ? await driver.routes.apply(driver.request, raw, this.target.allowPrivate)
      : raw;
    this.passages.remember(route);
    if (!route.available || !route.points.length)
      return { status: 'blocked', reason: route.reason ?? 'No route' };
    this.points = route.points;
    if (this.lastEntity) {
      const last = this.points.at(-1)!;
      if (distance(last.pos, this.lastEntity.pos) > 1000)
        return { status: 'blocked', reason: 'Target is too far from the WayNet' };
    }
  }

  async step(driver: Driver): Promise<Outcome | undefined> {
    const now = performance.now();
    if (now < this.next) return;
    this.next = now + 50;
    const state = driver.state(),
      hero = state.hero;
    const pos: Position = [hero.x, hero.y, hero.z];
    if (driver.fairMotor) {
      if (!this.motor)
        this.motor = {
          corrections: 0,
          heldTurns: 0,
          stops: 0,
          detours: 0,
          replans: 0,
          corners: 0,
          reason: 'start',
        };
      if (!this.world) this.generation = state.stateGeneration;
      if (!this.generation || this.generation !== state.stateGeneration || !driver.routes)
        return { status: 'blocked', reason: 'Navigation geometry generation changed' };
    }
    if (hero.hp <= 0 || (this.world && state.world !== this.world))
      return { status: 'failed', reason: 'Hero died or changed world' };
    if (this.interactionAt || (state.dialog && this.retried && this.lastEntity?.type === 'npc'))
      return this.result(driver, now);
    if (
      state.dialog ||
      state.inventoryOpen ||
      state.consoleOpen ||
      (driver.continueSteering && (state.menuOpen || state.characterScreenOpen || state.trade))
    )
      return { status: 'blocked', reason: 'Dialogue, inventory or console open' };
    if (now - this.started > 300000) return { status: 'blocked', reason: 'Navigation timeout' };
    if (!this.world) {
      this.world = state.world;
      const error = await this.plan(driver, pos);
      if (error) return error;
      this.progress = now;
    }
    let point = this.points[this.index];
    const tolerance = () =>
      this.target.type === 'waypoint' && this.index === this.points.length - 1
        ? (this.target.distance ?? 65)
        : 65;
    while (
      point &&
      distance(pos, point.pos) <= tolerance() &&
      Math.abs(pos[1] - point.pos[1]) < 155
    ) {
      if (this.motor) {
        // A 65 cm waypoint tolerance must not turn a safe two-leg
        // doorway into a diagonal across a wall or an unmeasured drop.
        const next = this.points[this.index + 1];
        const gap = distance(pos, point.pos);
        const reach = next ? distance(pos, next.pos) : 0;
        if (
          gap > 1 &&
          !(await this.passages.clearStep(
            driver,
            Math.atan2(point.pos[0] - pos[0], point.pos[2] - pos[2]),
            gap,
            false,
          ))
        ) {
          this.motor.reason = 'obstructed waypoint';
          break;
        }
        if (
          next &&
          gap > 20 &&
          // A distant endpoint is not itself an obstruction. Test the outgoing
          // corridor to the local horizon. Each subsequent step probes again.
          !(await this.passages.clearStep(
            driver,
            Math.atan2(next.pos[0] - pos[0], next.pos[2] - pos[2]),
            Math.min(350, reach),
            false,
          ))
        ) {
          this.motor.reason = 'approach corner';
          break;
        }
        if (next) this.motor.corners++;
      }
      ++this.index;
      this.passages.advance();
      this.progress = now;
      this.best = Infinity;
      this.rayTurns.clear();
      this.detourUntil = 0;
      point = this.points[this.index];
    }
    let goal = point?.pos;
    if (!goal) {
      if (!this.lastEntity) {
        this.remaining = 0;
        return { status: 'completed', reason: 'Waypoint reached' };
      }
      if (now - this.checked > 150 || this.lastEntity.distance < 250) {
        this.checked = now;
        const fresh = (await driver.request('sense inspect ' + this.target.id)) as Entity;
        if (
          this.target.interact &&
          this.target.id.startsWith('item:') &&
          (fresh.id !== this.target.id ||
            fresh.instance !== this.lastEntity.instance ||
            !canPick(fresh))
        )
          return { status: 'blocked', reason: 'Item unavailable for pickup' };
        this.lastEntity = fresh;
      }
      const object = this.lastEntity;
      if (this.steppingBack) {
        if (now < this.steppingBack) return;
        await driver.hold();
        this.steppingBack = 0;
        this.next = now + 200;
        return;
      }
      goal = object.pos;
      const d = distance(pos, goal);
      this.remaining = Math.max(0, d - 130);
      if (this.target.distance && d <= this.target.distance && Math.abs(pos[1] - goal[1]) < 160)
        return { status: 'completed', reason: 'Following distance reached' };
      // Brake before the target. During the run-to-idle animation the hero
      // still travels forward and can overshoot a small item entirely.
      const close =
        object.type === 'item'
          ? d <= (this.settling ? 155 : 175)
          : object.type === 'npc'
            ? d <= (this.retried ? 165 : 205)
            : object.focused && d <= 142;
      if ((close || d < 110) && Math.abs(pos[1] - goal[1]) < 160) {
        await driver.forward(false);
        if (
          d > 2 &&
          (!this.settling || !object.focused) &&
          (await driver.request('face ' + Math.round(goal[0]) + ' ' + Math.round(goal[2]))) ===
            false
        )
          return;
        if (!this.target.interact) {
          this.remaining = 0;
          return { status: 'completed', reason: 'Entity reached' };
        }
        if (!this.settling) this.settling = now;
        if (
          (object.type === 'npc' || object.type === 'item') &&
          !object.focused &&
          d < 80 &&
          !this.backedOff &&
          now - this.settling > 280
        ) {
          const behind = driver.routes
            ? null
            : ((await driver.request('sense ray 180 135')) as Ray);
          const safe = behind
            ? !behind.hit &&
              behind.floor !== null &&
              pos[1] - behind.floor < 225 &&
              !behind.access?.entering
            : await this.passages.clearStep(
                driver,
                Math.atan2(pos[0] - goal[0], pos[2] - goal[2]),
                135,
                false,
              );
          if (safe) {
            this.backedOff = true;
            await driver.hold('BACK');
            this.steppingBack = now + 340;
            this.settling = 0;
            return;
          }
        }
        // In a crowd, pressing into another actor can keep turning the hero
        // away. Stop, face the intended NPC and give focus a chance to settle.
        if (
          (object.type === 'item' || object.type === 'npc') &&
          !object.focused &&
          d > 120 &&
          now - this.settling > 520 &&
          this.nudges < 3
        ) {
          if (driver.routes) {
            if (
              !(await this.passages.clearStep(
                driver,
                Math.atan2(goal[0] - pos[0], goal[2] - pos[2]),
                95,
                !!this.target.allowPrivate,
              ))
            )
              return { status: 'blocked', reason: 'No safe approach to target' };
          } else {
            const ahead = (await driver.request('sense ray 0 95')) as Ray;
            if (!this.target.allowPrivate && ahead.access?.entering)
              return { status: 'blocked', reason: 'Private room ahead: ' + ahead.access.sector };
            if (ahead.hit || ahead.floor === null || pos[1] - ahead.floor >= 225)
              return { status: 'blocked', reason: 'Wall or unsafe drop ahead' };
          }
          this.nudges++;
          this.settling = 0;
          await driver.forward(true);
          this.next = now + 120;
          return;
        }
        if (
          now - this.settling < (object.type === 'item' ? 300 : 650) ||
          (!object.focused && now - this.settling < 1200)
        )
          return;
        if (!object.focused) return { status: 'blocked', reason: 'Target is not in focus' };
        if (object.type === 'item') {
          if (
            now - this.settling < 900 &&
            hero.animations.some((a) => !a.isFadingOut && /RUNL|SPRINT/.test(a.name))
          )
            return;
          this.count = await this.amount(driver.request);
        }
        const ready = await driver.request('sense ready ' + object.id);
        if (object.type === 'item' && object.placement !== undefined && ready !== true)
          return { status: 'blocked', reason: 'Item readiness unconfirmed' };
        this.remaining = 0;
        await driver.press();
        this.interactionAt = now;
        this.interactionTick = driver.state().frame;
        this.next = now + 125;
        return;
      }
      this.settling = 0;
    } else {
      this.remaining = distance(pos, goal);
      for (let i = this.index + 1; i < this.points.length; i++)
        this.remaining += distance(this.points[i - 1]!.pos, this.points[i]!.pos);
      if (this.lastEntity) this.remaining += distance(this.points.at(-1)!.pos, this.lastEntity.pos);
    }
    const d = distance(pos, goal);
    if (d < this.best - 8) {
      this.best = d;
      this.bestTurnError = Infinity;
      this.progress = now;
    }
    if (driver.routes) {
      const stop = point
        ? tolerance()
        : (this.target.distance ?? (this.lastEntity?.type === 'npc' ? 180 : 120));
      const held = !!driver.forwardHeld?.();
      const decision = await this.passages.steer(driver, {
        pos,
        heading: Math.atan2(goal[0] - pos[0], goal[2] - pos[2]),
        distance: d,
        remaining: this.remaining ?? d,
        stop,
        from: this.points[this.index - 1],
        point,
        end: this.points.at(-1),
        target: this.target.id,
        stalled: now - this.progress > 1400,
        height: d < 5 || (d < 100 && Math.abs(pos[1] - goal[1]) > 210),
        allowPrivate: !!this.target.allowPrivate,
      });
      if (this.motor && held && !driver.forwardHeld?.()) this.motor.stops++;
      if (decision.route) {
        if (this.motor) {
          this.motor.replans++;
          this.motor.reason = 'replan';
        }
        this.points = decision.route;
        this.index = 0;
        this.progress = now;
        this.best = Infinity;
        return;
      }
      if (decision.heading === undefined)
        return { status: 'blocked', reason: decision.reason ?? 'No legal route' };
      if (this.motor) {
        if (decision.detour) {
          if (decision.startedDetour) this.motor.detours++;
          this.motor.reason = 'detour';
        }
        // Releasing held movement can itself advance the engine. A fan
        // from the previous pose cannot authorize a pulse from this one.
        if (state.frame !== driver.state().frame) return;
      }
      if (decision.detour) this.progress = now;
      if (
        driver.continueSteering &&
        point &&
        d >= 200 &&
        !decision.detour &&
        decision.continuityClear
      ) {
        this.steering = await driver.continueSteering(decision.heading);
        if (this.motor && this.steering !== 'legacy') {
          this.motor.reason = this.steering;
          if (this.steering === 'held-turn') {
            this.motor.corrections++;
            this.motor.heldTurns++;
          } else this.motor.stops++;
        }
        if (this.steering === 'blocked')
          return { status: 'blocked', reason: 'Steering safety evidence lost' };
        if (this.steering !== 'legacy') return;
      } else if (driver.continueSteering) this.steering = 'legacy';
      const aligned = await driver.request(
        'face ' +
          Math.round(pos[0] + Math.sin(decision.heading) * 500) +
          ' ' +
          Math.round(pos[2] + Math.cos(decision.heading) * 500),
      );
      if (aligned === false) {
        if (this.motor) {
          this.motor.corrections++;
          if (held && !driver.forwardHeld?.()) this.motor.stops++;
          this.motor.reason = 'turn in place';
          // A normal about-turn can take longer than the walking stall timer.
          // Require a new best heading toward this leg, never just a key pulse.
          const before = hero.direction;
          const after = driver.state().hero.direction;
          if (
            !decision.detour &&
            before &&
            after &&
            Math.hypot(before.x, before.z) > 0.1 &&
            Math.hypot(after.x, after.z) > 0.1
          ) {
            const error = (angle: number) => {
              const delta = decision.heading - angle;
              return Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta)));
            };
            const next = error(Math.atan2(after.x, after.z));
            if (next < Math.min(this.bestTurnError, error(Math.atan2(before.x, before.z))) - 0.01) {
              this.bestTurnError = next;
              this.progress = now;
            }
          }
        }
        return;
      }
      if (this.motor) {
        // face permits a small yaw error. The requested line may be clear
        // while the actual heading leads over the edge or into a door.
        const actual = hero.direction && Math.atan2(hero.direction.x, hero.direction.z);
        if (
          !hero.direction ||
          typeof actual !== 'number' ||
          !Number.isFinite(actual) ||
          Math.hypot(hero.direction.x, hero.direction.z) < 0.1 ||
          (Math.abs(
            Math.atan2(Math.sin(actual - decision.heading), Math.cos(actual - decision.heading)),
          ) > 0.005 &&
            !(await this.passages.clearStep(driver, actual, Math.min(135, d), false)))
        ) {
          this.motor.reason = 'unsafe actual heading';
          return { status: 'blocked', reason: 'Unsafe actual heading' };
        }
        if (!decision.detour) this.motor.reason = 'advance';
      }
      await driver.forward(true);
      return;
    }
    // Protocol 1 bridges without passage scans only support single rays.
    const stalled = now - this.progress > 1400;
    if (d < 5 || (d < 100 && Math.abs(pos[1] - goal[1]) > 210))
      return { status: 'blocked', reason: 'Target height unreachable' };
    const heading = Math.atan2(goal[0] - pos[0], goal[2] - pos[2]);
    const look = async (angle: number) => {
      const a = heading + (angle * Math.PI) / 180;
      await driver.request(
        'face ' +
          Math.round(pos[0] + Math.sin(a) * 500) +
          ' ' +
          Math.round(pos[2] + Math.cos(a) * 500),
      );
    };
    const ahead = Math.round(Math.min(95, d));
    let restricted = '';
    const clear = async (offset: number) => {
      const ray = (await driver.request('sense ray ' + offset + ' ' + ahead)) as Ray;
      if (!this.target.allowPrivate && ray.access?.entering) {
        restricted = ray.access.sector;
        return false;
      }
      return !ray.hit && ray.floor !== null && pos[1] - ray.floor < 225;
    };
    if (now < this.detourUntil) {
      await look(this.detour);
      if (await clear(0)) {
        await driver.forward(true);
        return;
      }
      this.detourUntil = 0;
    }
    await look(0);
    if (stalled || !(await clear(0))) {
      await driver.forward(false);
      const privateAhead = !!restricted;
      const free: number[] = [];
      for (const offset of [30, -30, 60, -60, 90, -90]) {
        if (await clear(offset)) free.push(offset);
      }
      const turn = free.find((a) => !this.rayTurns.has(a));
      if (turn === undefined || this.rayTurns.size >= 3 || privateAhead)
        return {
          status: 'blocked',
          reason: restricted
            ? 'Private room ahead: ' + restricted
            : stalled
              ? 'No progress toward ' + (point?.name ?? this.target.id)
              : 'Wall or unsafe drop ahead',
        };
      this.rayTurns.add(turn);
      this.detour = turn;
      this.detourUntil = now + 300;
      this.progress = now;
      await look(turn);
    }
    await driver.forward(true);
  }
}
