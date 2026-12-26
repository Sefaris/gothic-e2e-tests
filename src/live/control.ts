import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { bounded } from '../api/arguments.ts';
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

function input(words: string[]) {
  const [op, arg = '', value = '', dy = ''] = words;
  if (op === 'interact' && words.length === 1) return 'key ACTION_USE 1';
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
    'Expected get_state, move, interact, follow, compare, press, down, up, mouse, shot, stop or quit',
  );
}

export class LiveControl {
  readonly info: LiveInfo;
  private readonly request: Request;
  private readonly folder: string;
  private readonly symbols: string[];
  private snapshot!: Snapshot;
  private movement: { key: string; until: number } | undefined;
  private following: Follow | undefined;
  private lastError: string | null = null;

  constructor(info: LiveInfo, request: Request, folder: string, symbols: string[]) {
    this.info = info;
    this.request = request;
    this.folder = folder;
    this.symbols = symbols;
  }

  get state() {
    return {
      ...this.snapshot,
      moving: this.movement?.key ?? null,
      following: this.following?.name ?? null,
      controlError: this.lastError,
    };
  }

  async frame(command: string) {
    const raw = (await this.request(command)) as GameState;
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
    this.following = undefined;
    this.movement = undefined;
    this.lastError = null;
    await this.request('releasekeys');
  }

  private async move(key?: string, until = Infinity) {
    if (this.movement && this.movement.key !== key) {
      await this.frame('keyup ACTION_' + this.movement.key);
      this.movement = undefined;
    }
    if (key) {
      if (!this.movement) await this.frame('keydown ACTION_' + key);
      this.movement = { key, until };
    }
  }

  private async steer(follow: Follow) {
    const peer = (await follow.send('get_state', 300)) as Snapshot;
    if (Date.now() - peer.sampledAt > 750) throw Error('Stale target state');
    if (this.info.world !== peer.world) throw Error('Different worlds');
    const distance = separation(this.snapshot, peer);
    if (!Number.isFinite(distance) || peer.hero.hp <= 0 || this.snapshot.hero.hp <= 0)
      throw Error('Invalid or dead player');
    if (distance <= follow.distance) await this.move();
    else if (this.movement || distance > follow.distance + 25) {
      await this.request('face ' + Math.round(peer.hero.x) + ' ' + Math.round(peer.hero.z));
      await this.move('FORWARD');
    }
    follow.next = performance.now() + 125;
  }

  async tick() {
    try {
      if (this.movement && performance.now() >= this.movement.until) await this.move();
      if (this.following && performance.now() >= this.following.next)
        await this.steer(this.following);
    } catch (error) {
      // Another client may already have released a direction by physical key.
      await this.stop();
      this.lastError = message(error);
    }
  }

  async execute(command: string) {
    const words = command.trim().toLowerCase().split(/\s+/);
    const [op, arg = '', value = ''] = words;
    if (op === 'stop' && words.length === 1) await this.stop();
    else if (op === 'shot' && words.length === 1) {
      const file = join(this.folder, randomUUID() + '.png');
      const bytes = await this.request('shot');
      if (!Buffer.isBuffer(bytes)) throw Error('Expected PNG');
      await writeFile(file, bytes, { flag: 'wx' });
      return { file, frame: this.snapshot.frame };
    } else if (op === 'move' && words.length === 3) {
      if (!['forward', 'back', 'left', 'right'].includes(arg))
        throw Error('Expected forward, back, left or right');
      const duration = number(value, 60000);
      this.following = undefined;
      this.lastError = null;
      await this.move(arg.toUpperCase(), performance.now() + duration);
    } else if (op === 'follow' && (words.length === 2 || words.length === 3)) {
      const name = sessionName(arg);
      if (name === this.info.name) throw Error('Cannot follow self');
      const distance = value ? number(value, 10000, 50) : 200;
      const send = await connectLive(name);
      await this.move();
      this.following = undefined;
      this.lastError = null;
      const follow = { name, distance, send, next: 0 };
      await this.steer(follow);
      this.following = follow;
    } else await this.frame(input(words));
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
