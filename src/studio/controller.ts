import { installBridge } from '../project/bridge.ts';
import { runLive } from '../live/owner.ts';
import { sessionName } from '../live/ipc.ts';
import { resolveEngine } from '../project/engine.ts';
import { locate } from '../project/locate.ts';
import { messages } from '../i18n/index.ts';
import { resolveGameEncoding, resolveGameLanguage } from '../i18n/game.ts';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, message } from '../errors.ts';
import { discover, type Suites } from '../execution/discovery.ts';
import type { Mode, Report } from '../execution/report.ts';
import { Debugger } from '../execution/debugger.ts';
import { runSuite } from '../execution/suite.ts';
import { saveReport } from './server.ts';
import {
  standard,
  validate,
  captures,
  describeSettings,
  runtime,
  writeSettings,
  type Capture,
  type ProjectSettings,
} from '../project/settings.ts';

interface Options extends ReturnType<typeof runtime> {
  minidump?: boolean;
  allowTestFixtures?: boolean;
  config: string;
  settings: ProjectSettings;
  input: string;
  grep: string;
}
interface Archive {
  folder: string;
  media: Set<string>;
}

function emptyReport(suites: Suites, options: Options): Report {
  const files = suites.map(({ file, source }) => ({ file, source, breakpoints: [] as number[] }));
  const catalog = suites.flatMap((group) =>
    group.specs.map(({ id, name, title, groups, line, fileIndex }) => ({
      id,
      name,
      title: title ?? name,
      groups: groups?.map((g) => g.title) ?? [],
      line,
      fileIndex,
    })),
  );
  return {
    file: files[0]?.file ?? '',
    source: files[0]?.source ?? [],
    files,
    catalog,
    engine: resolveEngine(locate(options.game ?? '', 'System'), options.engine),
    language: options.language ?? 'en',
    gameLanguage: options.gameLanguage ?? 'auto',
    gameEncoding: resolveGameEncoding(options.gameLanguage, options.gameEncoding),
    resolution: options.resolution ?? standard.resolution,
    renderer: options.renderer ?? standard.renderer,
    multiProcess: options.multiProcess ?? standard.multiProcess,
    profile: options.profile,
    headed: options.headed,
    headlessAudio: options.headlessAudio ?? false,
    tests: [],
    slot: options.slot ?? 1,
    skipDialogs: options.skipDialogs ?? true,
    timeMultiplier: options.timeMultiplier,
    reuseGame: options.reuseGame,
    handedOff: false,
    selected: [] as number[],
    total: 0,
    mode: 'idle',
    screenshots: options.screenshots,
    run: 0,
    started: '',
    finished: '',
    done: false,
    stopped: false,
    passed: false,
    error: '',
  };
}

export class Studio {
  readonly options: Options;
  readonly archives = new Map<number, Archive>();
  suites: Suites;
  report: Report;
  debug: Debugger;
  active = false;
  folder = '';
  sequence = 0;
  pending: Promise<void> = Promise.resolve();
  live: { name: string; abort: AbortController; ready: boolean } | undefined;
  liveError = '';
  private readonly suite: typeof runSuite;

  constructor(options: Options, suites: Suites, suite = runSuite) {
    this.options = options;
    this.suites = suites;
    this.report = emptyReport(suites, options);
    this.debug = new Debugger(this.report);
    this.suite = suite;
  }

  startLive(input: Record<string, unknown>) {
    const t = messages(this.options.language);
    if (this.active) throw Error(t.wait);
    const { newGame, headed, sync, assisted = false } = input;
    if (typeof assisted !== 'boolean') throw Error(t.badOptions);
    if (typeof newGame !== 'boolean' || typeof headed !== 'boolean' || typeof sync !== 'string')
      throw Error(t.badOptions);
    const name = sessionName(input.name);
    const owner = { name, abort: new AbortController(), ready: false };
    this.live = owner;
    this.active = true;
    this.liveError = '';
    this.pending = runLive(
      name,
      { ...this.options, headed, newGame, sync, policy: assisted ? 'assisted' : 'fair' },
      owner.abort.signal,
      () => {
        owner.ready = true;
      },
    )
      .catch((error) => {
        if (!owner.abort.signal.aborted || owner.ready) this.liveError = message(error);
      })
      .finally(() => {
        this.live = undefined;
        this.active = false;
      });
    return name;
  }

  async reload() {
    if (this.active) return false;
    this.active = true;
    try {
      const suites = await discover(this.options.input, this.options.grep);
      this.suites = suites;
      this.report = emptyReport(suites, this.options);
      this.debug = new Debugger(this.report);
      return true;
    } finally {
      this.active = false;
    }
  }

  settings() {
    return describeSettings(this.options.config, this.options.settings);
  }

  async installBridge(input: Pick<ProjectSettings, 'game' | 'engine' | 'profile'>) {
    if (this.active) throw Error(messages(this.options.language).wait);
    this.active = true;
    try {
      const settings = validate({ ...this.options.settings, ...input });
      return await installBridge(runtime(this.options.config, settings));
    } finally {
      this.active = false;
    }
  }

  async configure(input: unknown) {
    if (this.active) throw Error(messages(this.options.language).wait);
    this.active = true;
    try {
      const settings = await writeSettings(this.options.config, input);
      Object.assign(this.options, runtime(this.options.config, settings), { settings });
      if (this.report.mode === 'idle') {
        Object.assign(this.report, {
          engine: resolveEngine(locate(this.options.game, 'System'), settings.engine),
          language: settings.language,
          gameLanguage: settings.gameLanguage,
          gameEncoding: resolveGameEncoding(settings.gameLanguage, settings.gameEncoding),
          profile: settings.profile,
          slot: settings.slot,
          headed: this.options.headed,
          headlessAudio: settings.headlessAudio,
          screenshots: this.options.screenshots,
          skipDialogs: this.options.skipDialogs,
          resolution: settings.resolution,
          renderer: settings.renderer,
          multiProcess: settings.multiProcess,
          timeMultiplier: settings.timeMultiplier,
          reuseGame: settings.reuseGame,
        });
      }
      return this.settings();
    } finally {
      this.active = false;
    }
  }

  control(action: string, line: number, fileIndex: number) {
    if (action === 'skip-dialogs' && this.active && (line === 0 || line === 1)) {
      this.report.skipDialogs = !!line;
      return true;
    }
    if (action === 'clear') {
      const file = this.report.files[fileIndex];
      if (!file) return false;
      file.breakpoints.length = 0;
      return true;
    }
    if (action !== 'toggle' && (!this.active || this.debug.stopped)) return false;
    return this.debug.control(action, line, fileIndex);
  }

  start(
    ids: number[],
    mode: Mode,
    screenshots: Capture,
    headed = this.options.headed ?? false,
    skipDialogs = this.options.skipDialogs ?? true,
  ) {
    const play = mode === 'play';
    if (
      this.active ||
      typeof headed !== 'boolean' ||
      typeof skipDialogs !== 'boolean' ||
      !Array.isArray(ids) ||
      new Set(ids).size !== ids.length ||
      (!play && mode !== 'run' && mode !== 'debug') ||
      !captures.includes(screenshots)
    )
      return false;
    const report = emptyReport(this.suites, this.options);
    report.files.forEach((f, index) => {
      f.breakpoints = [...this.report.files[index]!.breakpoints];
    });
    const wanted = new Set(ids);
    const selected = report.catalog.filter((s) => wanted.has(s.id)).map((s) => s.id);
    if (!selected.length || selected.length !== ids.length || (play && ids.length !== 1))
      return false;
    if (play) headed = true;
    Object.assign(report, {
      run: ++this.sequence,
      mode,
      screenshots,
      selected,
      headed,
      skipDialogs,
      total: selected.length,
      started: new Date().toISOString(),
    });
    this.report = report;
    this.debug = new Debugger(report, mode === 'debug');
    this.active = true;
    this.folder = '';
    this.pending = this.perform(wanted)
      .catch((error) => {
        report.error = describe(error);
        report.finished = new Date().toISOString();
        report.passed = false;
        console.error(report.error);
      })
      .finally(() => {
        report.done = true;
        this.active = false;
      });
    return true;
  }

  private async perform(wanted: Set<number>) {
    const { report, debug, options } = this;
    await mkdir(options.out, { recursive: true });
    const folder = await mkdtemp(
      join(resolve(options.out), report.started.replace(/[:.]/g, '-') + '-'),
    );
    this.folder = folder;
    report.gameLanguage = await resolveGameLanguage(options.game, options.gameLanguage);
    report.gameEncoding = resolveGameEncoding(report.gameLanguage, options.gameEncoding);
    console.log(messages(report.language).resultFolder + ' ' + folder);
    const execution = {
      ...options,
      engine: report.engine,
      gameLanguage: report.gameLanguage,
      gameEncoding: report.gameEncoding,
      folder,
      headed: report.headed,
      screenshots: report.screenshots,
      debug,
      skipDialogs: report.skipDialogs,
      play: report.mode === 'play',
    };
    for (const group of this.suites) {
      if (debug.stopped || report.tests.some((t) => t.busy)) break;
      const specs = group.specs.filter((s) => wanted.has(s.id));
      if (!specs.length) continue;
      await this.suite(specs, report, {
        ...execution,
        fileIndex: group.fileIndex,
        url: group.url,
        hooks: group.hooks,
      });
    }
    report.stopped = !!debug.stopped;
    report.passed =
      !report.stopped &&
      report.tests.length === report.total &&
      report.tests.every((t) => t.status === 'passed');
    report.finished = new Date().toISOString();
    const snapshot = { ...report, done: true };
    await Promise.all([
      writeFile(join(folder, 'report.json'), JSON.stringify(snapshot, null, 2)),
      saveReport(folder, snapshot),
    ]);
    const media = new Set<string>();
    for (const test of report.tests)
      for (const step of test.steps) {
        if (step.image) media.add(step.image);
        if (step.diagnosticImage) media.add(step.diagnosticImage);
        if (step.video) media.add(step.video);
      }
    this.archives.set(report.run, { folder, media });
    console.log(join(folder, 'report.html'));
  }
}
