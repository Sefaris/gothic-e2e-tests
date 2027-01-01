import { isResolution, type Resolution } from './resolution.ts';
import type { EngineSetting } from './engine.ts';
import {
  inspectInstallation,
  isProfile,
  validRequiredFiles,
  type RequiredFiles,
} from './installation.ts';
import { locate } from './locate.ts';
import { steamFolders } from './steam.ts';
import { windowsPath, windowsProgram } from './wine.ts';
import {
  messages,
  isLanguage,
  gameEncodings,
  type GameEncoding,
  type Language,
  type GameLanguage,
} from '../i18n/index.ts';
import { existsSync } from 'node:fs';
import { readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

/** Valid explicit screenshot policies. Auto resolves to a policy before a session starts. */
export const captures = ['all', 'manual', 'failure', 'off'] as const;
/** Capture all steps, manual requests and failures, failures alone, or no screenshots. */
export type Capture = (typeof captures)[number];
/** Backends provided by the optional LegacyAltRenderer installation. */
export const altRenderers = ['dx7', 'dx9', 'vulkan', 'vulkan-legacy', 'opengl'] as const;
/** A LegacyAltRenderer backend selected at launch. */
export type AltRenderer = (typeof altRenderers)[number];
/** Renderer values accepted in Studio, the CLI and project configuration. */
export const renderers = ['auto', 'no-dx11', 'dx11', ...altRenderers] as const;
export function isAltRenderer(value: string): value is AltRenderer {
  return altRenderers.some((name) => name === value);
}
/** Use the installation, skip or require GD3D11, or select a LegacyAltRenderer backend. */
export type Renderer = (typeof renderers)[number];
/** Local settings persisted by Studio. Relative paths resolve from the configuration file. */
export interface ProjectSettings {
  /** Language of Studio, reports and standard CLI messages. */
  language: Language;
  /** Game locale for test translations. Auto reads the Union language from SystemPack.ini. */
  gameLanguage: GameLanguage;
  /** Override the game's text encoding when a mod uses a different code page. */
  gameEncoding: GameEncoding;
  /** Decimal game font byte to Unicode character overrides for displayed text. */
  textMap: Record<string, string>;
  /** Optional nonempty loose files per INI profile. Use forward slashes relative to the game root. */
  requiredFiles?: RequiredFiles;
  /** Game installation root containing System and Data. */
  game: string;
  /** Select an edition or detect it from the installed executables. */
  engine: EngineSetting;
  /** Requested game dimensions, default `640x480`. */
  resolution: Resolution;
  /** Renderer for this launch. Defaults to the installed renderer. */
  renderer: Renderer;
  /** Allow this game to launch alongside another installation using MultiProcess. */
  multiProcess: boolean;
  /** INI filename under System, for example `GothicGame.ini`. */
  profile: string;
  /** Default slot for game.load() and game.saveSlot(). Gothic I uses 1–15 and Gothic II uses 1–20. */
  slot: number;
  /** Parent folder for timestamped reports, screenshots and recordings. */
  out: string;
  /** Startup and world loading timeout in milliseconds, from 1000 to 1800000. Defaults to 90000. */
  timeout: number;
  /** Time allowed for process exit after the quit handshake, in milliseconds. Defaults to 8000. */
  shutdownTimeout: number;
  /** Studio launch mode. CLI test runs default to headless. */
  mode: 'window' | 'headless';
  /** Enable the game's sound engine on a hidden desktop. Off by default. */
  headlessAudio: boolean;
  /** Select automatic capture, explicit captures, failures or no images. */
  screenshots: Capture | 'auto';
  /** Advance past spoken lines while preserving choices. */
  skipDialogs: boolean;
  /** Visible playback speed from 1 to 8. Defaults to 5. */
  timeMultiplier: number;
  /** Reuse the game process for compatible tests within one file. */
  reuseGame: boolean;
}

export const standard: ProjectSettings = {
  language: 'en',
  gameLanguage: 'auto',
  gameEncoding: 'auto',
  textMap: {},
  requiredFiles: {},
  engine: 'auto',
  resolution: '640x480',
  renderer: 'auto',
  multiProcess: false,
  game: 'game',
  profile: 'GothicGame.ini',
  slot: 1,
  out: 'gothic-results',
  timeout: 90000,
  shutdownTimeout: 8000,
  mode: 'window',
  headlessAudio: false,
  screenshots: 'auto',
  skipDialogs: true,
  timeMultiplier: 5,
  reuseGame: true,
};

export function validate(data: unknown): ProjectSettings {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error(messages('en').badJson);
  // Read legacy projects, but write only the canonical option on the next save.
  const { speed, ...values } = data as Record<string, unknown>;
  const t = messages(values.language);
  if (!Object.hasOwn(values, 'timeMultiplier') && speed !== undefined)
    values.timeMultiplier = speed;
  for (const key of Object.keys(values)) {
    if (!Object.hasOwn(standard, key)) throw Error(t.unknownKey + ' ' + key);
  }
  const s = { ...standard, ...values };
  if (!isLanguage(s.language) || (s.gameLanguage !== 'auto' && !isLanguage(s.gameLanguage)))
    throw Error(t.badLanguage);
  if (!gameEncodings.includes(s.gameEncoding))
    throw Error(t.badOptions + ' gameEncoding (' + gameEncodings.join(', ') + ')');
  for (const key of ['game', 'out'] as const) {
    if (typeof s[key] !== 'string' || !s[key].trim() || /[\0\n\r]/.test(s[key]))
      throw Error(t.badPath + ' ' + key);
  }
  if (typeof s.profile !== 'string' || !/^[\w.-]+\.ini$/i.test(s.profile))
    throw Error(t.badProfile);
  if (!validRequiredFiles(s.requiredFiles)) throw Error(t.badOptions + ' requiredFiles');
  if (!renderers.includes(s.renderer))
    throw Error(t.badOptions + ' renderer (' + renderers.join(', ') + ')');
  if (!isResolution(s.resolution)) throw Error(t.badResolution);
  if (!Number.isInteger(s.slot) || s.slot < 1 || s.slot > 20) throw Error(t.badSlot);
  if (!Number.isInteger(s.timeout) || s.timeout < 1000 || s.timeout > 1800000)
    throw Error(t.badTimeout);
  if (
    !Number.isInteger(s.shutdownTimeout) ||
    s.shutdownTimeout < 1000 ||
    s.shutdownTimeout > 1800000
  )
    throw Error(t.badOptions + ' shutdownTimeout (1000..1800000 ms)');
  if (
    !s.textMap ||
    typeof s.textMap !== 'object' ||
    Array.isArray(s.textMap) ||
    Object.entries(s.textMap).some(
      ([byte, char]) =>
        !/^[1-9]\d{0,2}$/.test(byte) ||
        Number(byte) > 255 ||
        typeof char !== 'string' ||
        !/^[^\p{Cc}\p{Cs}]$/u.test(char),
    )
  )
    throw Error(t.badOptions + ' textMap (1..255 → Unicode)');
  if (!Number.isInteger(s.timeMultiplier) || s.timeMultiplier < 1 || s.timeMultiplier > 8)
    throw Error(t.badSpeed);
  if (
    !['auto', 'g1', 'g2'].includes(s.engine) ||
    !['window', 'headless'].includes(s.mode) ||
    typeof s.skipDialogs !== 'boolean' ||
    typeof s.headlessAudio !== 'boolean' ||
    typeof s.multiProcess !== 'boolean' ||
    typeof s.reuseGame !== 'boolean' ||
    (s.screenshots !== 'auto' && !captures.includes(s.screenshots))
  )
    throw Error(t.badOptions);
  return s;
}

export const configName = 'gothic-test.config.json';
export const exampleName = 'gothic-test.config.example.json';

export async function readSettings(file: string, required = false): Promise<ProjectSettings> {
  const example = join(dirname(file), exampleName);
  const local = existsSync(file);
  const source = !local && basename(file) === configName && existsSync(example) ? example : file;
  if (!required && !local && source === file) return { ...standard };
  try {
    return validate(JSON.parse((await readFile(source, 'utf8')).replace(/^\uFEFF/, '')));
  } catch (error) {
    throw Error(source + ' — ' + (error instanceof Error ? error.message : String(error)), {
      cause: error,
    });
  }
}

export function runtime(file: string, settings: ProjectSettings) {
  const { game, out, mode, screenshots, ...rest } = settings;
  const headed = mode === 'window';
  const capture: Capture = screenshots === 'auto' ? (headed ? 'manual' : 'all') : screenshots;
  return {
    ...rest,
    headed,
    screenshots: capture,
    game: resolve(dirname(file), game),
    out: resolve(dirname(file), out),
  };
}

export async function describeSettings(file: string, values: ProjectSettings) {
  const { game, out } = runtime(file, values);
  const [installation, steam] = await Promise.all([
    inspectInstallation(game, values.engine, values.profile, values.requiredFiles),
    steamFolders(),
  ]);
  return { file, values, game, out, ...installation, steam };
}

export async function pickDirectory(file: string, initial: string, language: Language = 'en') {
  if (typeof initial !== 'string' || /[\0\n\r]/.test(initial))
    throw Error(messages(language).badPath);
  const helper =
    process.env.GOTHIC_TEST_DESKTOP || join(import.meta.dirname, '../GothicDesktop.exe');
  const path = resolve(dirname(file), initial);
  let start = path;
  while (!existsSync(start) && dirname(start) !== start) start = dirname(start);
  const run = async (program: string, args: string[]) => {
    const { stdout } = await promisify(execFile)(...windowsProgram(program, args), {
      windowsHide: true,
    });
    return stdout;
  };
  try {
    const folder = await run(helper, ['--pick-folder', windowsPath(start)]);
    if (!folder || process.platform === 'win32') return folder || null;
    return (await run('winepath.exe', ['-u', folder])).trimEnd();
  } catch {
    throw Error(messages(language).badPicker);
  }
}

export async function gameOptions(
  file: string,
  input: { game: string; profile: string; engine?: EngineSetting },
  language: Language = 'en',
  requiredFiles: RequiredFiles = {},
) {
  const { game, profile } = validate({
    language,
    engine: input.engine ?? standard.engine,
    game: input.game,
    profile: input.profile,
  });
  const root = resolve(dirname(file), game);
  const system = locate(root, 'System');
  const [names, installation] = await Promise.all([
    readdir(system, { withFileTypes: true }).catch(() => []),
    inspectInstallation(root, input.engine ?? 'auto', profile, requiredFiles),
  ]);
  const candidates = names.filter((f) => !f.isDirectory() && /^[\w.-]+\.ini$/i.test(f.name));
  const profiles = (
    await Promise.all(
      candidates.map(async ({ name }) => ((await isProfile(join(system, name))) ? name : '')),
    )
  )
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, language, { numeric: true }));
  const saves = locate(root, 'saves_' + profile.slice(0, -4).toLowerCase());
  const slots = Array.from({ length: 20 }, (_, i) => i + 1).filter((id) =>
    existsSync(locate(saves, 'savegame' + id, 'SAVEINFO.SAV')),
  );
  return { root, profiles, slots, ...installation };
}

export async function writeSettings(file: string, input: unknown): Promise<ProjectSettings> {
  const data = validate(input);
  if (basename(file).toLowerCase() === exampleName)
    throw Error(messages(data.language).exampleReadOnly);
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
  return data;
}
