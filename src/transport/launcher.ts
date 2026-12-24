import { prepareDisplay, rememberVideoMode } from './display.ts';
import { inspectInstallation } from '../project/installation.ts';
import { locate } from '../project/locate.ts';
import { windowsPath, windowsProgram } from '../project/wine.ts';
import { messages } from '../i18n/index.ts';
import { createServer } from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connection } from './connection.ts';
import { unlockBackground } from './renderer.ts';
import { standard } from '../project/settings.ts';
import type { Launch, LaunchOptions, Session } from './session.ts';
import { hasFlag } from '../errors.ts';

async function start({
  game,
  folder,
  profile = 'GothicGame.ini',
  headed = false,
  timeout = 90000,
  screenshots,
  timeMultiplier = standard.timeMultiplier,
  debug,
  gameLanguage,
  engine: selection,
  resolution = standard.resolution,
  language,
}: LaunchOptions): Promise<Session> {
  const windows = process.platform === 'win32';
  if (!windows && process.platform !== 'linux') throw Error('Gothic requires Windows or Linux');
  if (!/^[\w.-]+\.ini$/i.test(profile)) throw Error('Use an INI filename from System');
  const cwd = locate(resolve(game), 'System');
  const desktop =
    process.env.GOTHIC_TEST_DESKTOP ||
    fileURLToPath(new URL('../GothicDesktop.exe', import.meta.url));
  const {
    engine: edition,
    binary,
    missing,
  } = await inspectInstallation(resolve(game), selection ?? 'auto', profile);
  if (missing.length) throw Error(messages(language).missing + ' ' + missing.join(', '));
  const engine = join(cwd, binary);
  if (!windows || !headed) await access(desktop);

  const restoreVideo = rememberVideoMode(cwd, resolution);
  const id = randomBytes(16).toString('hex');
  const connection = new Connection();
  let connected = false;
  const attach = (stream: Duplex) => {
    connected = true;
    connection.attach(stream);
  };
  const server = createServer((socket) => {
    server.close();
    attach(socket);
  });
  if (windows)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen('\\\\.\\pipe\\GothicTest-' + id, resolve);
    });
  const args = ['-game:' + profile, '-zRes:' + resolution.replace('x', ',') + ',32'];
  if (headed) args.push('-zwindow');
  let restoreDisplay = () => {};
  let restoreBackground = () => {};
  const restoreRenderer = () => {
    restoreBackground();
    restoreDisplay();
  };
  const display = process.env.GOTHIC_TEST_DISPLAY;
  let child: ReturnType<typeof spawn>;
  try {
    restoreDisplay = prepareDisplay(cwd, resolution);
    restoreBackground = unlockBackground(cwd);
    // Named pipes in Wine are invisible to Node.js, so the helper relays the game's pipe over stdio.
    const [command, parameters] = windows
      ? [headed ? engine : desktop, args]
      : windowsProgram(desktop, ['--wine', ...args]);
    child = spawn(command, parameters, {
      cwd,
      stdio: windows ? 'ignore' : ['pipe', 'pipe', 'ignore'],
      windowsHide: !headed,
      detached: headed,
      env: {
        ...process.env,
        ...(display && !headed && { DISPLAY: display }),
        GOTHIC_TEST_SESSION: id,
        GOTHIC_TEST_ENGINE: binary === 'GothicMod.exe' ? 'g1mod' : edition,
        GOTHIC_TEST_LANGUAGE: gameLanguage ?? 'auto',
        GOTHIC_TEST_HEADED: headed ? '1' : '0',
        GOTHIC_TEST_SPEED: String(timeMultiplier),
        GOTHIC_TEST_CAPTURE: screenshots === 'off' ? '0' : '1',
        GOTHIC_TEST_VIDEO_DIR: folder ? windowsPath(resolve(folder)) : '',
      },
    });
  } catch (error) {
    restoreRenderer();
    server.close();
    throw error;
  }
  const { stdin, stdout } = child;
  if (stdin && stdout)
    stdout.once('readable', () => {
      // The helper stays silent until the game connects. An empty read means it has already exited.
      if (stdout.readableLength) attach(Duplex.from({ readable: stdout, writable: stdin }));
    });
  // Ctrl+C during startup must not strand the game on an invisible desktop.
  const cleanup = () => child.kill();
  process.once('exit', cleanup);
  child.once('close', () => process.off('exit', cleanup));
  const exit = new Promise<number | null>((resolve) => {
    child.once('error', (error) => {
      connection.fail(error);
      resolve(-1);
    });
    child.once('exit', (code) => {
      connection.fail(
        Object.assign(Error('Game exited with code ' + code), {
          startupExit: !connected && code === 1,
        }),
      );
      resolve(code);
    });
  });
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    if (server.listening) server.close();
    try {
      await connection.request('quit', 2000);
    } catch {
      /* disconnected */
    }
    connection.fail(Error('Session closed'));
    const timer = setTimeout(() => child.kill(), 8000);
    const code = await exit;
    clearTimeout(timer);
    restoreVideo();
    if (code !== 0) {
      const hex = code === null ? '' : ' (0x' + (code >>> 0).toString(16) + ')';
      throw Error('Abnormal game exit: ' + code + hex);
    }
  }
  async function play() {
    if (!headed || closed) throw Error('Play requires a game window');
    await connection.request('play');
    closed = true;
    restoreVideo();
    process.off('exit', cleanup);
    connection.fail(Error('Game released to player'));
    child.unref();
  }
  // A blocked startup (e.g. a hidden engine dialog) must still respond to Stop.
  const cancellation =
    debug &&
    setInterval(() => {
      if (debug.stopped) connection.fail(Error('Stopped by user'));
    }, 200);
  try {
    const hello = await connection.request(null, timeout);
    if (!hello || typeof hello !== 'object' || !('protocol' in hello) || hello.protocol !== 1)
      throw Error('Incompatible GothicTest.dll');
    return {
      request: (command) =>
        connection.request(
          command,
          command === 'newgame' || command.startsWith('load ') || command.startsWith('save ')
            ? timeout
            : 30000,
        ),
      close,
      play,
    };
  } catch (error) {
    child.kill();
    await close().catch(() => {});
    throw error;
  } finally {
    clearInterval(cancellation);
    restoreRenderer();
  }
}

async function gothicRunning() {
  const list = ['/NH', '/FO', 'CSV'];
  // Wine has no wildcard filter. Its list covers only the current prefix, which may still have to boot.
  const [command, args] =
    process.platform === 'win32'
      ? [
          join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tasklist.exe'),
          ['/FI', 'IMAGENAME eq Gothic*', ...list],
        ]
      : windowsProgram('tasklist.exe', list);
  const { stdout } = await promisify(execFile)(command, args, {
    windowsHide: true,
    timeout: process.platform === 'win32' ? 5000 : 60000,
  });
  return /^"Gothic(?:2|Mod)?\.exe",/im.test(stdout);
}

// Gothic can exit during initialization if another instance is still open.
// Never signal that process, including when it belongs to another test.
export async function waitForGame(options: LaunchOptions, running = gothicRunning, wait = delay) {
  if (!(await running())) return;
  (options.logger ?? console).log(messages(options.language).cliWaiting);
  options.onBusy?.(true);
  try {
    const deadline = performance.now() + 120000;
    do {
      if (options.debug?.stopped) throw Error('Stopped by user');
      if (performance.now() >= deadline)
        throw Object.assign(Error(messages(options.language).cliBusy), { busy: true });
      await wait(2000);
    } while (await running());
  } finally {
    options.onBusy?.(false);
  }
}

// Some Union installations exit during initialization. Only retry before
// the DLL connects. Never repeat a partially executed scenario.
export async function launch(
  options: LaunchOptions,
  attempt: Launch = start,
  wait = delay,
): Promise<Session> {
  for (let n = 1; ; n++) {
    if (attempt === start) await waitForGame(options);
    if (options.debug?.stopped) throw Error('Stopped by user');
    try {
      return await attempt(options);
    } catch (error) {
      if (!hasFlag(error, 'startupExit') || n >= 5 || options.debug?.stopped) throw error;
      (options.logger ?? console).warn(
        messages(options.language).cliRetry + ' (' + (n + 1) + '/5).',
      );
      await wait(1000 * n);
      if (options.debug?.stopped) throw error;
      options.onRetry?.();
    }
  }
}
