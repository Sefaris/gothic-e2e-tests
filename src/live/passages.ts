import type { Request } from '../api/types.ts';
import type { Position } from './perception.ts';
import type { Driver } from './navigation.ts';

export interface Point {
  name: string;
  pos: Position;
  node?: number;
}
export interface Route {
  length?: number;
  available: boolean;
  points: Point[];
  reason?: string;
  navigation?: Incident;
}
type Barrier = {
  kind: string;
  id?: string | null;
  state?: number;
  locked?: boolean;
  occupied?: boolean;
};
type Obstacle = Barrier & {
  distance: number;
  point: Position;
  rise?: number;
  access?: { sector: string };
};
type Scan = {
  directions: { angle: number; obstacle: Obstacle | null }[];
};

// An explicit null means clear. A missing row or field is no measurement.
export function measuredPassage(sample: unknown) {
  const scan = sample as Scan;
  if (
    !Array.isArray(scan?.directions) ||
    scan.directions[0]?.angle !== 0 ||
    scan.directions.some(
      (row) => !Number.isFinite(row?.angle) || (row.obstacle !== null && !row.obstacle?.kind),
    )
  )
    throw Error('Missing passage measurement');
  return scan;
}

type Cut = {
  a: number;
  b: number;
  until: number;
  obstacle: Obstacle | null;
  incident: Incident | undefined;
};
type Incident = {
  edge: { from: string | null; to: string };
  position: Position;
  collision: Position | null;
  obstacle: Obstacle | null;
  reason: string;
  distanceToGoal: number;
  availableDirections: number[];
  attempts: number[];
  alternativeRoute: string[] | null;
};
function sameEdge(c: Cut, a?: number, b?: number) {
  return (c.a === a && c.b === b) || (c.a === b && c.b === a);
}
function barrierChanged(a: Barrier, b: Barrier | null) {
  return (
    b !== null &&
    (a.kind !== b.kind || a.state !== b.state || a.locked !== b.locked || a.occupied !== b.occupied)
  );
}

// Shared by navigation, sequence steps and NPC following within one loaded world.
export class RouteMemory {
  private cuts: Cut[] = [];
  clear() {
    this.cuts = [];
  }
  private async refresh(request: Request) {
    const active: Cut[] = [];
    for (const cut of this.cuts) {
      if (performance.now() >= cut.until) continue;
      const o = cut.obstacle;
      if (o?.id && /^(mob|gate):[1-9]\d*$/.test(o.id)) {
        const current = (await request('sense barrier ' + o.id)) as Barrier | null;
        if (barrierChanged(o, current)) continue;
      }
      active.push(cut);
    }
    this.cuts = active;
  }
  private async alternate(request: Request, start: number, end: number) {
    const mask = this.cuts.map(({ a, b }) => a + ':' + b).join(',');
    const route = (await request('sense replan ' + start + ' ' + end + ' ' + mask)) as Route;
    if (
      route.available &&
      (!route.points.length ||
        route.points[0]?.node !== start ||
        route.points.at(-1)?.node !== end ||
        this.crossesCut(route))
    ) {
      throw Error('Invalid alternative WayNet route');
    }
    return route;
  }
  private crossesCut(route: Route) {
    return route.points.some(
      (p, i) => i > 0 && this.cuts.some((c) => sameEdge(c, route.points[i - 1]?.node, p.node)),
    );
  }
  private view(allowPrivate: boolean) {
    const copy = new RouteMemory();
    copy.cuts = this.cuts.filter((c) => !allowPrivate || c.obstacle?.kind !== 'private');
    return copy;
  }
  async apply(request: Request, route: Route, allowPrivate = false) {
    if (!route.available || !this.cuts.length) return route;
    await this.refresh(request);
    const view = this.view(allowPrivate);
    const blocked = view.cuts.find((c) =>
      route.points.some((p, i) => i > 0 && sameEdge(c, route.points[i - 1]?.node, p.node)),
    );
    if (!blocked) return route;
    const rerouted = await view.alternate(
      request,
      route.points[0]!.node!,
      route.points.at(-1)!.node!,
    );
    if (blocked.incident)
      rerouted.navigation = {
        ...blocked.incident,
        alternativeRoute: rerouted.available ? rerouted.points.map((p) => p.name) : null,
      };
    return rerouted;
  }
  async preview(request: Request, route: Route, edge: string) {
    const names = /^avoid=([a-z0-9_]+):([a-z0-9_]+)$/i.exec(edge);
    if (!names) throw Error('Expected avoid=FROM:TO');
    const a = names[1]!.toUpperCase(),
      b = names[2]!.toUpperCase();
    const i = route.points.findIndex((p, i) => {
      const previous = route.points[i - 1]?.name.toUpperCase();
      return (
        (p.name.toUpperCase() === b && previous === a) ||
        (p.name.toUpperCase() === a && previous === b)
      );
    });
    if (i < 1) throw Error('Edge is not on the current route');
    const copy = new RouteMemory();
    copy.cuts = [...this.cuts];
    if (copy.cuts.length >= 6) throw Error('Too many blocked edges for preview');
    return copy.avoid(request, route.points[i - 1]!, route.points[i]!, route.points.at(-1)!, {
      origin: route.points[0]!,
    });
  }
  async avoid(
    request: Request,
    from: Point,
    to: Point,
    end: Point,
    options: { origin?: Point; incident?: Incident; allowPrivate?: boolean },
  ) {
    const { origin = from, incident, allowPrivate = false } = options;
    const obstacle = incident?.obstacle ?? null;
    const a = from.node,
      b = to.node;
    if (!a || !b || !end.node || !origin.node || a === b) return;
    await this.refresh(request);
    if (this.cuts.some((c) => sameEdge(c, a, b))) return;
    if (this.cuts.length >= 6) this.cuts.shift();
    this.cuts.push({
      a,
      b,
      until: performance.now() + (obstacle?.kind === 'npc' ? 3500 : 30000),
      obstacle,
      incident,
    });
    return this.view(allowPrivate).alternate(request, origin.node, end.node);
  }
}

export function passage(heading: number, distance: number, fan: boolean, allowPrivate: boolean) {
  const x = Math.round(Math.sin(heading) * 1000);
  const z = Math.round(Math.cos(heading) * 1000);
  return [
    'sense passage',
    x,
    z,
    Math.max(1, Math.min(1500, Math.ceil(distance))),
    Number(fan),
    Number(allowPrivate),
  ].join(' ');
}

type Context = {
  pos: Position;
  heading: number;
  distance: number;
  remaining: number;
  stop: number;
  from: Point | undefined;
  point: Point | undefined;
  end: Point | undefined;
  target: string;
  stalled: boolean;
  height: boolean;
  allowPrivate: boolean;
};
export class PassageController {
  private tried: number[] = [];
  private turn: { heading: number; since: number; origin: Position } | undefined;
  private first = true;
  private last: Incident | undefined;
  private diversions: Incident[] = [];
  get details() {
    return this.last ? { navigation: this.last, diversions: this.diversions } : {};
  }
  async clearStep(driver: Driver, heading: number, length: number, allowPrivate: boolean) {
    const result = (await driver.request(passage(heading, length, false, allowPrivate))) as Scan;
    return result?.directions?.[0]?.obstacle === null;
  }
  remember(route: Route) {
    if (route.navigation) this.last = route.navigation;
  }
  advance() {
    this.tried = [];
    this.turn = undefined;
    this.first = true;
  }
  async steer(driver: Driver, ctx: Context) {
    const { pos, heading, distance, stalled, height, allowPrivate, point, from, end } = ctx;
    const now = performance.now();
    const scan = async (angle: number, length: number, fan = false) => {
      return measuredPassage(await driver.request(passage(angle, length, fan, allowPrivate)))
        .directions;
    };
    if (this.turn) {
      const { heading: angle, origin, since } = this.turn;
      if (
        now - since < 360 &&
        Math.hypot(pos[0] - origin[0], pos[2] - origin[2]) < 75 &&
        !(await scan(angle, 100))[0]!.obstacle
      )
        return { heading: angle, detour: true };
      this.turn = undefined;
      this.first = true;
    }
    const length = point && ctx.stop <= 65 ? distance : Math.max(1, distance - ctx.stop + 20);
    const reach = Math.min(length, 135);
    const directions = await scan(heading, this.first ? length : reach, stalled || height);
    this.first = false;
    const obstacle = directions[0]!.obstacle;
    const hard =
      obstacle &&
      (obstacle.kind === 'private' ||
        obstacle.kind === 'closed-gate' ||
        (obstacle.kind === 'door' && obstacle.locked));
    if (!height && !stalled && (!obstacle || (obstacle.distance > reach && !hard)))
      return { heading, detour: false, continuityClear: obstacle === null && reach >= 130 };
    await driver.forward(false);
    const fan = directions.length > 1 ? directions : await scan(heading, reach, true);
    const availableDirections = fan
      .filter((s) => s.angle !== 0 && s.obstacle === null)
      .map((s) => s.angle);
    const reason = obstacle
      ? obstacle.kind === 'private'
        ? obstacle.access?.sector
          ? 'Private room ahead: ' + obstacle.access.sector
          : 'Private room ahead'
        : 'Blocked by ' + obstacle.kind
      : height
        ? 'Target height unreachable'
        : 'No progress toward ' + (point?.name ?? ctx.target);
    const incident: Incident = {
      edge: { from: from?.name ?? null, to: point?.name ?? ctx.target },
      position: pos,
      collision: obstacle?.point ?? null,
      obstacle,
      reason,
      distanceToGoal: ctx.remaining,
      availableDirections,
      attempts: [...this.tried],
      alternativeRoute: null,
    };
    this.last = incident;
    const angle = availableDirections.find((a) => !this.tried.includes(a));
    if (!hard && !height && angle !== undefined && this.tried.length < 3) {
      this.tried.push(angle);
      incident.attempts = [...this.tried];
      this.turn = {
        heading: heading + (angle * Math.PI) / 180,
        since: performance.now(),
        origin: pos,
      };
      return { heading: this.turn.heading, detour: true, startedDetour: true };
    }
    if (from && point && end && this.diversions.length < 4) {
      const alternative = await driver.routes?.avoid(driver.request, from, point, end, {
        incident,
        allowPrivate,
      });
      if (alternative?.available && alternative.points.length > 1) {
        incident.alternativeRoute = alternative.points.map((p) => p.name);
        this.diversions.push(incident);
        this.advance();
        return { route: alternative.points };
      }
    }
    return { reason };
  }
}
