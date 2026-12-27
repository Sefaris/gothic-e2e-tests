import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { bounded, identifier } from '../api/arguments.ts';
import { Decisions } from './decisions.ts';
import { Sequence, checkPlanCombat, parsePlan, retreat } from './sequence.ts';
import { Combat, Escort, Shot } from './combat.ts';
import { RouteMemory, type Route } from './passages.ts';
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
  private readonly routes = new RouteMemory();
  private watching = false;
  private legacyScreen = false;
  private readonly decisions = new Decisions();
  private readonly manualKeys = new Set<string>();
  private checkpointResult: object = { status: 'idle' };

  get checkpointStatus() {
    return this.checkpointResult;
  }
  actionStatus(id?: string) {
    return this.tasks.status(id);
  }

  private async checkpoint(op: 'save' | 'load', slot: number) {
    const started = Date.now();
    const meta = { slot, op, started };
    this.checkpointResult = { ...meta, status: 'pending' };
    try {
      if (op === 'load') {
        this.combat.reset();
        this.routes.clear();
      }
      const result = await this.decisions.checkpoint(
        op,
        slot,
        () => this.snapshot,
        this.request,
        (c) => this.frame(c),
      );
      this.checkpointResult = {
        ...meta,
        status: 'restored' in result && !result.restored ? 'mismatch' : 'completed',
        elapsedMs: Date.now() - started,
        ...result,
      };
      return result;
    } catch (error) {
      this.checkpointResult = {
        ...meta,
        status: 'failed',
        elapsedMs: Date.now() - started,
        reason: message(error),
        restored: false,
        lastObserved: {
          world: this.snapshot.world,
          frame: this.snapshot.frame,
          hp: this.snapshot.hero.hp,
        },
      };
      throw error;
    }
  }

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
      combatWatch: !this.watching ? 'off' : this.watchPause ? 'paused' : 'active',
    };
  }

  async frame(command: string) {
    await this.update((await this.request(command)) as GameState);
    // Older bridges do not expose the modal state. Only input or a load can
    // close the character screen, so do not poll a rejected scan each tick.
    if (/^(key|keydown|load|newgame)\b/.test(command)) this.legacyScreen = false;
  }

  private async update(raw: GameState) {
    if (!raw?.hero || typeof raw.world !== 'string' || !Number.isSafeInteger(raw.frame))
      throw Error('Invalid live game state');
    if (this.snapshot?.world !== raw.world) {
      this.routes.clear();
      this.legacyScreen = false;
    }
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

  private get watchPause() {
    if (this.snapshot.characterScreenOpen || this.legacyScreen) return 'character-screen';
    if (this.snapshot.dialog || this.snapshot.trade) return 'dialog';
    if (this.snapshot.inventoryOpen) return 'inventory';
    if (this.snapshot.menuOpen) return 'menu';
    if (this.snapshot.consoleOpen) return 'console';
    if (this.snapshot.hero.hp <= 0) return 'dead';
    return null;
  }

  private legacyScreenError(error: unknown) {
    return (
      this.snapshot.characterScreenOpen == null &&
      message(error) === 'Close the character screen first'
    );
  }

  private async watch(fresh = false) {
    const reason = this.watchPause;
    if (reason) return { watching: true, paused: true, reason, safe: null };
    try {
      return await this.combat.sample(this.request, fresh);
    } catch (error) {
      if (!this.legacyScreenError(error)) throw error;
      this.legacyScreen = true;
      return { watching: true, paused: true, reason: 'character-screen', safe: null };
    }
  }

  async stop() {
    this.tasks.end('cancelled', 'Stopped', this.snapshot);
    this.following = undefined;
    const held = this.held?.key;
    this.held = undefined;
    this.lastError = null;
    try {
      await this.request('releasekeys');
    } catch (error) {
      // The old status loop accepts individual key releases only.
      if (!this.legacyScreenError(error)) throw error;
      this.legacyScreen = true;
      const keys = new Set(this.manualKeys);
      if (held === 'SHOOT') {
        keys.add('ACTION_FORWARD');
        keys.add('ACTION_USE');
      } else if (held) keys.add('ACTION_' + held);
      for (const key of keys) await this.request('keyup ' + key);
    }
    this.manualKeys.clear();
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
          ...(this.info.passages && { routes: this.routes }),
          state: () => this.snapshot,
          request: this.request,
          forward: (move) => this.hold(move ? 'FORWARD' : undefined),
          hold: (key, combat = false) => this.hold(key, Infinity, combat),
          press: () => this.frame('key ACTION_INTERACT 1'),
        },
        () => !!this.held && !this.held.combat,
      );
      if (this.watching && !this.watchPause) await this.watch();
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
    if (op === 'route' && this.info.passages && words.length === 4) {
      const base = (await query(words.slice(0, 3), this.request, this.snapshot)) as Route;
      const current = await this.routes.apply(this.request, base);
      return this.routes.preview(this.request, current, words[3]!);
    }
    const result = await query(words, this.request, this.snapshot);
    if (op === 'route' && this.info.passages)
      return this.routes.apply(this.request, result as Route);
    if (op === 'observe') return { ...(result as object), actionId: this.tasks.running };
    return result;
  }

  private async show(command: string) {
    if (!this.info.showCommands) return;
    // Do not display polls, JSON plans, console strings, file names or IPC data.
    const short = command.trim().replace(/\s+/g, ' ');
    if (
      !/^(?:press|down|up|mouse|jump|sneak|draw|sheath|weapon|attack|block|move|turn|interact|navigate|follow|stop|cancel|backstep|wait|inventory$|item (?:pick|equip|use)|trade (?:buy|sell|accept|reset|close|offer|request)|checkpoint (?:save|load)|ranged shoot|dialog (?:choose|skip|verify)|skip|await dialog)\b/i.test(
        short,
      )
    )
      return;
    if (this.snapshot.consoleOpen) return;
    const label = short.replace(/ snapshot=\d+$/i, '').replace(/[^a-zA-Z0-9 _:+.=-]/g, '?');
    await this.request('commandcard ' + (label.length > 98 ? label.slice(0, 95) + '...' : label));
  }

  async execute(command: string, queuedAt = performance.now()) {
    const result = await this.dispatch(command, queuedAt);
    await this.show(command);
    return result;
  }

  /** Execute one serialized command. Long operations return before the next game tick. */
  private async dispatch(command: string, queuedAt: number) {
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
    if (op === 'passage' && words.length <= 2) {
      if (!this.info.passages) throw Error('Update GothicTest.dll for passage scans');
      return this.request('sense passage 0 0 ' + (arg ? number(arg, 1500) : 150) + ' 1 0');
    }
    if (op === 'checkpoint' && arg === 'status' && words.length === 2) return this.checkpointStatus;
    if (op === 'checkpoint' && words.length === 3 && ['save', 'load'].includes(arg)) {
      if (!this.info.maneuvers) throw Error('Update GothicTest.dll for Live checkpoints');
      const slot = number(value, 20);
      await this.stop();
      return this.checkpoint(arg === 'save' ? 'save' : 'load', slot);
    }
    if (op === 'sequence' || op === 'escape' || (op === 'combat' && arg === 'retreat')) {
      if (!this.info.maneuvers) throw Error('Update GothicTest.dll for live maneuvers');
      const plan =
        op === 'sequence'
          ? parsePlan(command.trim().slice(8).trim())
          : retreat(words.slice(op === 'combat' ? 2 : 1));
      checkPlanCombat(plan, this.info);
      // Prime the animation baseline before the first tick. An existing stumble
      // is history, not a new stagger caused by this sequence.
      if ((plan.interruptOn || plan.steps.some((s) => s.interruptOn)) && !this.watchPause)
        await this.combat.sample(this.request, true, this.snapshot.frame);
      const sequence = new Sequence(plan, this.combat, this.snapshot.world, queuedAt, {
        decisions: this.decisions,
        checkpoint: (op, slot) => this.checkpoint(op, slot),
        frame: (c) => this.frame(c),
        combatEvents: !!this.info.combatEvents,
        acceptedTick: this.snapshot.frame,
        show: (c) => this.show(c),
      });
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
        return this.watch(true);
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
      const before = this.snapshot;
      await this.hold((op === 'turn' ? 'TURN_' : '') + arg.toUpperCase(), duration);
      this.tasks.start(words.join(' '), this.snapshot, { before });
    } else if (op === 'attack' || op === 'block') {
      const action = combat(words);
      if (this.manualKeys.size) await this.stop();
      this.following = undefined;
      this.lastError = null;
      const before = this.snapshot;
      await this.hold(action.key, action.duration, true);
      this.tasks.start(words.join(' '), this.snapshot, { before });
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
