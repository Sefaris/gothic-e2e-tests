import { messages, type Localized } from '../i18n/index.ts';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mock } from 'node:test';
import { Game, hooks } from '../index.ts';
import { launch } from '../transport/launcher.ts';
import { captureAssessment } from '../transport/png.ts';
import { ShutdownError } from '../transport/shutdown.ts';
import { sourceLine } from './source.ts';
import { describe, message, hasFlag } from '../errors.ts';
import type { Awaitable, Hooks, Spec, StepFlags, TestContext } from '../api/types.ts';
import type { Launch, LaunchOptions, Session } from '../transport/session.ts';
import type { Debugger } from './debugger.ts';
import type { Report, TestResult, StepResult } from './report.ts';

interface SuiteOptions extends LaunchOptions {
  debug: Debugger;
  hooks: typeof hooks;
  slot: number;
  skipDialogs: boolean;
  folder: string;
  url: string;
  fileIndex: number;
  reuseGame: boolean;
  play: boolean;
  trace?: boolean;
}

interface TestOptions extends SuiteOptions {
  pool: { session: Session | null; owner?: TestResult };
  hasNext: boolean;
}

type Selected = Spec & { id: number };

async function closeSession(
  session: Session,
  result: TestResult,
  report: Report,
  logger: Pick<Console, 'error'> = console,
) {
  try {
    const details = await session.close();
    if (details && typeof details === 'object') result.shutdown = details;
  } catch (error) {
    if (result.status === 'passed') result.status = 'shutdownFailed';
    result.shutdown =
      error instanceof ShutdownError
        ? error.shutdown
        : {
            status: 'failed',
            quit: 'not-sent',
            exitPhase: 'without-quit',
            exitCode: null,
            forced: false,
            error: message(error),
          };
    logger.error(messages(report.language).shutdownFailed, result.name, result.shutdown.error);
  }
}

function localeContext(report: Report) {
  const language = report.language ?? 'en';
  const gameLanguage = report.gameLanguage ?? 'auto';
  const locale = gameLanguage === 'auto' ? language : gameLanguage;
  return {
    engine: report.engine,
    language,
    gameLanguage,
    text: <T>(text: Localized<T>): T => text[locale],
  };
}

function filename(index: number, step: StepResult, label = step.name) {
  const slug = String(label)
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .slice(0, 60);
  return [index, String(step.id).padStart(3, '0'), slug].join('-');
}

export async function execute(
  spec: Selected,
  report: Report,
  options: TestOptions,
  start: Launch = launch,
): Promise<TestResult> {
  const { debug, folder, url, trace } = options;
  const lifecycle = options.hooks ?? hooks;
  const capture = options.screenshots ?? (trace || debug ? 'all' : 'manual');
  const started = performance.now();
  const result: TestResult = {
    name: spec.name,
    id: spec.id,
    fileIndex: options.fileIndex,
    status: 'starting',
    starts: 1,
    steps: [],
  };
  const index = report.tests.push(result);
  let session: Session | undefined;
  let game: Game;
  let context: TestContext | undefined;
  let busy = false;
  let recording: { file: string; fps: number; audio: boolean; video: boolean } | undefined;

  async function stopVideo(): Promise<string> {
    if (!recording) throw Error('Call game.startVideo() before game.stopVideo()');
    const { file, fps, audio, video } = recording;
    recording = undefined;
    const info = await session?.request('stopvideo');
    if (
      !info ||
      typeof info !== 'object' ||
      !('width' in info) ||
      !('height' in info) ||
      !('frames' in info) ||
      !('fps' in info) ||
      info.fps !== fps
    )
      throw Error('Invalid video response from GothicTest.dll');
    if (audio && (!('audio' in info) || info.audio !== true))
      throw Error('GothicTest.dll did not confirm the requested audio track');
    const { width, height, frames } = info;
    if (
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      typeof frames !== 'number' ||
      ![width, height, frames].every((n) => Number.isSafeInteger(n)) ||
      frames < 1 ||
      (video
        ? width < 1 || height < 1
        : width !== 0 || height !== 0 || !('video' in info) || info.video !== false)
    )
      throw Error('Invalid video dimensions or frame count');
    const output = await stat(join(folder, file));
    if (!output.isFile() || !output.size)
      throw Error(video ? 'Missing MP4 recording' : 'Missing M4A recording');
    const last = result.steps.at(-1)!;
    last.video = file;
    last.videoInfo = { width, height, frames, fps, audio, ...(!video && { video: false }) };
    return file;
  }

  async function screenshot(step: StepResult, loadingShot?: number) {
    if (result.reused && !game.current && !game.menuState)
      throw Error('Call game.load(slot) first or start a new game with game.newGame()');
    const file = filename(index, step) + '.png';
    const bytes = await session?.request(
      loadingShot === undefined ? 'shot' : 'loadshot ' + loadingShot,
    );
    if (!Buffer.isBuffer(bytes)) throw Error('Expected screenshot bytes from GothicTest.dll');
    const assessment = captureAssessment(bytes);
    if (assessment) {
      const diagnostic = filename(index, step) + '-diagnostic-' + assessment + '.png';
      await writeFile(join(folder, diagnostic), bytes);
      step.diagnosticImage = diagnostic;
      step.captureAssessment = assessment;
      step.screenshotError =
        'Not verified as screenshot evidence: ' + assessment + ' (' + diagnostic + ')';
      return undefined;
    }
    await writeFile(join(folder, file), bytes);
    step.image = file;
    return file;
  }

  async function step<T>(
    name: string,
    perform: () => Awaitable<T>,
    flags: StepFlags = {},
  ): Promise<T> {
    if (busy) throw Error('Use await before each game operation');
    busy = true;
    const entry: StepResult = {
      id: result.steps.length + 1,
      line: sourceLine(url),
      name,
      status: 'running',
    };
    result.steps.push(entry);
    let time: number | undefined;
    try {
      await debug?.before(entry, flags.pause, options.fileIndex);
      entry.status = 'running';
      time = performance.now();
      const value = await perform();
      if (value !== game.current) entry.value = value;
      if (
        (capture === 'all' && (game.current || game.menuState)) ||
        (capture === 'manual' && flags.screenshot)
      ) {
        await screenshot(entry, flags.loadingShot);
      } else if (flags.screenshot) entry.skippedCapture = true;
      entry.status = 'passed';
      flags.screenshot?.(entry.image);
      return value;
    } catch (error) {
      entry.status = 'failed';
      entry.error = message(error);
      throw error;
    } finally {
      if (flags.loadingShot === undefined) entry.state = game.current;
      if (game.menuState) entry.menu = game.menuState;
      entry.ms = time === undefined ? 0 : Math.round(performance.now() - time);
      busy = false;
    }
  }

  try {
    const freshSession = () =>
      start({
        ...options,
        onRetry: () => result.starts++,
        onBusy: (waiting) => {
          result.status = waiting ? 'waiting' : 'starting';
        },
      });
    if (options.pool?.session) {
      session = options.pool.session;
      options.pool.session = null;
      result.reused = true;
      result.starts = 0;
    } else {
      session = await freshSession();
    }
    result.status = 'running';
    // A fresh Game per test. No operation may inspect the previous world,
    // including locator reads or screenshots before a successful load.
    let activeSession = session;
    const request = async (command: string) => {
      // A pooled process has already left the title screen. Never show a previous test's world.
      if (result.reused && command === 'menu open') {
        if (recording) throw Error('Open the title menu before starting a recording');
        await closeSession(activeSession, options.pool.owner ?? result, report, options.logger);
        session = undefined;
        delete result.reused;
        result.starts++;
        session = activeSession = await freshSession();
        result.status = 'running';
      }
      if (
        result.reused &&
        !game.current &&
        command !== 'saveslots' &&
        command !== 'newgame' &&
        !command.startsWith('load ') &&
        !command.startsWith('loadframes ')
      )
        throw Error('Call game.load(slot) first or start a new game with game.newGame()');
      if (command.startsWith('setglobal ') || command.startsWith('setglobalat '))
        result.forced = true;
      const reply = await activeSession.request(command).catch((error: unknown) => {
        const unsupported = ['Unknown command', 'Unexpected argument'].includes(message(error));
        if (
          command.startsWith('loadframes ') &&
          (unsupported || message(error) === 'Too many arguments')
        )
          throw Error('Update GothicTest.dll to 0.1.10 or later for loading screen capture', {
            cause: error,
          });
        const unsupportedMenu = unsupported || message(error).startsWith('Expected menu ');
        if (
          command.startsWith('menu camera ') &&
          (unsupportedMenu || message(error) === 'Too many arguments')
        )
          throw Error('Update GothicTest.dll for title camera support', { cause: error });
        if (
          (unsupported || message(error) === 'Too many arguments') &&
          /^(globalat|setglobalat|hithero|text) /.test(command)
        )
          throw Error('Update GothicTest.dll for array elements, hero hits and editor text', {
            cause: error,
          });
        if (command.startsWith('menu ') && message(error) === 'Unsupported journal tab')
          throw Error('Update GothicTest.dll for custom journal tabs', { cause: error });
        if (
          (unsupported || message(error) === 'Too many arguments') &&
          /^(worldready$|hud |camera )/.test(command)
        )
          throw Error('Update GothicTest.dll for world readiness, camera and HUD controls', {
            cause: error,
          });
        if (unsupportedMenu && command === 'menu escape')
          throw Error('Update GothicTest.dll for native Esc menu support', { cause: error });
        if (
          (unsupportedMenu || message(error) === 'Too many arguments') &&
          /^menu (SC_|MOUSE_|mousemove )/.test(command)
        )
          throw Error('Update GothicTest.dll for keyboard and mouse events in menus', {
            cause: error,
          });
        if (unsupportedMenu && (command === 'menu WHEELUP' || command === 'menu WHEELDOWN'))
          throw Error('Update GothicTest.dll for mouse wheel support in menus', { cause: error });
        if (unsupported && command.startsWith('mousewheel '))
          throw Error(
            'Update GothicTest.dll to 0.1.9 or later for mouse wheel input during gameplay',
            {
              cause: error,
            },
          );
        if (['menu journal', 'menu LEFT', 'menu RIGHT'].includes(command) && unsupportedMenu)
          throw Error('Update GothicTest.dll for journal navigation and LEFT/RIGHT menu support', {
            cause: error,
          });
        if (
          (unsupported || message(error) === 'Unsupported key') &&
          /^(type |keydown |keyup |mousemove |inventory(?: |$)|key (?:MOUSE_|(?:\w+\+)*(?:SC_\d+|X|B|C|V|N|4|F2|ESCAPE)(?:\+| )))/.test(
            command,
          )
        )
          throw Error('Update GothicTest.dll for extended input and inventory support', {
            cause: error,
          });
        if (unsupported) {
          if (command === 'menu open' || command === 'menu pause')
            throw Error('Update GothicTest.dll to a build with menu support', {
              cause: error,
            });
          if (command.startsWith('vob '))
            throw Error('Update GothicTest.dll to a build with VOB support', { cause: error });
          if (command === 'saveslots' || command.startsWith('save '))
            throw Error('Update GothicTest.dll to a build with saveSlot support', { cause: error });
        }
        throw error;
      });
      if (command.startsWith('simulatekill '))
        result.simulatedKills = (result.simulatedKills ?? 0) + 1;
      if (command.startsWith('simulatehit ') || command.startsWith('hithero '))
        result.simulatedHits = (result.simulatedHits ?? 0) + 1;
      return reply;
    };
    game = new Game(request, step, {
      bridge: () => activeSession.bridge,
      startVideo: async (name, { fps, audio, video }) => {
        if (recording) throw Error('Video recording already active. Call game.stopVideo() first');
        if (audio && !options.headed && !options.headlessAudio)
          throw Error('Game audio requires --headed or --headless-audio');
        const track = !video ? ' audio-only' : audio ? ' audio' : '';
        const stem = filename(index, result.steps.at(-1)!, name);
        // A clip may be armed before load, including when reusing the process.
        // The bridge writes frames rendered by subsequent commands.
        try {
          if ((await activeSession.request(`startvideo ${stem} ${fps}${track}`)) !== true)
            throw Error('Invalid video response from GothicTest.dll');
        } catch (error) {
          // Older protocol-1 parsers can reject the arguments before checking the verb.
          if (
            [
              'Unknown command',
              'Unexpected argument',
              'Expected startvideo NAME 40|60',
              'Expected startvideo NAME 40|60 [audio]',
              'Game audio requires --headed',
              'Too many arguments',
            ].includes(message(error))
          )
            throw Error(
              `Update GothicTest.dll to a build with ${audio ? 'game audio' : 'video'} recording support`,
              {
                cause: error,
              },
            );
          throw error;
        }
        recording = { file: stem + (video ? '.mp4' : '.m4a'), fps, audio, video };
      },
      stopVideo,
      screenshots: capture === 'manual' || capture === 'all',
      headed: options.headed,
      slot: options.slot ?? 1,
      skipDialogs: () => report.skipDialogs ?? options.skipDialogs ?? !options.headed,
      stopped: () => debug?.stopped,
      onState: (state) => {
        const current = result.steps.at(-1);
        if (current?.status === 'running') current.state = state;
      },
    });
    context = {
      ...localeContext(report),
      game,
      mock,
      name: spec.name,
      profile: report.profile,
      total: report.total,
      slot: options.slot ?? 1,
    };
    for (const fn of lifecycle.beforeEach) await fn(context);
    await spec.fn(context);
    if (busy) throw Error('A game operation was not awaited');
    if (!result.steps.length) throw Error('No game steps executed');
    if (debug?.stopped) throw Error('Stopped by user');
    result.status = 'passed';
  } catch (error) {
    result.status = 'failed';
    if (hasFlag(error, 'busy')) result.busy = true;
    result.error = describe(error);
    let last = result.steps.at(-1);
    if (!last || last.status === 'passed') {
      last = {
        id: result.steps.length + 1,
        line: sourceLine(url, result.error),
        name: context ? messages(report.language).scenario : messages(report.language).starting,
        status: 'failed',
        state: context?.game.current,
        error: message(error),
      };
      if (context?.game.menuState) last.menu = context.game.menuState;
      result.steps.push(last);
    }
    if (
      capture !== 'off' &&
      last &&
      !last.image &&
      (context?.game.current || context?.game.menuState) &&
      !debug?.stopped
    ) {
      try {
        await screenshot(last);
      } catch (cause) {
        last.screenshotError = message(cause);
      }
    }
  } finally {
    if (context && !debug?.takeover)
      for (const fn of lifecycle.afterEach) {
        try {
          await fn(context);
        } catch (error) {
          result.status = 'failed';
          result.error = [result.error, 'afterEach: ' + describe(error)].filter(Boolean).join('\n');
        }
      }
    if (recording) {
      try {
        await stopVideo();
      } catch (error) {
        result.status = 'failed';
        result.error = [result.error, 'stopVideo: ' + describe(error)].filter(Boolean).join('\n');
      }
    }
    mock.reset();
    if (debug?.stopped) {
      result.status = 'stopped';
      delete result.error;
      for (const entry of result.steps)
        if (entry.error === 'Stopped by user') {
          entry.status = 'stopped';
          delete entry.error;
        }
    }
    const passed = result.status === 'passed';
    const reuse =
      options.reuseGame &&
      options.hasNext &&
      passed &&
      context?.game.current &&
      !context.game.menuState &&
      !context.game.current.dialog &&
      !context.game.current.inventoryOpen &&
      !result.forced;
    const release = debug?.takeover || (options.play && passed);
    if (options.pool && session && (reuse || release)) {
      options.pool.session = session;
      options.pool.owner = result;
    } else if (session) await closeSession(session, result, report, options.logger);
    result.ms = Math.round(performance.now() - started);
    await writeFile(join(folder, 'report.json'), JSON.stringify(report, null, 2));
  }
  return result;
}

export async function runSuite(
  selected: readonly Selected[],
  report: Report,
  options: SuiteOptions,
  start: Launch = launch,
): Promise<void> {
  const logger = options.logger ?? console;
  const pool: TestOptions['pool'] = { session: null };
  let release = false;
  const lifecycle = options.hooks ?? hooks;
  let halt = false;
  function failure(name: string, error: unknown) {
    const message = describe(error);
    logger.error(name, message);
    report.tests.push({
      name,
      starts: 0,
      fileIndex: options.fileIndex,
      status: 'failed',
      error: message,
      steps: [
        { id: 1, name, status: 'failed', line: sourceLine(options.url, message), error: message },
      ],
    });
  }
  // A filtered selection keeps declaration order, so each nested group
  // occupies a contiguous range. Enter only groups with selected tests.
  async function visit(
    first: number,
    end: number,
    depth: number,
    parents: Hooks[],
    current: Hooks,
  ) {
    const scopes = [...parents, current];
    const context = {
      ...localeContext(report),
      profile: report.profile,
      total: end - first,
      slot: options.slot ?? 1,
    };
    const prefix = selected[first]?.groups
      ?.slice(0, depth)
      .map((g) => g.title)
      .join(' › ');
    const label = (name: string) => (prefix ? prefix + ' › ' + name : name);
    try {
      for (const fn of current.beforeAll) {
        try {
          await fn(context);
        } catch (error) {
          failure(label('beforeAll'), error);
          return;
        }
      }
      for (let index = first; index < end && !halt && !options.debug?.stopped;) {
        const spec = selected[index]!;
        const group = spec.groups?.[depth];
        if (group) {
          let next = index + 1;
          while (next < end && selected[next]?.groups?.[depth] === group) next++;
          await visit(index, next, depth + 1, scopes, group.hooks);
          index = next;
          continue;
        }
        logger.log(messages(report.language).run.toUpperCase() + ' ' + spec.name);
        const each = {
          ...current,
          beforeEach: scopes.flatMap((s) => s.beforeEach),
          afterEach: scopes.toReversed().flatMap((s) => s.afterEach),
        };
        const result = await execute(
          spec,
          report,
          { ...options, hooks: each, pool, hasNext: ++index < selected.length },
          start,
        );
        release = !!pool.session && !!(options.play || options.debug?.takeover);
        logger.log(messages(report.language)[result.status].toUpperCase() + ' ' + spec.name);
        if (result.error) logger.error(result.error);
        halt = !!result.busy || release;
      }
    } finally {
      for (const fn of current.afterAll) {
        try {
          await fn(context);
        } catch (error) {
          release = false;
          failure(label('afterAll'), error);
        }
      }
    }
  }

  try {
    await visit(0, selected.length, 0, [], lifecycle);
  } finally {
    if (pool.session && pool.owner) {
      if (release && (!options.debug?.stopped || options.debug?.takeover)) {
        try {
          await pool.session.play();
          report.handedOff = true;
        } catch (error) {
          failure(messages(report.language).handover, error);
        }
      }
      if (!report.handedOff) await closeSession(pool.session, pool.owner, report, logger);
    }
  }
}
