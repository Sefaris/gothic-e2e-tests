import { createHash } from 'node:crypto';
import type { Request, GameState } from '../api/types.ts';
import type { Position, Entity } from './perception.ts';
import type { Point, Route } from './passages.ts';

type Node = Point & {
  anchor?: boolean;
  connections: string[];
  visible: boolean;
  visited: boolean;
  technical: boolean;
};
type Page = {
  world: string;
  tick: number;
  stateGeneration?: number;
  points: Node[];
  next: number | null;
};
const fairName = /^WP_[0-9A-F]{24}$/;
type Mark = {
  name: string;
  instance?: string;
  pos: Position;
  tick: number;
  waypoint: string | null;
};

function distance(a: Position, b: Position) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
function nearest(rows: Node[], pos: Position) {
  let best: Node | undefined;
  for (const row of rows) if (!best || distance(pos, row.pos) < distance(pos, best.pos)) best = row;
  return best;
}
function validNode(p: Node) {
  return (
    typeof p?.name === 'string' &&
    !!p.name &&
    p.name.length <= 128 &&
    Array.isArray(p.pos) &&
    p.pos.length === 3 &&
    p.pos.every(Number.isFinite) &&
    Array.isArray(p.connections) &&
    p.connections.every((n) => typeof n === 'string') &&
    typeof p.visited === 'boolean'
  );
}

export function pageOptions(words: string[], key = 'offset') {
  const values = new Map<string, number>();
  for (const w of words) {
    const m = /^([a-z]+)=(\d+)$/.exec(w);
    if (!m || ![key, 'limit'].includes(m[1]!) || values.has(m[1]!))
      throw Error('Invalid page option');
    values.set(m[1]!, Number(m[2]));
  }
  const offset = values.get(key) ?? 0,
    limit = values.get('limit') ?? 50;
  if (limit < 1 || limit > 100 || offset > 2147483647) throw Error('Page out of bounds');
  return { offset, limit };
}

// Only the Live client owns discovery. A world load invalidates transient actor IDs.
export class Exploration {
  private nodes = new Map<string, Node>();
  private ids = new Map<number, Node>();
  private contacts = new Map<string, Mark>();
  private world = '';
  private worlds = new Map<string, Map<string, Node>>();
  private profile: string;
  private saved: unknown;
  private sample: Page | undefined;
  private sampleQuery = '';
  private readonly fair: boolean;
  private readonly snapshot: (() => GameState) | undefined;
  get motor() {
    return !!this.snapshot;
  }
  constructor(profile: string, saved?: unknown, fair = false, snapshot?: () => GameState) {
    this.snapshot = fair ? snapshot : undefined;
    this.profile = profile;
    this.saved = saved;
    this.fair = fair;
  }
  enter(world: string) {
    this.contacts.clear();
    this.sample = undefined;
    if (this.world === world) {
      for (const point of this.nodes.values()) point.visible = false;
      return;
    }
    if (this.world) this.worlds.set(this.world, this.nodes);
    this.world = world;
    this.nodes = this.worlds.get(world) ?? new Map<string, Node>();
    this.ids.clear();
    for (const point of this.nodes.values()) {
      point.visible = false;
      this.ids.set(point.node!, point);
    }
    if (this.saved === undefined) return;
    const data = this.saved as { format: string; world: string; profile: string; points: Node[] };
    if (
      (data?.format !== 'gothic-discovery-1' &&
        !(this.fair && data?.format === 'gothic-discovery-2')) ||
      data.world !== world ||
      data.profile !== this.profile ||
      Object.keys(data).some((k) => !['format', 'world', 'profile', 'points'].includes(k)) ||
      !Array.isArray(data.points) ||
      data.points.length > 20000
    )
      throw Error('Wrong discovery map, profile or world');
    this.merge(data.points, false, data.format === 'gothic-discovery-2');
    this.saved = undefined;
  }
  private merge(points: Node[], fresh: boolean, aliased = false, hints: readonly string[] = []) {
    const names = new Set(points.map((p) => p?.name));
    if (names.size !== points.length) throw Error('Duplicate discovery waypoint');
    for (const p of points) {
      if (
        !validNode(p) ||
        (fresh
          ? (p.visible !== true &&
              !(this.motor && p.visible === false && p.anchor === true && !p.visited)) ||
            p.technical !== false ||
            (this.motor && typeof p.anchor !== 'boolean')
          : Object.keys(p).some((k) => !['name', 'pos', 'visited', 'connections'].includes(k))) ||
        p.connections.some((n) => !names.has(n) || n === p.name)
      )
        throw Error('Invalid discovery graph');
      if (aliased && !fairName.test(p.name)) throw Error('Invalid fair waypoint');
    }
    // Replace names before indexing or caching. A filter at output time would
    // still let a client probe script names with "find" and "route to".
    if (this.fair && !aliased) {
      const aliases = new Map<string, string>();
      for (const name of names) {
        const digest = createHash('sha256')
          .update(JSON.stringify([this.profile, this.world, name]))
          .digest('hex');
        aliases.set(name, 'WP_' + digest.slice(0, 24).toUpperCase());
      }
      points = points.map((p) => ({
        name: aliases.get(p.name)!,
        pos: p.pos,
        visible: fresh && p.visible,
        ...(fresh && this.motor && { anchor: p.anchor === true }),
        visited: p.visited,
        technical: false,
        connections: p.connections.map((n) => aliases.get(n)!),
      }));
    }
    for (const p of points) {
      const old = this.nodes.get(p.name);
      if (fresh && !p.visible && (!old || !hints.includes(p.name)))
        throw Error('Unobserved local waypoint');
      if (old && distance(old.pos, p.pos) > 1)
        throw Error('Waypoint position changed. Check the map version');
    }
    // A rejected page must not teach even its valid prefix to the client.
    if (fresh) for (const node of this.nodes.values()) node.visible = false;
    const refreshed = fresh && this.motor ? new Set(points.map((p) => p.name)) : undefined;
    for (const p of points) {
      const old = this.nodes.get(p.name);
      const node = old?.node ?? this.nodes.size + 1;
      const row = {
        name: p.name,
        pos: p.pos,
        // Two freshly observed endpoints supersede an earlier connection.
        // Edges outside the sample remain known, never presumed walkable.
        connections: [
          ...new Set([
            ...(old?.connections ?? []).filter((k) => !refreshed?.has(k)),
            ...p.connections,
          ]),
        ],
        node,
        visible: fresh && p.visible,
        visited: p.visited || !!old?.visited,
        technical: false,
      };
      this.nodes.set(p.name, row);
      this.ids.set(node, row);
    }
    return points;
  }
  export() {
    return {
      format: this.fair ? 'gothic-discovery-2' : 'gothic-discovery-1',
      world: this.world,
      profile: this.profile,
      points: [...this.nodes.values()].map(({ name, pos, visited, connections }) => ({
        name,
        pos,
        visited,
        connections,
      })),
    };
  }
  async local(request: Request, tick: number, radius = 1500, fov = 120) {
    const query = 'sense localwp ' + radius + ' ' + fov;
    const state = this.snapshot?.();
    if (
      this.sample?.tick === tick &&
      this.sampleQuery === query &&
      (!state || this.sample.stateGeneration === state.stateGeneration)
    )
      return this.sample;
    let hints: Node[] = [];
    let suffix = '';
    if (state) {
      const { x, y, z } = state.hero;
      const here: Position = [x, y, z];
      // Only ask to recheck nearby points we already witnessed. The engine
      // may reconnect one just behind us to a new endpoint in the cone.
      hints = [...this.nodes.values()]
        .filter(
          (p) =>
            distance(here, p.pos) <= Math.min(radius, 350) &&
            p.pos.every((v) => Math.abs(v) <= 1000000),
        )
        .sort((a, b) => distance(here, a.pos) - distance(here, b.pos))
        .slice(0, 3);
      suffix = ' ' + (hints.map((p) => p.pos.map(Math.round).join(',')).join(';') || '-');
    }
    const page = (await request(query + suffix)) as Page;
    if (page?.world !== this.world || !Array.isArray(page.points) || page.tick !== tick)
      throw Error('Stale local graph');
    if (
      state &&
      (!state.stateGeneration ||
        page.stateGeneration !== state.stateGeneration ||
        this.snapshot?.().stateGeneration !== state.stateGeneration ||
        this.snapshot?.().frame !== tick ||
        this.snapshot?.().world !== page.world ||
        page.points.length > 128)
    )
      throw Error('Stale local graph generation');
    if (state) {
      const { x, y, z } = state.hero;
      const here: Position = [x, y, z];
      if (
        !here.every(Number.isFinite) ||
        page.points.some(
          (p) =>
            !validNode(p) ||
            distance(here, p.pos) > (p.anchor ? Math.min(radius, 350) : radius) + 1 ||
            (p.anchor && Math.abs(y - p.pos[1]) > 161),
        )
      )
        throw Error('Invalid local waypoint range');
    }
    const points = this.merge(
      page.points,
      true,
      false,
      hints.map((n) => n.name),
    );
    this.sampleQuery = query;
    this.sample = {
      world: this.world,
      tick,
      points,
      next: page.next,
      ...(state && { stateGeneration: state.stateGeneration! }),
    };
    return this.sample;
  }
  // An ID from another launch may already be visible here. Check the local
  // cone once for the whole plan before replacing any input, never the full graph.
  async waypointError(names: string[], request: Request, tick: number) {
    const ids = names.map((name) => name.toUpperCase());
    if (ids.some((id) => !fairName.test(id)))
      return 'Invalid fair waypoint. Copy the full WP_ name from waypoints list local';
    const missing = (id: string) => !this.nodes.has(id);
    if (ids.some(missing)) await this.local(request, tick);
    const unknown = ids.find(missing);
    if (unknown) return 'Unknown fair waypoint ' + unknown + '. Check waypoints list discovered';
    return undefined;
  }
  remember(entities: Entity[], tick: number) {
    for (const e of entities) {
      if (!e.visible || e.type !== 'npc') continue;
      const wp = nearest(this.sample?.tick === tick ? this.sample.points : [], e.pos);
      this.contacts.set(e.id, {
        name: e.name,
        ...(e.instance && { instance: e.instance }),
        pos: e.pos,
        tick,
        waypoint: wp && distance(wp.pos, e.pos) <= 600 ? wp.name : null,
      });
    }
  }
  search(query: string) {
    return [...this.contacts.entries()]
      .filter(([id, p]) => [id, p.name, p.instance].some((x) => x?.toLowerCase().includes(query)))
      .slice(-50)
      .map(([id, m]) => ({ id, lastSeen: m }));
  }
  list(words: string[], local: Page) {
    const { offset, limit } = pageOptions(words.slice(3));
    const scope = words[2];
    if (scope !== 'local' && scope !== 'discovered') throw Error('Expected local or discovered');
    const points = scope === 'local' ? local.points : [...this.nodes.values()];
    const fresh = new Map(local.points.map((n) => [n.name, n]));
    return {
      world: this.world,
      scope,
      tick: local.tick,
      ...(this.motor && { stateGeneration: local.stateGeneration }),
      points: points.slice(offset, offset + limit).map((p) => {
        if (!this.motor) return p;
        const current = fresh.get(p.name);
        const adjacent =
          current?.connections.map((name) => {
            const to = fresh.get(name)!;
            const dx = to.pos[0] - p.pos[0],
              dz = to.pos[2] - p.pos[2];
            return {
              name,
              heading: (Math.atan2(dx, dz) * 180) / Math.PI,
              distance: distance(to.pos, p.pos),
              rise: to.pos[1] - p.pos[1],
            };
          }) ?? [];
        return { ...p, anchor: !!current?.anchor, adjacent };
      }),
      next: offset + limit < points.length ? offset + limit : null,
    };
  }
  find(pattern: string, limit: number, origin: Position, radius = Infinity) {
    return [...this.nodes.values()]
      .filter((p) => p.name.toUpperCase().includes(pattern.toUpperCase()))
      .map((p) => ({ ...p, distance: distance(origin, p.pos) }))
      .filter((p) => p.distance <= radius)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, limit);
  }
  route(state: GameState, target: string | Position, startId?: number, mask = ''): Route {
    const pos: Position = [state.hero.x, state.hero.y, state.hero.z];
    // A sample row only knows this cone. Resolve the visible starting point
    // in the learned graph so its node ID and earlier witnessed edges survive.
    const candidates = (this.sample?.points ?? []).filter((n) => !this.motor || n.anchor);
    const anchor = nearest(candidates, pos);
    const start =
      startId !== undefined ? this.ids.get(startId) : anchor && this.nodes.get(anchor.name);
    let end: Node | undefined;
    if (typeof target !== 'string') end = nearest([...this.nodes.values()], target);
    else if (startId !== undefined) end = this.ids.get(Number(target));
    else if (this.fair) end = this.nodes.get(target.toUpperCase());
    else end = [...this.nodes.values()].find((p) => p.name.toUpperCase() === target.toUpperCase());
    const noRoute = { available: false, points: [], reason: 'No discovered route' };
    if (!start && startId === undefined && typeof target === 'string' && this.fair)
      return {
        ...noRoute,
        reason: this.motor
          ? 'No clear local route anchor within 350 cm'
          : 'No visible waypoint to start the route',
      };
    if (!start || !end) return noRoute;
    const cuts = new Set(mask.split(','));
    const open = new Set([start]),
      cost = new Map([[start, 0]]),
      prev = new Map<Node, Node>();
    const score = (n: Node) => cost.get(n)! + distance(n.pos, end.pos);
    while (open.size) {
      let current: Node | undefined;
      for (const p of open) if (!current || score(p) < score(current)) current = p;
      if (!current) break;
      if (current === end) {
        const points: Point[] = [];
        for (let n: Node | undefined = current; n; n = prev.get(n))
          points.push({ name: n.name, pos: n.pos, node: n.node! });
        return {
          available: true,
          points: points.reverse(),
          length: cost.get(current)! + distance(pos, start.pos),
        };
      }
      open.delete(current);
      for (const key of current.connections) {
        const next = this.nodes.get(key);
        if (
          !next ||
          cuts.has(current.node + ':' + next.node) ||
          cuts.has(next.node + ':' + current.node)
        )
          continue;
        const candidate = cost.get(current)! + distance(current.pos, next.pos);
        if (candidate >= (cost.get(next) ?? Infinity)) continue;
        cost.set(next, candidate);
        prev.set(next, current);
        open.add(next);
      }
    }
    if (this.motor && startId === undefined) {
      // The closest anchor may be an isolated node. Only try another
      // overlapping, body-checked join after the nearest has no path.
      for (const row of candidates
        .filter((n) => n.name !== start.name && n.name !== end.name && n.connections.length > 0)
        .sort((a, b) => distance(pos, a.pos) - distance(pos, b.pos))
        .slice(0, 3)) {
        const id = this.nodes.get(row.name)?.node;
        if (!id) continue;
        const alternative = this.route(state, String(end.node), id, mask);
        if (alternative.available) return alternative;
      }
    }
    return noRoute;
  }
}
