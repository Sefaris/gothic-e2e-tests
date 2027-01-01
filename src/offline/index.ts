import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const version = '1.3.0.4';

/** Static inspection outcome; unsupported is distinct from failure. */
export type OfflineStatus = 'PASS' | 'FAIL' | 'UNSUPPORTED';
/** Explicitly parsed resource extensions. */
export type OfflineFormat = 'ZEN' | 'DAT' | 'MAN' | 'MDH' | 'TEX' | 'VDF' | 'MOD';
/** One structural or requested assertion. */
export interface OfflineCheck {
  /** Assertion identifier. */
  kind: string;
  /** Requested or structural expectation. */
  expected: unknown;
  /** Observed value from the parser. */
  actual: unknown;
  /** True only when the observed value meets the expectation. */
  passed: boolean;
}
/** Options for the isolated ZenKit helper and format-specific checks. */
export interface OfflineOptions {
  /** Python 3.10+ executable path. */
  python?: string;
  /** Directory containing the pinned ZenKit binding. */
  zenkitDir?: string;
  /** ZEN edition; auto uses ZenKit detection. */
  engine?: 'auto' | 'g1' | 'g2';
  /** Required VOB names in a ZEN. */
  vobs?: string[];
  /** Required waypoint names in a ZEN. */
  waypoints?: string[];
  /** Required graph reachability between unique waypoint names. */
  routes?: [string, string][];
  /** Required compiled DAT symbol names. */
  symbols?: string[];
  /** Required MDH bone names. */
  bones?: string[];
  /** Required virtual archive file paths. */
  files?: string[];
  /** Minimum positive MAN frame count. */
  minFrames?: number;
}
/** Machine-readable evidence of a static-only inspection. */
export interface OfflineReport {
  /** Execution backend identifier. */
  backend: 'zenkit-static';
  /** Coverage boundary; not a live game result. */
  coverage: 'static-only';
  /** Overall static outcome. */
  status: OfflineStatus;
  /** Pinned and required ZenKit binding version. */
  zenkitVersion: string;
  /** Absolute path of the inspected input. */
  file: string;
  /** SHA-256 of the input bytes, or null before a read. */
  sha256: string | null;
  /** Input extension. */
  format: string;
  /** Observed metadata; keys vary with asset format. */
  facts: Record<string, unknown>;
  /** Structural and explicitly requested assertions. */
  checks: OfflineCheck[];
  /** Parser diagnostics. */
  warnings: string[];
  /** Reason for failure or unsupported operation. */
  error?: string;
}

function cache(options: OfflineOptions) {
  return resolve(
    options.zenkitDir ??
      process.env.GOTHIC_TEST_ZENKIT_DIR ??
      join('.gothic-test', 'zenkit', version),
  );
}

function python(options: OfflineOptions) {
  return options.python ?? process.env.GOTHIC_TEST_PYTHON ?? 'python';
}

async function invoke(options: OfflineOptions, request: object): Promise<unknown> {
  const { stdout } = await run(
    python(options),
    ['-I', '-B', join(import.meta.dirname, 'inspect.py'), cache(options), JSON.stringify(request)],
    { timeout: 120_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
  );
  return JSON.parse(stdout);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function status(value: unknown): value is OfflineStatus {
  return value === 'PASS' || value === 'FAIL' || value === 'UNSUPPORTED';
}

function check(value: unknown): value is OfflineCheck {
  return (
    isRecord(value) &&
    typeof value.kind === 'string' &&
    typeof value.passed === 'boolean' &&
    'expected' in value &&
    'actual' in value
  );
}

function formatOf(path: string): OfflineFormat | undefined {
  switch (extname(path).slice(1).toUpperCase()) {
    case 'ZEN':
      return 'ZEN';
    case 'DAT':
      return 'DAT';
    case 'MAN':
      return 'MAN';
    case 'MDH':
      return 'MDH';
    case 'TEX':
      return 'TEX';
    case 'VDF':
      return 'VDF';
    case 'MOD':
      return 'MOD';
    default:
      return undefined;
  }
}

/** Install only the pinned official ZenKit wheel into a local cache; no game is required. */
export async function setupZenKit(options: OfflineOptions = {}): Promise<string> {
  const location = cache(options);
  await mkdir(location, { recursive: true });
  const result = await invoke(options, { probe: true }).catch(() => undefined);
  if (!isRecord(result) || result.status !== 'PASS' || result.version !== version) {
    await run(
      python(options),
      [
        '-I',
        '-m',
        'pip',
        '--disable-pip-version-check',
        'install',
        '--index-url',
        'https://pypi.org/simple',
        '--no-deps',
        '--only-binary=:all:',
        '--require-hashes',
        '--target',
        location,
        '--upgrade',
        '-r',
        join(import.meta.dirname, 'requirements.txt'),
      ],
      { timeout: 300_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    );
  }
  const probe = await invoke(options, { probe: true });
  if (!isRecord(probe) || probe.status !== 'PASS' || probe.version !== version) {
    throw new Error('Pinned ZenKit installation could not be verified');
  }
  return location;
}

/** Inspect one explicit local resource with real ZenKit; never launches Gothic, never writes the input. */
export async function inspectOfflineAsset(
  path: string,
  options: OfflineOptions = {},
): Promise<OfflineReport> {
  const file = resolve(path);
  const format = formatOf(file);
  const report: OfflineReport = {
    backend: 'zenkit-static',
    coverage: 'static-only',
    status: 'FAIL',
    zenkitVersion: version,
    file,
    sha256: null,
    format: format ?? extname(file),
    facts: {},
    checks: [],
    warnings: [],
  };
  if (!format) return { ...report, status: 'UNSUPPORTED', error: 'Unsupported asset extension' };
  const supported =
    (format === 'ZEN' ||
      !(options.vobs?.length || options.waypoints?.length || options.routes?.length)) &&
    (format === 'DAT' || !options.symbols?.length) &&
    (format === 'MDH' || !options.bones?.length) &&
    (format === 'VDF' || format === 'MOD' || !options.files?.length) &&
    (format === 'MAN' || options.minFrames === undefined);
  if (!supported)
    return { ...report, status: 'UNSUPPORTED', error: 'Assertions do not match the asset format' };
  if (
    options.minFrames !== undefined &&
    (!Number.isSafeInteger(options.minFrames) || options.minFrames < 1)
  ) {
    return { ...report, error: 'minFrames must be a positive integer' };
  }
  try {
    if (!(await stat(file)).isFile()) throw new Error('Input is not a regular file');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    report.sha256 = hash.digest('hex');
    const result = await invoke(options, {
      file,
      format,
      engine: options.engine ?? 'auto',
      vobs: options.vobs ?? [],
      waypoints: options.waypoints ?? [],
      routes: options.routes ?? [],
      symbols: options.symbols ?? [],
      bones: options.bones ?? [],
      files: options.files ?? [],
      minFrames: options.minFrames ?? null,
      probe: false,
    });
    if (
      !isRecord(result) ||
      !status(result.status) ||
      !isRecord(result.facts) ||
      !Array.isArray(result.checks) ||
      !result.checks.every(check) ||
      !Array.isArray(result.warnings) ||
      !result.warnings.every((w) => typeof w === 'string') ||
      (result.status === 'PASS' &&
        (result.version !== version || result.checks.some((c) => !c.passed)))
    ) {
      throw new Error('Invalid ZenKit helper response');
    }
    return {
      ...report,
      status: result.status,
      facts: result.facts,
      checks: result.checks,
      warnings: result.warnings,
      ...(typeof result.error === 'string' ? { error: result.error } : {}),
    };
  } catch (error) {
    return { ...report, error: error instanceof Error ? error.message : String(error) };
  }
}
