import { bridgeInfo } from './bridge-info.ts';
import { prepareDisplay, rememberVideoMode } from './display.ts';
import { prepareAltRenderer } from './alt-renderer.ts';
import { isGd3d11, prepareDx11 } from './dx11.ts';
import { inspectInstallation } from '../project/installation.ts';
import { prepareMultiProcess } from '../project/multi-process.ts';
import { locate } from '../project/locate.ts';
import { windowsPath, windowsProgram } from '../project/wine.ts';
import { messages } from '../i18n/index.ts';
import { bridgeLanguage, resolveGameEncoding } from '../i18n/game.ts';
import { createServer } from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { access } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connection } from './connection.ts';
import { shutdown } from './shutdown.ts';
import { unlockBackground } from './renderer.ts';
import { isAltRenderer, standard } from '../project/settings.ts';
import type { Launch, LaunchOptions, Session } from './session.ts';
import { hasFlag } from '../errors.ts';

async function start({
  live = false,
  allowPhysicalMouse = false,
  virtualPointer = false,
  allowTestFixtures = false,
  transportTrace,
  game,
  folder,
  profile = 'GothicGame.ini',
  headed = false,
  headlessAudio = false,
  timeout = 90000,
  shutdownTimeout = 8000,
  requiredFiles,
  textMap = {},
  screenshots,
  timeMultiplier = standard.timeMultiplier,
  debug,
  gameLanguage,
  gameEncoding,
  engine: selection,
  resolution = standard.resolution,
  renderer = standard.renderer,
  multiProcess = standard.multiProcess,
  minidump,
  language,
}: LaunchOptions): Promise<Session> {
  const alt = isAltRenderer(renderer);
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
  } = await inspectInstallation(resolve(game), selection ?? 'auto', profile, requiredFiles);
  if (missing.length) throw Error(messages(language).missing + ' ' + missing.join(', '));
  const engine = join(cwd, binary);
  if (!windows || !headed) await access(desktop);

  const restoreVideo = rememberVideoMode(cwd, resolution);
  const id = randomBytes(16).toString('hex');
  const fault = folder && windows ? resolve(folder, 'shutdown-' + id + '.fault') : '';
  const dump = fault && minidump && !headed ? fault.replace(/\.fault$/, '.dmp') : '';
  const connection = new Connection(
    resolveGameEncoding(gameLanguage, gameEncoding),
    transportTrace,
  );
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
  let dx11: ReturnType<typeof prepareDx11>;
  let removeLoader: (() => void) | undefined;
  let removeAlt: (() => void) | undefined;
  function removePlugins() {
    try {
      removeAlt?.();
    } finally {
      removeLoader?.();
    }
  }
  const restoreRenderer = () => {
    restoreBackground();
    restoreDisplay();
    dx11?.restore?.();
  };
  const display = process.env.GOTHIC_TEST_DISPLAY;
  let child: ReturnType<typeof spawn>;
  try {
    const t = messages(language);
    if (renderer === 'dx11' && !isGd3d11(locate(cwd, 'ddraw.dll'))) throw Error(t.dx11Missing);
    const activateLoader = multiProcess ? await prepareMultiProcess(cwd, t) : undefined;
    const activateAlt = alt ? await prepareAltRenderer(cwd, t, renderer) : undefined;
    if (debug?.stopped) throw Error('Stopped by user');
    dx11 = prepareDx11(cwd, renderer === 'no-dx11');
    removeLoader = activateLoader?.();
    removeAlt = activateAlt?.();
    if (renderer === 'auto' || renderer === 'dx11') {
      restoreDisplay = prepareDisplay(cwd, resolution);
      restoreBackground = unlockBackground(cwd);
    }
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
        ...dx11?.env,
        ...(!windows &&
          (multiProcess || alt || renderer === 'dx11') && {
            WINEDLLOVERRIDES: [
              dx11?.env?.WINEDLLOVERRIDES ?? process.env.WINEDLLOVERRIDES,
              (alt || renderer === 'dx11') && 'ddraw=n,b',
              multiProcess && 'dinput=n,b',
            ]
              .filter(Boolean)
              .join(';'),
          }),
        ...(display && !headed && { DISPLAY: display }),
        GOTHIC_TEST_SESSION: id,
        GOTHIC_TEST_FAULT: fault,
        GOTHIC_TEST_MINIDUMP: dump,
        GOTHIC_TEST_ENGINE: binary === 'GothicMod.exe' ? 'g1mod' : edition,
        GOTHIC_TEST_DX11:
          (renderer === 'auto' || renderer === 'dx11') && isGd3d11(locate(cwd, 'ddraw.dll'))
            ? '1'
            : '0',
        GOTHIC_TEST_LANGUAGE: bridgeLanguage(gameLanguage, gameEncoding),
        GOTHIC_TEST_TEXT_MAP: Object.entries(textMap)
          .map(([byte, char]) => byte + '=' + char.codePointAt(0))
          .join(' '),
        GOTHIC_TEST_HEADED: headed ? '1' : '0',
        GOTHIC_TEST_PRIVATE_WINDOWS_DESKTOP: windows && !headed ? '1' : '0',
        GOTHIC_TEST_NATIVE_DDRAW_CANDIDATE:
          windows &&
          !headed &&
          !alt &&
          (renderer === 'auto' || renderer === 'no-dx11') &&
          !existsSync(locate(cwd, 'ddraw.dll'))
            ? '1'
            : '0',
        GOTHIC_TEST_NPC_FRAME: live ? '0' : '1',
        GOTHIC_TEST_LIVE: live ? '1' : '0',
        GOTHIC_TEST_PHYSICAL_MOUSE: live && headed && allowPhysicalMouse ? '1' : '0',
        GOTHIC_TEST_LIVE_VIRTUAL_MOUSE: live && virtualPointer ? '1' : '0',
        GOTHIC_TEST_FIXTURES: allowTestFixtures ? '1' : '0',
        GOTHIC_TEST_HEADLESS_AUDIO: headlessAudio ? '1' : '0',
        GOTHIC_TEST_ALT_RENDERER: alt ? '1' : '0',
        GOTHIC_TEST_WINDOWED: windows && !headed && (renderer === 'no-dx11' || alt) ? '1' : '0',
        GOTHIC_TEST_SPEED: String(timeMultiplier),
        GOTHIC_TEST_CAPTURE: screenshots === 'off' ? '0' : '1',
        GOTHIC_TEST_VIDEO_DIR: folder ? windowsPath(resolve(folder)) : '',
      },
    });
  } catch (error) {
    server.close();
    try {
      restoreRenderer();
    } finally {
      removePlugins();
    }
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
  // Closing a loaded DLL can take longer than the desktop helper's exit.
  // Give the OS time to release the temporary links.
  async function releasePlugins() {
    if (!removeLoader && !removeAlt) return;
    for (let i = 0; ; i++) {
      try {
        removePlugins();
        return;
      } catch (error) {
        if (
          i >= 20 ||
          !(
            error instanceof Error &&
            'code' in error &&
            ['EPERM', 'EACCES', 'EBUSY'].includes(String(error.code))
          )
        )
          throw error;
        await delay(100);
      }
    }
  }
  const interrupt = (signal: NodeJS.Signals) => {
    child.once('close', () => {
      void releasePlugins()
        .catch(console.error)
        .finally(() => process.exit(signal === 'SIGINT' ? 130 : 143));
    });
    cleanup();
  };
  function detach() {
    process.off('exit', cleanup);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
  process.once('exit', cleanup);
  if (removeLoader || removeAlt || dx11?.restore) {
    if (!process.listenerCount('SIGINT')) process.once('SIGINT', interrupt);
    if (!process.listenerCount('SIGTERM')) process.once('SIGTERM', interrupt);
  }
  child.once('close', detach);
  const exit = new Promise<number | null>((resolve) => {
    child.once('error', (error) => {
      connection.fail(error);
      resolve(-1);
    });
    child.once('exit', (code) => {
      connection.fail(
        Object.assign(
          Error(
            windows && !headed && alt && (code === 0x475401 || code === 0x475402)
              ? renderer.toUpperCase() +
                  ' · ' +
                  (code === 0x475401 ? 'Failed to create Direct3D9 Device Context. ' : '') +
                  messages(language).altStartup
              : 'Game exited with code ' + code,
          ),
          {
            startupExit: !connected && code === 1,
          },
        ),
      );
      resolve(code);
    });
  });
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    if (server.listening) server.close();
    return shutdown(
      connection,
      exit,
      () => child.kill(),
      async () => {
        try {
          restoreVideo();
        } finally {
          await releasePlugins();
        }
      },
      {
        exited: child.exitCode !== null || child.signalCode !== null,
        fault,
        dump,
        shutdownTimeout,
      },
    );
  }
  async function play() {
    if (!headed || closed) throw Error('Play requires a game window');
    await connection.request('play');
    closed = true;
    restoreVideo();
    detach();
    connection.fail(Error('Game released to player'));
    // Keep ownership of the temporary plugins until a handed-off game closes.
    if (removeLoader || removeAlt)
      child.once('close', () => void releasePlugins().catch(console.error));
    else child.unref();
  }
  // A blocked startup (e.g. a hidden engine dialog) must still respond to Stop.
  const cancellation =
    debug &&
    setInterval(() => {
      if (debug.stopped) connection.fail(Error('Stopped by user'));
    }, 200);
  try {
    const hello = await connection.request(null, timeout);
    const bridge = bridgeInfo(hello, live);
    if (!hello || typeof hello !== 'object') throw Error('Incompatible GothicTest.dll');
    if (allowTestFixtures && bridge.testFixture !== 1)
      throw Error('Update GothicTest.dll for --allow-test-fixtures');
    if (multiProcess && 'multiProcess' in hello && hello.multiProcess !== true)
      throw Error(messages(language).multiMissing);
    // DirectDraw is loaded. Treat a failed restore as a failed startup so
    // that the game is closed instead of leaving a session running.
    dx11?.restore?.();
    return {
      bridge,
      ...('live' in hello &&
      hello.live === true &&
      'pid' in hello &&
      typeof hello.pid === 'number' &&
      'window' in hello &&
      typeof hello.window === 'number'
        ? {
            live: {
              protocol: bridge.protocol,
              bridgeVersion: bridge.bridgeVersion,
              appearance: bridge.appearance,
              ...(virtualPointer &&
                'virtualPointer' in hello &&
                hello.virtualPointer === 1 && { virtualPointer: 1 as const }),
              ...(allowTestFixtures && bridge.testFixture === 1 && { testFixture: 1 as const }),
              pid: hello.pid,
              window: hello.window,
              gameActions: 'gameActions' in hello && hello.gameActions === true,
              perception: 'perception' in hello && hello.perception === true,
              ...('localWaypoints' in hello &&
                hello.localWaypoints === true && { localWaypoints: true }),
              ...('localGeometry' in hello &&
                hello.localGeometry === true && { localGeometry: true }),
              ...('navigationCards' in hello &&
                hello.navigationCards === true && { navigationCards: true }),
              ...(allowPhysicalMouse &&
                headed &&
                'physicalMouse' in hello &&
                hello.physicalMouse === true && { physicalMouse: true }),
              ...('liveJournal' in hello && hello.liveJournal === true && { liveJournal: true }),
              ...('dialogHistory' in hello &&
                hello.dialogHistory === true && { dialogHistory: true }),
              ...('dialogReceipts' in hello &&
                hello.dialogReceipts === true && { dialogReceipts: true }),
              ...('liveInventoryCursor' in hello &&
                hello.liveInventoryCursor === true && { liveInventoryCursor: true }),
              ...('playerActions' in hello &&
                hello.playerActions === true && { playerActions: true }),
              ...('combatCursor' in hello && hello.combatCursor === true && { combatCursor: true }),
              ...('commandCards' in hello && hello.commandCards === true && { commandCards: true }),
              ...('saveSlots' in hello && hello.saveSlots === true && { saveSlots: true }),
              ...('mobInteraction' in hello &&
                hello.mobInteraction === true && { mobInteraction: true }),
              ...('liveShot' in hello &&
                hello.liveShot === true &&
                screenshots !== 'off' && { liveShot: true }),
              ...('publicModal' in hello && hello.publicModal === 1 && { publicModal: 1 as const }),
              ...('worldView' in hello && hello.worldView === 1 && { worldView: 1 as const }),
              ...('lootSource' in hello && hello.lootSource === 1 && { lootSource: 1 as const }),
              ...('documentModal' in hello &&
                hello.documentModal === true && { documentModal: true }),
              ...('debugOverlay' in hello && hello.debugOverlay === true && { debugOverlay: true }),
              ...('attackIds' in hello && hello.attackIds === true && { attackIds: true }),
              ...('combatEvents' in hello && hello.combatEvents === true && { combatEvents: true }),
              ...('passages' in hello && hello.passages === true && { passages: true }),
              ...('maneuvers' in hello && hello.maneuvers === true && { maneuvers: true }),
            },
          }
        : {}),
      request: (command) =>
        // Legacy bridges silently replace saves with a matching test title.
        /^(save |saveslots$)/.test(command) && !('saveSlots' in hello && hello.saveSlots === true)
          ? Promise.reject(Error('Update GothicTest.dll to 0.1.25 for safe saveSlot support'))
          : connection.request(
              command,
              command === 'newgame' ||
                command === 'menu ENTER' ||
                command.startsWith('menu advance ') ||
                command.startsWith('load ') ||
                command.startsWith('loadframes ') ||
                command.startsWith('save ') ||
                command.startsWith('sense checkpoint ')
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
  if (options.multiProcess) return;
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
