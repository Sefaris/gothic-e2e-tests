import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { identifier } from '../api/arguments.ts';
import { resolveGameLanguage } from '../i18n/game.ts';
import { launch } from '../transport/launcher.ts';
import type { Launch, LaunchOptions, Session } from '../transport/session.ts';
import { LiveControl } from './control.ts';
import { publish, sessionName, startsAction, type LiveInfo } from './ipc.ts';

interface Options extends LaunchOptions {
  out: string;
  slot: number;
  sync: string;
  newGame: boolean;
  showCommands?: boolean;
  policy?: 'fair' | 'assisted';
  learnedMap?: string;
}

interface Job {
  command: string;
  resolve(value: unknown): void;
  reject(error: unknown): void;
  expires: number;
  queuedAt: number;
}

// The DLL accepts one request at a time. Only this loop talks to it.
// Peers read the last completed frame, even when following one another.
export async function runLive(
  name: string,
  options: Options,
  signal: AbortSignal,
  ready: (info: LiveInfo) => void,
  start: Launch = launch,
) {
  name = sessionName(name);
  const policy = options.policy ?? 'fair';
  if (policy === 'fair' && options.sync.trim()) throw Error('--sync requires --assisted');
  let saved: unknown;
  if (options.learnedMap) {
    const meta = await stat(options.learnedMap);
    if (!meta.isFile() || meta.size > 4000000) throw Error('Invalid map file');
    saved = JSON.parse((await readFile(options.learnedMap, 'utf8')).replace(/^\uFEFF/, ''));
  }
  const symbols = options.sync.trim()
    ? [...new Set(options.sync.split(',').map((s) => identifier(s.trim())))]
    : [];
  if (symbols.length > 8) throw Error('Expected at most 8 globals');
  const jobs: Job[] = [];
  let session: Session | undefined;
  let control: LiveControl | undefined;
  let closing = false;
  const stopped = () => signal.aborted || closing;
  const unpublish = await publish(name, options.game, async (text) => {
    const command = text.trim();
    if (stopped()) throw Error('Session closing');
    if (command === 'quit') {
      closing = true;
      return { closing: name };
    }
    if (!control) throw Error('Session starting');
    if (command === 'info') return control.info;
    if (command === 'checkpoint status') return control.checkpointStatus;
    // Polling a plan is read-only, even while its save or load owns the bridge.
    if (/^(?:navigation|action) status(?: [a-f0-9-]+)?$/i.test(command))
      return control.actionStatus(command.split(' ')[2]);
    if (command === 'get_state' || command === 'state') return control.state;
    const compare = /^compare\s+([\w-]+)$/.exec(command);
    if (compare && policy !== 'fair') return control.compare(compare[1]!);
    const stop = command.toLowerCase() === 'stop';
    const urgent = stop || /^cancel\s+/i.test(command);
    if (stop) {
      // Pending movement must not restart after an emergency stop. Preserve
      // unrelated reads so other controllers can see the final state.
      for (let i = jobs.length - 1; i >= 0; --i) {
        if (startsAction(jobs[i]!.command)) {
          jobs.splice(i, 1)[0]!.reject(Error('Cancelled by stop'));
        }
      }
    }
    if (jobs.length >= 32) {
      if (!urgent) throw Error('Live input queue full');
      jobs.pop()!.reject(Error('Interrupted by stop'));
    }
    return new Promise((resolve, reject) => {
      const job = {
        command,
        resolve,
        reject,
        queuedAt: performance.now(),
        expires: urgent ? Infinity : performance.now() + 2000,
      };
      if (urgent) jobs.unshift(job);
      else jobs.push(job);
    });
  });
  async function shutdown() {
    await control?.stop().catch(() => {});
    const result = await session?.close();
    if (result?.status === 'failed') throw Error('Live shutdown failed: ' + JSON.stringify(result));
  }
  try {
    await mkdir(options.out, { recursive: true });
    const folder = await mkdtemp(join(options.out, 'live-' + name + '-'));
    const gameLanguage = await resolveGameLanguage(options.game, options.gameLanguage);
    session = await start({
      ...options,
      folder,
      gameLanguage,
      live: true,
      timeMultiplier: 1,
      logger: { log: console.error, warn: console.warn, error: console.error },
      debug: {
        get stopped() {
          return stopped();
        },
      },
    });
    if (!session.live) throw Error('Update GothicTest.dll for live sessions');
    if (options.showCommands && !session.live.commandCards)
      throw Error('Update GothicTest.dll for --show-commands');
    if (stopped()) return;
    if (policy === 'fair' && !session.live.localWaypoints)
      throw Error('Update GothicTest.dll for fair Live or explicitly use --assisted');
    const info: LiveInfo = {
      policy,
      combatWatch: !!session.live.maneuvers,
      fullWayNet: policy === 'assisted' && !!session.live.localWaypoints,
      ...(options.showCommands && { showCommands: true }),
      name,
      id: randomUUID(),
      profile: options.profile,
      headed: options.headed,
      ...session.live,
      world: '',
    };
    const driver = new LiveControl(info, session.request, folder, symbols, saved);
    await driver.frame(options.newGame ? 'newgame' : 'load ' + options.slot);
    if (stopped()) return;
    control = driver;
    ready(info);
    let deadline = performance.now();
    while (!stopped()) {
      const before = driver.state.frame;
      if (!/^(?:stop$|cancel\s+)/i.test(jobs[0]?.command ?? '')) await driver.tick();
      const job = jobs.shift();
      if (job) {
        try {
          if (stopped() || job.expires < performance.now()) throw Error('Live command expired');
          job.resolve(await driver.execute(job.command, job.queuedAt));
        } catch (error) {
          job.reject(error);
        }
      }
      if (driver.state.frame === before) await driver.frame('advance 1');
      // Key pulses already render a press and a release. Count both, and
      // discard accumulated lag after slow renders instead of fast-forwarding.
      const elapsed = driver.state.frame - before;
      deadline = Math.max(performance.now(), deadline + Math.max(1, elapsed) * 25);
      await delay(Math.max(0, deadline - performance.now()));
    }
  } finally {
    closing = true;
    for (const job of jobs) job.reject(Error('Session closing'));
    try {
      await shutdown();
    } finally {
      await unpublish();
    }
  }
}
