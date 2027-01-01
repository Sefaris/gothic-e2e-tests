import { runOfflineCli } from './offline/cli.ts';
import { installBridge } from './project/bridge.ts';
import { message } from './errors.ts';
import { installRunner } from './project/dependency.ts';
import { installSkill, updateAgent } from './project/skill.ts';
import { messages } from './i18n/index.ts';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { discover } from './execution/discovery.ts';
import { openStudio } from './studio/desktop.ts';
import { initProject } from './project/init.ts';
import { Studio } from './studio/controller.ts';
import {
  configName,
  isAltRenderer,
  readSettings,
  renderers,
  runtime,
  validate,
} from './project/settings.ts';
import { serve } from './studio/server.ts';
import { liveClient, liveServer } from './live/cli.ts';

function usage(t: ReturnType<typeof messages>) {
  return `gothic-test offline setup [--python EXE] [--zenkit-dir DIR]
gothic-test offline inspect FILE [--help]
gothic-test init [--no-install]
gothic-test install-skill
gothic-test update-agent [--check]
gothic-test test [file|directory] [--allow-test-fixtures]
gothic-test live <name> [--slot N | --new-game] [--fair [--fair-motor] | --assisted] [--learned-map FILE] [--sync VAR1,VAR2] [--show-commands] [--trace | --trace-raw] [--headless | --headed [--allow-physical-mouse]] [--virtual-pointer --allow-test-fixtures]
gothic-test send <name> mouse physical on|off|status
gothic-test send <name> virtualmouse world|paused move|drag|click [DX DY ...]
gothic-test send <name> testfixture NAME
gothic-test sessions
gothic-test attach <name>
gothic-test send <name> get_state|move forward 2000|turn left 250|interact|follow NAME|compare NAME|stop|quit
gothic-test send <name> draw|sheath|weapon|jump|sneak|inventory|attack [forward|left|right] [ms]|block [ms]
gothic-test send <name> observe [radius=1500 fov=120 limit=20] | observe subscribe [rate=5]
gothic-test send <name> nearby npc|items|mobs [radius] | inspect ID | raycast direction=forward distance=500
gothic-test send <name> waypoints list [local|discovered|all] [offset=N] [limit=N] | waypoints export | npc find TEXT
gothic-test send <name> journal open|state|close
gothic-test send <name> dialog history [after=N] [limit=N] | combat state [after=N]
gothic-test send <name> draw melee|ranged [key=DIGIT] | draw spell
gothic-test send <name> spell state | spell select INSTANCE|DIGIT | spell cycle [next|previous|up] | spell cast [ID]
gothic-test send <name> loot state | loot open ID | loot take INSTANCE
gothic-test send <name> waypoints nearby RADIUS | waypoints find TEXT | route to NAME [avoid=FROM:TO]
gothic-test send <name> navigate waypoint NAME | navigate entity ID | navigation status | action status ID
gothic-test send <name> sequence [--wait] @plan.json | cancel ID
gothic-test send <name> passage [distance]
gothic-test send <name> combat watch|state|off | combat retreat WP... | escape WP... | follow npc:ID [distance]
gothic-test send <name> combat watch [radius=0..1500] [interrupt=on|off] [after=N]
gothic-test send <name> access state | ranged shoot npc:ID | ranged state npc:ID
gothic-test send <name> dialog choose SCRIPT snapshot=N | dialog verify
gothic-test send <name> checkpoint slots | checkpoint save N [overwrite=true] | checkpoint load N [receipt=ID] | checkpoint status
gothic-test send <name> newgame | newgame status
gothic-test send <name> overlay set ID [x=0 y=0 ttl=3000 color=FFFFFF] TEXT | overlay remove ID | overlay clear
gothic-test send <name> actions | interact ID | dialog state | dialog choose ID | dialog skip [all]
gothic-test send <name> inventory state|open|close|list | item pick ID | journal active
gothic-test send <name> inventory press up|down|left|right tick=N | inventory press action INSTANCE tick=N
gothic-test send <name> item use|equip INSTANCE | trade stock  (--assisted)
gothic-test send <name> quest_state | flag get SYMBOL | flags get SYMBOL1 SYMBOL2
gothic-test send <name> dialog inspect NPC_ID | journal list | journal inspect QUEST_ID
gothic-test send <name> snapshot fields=hero,nearby,dialog,quests,flags [flags=Kapitel,RavenAway]
gothic-test install-bridge [--check] [--game <path>] [--config <file.json>]
  ${t.bridgeHelp}
gothic-test list [file|directory] [--grep text]
gothic-test studio [file|directory | --live] [--browser | --no-open]
gothic-test test [file|directory]
  --lang en|pl|de|ru          ${t.cliLanguage}
  --game-language auto|en|pl|de|ru   ${t.gameLanguage}
  --game-encoding auto|windows-1250|windows-1251|windows-1252   ${t.gameEncoding}
  --engine auto|g1|g2         Gothic I / Gothic II
  --game <path>               ${t.cliGame} (GOTHIC_TEST_GAME)
  --profile <filename.ini>    ${t.cliProfile} (GothicGame.ini)
  --headed | --headless       ${t.cliMode}
  --headless-audio | --no-headless-audio   ${t.headlessAudio}
  --renderer ${renderers.join('|')}
  --no-dx11                   ${t.disableDx11}
  --alt-renderer [API]        ${t.altRenderer} (DX9)
  --dx11                      GD3D11
  --multiprocess | --single-process   ${t.multiProcess}
  --config <file.json>        ${t.cliConfig}
  --slot <1-20>               ${t.slot}
  --skip-dialogs | --full-dialogs
  --resolution <WxH>          ${t.resolution} (640x480)
  --time-multiplier <1-8>     ${t.cliSpeed} (--speed)
  --shutdown-timeout <ms>     ${t.shutdownTimeoutMs}
  --reuse-game | --isolate    ${t.cliReuse}
  --grep <text>               ${t.cliGrep}
  --screenshots all|manual|failure|off
  --trace                     ${t.cliTrace}
  --minidump                  ${t.cliMinidump}
  --out <directory>           ${t.output}`;
}

/**
 * Run the CLI from a Node.js script. Test runs set process.exitCode and Studio starts a local server.
 * Use install-bridge to install or update the DLL without loading any test files. Add --check for a read-only comparison.
 * @param args Arguments after the executable name, typically process.argv.slice(2).
 * @param defaultSpec Test file or directory used when the user omits a path. Defaults to tests.
 * @param defaults Project-specific defaults for a wrapper script. An explicit --config takes precedence.
 * @example
 * await runCli(['list', '--grep', 'Inventory']);
 */
export async function runCli(
  args: string[],
  defaultSpec = 'tests',
  defaults: {
    /** Path to the default configuration file, relative to the working directory. */
    config?: string;
  } = {},
): Promise<void> {
  if (args[0] === 'offline') {
    await runOfflineCli(args.slice(1));
    return;
  }
  if (args[0] && ['send', 'attach', 'sessions'].includes(args[0])) {
    try {
      await liveClient(args);
    } catch (error) {
      console.error(JSON.stringify({ error: message(error) }));
      process.exitCode = 1;
    }
    return;
  }
  const command =
    args[0] &&
    [
      'test',
      'studio',
      'list',
      'live',
      'init',
      'install-skill',
      'update-agent',
      'install-bridge',
    ].includes(args[0])
      ? args[0]
      : undefined;
  // A bare --alt-renderer keeps the configured backend (DX9 by default).
  // Consume a following backend name, but leave a positional test path alone.
  const cliArgs = command ? args.slice(1) : [...args];
  const altIndex = cliArgs.indexOf('--alt-renderer');
  if (altIndex >= 0) {
    const backend = cliArgs[altIndex + 1] ?? '';
    if (isAltRenderer(backend) || /^dx\d+$/i.test(backend)) cliArgs[altIndex] = '--renderer';
  }
  const { values, positionals } = parseArgs({
    args: cliArgs,
    allowPositionals: true,
    options: {
      check: { type: 'boolean' },
      'new-game': { type: 'boolean' },
      'show-commands': { type: 'boolean' },
      'fair-motor': { type: 'boolean' },
      'allow-physical-mouse': { type: 'boolean' },
      'virtual-pointer': { type: 'boolean' },
      'allow-test-fixtures': { type: 'boolean' },
      fair: { type: 'boolean' },
      assisted: { type: 'boolean' },
      'learned-map': { type: 'string' },
      sync: { type: 'string' },
      live: { type: 'boolean' },
      'no-install': { type: 'boolean' },
      lang: { type: 'string' },
      language: { type: 'string' },
      'game-language': { type: 'string' },
      'game-encoding': { type: 'string' },
      resolution: { type: 'string' },
      engine: { type: 'string' },
      game: { type: 'string' },
      profile: { type: 'string' },
      config: { type: 'string' },
      slot: { type: 'string' },
      'skip-dialogs': { type: 'boolean' },
      'full-dialogs': { type: 'boolean' },
      'no-dx11': { type: 'boolean' },
      dx11: { type: 'boolean' },
      renderer: { type: 'string' },
      'alt-renderer': { type: 'boolean' },
      multiprocess: { type: 'boolean' },
      'multi-process': { type: 'boolean' },
      'single-process': { type: 'boolean' },
      'time-multiplier': { type: 'string' },
      'shutdown-timeout': { type: 'string' },
      speed: { type: 'string' },
      'reuse-game': { type: 'boolean' },
      isolate: { type: 'boolean' },
      out: { type: 'string' },
      grep: { type: 'string', default: '' },
      ui: { type: 'boolean' },
      headed: { type: 'boolean' },
      headless: { type: 'boolean' },
      'headless-audio': { type: 'boolean' },
      'no-headless-audio': { type: 'boolean' },
      trace: { type: 'boolean' },
      'trace-raw': { type: 'boolean' },
      minidump: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      screenshots: { type: 'string' },
      browser: { type: 'boolean' },
      'no-open': { type: 'boolean' },
    },
  });
  const [input = defaultSpec] = positionals;
  if (command === 'update-agent' && !values.help) {
    if (positionals.length) {
      process.exitCode = 2;
      console.error('gothic-test update-agent [--check]');
      return;
    }
    const result = await updateAgent(process.cwd(), values.check);
    console.log(JSON.stringify(result));
    if (!result.current) process.exitCode = 1;
    return;
  }
  const config = resolve(values.config ?? defaults.config ?? configName);
  const saved = await readSettings(config, values.config !== undefined);
  const preferred = validate({
    ...saved,
    resolution: values.resolution ?? saved.resolution,
    language: values.lang ?? values.language ?? saved.language,
    gameLanguage: values['game-language'] ?? saved.gameLanguage,
    gameEncoding: values['game-encoding'] ?? saved.gameEncoding,
    headlessAudio: values['no-headless-audio']
      ? false
      : (values['headless-audio'] ?? saved.headlessAudio),
  });
  const t = messages(preferred.language);
  const ui = command === 'studio' || !!values.ui;
  if (
    values.help ||
    !input ||
    positionals.length > 1 ||
    ((command === 'init' || command === 'install-skill' || command === 'install-bridge') &&
      positionals.length > 0) ||
    (values.check && command !== 'install-bridge' && command !== 'update-agent') ||
    (command === 'live' &&
      (!positionals.length || ui || (values['new-game'] && values.slot !== undefined))) ||
    (command !== 'live' &&
      (values['new-game'] ||
        values['show-commands'] ||
        values['fair-motor'] ||
        values['allow-physical-mouse'] ||
        values['virtual-pointer'] ||
        values['trace-raw'] ||
        values.sync !== undefined ||
        values.fair ||
        values.assisted ||
        values['learned-map'])) ||
    (values.assisted && (values.fair || values['fair-motor'])) ||
    (values['allow-physical-mouse'] && !values.headed) ||
    (command === 'live' &&
      (values['virtual-pointer'] || values['allow-test-fixtures']) &&
      !values.assisted) ||
    (values.live && (command !== 'studio' || positionals.length > 0)) ||
    (values['skip-dialogs'] && values['full-dialogs']) ||
    (values.dx11 && (values['no-dx11'] || values['alt-renderer'] || values.renderer)) ||
    (values.renderer &&
      (values['no-dx11'] || values['alt-renderer']) &&
      !isAltRenderer(values.renderer)) ||
    ((values.multiprocess || values['multi-process']) && values['single-process']) ||
    (values['reuse-game'] && values.isolate) ||
    (values.headless && values.headed) ||
    (values['headless-audio'] && values['no-headless-audio']) ||
    (values.browser && values['no-open'])
  ) {
    console.log(usage(t));
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  let renderer = saved.renderer;
  if (values.renderer !== undefined)
    renderer = validate({ ...preferred, renderer: values.renderer }).renderer;
  else if (values['alt-renderer'])
    renderer = isAltRenderer(saved.renderer) ? saved.renderer : 'dx9';
  else if (values['no-dx11']) renderer = 'no-dx11';
  else if (values.dx11) renderer = 'dx11';
  const multiProcess = values['single-process']
    ? false
    : (values.multiprocess ?? values['multi-process'] ?? saved.multiProcess);
  if (command === 'install-skill') {
    const { target, created } = await installSkill(process.cwd());
    console.log((created ? t.skillInstalled : t.skillExists) + ' ' + target);
    return;
  }
  if (command === 'init') {
    const settings = validate({
      ...preferred,
      renderer,
      multiProcess,
      engine: values.engine ?? preferred.engine,
      game: values.game ?? preferred.game,
    });
    await initProject(process.cwd(), settings);
    if (!values['no-install']) await installRunner(process.cwd());
    console.log(
      t.cliInit +
        ' npm run tests:studio, npm run tests:bridge, npm run tests:run, npm run tests:list.',
    );
    return;
  }
  const game = values.game ?? process.env.GOTHIC_TEST_GAME;
  if (command === 'install-bridge') {
    try {
      const destination = validate({
        ...preferred,
        engine: values.engine ?? preferred.engine,
        game: game === undefined ? saved.game : resolve(game),
      });
      const result = await installBridge(runtime(config, destination), values.check);
      console.log(result.message + ' · ' + result.target);
      if (result.backup) console.log(t.bridgeBackup + ' · ' + result.backup);
      if (!result.current) process.exitCode = 1;
    } catch (error) {
      console.error(message(error));
      process.exitCode = 2;
    }
    return;
  }
  const suites = command === 'live' || values.live ? [] : await discover(input, values.grep);
  if (command === 'list') {
    for (const group of suites)
      for (const test of group.specs)
        console.log(group.file + ':' + (test.line ?? '?') + '  ' + test.name);
    return;
  }

  const settings = validate({
    ...preferred,
    engine: values.engine ?? preferred.engine,
    game: game === undefined ? saved.game : resolve(game),
    profile: values.profile ?? saved.profile,
    slot: Number(values.slot ?? process.env.GOTHIC_TEST_SLOT ?? saved.slot),
    timeMultiplier: Number(values['time-multiplier'] ?? values.speed ?? saved.timeMultiplier),
    shutdownTimeout: Number(values['shutdown-timeout'] ?? saved.shutdownTimeout),
    reuseGame: values.isolate ? false : (values['reuse-game'] ?? saved.reuseGame),
    out: values.out === undefined ? saved.out : resolve(values.out),
    mode: values.headed ? 'window' : values.headless || !ui ? 'headless' : saved.mode,
    skipDialogs: values['full-dialogs'] ? false : (values['skip-dialogs'] ?? saved.skipDialogs),
    renderer,
    multiProcess,
    screenshots: values.screenshots ?? (values.trace ? 'all' : saved.screenshots),
  });
  const options = {
    ...runtime(config, settings),
    ...(values['allow-test-fixtures'] && { allowTestFixtures: true }),
  };
  if (command === 'live') {
    try {
      await liveServer(input, {
        ...options,
        newGame: !!values['new-game'],
        showCommands: !!values['show-commands'],
        ...(values['fair-motor'] && { fairMotor: true }),
        ...(values['allow-physical-mouse'] && { allowPhysicalMouse: true }),
        ...(values['virtual-pointer'] && { virtualPointer: true }),
        ...(values['trace-raw']
          ? { traceMode: 'raw' as const }
          : values.trace
            ? { traceMode: 'summary' as const }
            : {}),
        policy: values.assisted ? 'assisted' : 'fair',
        ...(values['learned-map'] && { learnedMap: resolve(values['learned-map']) }),
        sync: values.sync ?? '',
        minidump: !!values.minidump,
      });
    } catch (error) {
      console.error(JSON.stringify({ error: message(error) }));
      process.exitCode = 1;
    }
    return;
  }
  if (!ui && settings.screenshots === 'auto') options.screenshots = 'manual';
  const studio = new Studio(
    { input, config, settings, ...options, minidump: !!values.minidump, grep: values.grep },
    suites,
  );
  if (ui) {
    const panel = await serve(studio);
    console.log('Gothic E2E Studio ' + panel.url);
    console.log(t.cliStudio);
    if (!values['no-open']) openStudio(studio, panel, !!values.browser);
    return;
  }

  studio.start(
    studio.report.catalog.map((s) => s.id),
    'run',
    options.screenshots,
  );
  await studio.pending;
  process.exitCode = studio.report.passed ? 0 : 1;
}
