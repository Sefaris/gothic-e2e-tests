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
  state?: number;
  locked?: boolean;
  occupied?: boolean;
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

function actions(view: Observation, state: GameState) {
  if (state.hero.hp <= 0) return ['get_state'];
  const dialog = view.dialog;
  if (dialog?.phase === 'trade') return ['trade stock', 'trade close'];
  if (dialog)
    return dialog.options.length
      ? dialog.options.map((o) => 'dialog choose ' + o.id)
      : ['dialog state', 'dialog skip', 'dialog skip all'];
  if (state.inventoryOpen) return ['inventory list', 'inventory'];
  if (state.consoleOpen) return ['get_state', 'stop'];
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

export async function query(words: string[], request: Request, state: GameState) {
  const [op, arg = '', value = '', extra = ''] = words;
  if (op === 'observe' || op === 'nearby' || (op === 'actions' && words.length === 1)) {
    const view = (await request(scan(words))) as Observation;
    if (!Array.isArray(view?.nearby) || !Number.isSafeInteger(view.tick) || !view.hero)
      throw Error('Invalid live observation');
    if (op === 'nearby') return view.nearby;
    if (op === 'actions') return actions(view, state);
    return view;
  }
  if (op === 'inspect' && (words.length === 2 || (words.length === 3 && value === 'mode=all')))
    return request('sense inspect ' + entityId(arg) + (value ? ' all' : ''));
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
