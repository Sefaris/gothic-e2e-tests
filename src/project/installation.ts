import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { bridgeName, isX86Dll, maxBridgeBytes } from './bridge-release.ts';
import { join } from 'node:path';
import { executable, resolveEngine, type EngineSetting } from './engine.ts';
import { locate } from './locate.ts';

async function hasFile(path: string) {
  const info = await stat(path).catch(() => null);
  return !!info?.isFile() && info.size > 0;
}

export async function isProfile(path: string) {
  const text = await readFile(path, 'latin1').catch(() => '');
  return /^\s*\[FILES\]/im.test(text) && /^\s*\[SETTINGS\]/im.test(text);
}

/** Recognize an existing GothicTest installation in the New Balance test slot.
 * The filename alone is insufficient. Other plugins can use the same slot. */
export async function installedBridgeName(autorun: string) {
  if (await lstat(locate(autorun, bridgeName)).catch(() => null)) return bridgeName;
  const slot = 'NB_UNION_PLUGIN_ALLOWED_04.DLL';
  const path = locate(autorun, slot);
  const file = await lstat(path).catch(() => null);
  if (!file?.isFile() || file.size > maxBridgeBytes || file.size < 64) return bridgeName;
  const bytes = await readFile(path);
  return isX86Dll(bytes) &&
    bytes.includes(bridgeName) &&
    bytes.includes('GOTHIC_TEST_SESSION') &&
    bytes.includes('GOTHIC_TEST_CAPTURE')
    ? slot
    : bridgeName;
}

// Check markers without loading code from a selected game directory.
async function unionLoader(path: string) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || info.size > 32 * 1024 * 1024) return false;
  const bytes = await readFile(path).catch(() => null);
  return bytes?.includes(Buffer.from('Union\0', 'utf16le')) ?? false;
}

export async function inspectInstallation(root: string, setting: EngineSetting, profile: string) {
  const system = locate(root, 'System');
  const engine = resolveEngine(system, setting);
  const binary = executable(system, engine);
  const files = {
    game: ['System/' + binary],
    union: ['System/Shw32.dll', 'System/Union.patch', 'Data/Union.vdf'],
    bridge: ['System/Autorun/' + (await installedBridgeName(locate(system, 'Autorun')))],
    profile: ['System/' + profile],
    data: [
      'System/Gothic.ini',
      'System/Vdfs32g.dll',
      'System/Mss32.dll',
      'System/BinkW32.dll',
      'VDFS.CFG',
    ],
  };
  const data = locate(root, 'Data');
  const [results, archives] = await Promise.all([
    Promise.all(
      Object.values(files)
        .flat()
        .map(async (name) => {
          const path = locate(root, name);
          if (name === 'System/Shw32.dll') return unionLoader(path);
          if (name === 'System/' + profile) return isProfile(path);
          return hasFile(path);
        }),
    ),
    readdir(data, { withFileTypes: true }).catch(() => []),
  ]);
  const missing = Object.values(files)
    .flat()
    .filter((_, i) => !results[i]);
  let hasArchive = false;
  for (const entry of archives) {
    if (/^union/i.test(entry.name) || !/\.(vdf|mod)$/i.test(entry.name)) continue;
    if (entry.isFile() || (entry.isSymbolicLink() && (await hasFile(join(data, entry.name))))) {
      hasArchive = true;
      break;
    }
  }
  if (!hasArchive) {
    files.data.push('Data/*.vdf');
    missing.push('Data/*.vdf');
  }
  const checks = (Object.keys(files) as (keyof typeof files)[]).map((key) => ({
    key,
    files: files[key],
    ok: files[key].every((name) => !missing.includes(name)),
  }));
  return { engine, binary, checks, missing };
}
