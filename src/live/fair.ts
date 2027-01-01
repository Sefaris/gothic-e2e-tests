import type { Request, GameState } from '../api/types.ts';
import type { Exploration } from './exploration.ts';
import { visibleContext } from './dialog-context.ts';
import { measuredPassage } from './passages.ts';
import { clearArc, localGeometry, measuredCorridor } from './local-geometry.ts';
import {
  canPick,
  type Dialog,
  type Entity,
  type Observation,
  type Position,
} from './perception.ts';

export const fairPassageLimit = 350;

// LiveInteraction and LiveEvents identify the two actors by script instance.
// Translate their roles while retaining the visible name and conversation IDs.
function role(speaker?: string | null, participant?: string | null) {
  if (!speaker || !participant) return null;
  return speaker === participant ? 'partner' : 'hero';
}

function displayed(d: Dialog | null) {
  return (
    d && {
      ...d,
      instance: null,
      speaker: role(d.speaker, d.instance),
      info: null,
      condition: null,
      information: null,
      options: d.options.map((o) => ({ id: o.id, label: o.label, script: null, info: null })),
    }
  );
}
// Forward only observable NPC fields, even if a future bridge also returns
// classic statistics, internal object IDs or inventory on the same row.
const npcFields = new Set([
  'id',
  'type',
  'name',
  'pos',
  'distance',
  'bearing',
  'visible',
  'focused',
  'actions',
  'hp',
  'hostile',
  'weaponMode',
  'bodyState',
  'fighting',
  'targetingHero',
  'attacking',
  'dead',
  'knockout',
  'moving',
  'routine',
  'staggered',
  'animations',
  'phase',
  'phaseSource',
  'attackId',
  'comboIndex',
  'hitFrame',
  'activeStart',
  'activeEnd',
  'animation',
  'frame',
  'frameCount',
  'targetDistance',
]);
function publicNpc(e: Entity) {
  const row = Object.fromEntries(Object.entries(e).filter(([key]) => npcFields.has(key))) as Entity;
  if (e.appearance) {
    const visual = (name: unknown) => (typeof name === 'string' && name.trim() ? name : null);
    const { armor, melee, ranged, drawn } = e.appearance;
    row.appearance = {
      armor: visual(armor),
      melee: visual(melee),
      ranged: visual(ranged),
      drawn: visual(drawn),
      style: null,
    };
  }
  return row;
}
export function fairCommand(words: string[]) {
  const [op, arg = ''] = words;
  if (
    ['flags', 'flag', 'quest_state', 'snapshot', 'access', 'compare'].includes(op!) ||
    (op === 'follow' && !arg.startsWith('npc:')) ||
    (op === 'waypoints' && words[2] === 'all') ||
    (op === 'dialog' && arg === 'inspect') ||
    (op === 'dialog' && arg === 'choose' && !words[2]?.startsWith('choice:')) ||
    (op === 'await' && arg === 'dialog' && words.length > 3) ||
    (op === 'inventory' && arg === 'select') ||
    (op === 'item' && ['equip', 'use'].includes(arg)) ||
    op === 'trade' ||
    op === 'mob' ||
    op === 'document' ||
    op === 'virtualmouse' ||
    op === 'testfixture' ||
    (['press', 'down', 'up'].includes(op!) &&
      !arg
        .split('+')
        .every((k) =>
          /^(?:up|down|left|right|enter|esc|space|ctrl|shift|alt|tab|b|l|escape|[0-9])$/.test(k),
        ))
  ) {
    throw Error('Requires assisted Live');
  }
  if (
    ['observe', 'nearby', 'inspect'].includes(op!) &&
    words.some((w) => w === 'mode=all' || (w.startsWith('fov=') && Number(w.slice(4)) > 120))
  )
    throw Error('Forward observation required');
}

// One boundary for CLI, subscriptions, navigation, combat watch and nested plans.
// Never request a full route and then try to redact its points.
export function fairRequest(
  raw: Request,
  map: Exploration,
  state: () => GameState,
  turn: (key: string) => Promise<void>,
): Request {
  async function observe(
    kind: string,
    radius: number,
    fov: number,
    count: number,
    discover = true,
  ) {
    radius = Math.min(radius, 1500);
    fov = Math.min(fov, 120);
    const view = (await raw(
      ['sense forward', kind, radius, fov, count, 0].join(' '),
    )) as Observation;
    if (view.world !== state().world || view.tick !== state().frame)
      throw Error('Stale observation');
    const nearby = view.nearby.filter((e) => e.visible && e.distance <= radius);
    const ids = new Set(nearby.map((e) => e.id));
    const known = (id: unknown) => id === 'hero' || (typeof id === 'string' && ids.has(id));
    const visible = nearby.map((e) => {
      const v = e as typeof e & { enemy?: string; target?: string };
      // Do not seed contact memory or hints with an NPC's script identity.
      // A restricted item can be unavailable without exposing its owner.
      const observed = e.type === 'npc' ? publicNpc(e) : { ...e };
      if (e.type === 'item') {
        if (!canPick(e)) {
          observed.actions = [];
          observed.available = false;
        }
        delete observed.ownership;
      }
      return {
        ...observed,
        aiState: undefined,
        enemy: known(v.enemy) ? v.enemy : null,
        target: known(v.target) ? v.target! : null,
        ...(!known(v.target) && { targetDistance: null }),
      };
    });
    if (discover && (kind === 'all' || visible.some((e) => e.type === 'npc')))
      await map.local(raw, view.tick, radius, fov);
    // Remember only witnessed actors. The compact watch does not attach
    // a waypoint unless an observation exists for the very same tick.
    map.remember(visible, view.tick);
    return {
      ...view,
      hero: { ...view.hero, aiState: undefined },
      nearby: visible,
      focus: known(view.focus) ? view.focus : null,
      dialog: displayed(view.dialog),
      events:
        view.cursor !== undefined
          ? view.events
          : (view.events?.filter((e) => known(e.source) && known(e.target)) ?? []),
    };
  }
  return async (command) => {
    const [prefix, op = '', a = '', b = '', c = '', d = '', flag = ''] = command.split(' ');
    if (prefix === 'face') {
      // A single short turn per tick keeps stop/cancel responsive. Recheck
      // alignment from the actual actor before moving or aiming.
      const hero = state().hero;
      if (!hero.direction || !Number.isFinite(+op) || !Number.isFinite(+a))
        throw Error('Direction unavailable');
      const delta =
        Math.atan2(+op - hero.x, +a - hero.z) - Math.atan2(hero.direction.x, hero.direction.z);
      const angle = Math.atan2(Math.sin(delta), Math.cos(delta));
      if (Math.abs(angle) < 0.14) return true;
      await turn(angle > 0 ? 'ACTION_TURN_RIGHT' : 'ACTION_TURN_LEFT');
      return false;
    }
    if (prefix !== 'sense') {
      // Only player input, screenshots, normal saves/loads and the host clock.
      if (
        !/^(?:key|keydown|keyup|releasekeys|mousemove|mousewheel|advance|shot|commandcard|overlay|saveslots|newgame|load)$/.test(
          prefix!,
        )
      )
        throw Error('Requires assisted Live');
      return raw(command);
    }
    // A watch refresh needs one forward scan, without a second WayNet request.
    if (command === 'sense watch') return observe('npc', 1500, 120, 100, false);
    if (op === 'scan') {
      if (flag !== '0') throw Error('Forward observation required');
      return observe(a, +b, +c, +d);
    }
    if (['inspect', 'approach', 'ready', 'ranged'].includes(op)) {
      const view = await observe('all', 1500, 120, 100);
      const e = view.nearby.find((v) => v.id === a);
      if (!e) throw Error('Entity is not visible');
      if (op === 'inspect') return e;
      if (op === 'ready' && e.type === 'item' && !canPick(e))
        throw Error('Item unavailable for pickup');
      if (op !== 'approach') return raw(command);
      return map.route(state(), e.pos);
    }
    if (['route', 'replan', 'nearwp', 'findwp'].includes(op)) {
      const s = state(),
        origin: Position = [s.hero.x, s.hero.y, s.hero.z];
      if (op === 'route') {
        const reason = await map.waypointError([a], raw, s.frame);
        if (reason) return { available: false, points: [], reason };
      }
      await map.local(raw, s.frame);
      if (op === 'route') return map.route(s, a);
      if (op === 'replan') return map.route(s, b, +a, c);
      return op === 'nearwp' ? map.find('', +b, origin, +a) : map.find(a, +b, origin);
    }
    if (op === 'ray') {
      if (Math.abs(+a) > 60 || +b > 600) throw Error('Use a forward ray within 600 units');
      return { ...((await raw(command)) as object), access: null };
    }
    if (map.motor && op === 'geometry') return localGeometry(raw, state, +a);
    if (map.motor && op === 'arc') return clearArc(raw, state, +a);
    if (op === 'passage') {
      if (map.motor)
        return measuredCorridor(raw, state, +a, +b, Math.min(+c, fairPassageLimit), +d);
      const sample = measuredPassage(
        await raw(['sense passage', a, b, Math.min(+c, fairPassageLimit), d, '0'].join(' ')),
      );
      return {
        ...sample,
        directions: sample.directions.map(({ angle, obstacle: o }) => ({
          angle,
          obstacle: o && {
            kind: o.kind === 'npc' ? 'solid' : o.kind,
            point: o.point,
            distance: o.distance,
            rise: o.rise,
          },
        })),
      };
    }
    if (op === 'barrier') return null;
    if (command === 'sense context') return visibleContext(await raw(command));
    if (op === 'dialog') return displayed((await raw(command)) as Dialog | null);
    if (op === 'history') {
      const page = (await raw(command)) as {
        events: {
          seq: number;
          type: string;
          participant?: string;
          speaker?: string;
          id?: string | null;
          choice?: { id: string; label: string };
        }[];
      };
      return {
        ...page,
        events: page.events.map((e) => ({
          ...e,
          ...(e.participant && { participant: 'partner' }),
          ...(e.speaker && { speaker: role(e.speaker, e.participant) }),
          // A voice resource name can contain a quest or actor symbol.
          ...(e.type === 'line' && e.id && { id: 'line:' + e.seq }),
          ...(e.choice && { choice: { id: e.choice.id, label: e.choice.label } }),
        })),
      };
    }
    if (
      [
        'loot',
        'spell',
        'inventory',
        'cursor',
        'journal',
        'skip',
        'choose',
        'interacting',
        'checkpoint',
      ].includes(op)
    )
      return raw(command);
    throw Error('Requires assisted Live');
  };
}
