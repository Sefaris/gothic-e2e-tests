import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { bounded, identifier } from '../api/arguments.ts';
import { Decisions } from './decisions.ts';
import { Sequence, parsePlan, retreat } from './sequence.ts';
import { Combat, Escort, Shot } from './combat.ts';
import { LiveTasks } from './tasks.ts';
import { storyQuery } from './story.ts';
import { entityId, query, type Dialog } from './perception.ts';
import { keyboardKey, buttonCode, type MouseButton } from '../api/keys.ts';
import { gameplay } from '../api/character.ts';
import type { GameState, Request } from '../api/types.ts';
import { message } from '../errors.ts';
import { connectLive, sessionName, type LiveInfo } from './ipc.ts';

interface Snapshot extends GameState {
  session: LiveInfo;
  sampledAt: number;
  sync: Record<string, number> | null;
  syncAt: number | null;
}

type Follow = {
  send: Awaited<ReturnType<typeof connectLive>>;
  name: string;
  distance: number;
  next: number;
};

function separation(a: GameState, b: GameState) {
  return Math.hypot(a.hero.x - b.hero.x, a.hero.z - b.hero.z);
}

function number(value: string, max: number, min = 1) {
  if (!/^-?\d+$/.test(value)) throw Error('Expected integer');
  return bounded(Number(value), max, min);
}

const taps = ['jump', 'sneak', 'inventory', 'weapon'];
const gameActions = new Set([...taps, 'draw', 'sheath', 'turn', 'attack', 'block']);

function combat(words: string[]) {
  const [op, dir = ''] = words;
  const directed = op === 'attack' && ['forward', 'left', 'right'].includes(dir);
  const index = directed ? 2 : 1;
  const ms = words[index];
  if (words.length > index + 1 || (ms && !/^\d+$/.test(ms)))
    throw Error('Expected attack [forward|left|right] [ms] or block [ms]');
  if (op === 'block') return { key: 'BLOCK', duration: ms ? number(ms, 60000) : 500 };
  const key = directed && dir !== 'forward' ? 'ATTACK_' + dir.toUpperCase() : 'ATTACK';
  return { key, duration: ms ? number(ms, 60000) : 150 };
}

function input(words: string[]) {
  const [op, arg = '', value = '', dy = ''] = words;
  if (op === 'interact' && words.length === 1) return 'key ACTION_USE 1';
  if (op && words.length === 1 && taps.includes(op)) return 'key ACTION_' + op.toUpperCase() + ' 1';
  if (op === 'press' && words.length === 2) {
    const keys = arg.split('+').map(keyboardKey);
    if (new Set(keys).size !== keys.length) throw Error('Duplicate key');
    const command = 'key ' + keys.join('+') + ' 1';
    if (command.length > 128) throw Error('Key combination exceeds the bridge command limit');
    return command;
  }
  if ((op === 'down' || op === 'up') && words.length === 2)
    return 'key' + op + ' ' + keyboardKey(arg);
  if (op === 'mouse') {
    if (arg === 'move' && words.length === 4)
      return 'mousemove ' + number(value, 32767, -32768) + ' ' + number(dy, 32767, -32768);
    if (words.length === 3) {
      if (arg === 'wheel' && ['up', 'down'].includes(value))
        return 'mousewheel ' + value.toUpperCase();
      const code = buttonCode(value as MouseButton);
      if (arg === 'click') return 'key ' + code + ' 1';
      if (arg === 'down' || arg === 'up') return 'key' + arg + ' ' + code;
    }
  }
  throw Error(
    'Expected get_state, move, turn, draw, sheath, weapon, attack, block, jump, sneak, inventory, interact, follow, compare, press, down, up, mouse, shot, stop or quit',
  );
}

export class LiveControl {
  readonly info: LiveInfo;
  private readonly request: Request;
  private readonly folder: string;
  private readonly symbols: string[];
  private snapshot!: Snapshot;
  private held: { key: string; until: number; combat: boolean } | undefined;
  private following: Follow | undefined;
  private lastError: string | null = null;
  private readonly tasks = new LiveTasks();
  private readonly combat = new Combat();
  private watching = false;
  private readonly decisions = new Decisions();
  private readonly manualKeys = new Set<string>();

  constructor(info: LiveInfo, request: Request, folder: string, symbols: string[]) {
    this.info = info;
    this.request = request;
    this.folder = folder;
    this.symbols = symbols;
  }

  get state() {
    return {
      ...this.snapshot,
      moving: this.held && !this.held.combat ? this.held.key : null,
      action: this.held?.combat ? this.held.key : null,
      actionId: this.tasks.running,
      progress: this.tasks.status(),
      following: this.following?.name ?? null,
      controlError: this.lastError,
    };
  }

  async frame(command: string) {
    await this.update((await this.request(command)) as GameState);
  }

  private async update(raw: GameState) {
    if (!raw?.hero || typeof raw.world !== 'string' || !Number.isSafeInteger(raw.frame))
      throw Error('Invalid live game state');
    const sampledAt = Date.now();
    let sync = this.snapshot?.sync ?? null;
    let syncAt = this.snapshot?.syncAt ?? null;
    if (this.symbols.length && (!syncAt || sampledAt - syncAt >= 250)) {
      sync = {};
      for (const symbol of this.symbols) {
        const value = await this.request('global ' + symbol);
        if (typeof value !== 'number' || !Number.isSafeInteger(value))
          throw Error('Invalid global: ' + symbol);
        sync[symbol] = value;
      }
      syncAt = sampledAt;
    }
    this.info.world = raw.world;
    this.snapshot = { ...gameplay(raw), session: { ...this.info }, sampledAt, sync, syncAt };
  }

  async stop() {
    this.tasks.end('cancelled', 'Stopped', this.snapshot);
    this.following = undefined;
    this.held = undefined;
    this.manualKeys.clear();
    this.lastError = null;
    await this.request('releasekeys');
  }

  // Classic attacks share keys with walking and turning. Release the previous
  // chord first. Repeating an attack must create a new key edge.
  private async hold(key?: string, duration = Infinity, combat = false) {
    if (key === 'SHOOT' && this.held?.key === 'USE') {
      const pressed = await this.request('keydown ACTION_FORWARD');
      this.held.key = 'SHOOT';
      await this.update(pressed as GameState);
      return;
    }
    if (this.held?.key === 'SHOOT') {
      await this.request('releasekeys');
      this.held = undefined;
    }
    // Track acknowledged holds even if a subsequent sync sample fails.
    if (this.held && (this.held.key !== key || combat)) {
      const released = await this.request('keyup ACTION_' + this.held.key);
      this.held = undefined;
      await this.update(released as GameState);
    }
    if (!key) return;
    if (this.held) {
      this.held.until = performance.now() + duration;
      return;
    }
    const pressed = await this.request('keydown ACTION_' + key);
    this.held = { key, until: performance.now() + duration, combat };
    await this.update(pressed as GameState);
  }

  private async steer(follow: Follow) {
    const peer = (await follow.send('get_state', 300)) as Snapshot;
    if (Date.now() - peer.sampledAt > 750) throw Error('Stale target state');
    if (this.info.world !== peer.world) throw Error('Different worlds');
    const distance = separation(this.snapshot, peer);
    if (!Number.isFinite(distance) || peer.hero.hp <= 0 || this.snapshot.hero.hp <= 0)
      throw Error('Invalid or dead player');
    if (distance <= follow.distance) await this.hold();
    else if (this.held || distance > follow.distance + 25) {
      await this.request('face ' + Math.round(peer.hero.x) + ' ' + Math.round(peer.hero.z));
      await this.hold('FORWARD');
    }
    follow.next = performance.now() + 125;
  }

  async tick() {
    try {
      if (this.held && performance.now() >= this.held.until) {
        await this.hold();
        this.tasks.end('completed', 'Input released', this.snapshot);
      }
      await this.tasks.tick(
        {
          state: () => this.snapshot,
          request: this.request,
          forward: (move) => this.hold(move ? 'FORWARD' : undefined),
          hold: (key, combat = false) => this.hold(key, Infinity, combat),
          press: () => this.frame('key ACTION_INTERACT 1'),
        },
        () => !!this.held && !this.held.combat,
      );
      if (this.watching && !this.snapshot.dialog && this.snapshot.hero.hp > 0)
        await this.combat.sample(this.request);
      if (this.following && performance.now() >= this.following.next)
        await this.steer(this.following);
    } catch (error) {
      // Another client may already have released a direction by physical key.
      this.tasks.end('failed', message(error), this.snapshot);
      await this.stop();
      this.lastError = message(error);
    }
  }

  private async world(words: string[]) {
    if (!this.info.perception)
      throw Error('Update GothicTest.dll to 0.1.14 or later for live world commands');
    const [op, arg = '', value = ''] = words;
    const name = words.join(' ');
    if (op === 'navigate' || op === 'interact' || (op === 'item' && arg === 'pick')) {
      const interact = op !== 'navigate';
      const waypoint = op === 'navigate' && arg === 'waypoint';
      if (
        words.length !== (op === 'interact' ? 2 : 3) ||
        (!interact && !waypoint && arg !== 'entity')
      )
        throw Error(
          'Expected navigate waypoint NAME, navigate entity ID, interact ID or item pick ID',
        );
      const id = waypoint ? identifier(value) : entityId(op === 'interact' ? arg : value);
      if (op === 'item' && !id.startsWith('item:')) throw Error('Expected an item ID');
      if (this.snapshot.dialog || this.snapshot.inventoryOpen || this.snapshot.hero.hp <= 0)
        throw Error('Navigation requires active gameplay');
      await this.stop();
      return this.tasks.start(name, this.snapshot, {
        destination: { type: waypoint ? 'waypoint' : 'entity', id, interact },
      });
    }
    if (this.info.maneuvers && name === 'dialog verify')
      return this.decisions.verify(this.snapshot, this.request);
    if (
      this.info.maneuvers &&
      op === 'dialog' &&
      arg === 'choose' &&
      (words.length === 3 || words.length === 4)
    ) {
      if (this.tasks.skipping) await this.stop();
      await this.decisions.choose(value, words[3], this.snapshot, this.request);
      await this.frame('advance 1');
      return this.request('sense dialog');
    }
    if (op === 'dialog' && arg === 'choose' && words.length === 3) {
      if (!/^choice:\d{1,10}:\d{1,6}$/.test(value)) throw Error('Use an ID from dialog state');
      if (this.tasks.skipping) await this.stop();
      await this.request('sense choose ' + value);
      await this.frame('advance 1');
      return this.request('sense dialog');
    }
    if (name === 'dialog skip' || name === 'dialog skip all') {
      const d = (await this.request('sense dialog')) as Dialog | null;
      if (!d?.npc || d.phase === 'choice' || d.phase === 'trade')
        return { skipped: false, dialog: d };
      if (name === 'dialog skip all') {
        await this.stop();
        return this.tasks.start(name, this.snapshot, { speaker: d.npc });
      }
      if (this.tasks.skipping) await this.stop();
      return { skipped: await this.request('sense skip') };
    }
    if (op === 'item' && (arg === 'equip' || arg === 'use') && words.length === 3) {
      const instance = identifier(value);
      await this.request('sense ' + arg + ' ' + instance);
      return { requested: arg, instance };
    }
    if (op === 'trade' && arg !== 'stock') {
      if (!this.snapshot.trade) throw Error('No active trade');
      if (['close', 'accept', 'reset'].includes(arg) && words.length === 2)
        await this.frame(arg + 'trade');
      else if (
        ['buy', 'sell', 'offer', 'request'].includes(arg) &&
        (words.length === 3 || words.length === 4)
      )
        await this.frame(arg + ' ' + identifier(value) + ' ' + number(words[3] ?? '1', 10000));
      else throw Error('Expected trade stock|buy|sell|request|offer|accept|reset|close');
      return this.snapshot.trade ? this.request('stock') : { closed: true };
    }
    const result = await query(words, this.request, this.snapshot);
    if (op === 'observe') return { ...(result as object), actionId: this.tasks.running };
    return result;
  }

  /** Execute one serialized command. Long operations return before the next game tick. */
  async execute(command: string, queuedAt = performance.now()) {
    const raw = command.trim().split(/\s+/);
    const words = raw.map((word) => word.toLowerCase());
    if (words[0] === 'skip') words.unshift('dialog');
    const [op = '', arg = '', value = ''] = words;
    if (
      ['quest_state', 'flag', 'flags', 'snapshot'].includes(op) ||
      (op === 'dialog' && arg === 'inspect') ||
      (op === 'journal' && arg !== 'active')
    ) {
      if (!this.info.perception)
        throw Error('Update GothicTest.dll to 0.1.14 or later for live story queries');
      return storyQuery(raw, this.snapshot, this.request);
    }
    if (op === 'checkpoint' && words.length === 3 && ['save', 'load'].includes(arg)) {
      if (!this.info.maneuvers) throw Error('Update GothicTest.dll for Live checkpoints');
      const slot = number(value, 20);
      await this.stop();
      if (arg === 'load') this.combat.reset();
      return this.decisions.checkpoint(
        arg,
        slot,
        () => this.snapshot,
        this.request,
        (c) => this.frame(c),
      );
    }
    if (op === 'sequence' || op === 'escape' || (op === 'combat' && arg === 'retreat')) {
      if (!this.info.maneuvers) throw Error('Update GothicTest.dll for live maneuvers');
      const plan =
        op === 'sequence'
          ? parsePlan(command.trim().slice(8).trim())
          : retreat(words.slice(op === 'combat' ? 2 : 1));
      const sequence = new Sequence(plan, this.combat, this.snapshot.world, queuedAt);
      await this.stop();
      return this.tasks.start(op === 'sequence' ? 'sequence' : words.join(' '), this.snapshot, {
        operation: sequence,
      });
    }
    if (
      op === 'combat' ||
      op === 'ranged' ||
      op === 'access' ||
      (op === 'follow' && arg.startsWith('npc:'))
    ) {
      if (!this.info.maneuvers) throw Error('Update GothicTest.dll for live maneuvers');
      if (op === 'combat' && arg === 'state' && words.length === 2) {
        this.watching = true;
        return this.combat.sample(this.request, true);
      }
      if (op === 'combat' && arg === 'off' && words.length === 2) {
        this.watching = false;
        this.combat.reset();
        return { watching: false };
      }
      if (op === 'access' && arg === 'state' && words.length === 2)
        return this.request('sense access');
      if (op === 'follow' && words.length <= 3) {
        const follow = new Escort(
          this.combat,
          entityId(arg),
          value ? number(value, 1500, 100) : 250,
        );
        await this.stop();
        return this.tasks.start(words.join(' '), this.snapshot, { operation: follow });
      }
      if (
        op === 'ranged' &&
        ['shoot', 'state'].includes(arg) &&
        words.length === 3 &&
        value.startsWith('npc:')
      ) {
        const id = entityId(value);
        if (arg === 'state') return this.request('sense ranged ' + id);
        await this.stop();
        return this.tasks.start(words.join(' '), this.snapshot, { operation: new Shot(id) });
      }
      throw Error(
        'Expected combat state, access state, ranged shoot|state npc:ID or follow npc:ID [distance]',
      );
    }
    if (op === 'cancel' && words.length === 2) {
      if (this.tasks.running === arg) await this.stop();
      return this.tasks.status(arg);
    }
    if ((op === 'navigation' || op === 'action') && arg === 'status' && words.length <= 3)
      return this.tasks.status(value || undefined);
    if (
      [
        'observe',
        'nearby',
        'inspect',
        'raycast',
        'waypoints',
        'route',
        'navigate',
        'dialog',
        'item',
        'actions',
        'journal',
        'trade',
      ].includes(op) ||
      (op === 'inventory' && words.length > 1) ||
      (op === 'interact' && words.length > 1)
    )
      return this.world(words);
    if (!this.info.gameActions && gameActions.has(op))
      throw Error('Update GothicTest.dll to 0.1.14 or later for live game actions');
    if (op === 'stop' && words.length === 1) await this.stop();
    else if (op === 'shot' && words.length === 1) {
      const file = join(this.folder, randomUUID() + '.png');
      const bytes = await this.request('shot');
      if (!Buffer.isBuffer(bytes)) throw Error('Expected PNG');
      await writeFile(file, bytes, { flag: 'wx' });
      return { file, frame: this.snapshot.frame };
    } else if ((op === 'move' || op === 'turn') && words.length === 3) {
      const dirs = op === 'turn' ? ['left', 'right'] : ['forward', 'back', 'left', 'right'];
      if (!dirs.includes(arg)) throw Error('Expected ' + dirs.join(', '));
      const duration = number(value, 60000);
      if (this.manualKeys.size) await this.stop();
      this.following = undefined;
      this.lastError = null;
      await this.hold((op === 'turn' ? 'TURN_' : '') + arg.toUpperCase(), duration);
      this.tasks.start(words.join(' '), this.snapshot);
    } else if (op === 'attack' || op === 'block') {
      const action = combat(words);
      if (this.manualKeys.size) await this.stop();
      this.following = undefined;
      this.lastError = null;
      await this.hold(action.key, action.duration, true);
      this.tasks.start(words.join(' '), this.snapshot);
    } else if ((op === 'draw' || op === 'sheath') && words.length === 1) {
      const mode = this.snapshot.hero.weaponMode;
      if (mode === null) throw Error('Weapon mode unavailable');
      const drawn = mode !== 0;
      if (drawn !== (op === 'draw')) await this.frame('key ACTION_WEAPON 1');
    } else if (op === 'follow' && (words.length === 2 || words.length === 3)) {
      const name = sessionName(arg);
      if (name === this.info.name) throw Error('Cannot follow self');
      const distance = value ? number(value, 10000, 50) : 200;
      const send = await connectLive(name);
      await this.stop();
      const follow = { name, distance, send, next: 0 };
      await this.steer(follow);
      this.following = follow;
      this.tasks.start(words.join(' '), this.snapshot);
    } else {
      const key = input(words);
      const [edge, code] = key.split(' ');
      if (this.tasks.automating || (edge === 'keydown' && (this.held || this.following)))
        await this.stop();
      await this.frame(key);
      if (edge === 'keydown' && code) {
        this.manualKeys.add(code);
        this.tasks.start(words.join(' '), this.snapshot);
      } else if (
        edge === 'keyup' &&
        code &&
        this.manualKeys.delete(code) &&
        !this.manualKeys.size
      ) {
        this.tasks.end('completed', 'Input released', this.snapshot);
      }
    }
    return this.state;
  }

  async compare(name: string) {
    if (sessionName(name) === this.info.name) throw Error('Cannot compare with self');
    const send = await connectLive(name);
    const other = (await send('get_state', 500)) as Snapshot;
    const local = this.state;
    const sameWorld = local.world === other.world;
    const common = Object.keys(local.sync ?? {}).filter((key) =>
      Object.hasOwn(other.sync ?? {}, key),
    );
    return {
      local,
      other,
      sameWorld,
      distance: sameWorld ? separation(local, other) : null,
      skewMs: Math.abs(local.sampledAt - other.sampledAt),
      syncDifferences: common.length
        ? common.filter((key) => local.sync![key] !== other.sync![key])
        : null,
    };
  }
}
