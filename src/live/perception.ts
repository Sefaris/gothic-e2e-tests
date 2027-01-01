import type { LiveInfo } from './ipc.ts';
import { currentDocument } from './document.ts';
import type { Motion, CombatEvent } from './combat-events.ts';
import type { GameState, Request } from '../api/types.ts';
import { bounded, identifier } from '../api/arguments.ts';

export type Position = [number, number, number];
export interface Entity extends Partial<Motion> {
  id: string;
  type: string;
  name: string;
  instance?: string;
  pos: Position;
  visible: boolean;
  distance: number;
  actions: string[];
  focused: boolean;
  weaponMode?: number;
  bodyState?: number;
  /** Rendered assets only. Unknown style or unavailable asset is null. */
  appearance?: {
    armor: string | null;
    melee: string | null;
    ranged: string | null;
    drawn: string | null;
    style: null;
  };
  /** Display text of an observed NPC, never an instance fallback. */
  displayName?: string | null;
  /** Distinct witnessed NPC IDs with the same label, including this one. */
  sharedDisplayNameCount?: number | null;
  /** A shared label is only a hint. It must not disable interactions. */
  ambientLikely?: boolean | null;
  /** Loose world object, hand, equipment, animation attachment or storage. */
  placement?: 'ground' | 'held' | 'equipped' | 'attached' | 'container' | 'unknown';
  held?: boolean | null;
  attached?: boolean | null;
  ground?: boolean | null;
  available?: boolean;
  /** Assisted-only script ownership marker, not a theft prediction. */
  ownership?: 'restricted' | 'player' | 'unmarked';
  state?: number;
  locked?: boolean;
  occupied?: boolean;
}
/** A bounded count for this Live session and world generation only. */
export class WitnessedNames {
  private readonly names = new Map<string, string>();
  private overflow = false;

  reset() {
    this.names.clear();
    this.overflow = false;
  }

  annotate(entities: Entity[]) {
    // Collect the entire sample before decorating the first matching NPC.
    const observed = (e: Entity) =>
      e.type === 'npc' && e.visible && /^npc:[1-9]\d*$/.test(e.id) && typeof e.name === 'string';
    for (const e of entities) {
      if (!observed(e)) continue;
      if (!e.name.trim()) this.names.delete(e.id);
      else if (this.names.has(e.id) || this.names.size < 1024) this.names.set(e.id, e.name);
      else this.overflow = true;
    }
    if (!entities.some(observed)) return entities;
    const counts = new Map<string, number>();
    for (const name of this.names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
    return entities.map((e) => {
      if (!observed(e)) return e;
      const displayName = e.name.trim() ? e.name : null;
      const count = this.overflow || !displayName ? null : (counts.get(displayName) ?? null);
      return {
        ...e,
        displayName,
        sharedDisplayNameCount: count,
        ambientLikely:
          count !== null && count > 1 && e.actions?.includes('interact ' + e.id) ? true : null,
      };
    });
  }
}

/** Recheck the exact entity and its current pickup offer. Legacy bridges
 * supply only actions. A partial set of new placement facts fails closed. */
export function canPick(e: Entity) {
  if (e.type !== 'item' || !e.visible || !e.instance || !e.actions?.includes('item pick ' + e.id))
    return false;
  if (e.ownership === 'restricted') return false;
  if (
    e.placement === undefined &&
    e.available === undefined &&
    e.ground === undefined &&
    e.held === undefined &&
    e.attached === undefined
  )
    return true;
  return (
    e.placement === 'ground' &&
    e.ground === true &&
    e.available === true &&
    e.held === false &&
    e.attached === false
  );
}

function publicEntities(entities: Entity[], names: WitnessedNames) {
  const rows = names.annotate(entities);
  const hidden = (e: Entity) =>
    e.type === 'item' && (e.available || e.actions?.length > 0) && !canPick(e);
  return rows.some(hidden)
    ? rows.map((e) => (hidden(e) ? { ...e, available: false, actions: [] } : e))
    : rows;
}
export interface Dialog {
  snapshot?: number | null;
  npc: string;
  name: string | null;
  instance: string | null;
  phase: 'choice' | 'trade' | 'ending' | 'speech';
  info: string | null;
  information: string | null;
  condition: string | null;
  speaker: string | null;
  voiceActive: { npc: boolean; hero: boolean };
  line: string | null;
  options: { id: string; label: string; info: string | null; script: string | null }[];
}
export interface Observation {
  tick: number;
  actionId: string | null;
  /** Held movement input. Compare hero.pos across ticks to verify actual travel. */
  moving?: string | null;
  world: string;
  hero: Partial<Motion> & { pos: Position; hp: number; heading: number; weaponMode: number };
  events?: CombatEvent[];
  cursor?: number;
  focus: string | null;
  nearby: Entity[];
  blocked: { forward: boolean; left: boolean; right: boolean };
  dialog: Dialog | null;
}

export function entityId(value: string) {
  if (!/^(npc|item|mob):[1-9]\d{0,9}$/.test(value)) throw Error('Expected an observed entity ID');
  return value;
}

function integer(value: string, max: number, min = 1) {
  if (!/^-?\d+$/.test(value)) throw Error('Expected integer');
  return bounded(Number(value), max, min);
}

function options(words: string[], allowed: string[]) {
  const settings = new Map<string, string>();
  for (const part of words) {
    const pair = /^([a-z]+)=([\w-]+)$/.exec(part);
    if (!pair || !allowed.includes(pair[1]!) || settings.has(pair[1]!))
      throw Error('Invalid or duplicate option: ' + part);
    settings.set(pair[1]!, pair[2]!);
  }
  return settings;
}

export function scan(words: string[]) {
  const nearby = words[0] === 'nearby';
  const kind = nearby ? words[1]?.replace(/s$/, '') : 'all';
  if (!kind || (nearby && !['npc', 'item', 'mob'].includes(kind)))
    throw Error('Expected nearby npc|items|mobs [radius]');
  const positional = nearby && !!words[2] && !words[2].includes('=');
  const args = options(words.slice(nearby ? (positional ? 3 : 2) : 1), [
    'radius',
    'limit',
    'fov',
    'mode',
  ]);
  if (positional && args.has('radius')) throw Error('Duplicate radius');
  const radius = integer(positional ? words[2]! : (args.get('radius') ?? '1500'), 10000);
  const fov = integer(args.get('fov') ?? '120', 360);
  const limit = integer(args.get('limit') ?? '20', 100);
  const mode = args.get('mode') ?? 'visible';
  if (mode !== 'visible' && mode !== 'all') throw Error('Expected mode=visible or mode=all');
  return ['sense scan', kind, radius, fov, limit, mode === 'all' ? 1 : 0].join(' ');
}

/** Check the rate and scan bounds before opening an observation stream. */
export function subscription(command: string) {
  const words = command.trim().toLowerCase().split(/\s+/);
  if (words[0] !== 'observe' || words[1] !== 'subscribe')
    throw Error('Expected observe subscribe [rate=5]');
  const parts = words.slice(2);
  const rates = parts.filter((w) => w.startsWith('rate='));
  if (rates.length > 1) throw Error('Duplicate rate');
  const rate = integer(rates.length ? rates[0]!.slice(5) : '5', 10);
  const query = ['observe', ...parts.filter((w) => !w.startsWith('rate='))];
  scan(query);
  return { query: query.join(' '), interval: 1000 / rate };
}

/** HUD visibility is independent of pause and input ownership. */
export function currentPublicModal(state: GameState, info?: LiveInfo) {
  const panel = state.publicModal;
  if (
    info?.publicModal !== 1 ||
    !panel ||
    !Number.isSafeInteger(panel.tick) ||
    panel.tick < 0 ||
    panel.tick !== state.frame ||
    !Number.isSafeInteger(panel.stateGeneration) ||
    panel.stateGeneration <= 0 ||
    panel.stateGeneration !== state.stateGeneration ||
    (panel.backKey !== null && panel.backKey !== 'esc')
  )
    return null;
  const scoped = panel.backMethod === 'scoped';
  const allowed =
    scoped && info.virtualPointer === 1 && info.policy === 'assisted' && panel.backKey === 'esc';
  return {
    tick: panel.tick,
    stateGeneration: panel.stateGeneration,
    backKey: scoped && !allowed ? null : panel.backKey,
    ...(allowed && { backMethod: 'scoped' as const }),
  };
}

interface HintContext {
  info?: LiveInfo;
  busy?: boolean;
  pending?: boolean;
}

function modalActions(state: GameState, { info, busy, pending }: HintContext) {
  const read = ['get_state'];
  const doc = state.document;
  if (pending || state.hero.hp <= 0 || state.consoleOpen) return read;
  const diagnostic = [...read, ...(info?.liveShot === true ? ['shot'] : []), 'observe'];
  const paused = state.worldView?.paused === true;
  const uncertainDocument = info?.documentModal && (!doc || !currentDocument(doc, state));
  const panel = currentPublicModal(state, info);
  if (panel) {
    if (
      busy ||
      state.menuOpen ||
      state.characterScreenOpen ||
      state.journalScreen ||
      state.inventoryOpen ||
      state.dialog ||
      state.trade ||
      (doc && doc.open !== false) ||
      uncertainDocument
    )
      return diagnostic;
    return panel.backKey === 'esc' ? [...diagnostic, 'press esc'] : diagnostic;
  }
  if (state.menuOpen || state.characterScreenOpen) {
    if (doc?.open || state.dialog || state.trade || state.inventoryOpen) return read;
    if (state.journalScreen) {
      if (
        !state.menuOpen ||
        state.characterScreenOpen ||
        state.journalScreen.name !== 'MENU_LOG' ||
        !state.journalScreen.journal
      )
        return read;
      if (info?.liveJournal) return [...read, 'journal close'];
    }
    return [...read, 'press esc'];
  }
  if (state.journalScreen || uncertainDocument) return paused ? diagnostic : read;
  if (doc && doc.open !== false) {
    if (paused) return diagnostic;
    if (
      info?.policy !== 'assisted' ||
      !info.documentModal ||
      !info.id ||
      busy ||
      state.inventoryOpen ||
      state.dialog ||
      state.trade ||
      !doc.open ||
      !doc.closeable ||
      !doc.top ||
      doc.revision! > 2147483647 ||
      doc.stateGeneration > 2147483647
    )
      return read;
    return [
      ...read,
      `document close revision=${doc.revision} generation=${doc.stateGeneration} session=${info.id}`,
    ];
  }
  if (state.trade) return info?.policy === 'assisted' ? ['trade stock', 'trade close'] : read;
  if (!state.dialog && !state.inventoryOpen && paused) return diagnostic;
}

function actions(view: Observation, state: GameState) {
  const dialog = view.dialog;
  if (dialog) {
    if (
      dialog.phase === 'choice' &&
      dialog.options.length &&
      dialog.options.every((o) => /^choice:\d{1,10}:\d{1,6}$/.test(o.id))
    )
      return dialog.options.map((o) => 'dialog choose ' + o.id);
    if (dialog.phase === 'speech' && dialog.npc && !dialog.options.length)
      return ['dialog state', 'dialog skip', 'dialog skip all'];
    return ['get_state'];
  }
  if (state.dialog) return ['get_state'];
  if (state.inventoryOpen) return ['inventory list', 'inventory'];
  const available = [
    'move forward 250',
    'turn left 250',
    'turn right 250',
    'inventory',
    'jump',
    'stop',
  ];
  if (state.hero.weaponMode)
    available.push('attack', 'attack left', 'attack right', 'block', 'sheath');
  else available.push('draw', ...view.nearby.flatMap((v) => v.actions));
  return available;
}

export async function query(
  words: string[],
  request: Request,
  state: GameState,
  names = new WitnessedNames(),
  context: HintContext = {},
) {
  const [op, arg = '', value = '', extra = ''] = words;
  if (op === 'actions' && words.length === 1) {
    const hints = modalActions(state, context);
    if (hints) return hints;
  }
  if (op === 'observe' || op === 'nearby' || (op === 'actions' && words.length === 1)) {
    const view = (await request(scan(words))) as Observation;
    if (!Array.isArray(view?.nearby) || !Number.isSafeInteger(view.tick) || !view.hero)
      throw Error('Invalid live observation');
    const nearby = publicEntities(view.nearby, names);
    if (op === 'nearby') return nearby;
    if (op === 'actions') return actions({ ...view, nearby }, state);
    return { ...view, nearby };
  }
  if (op === 'inspect' && (words.length === 2 || (words.length === 3 && value === 'mode=all'))) {
    const entity = (await request(
      'sense inspect ' + entityId(arg) + (value ? ' all' : ''),
    )) as Entity;
    return publicEntities([entity], names)[0];
  }
  if (op === 'raycast') {
    const opts = options(words.slice(1), ['direction', 'distance']);
    const name = opts.get('direction') ?? 'forward';
    const angles = new Map([
      ['forward', 0],
      ['left', -90],
      ['right', 90],
      ['back', 180],
    ]);
    const angle = angles.get(name) ?? integer(name, 180, -180);
    return request('sense ray ' + angle + ' ' + integer(opts.get('distance') ?? '500', 10000));
  }
  if (
    op === 'waypoints' &&
    (arg === 'nearby' || arg === 'find') &&
    (words.length === 3 || words.length === 4)
  ) {
    const limit = integer(options(extra ? [extra] : [], ['limit']).get('limit') ?? '20', 100);
    return request(
      (arg === 'nearby'
        ? 'sense nearwp ' + integer(value, 100000)
        : 'sense findwp ' + identifier(value)) +
        ' ' +
        limit,
    );
  }
  if (op === 'route' && arg === 'to' && words.length === 3)
    return request('sense route ' + identifier(value));
  if (op === 'dialog' && arg === 'state' && words.length === 2) return request('sense dialog');
  if (op === 'inventory' && arg === 'list' && words.length === 2) return request('sense inventory');
  if (op === 'journal' && arg === 'active' && words.length === 2) return request('sense journal');
  if (op === 'trade' && arg === 'stock' && words.length === 2) return request('stock');
  throw Error('Invalid live world query');
}
