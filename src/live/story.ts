import type { GameState, Request } from '../api/types.ts';
import { identifier } from '../api/arguments.ts';
import { entityId, type Dialog, type Observation } from './perception.ts';

type Flag = number | string | null;
type Flags = Record<string, Flag>;
type Choice = {
  npc: string;
  id: string;
  label: string;
  info: string | null;
  script: string | null;
};
interface Story {
  tick: number;
  guild: number;
  lastChoice: Choice | null;
  dialog: Dialog | null;
}

// Optional script conventions only. The caller interprets guild constants,
// difficulty combinations and path conditions using the installed mod's data.
const paths = ['CHOOSE_WAY', 'RavenAway'];
const specialties = [
  'RX_IsNTwoWay',
  'RX_IsDarkWayWarrior',
  'RX_IsDHWay',
  'RX_NecroSummonWay',
  'RX_IsScoutWay',
  'RX_IsVampWay',
  'RX_VampireWayType',
  'RX_IsAdanosWarriorWay',
  'RX_IsShamanWay',
  'RX_IsDruidWay',
];
const modes = ['RX_FMODE', 'IsFullSnc', 'IsOldSnc'];
const difficulty = [
  'RealMode[2]',
  'RX_Nightmare',
  'RX_Nightmare_New',
  'RX_NightmareArena',
  'RX_RoadOfTrialsActiveValue',
];
const defaults = ['Kapitel', 'Player_IsApprentice', ...paths];
const fields = ['hero', 'nearby', 'dialog', 'quests', 'flags'];

function validate(names: string[]) {
  if (!names.length || names.length > 24) throw Error('Expected 1–24 flag names');
  const seen = new Set<string>();
  for (const name of names) {
    const match = /^([a-z0-9_]{1,96})(?:\[(0|[1-9]\d{0,3})\])?$/i.exec(name);
    if (!match || Number(match[2] ?? 0) > 4094) throw Error('Invalid flag name');
    if (seen.has(name.toUpperCase())) throw Error('Duplicate flag');
    seen.add(name.toUpperCase());
  }
}

// A Live owner runs the whole job between two advances. Split only at flag
// boundaries to stay compatible with protocol 1's 128-byte request limit.
async function flags(names: string[], request: Request): Promise<Flags> {
  validate(names);
  const values: Flag[] = [];
  for (let i = 0; i < names.length;) {
    let batch = 'sense flags ' + names[i++]!.toUpperCase();
    let count = 1;
    while (i < names.length && batch.length + 1 + names[i]!.length <= 128) {
      batch += ',' + names[i++]!.toUpperCase();
      count++;
    }
    const result = await request(batch);
    if (
      !Array.isArray(result) ||
      result.length !== count ||
      !result.every(
        (v) => v === null || Number.isFinite(v) || (typeof v === 'string' && v.length <= 1024),
      )
    )
      throw Error('Invalid flag response');
    values.push(...result);
  }
  return Object.fromEntries(names.map((name, i) => [name, values[i]!]));
}

function group(values: Flags, names: string[]) {
  if (!names.some((name) => values[name] != null)) return null;
  return Object.fromEntries(names.map((name) => [name, values[name]]));
}

async function story(state: GameState, request: Request) {
  const result = (await request('sense story')) as Story;
  if (result?.tick !== state.frame) throw Error('Story frame changed');
  return result;
}

async function snapshot(args: string[], state: GameState, request: Request) {
  let selected: string[] | undefined;
  let names: string[] | undefined;
  for (const arg of args) {
    if (/^fields=/i.test(arg) && !selected) selected = arg.slice(7).toLowerCase().split(',');
    else if (/^flags=/i.test(arg) && !names) names = arg.slice(6).split(',');
    else throw Error('Expected snapshot fields=hero,nearby,dialog,quests,flags [flags=NAME,NAME]');
  }
  selected ??= fields;
  if (
    selected.some((field) => !fields.includes(field)) ||
    new Set(selected).size !== selected.length
  )
    throw Error('Invalid or duplicate snapshot field');
  if (names && !selected.includes('flags')) throw Error('Include flags in fields');
  if (names) validate(names);
  const data: Record<string, unknown> = {
    tick: state.frame,
    world: state.world,
    sampledAt: Date.now(),
  };
  if (selected.includes('hero')) {
    const { x, y, z, hp, maxHp, guild, level, weaponMode, direction, animations } = state.hero;
    data.hero = { pos: [x, y, z], hp, maxHp, guild, level, weaponMode, direction, animations };
  }
  const view = selected.includes('nearby')
    ? ((await request('sense scan all 1500 120 20 0')) as Observation)
    : undefined;
  if (selected.includes('nearby')) {
    if (view?.tick !== state.frame || view.world !== state.world || !Array.isArray(view.nearby))
      throw Error('Observation frame changed');
    data.nearby = view.nearby;
    data.focus = view.focus;
    data.blocked = view.blocked;
  }
  if (selected.includes('dialog')) {
    const current = await story(state, request);
    data.dialog = current.dialog;
    data.lastChoice = current.lastChoice;
  }
  if (selected.includes('quests')) data.quests = await request('sense journal');
  if (selected.includes('flags')) data.flags = await flags(names ?? defaults, request);
  return data;
}

/** Query a single game tick. Never forward a client-supplied bridge command. */
export async function storyQuery(words: string[], state: GameState, request: Request) {
  const [op = '', sub = '', id = ''] = words.map((word) => word.toLowerCase());
  if (op === 'flag' || op === 'flags') {
    if (sub !== 'get' || (op === 'flag' && words.length !== 3))
      throw Error('Expected flag get SYMBOL or flags get SYMBOL ...');
    const data = await flags(words.slice(2), request);
    return op === 'flag' ? data[words[2]!] : data;
  }
  if (op === 'snapshot') return snapshot(words.slice(1), state, request);
  if (op === 'quest_state' && words.length === 1) {
    const current = await story(state, request);
    const values = await flags([...defaults, ...specialties, ...modes, ...difficulty], request);
    const d = current.dialog;
    return {
      tick: current.tick,
      world: state.world,
      sampledAt: Date.now(),
      chapter: values.Kapitel,
      guild: current.guild,
      displayGuild: state.hero.guild,
      specialization: group(values, specialties),
      pathFlags: group(values, paths),
      master: values.Player_IsApprentice,
      mode: group(values, modes),
      difficulty: group(values, difficulty),
      quests: await request('sense journal'),
      dialog: d,
      lastChoice: current.lastChoice,
      activeScripts: {
        info: d?.info ?? null,
        information: d?.information ?? null,
        choices: d?.options.flatMap((o) => (o.script ? [o.script] : [])) ?? [],
      },
    };
  }
  if (op === 'dialog' && sub === 'inspect' && words.length === 3) {
    if (!entityId(id).startsWith('npc:')) throw Error('Expected NPC ID');
    const data = (await request('sense infos ' + id)) as {
      npc: string;
      dialog: Dialog | null;
      records: unknown;
      lastChoice: Choice | null;
    };
    if (data?.npc !== id || !data.records) throw Error('Invalid dialogue inspection');
    return { ...data, status: data.dialog?.phase ?? 'inactive' };
  }
  if (op === 'journal') {
    if (sub === 'list' && words.length === 2) return request('sense journal all');
    if (sub === 'inspect' && words.length === 3)
      return request('sense journal ' + (/^quest:[1-9]\d{0,9}$/.test(id) ? id : identifier(id)));
  }
  throw Error('Invalid Live story query');
}
