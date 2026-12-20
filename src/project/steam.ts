import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { promisify } from 'node:util';
import { executable, type Engine } from './engine.ts';

async function steamRoot() {
  const fallback = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Steam');
  if (process.platform !== 'win32') return fallback;
  const reg = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
  try {
    const { stdout } = await promisify(execFile)(
      reg,
      ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
      { windowsHide: true, timeout: 1500 },
    );
    const path = /SteamPath\s+REG_SZ\s+(.+)/i.exec(stdout)?.[1]?.trim();
    if (path && isAbsolute(path) && existsSync(path)) return normalize(path);
  } catch {
    /* Steam may not be installed. */
  }
  return fallback;
}

// Read only library locations. Never start Steam or modify its manifests.
export async function steamFolders(root?: string) {
  const steam = root ?? (await steamRoot());
  const vdf = await readFile(join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8').catch(
    () => '',
  );
  const libraries = new Map([[normalize(steam).toLowerCase(), normalize(steam)]]);
  for (const match of vdf.matchAll(/^\s*"path"\s+"([^"\r\n]+)"/gim)) {
    const path = normalize(match[1]!.replaceAll('\\\\', '\\'));
    if (isAbsolute(path)) libraries.set(path.toLowerCase(), path);
  }
  function candidates(engine: Engine) {
    const folder = engine === 'g1' ? 'Gothic' : 'Gothic II';
    const paths = Array.from(libraries.values(), (library) =>
      join(library, 'steamapps', 'common', folder),
    );
    const installed = paths.filter((path) => {
      const system = join(path, 'System');
      return existsSync(join(system, executable(system, engine)));
    });
    return {
      installed,
      paths: [...installed, ...paths.filter((path) => !installed.includes(path))],
    };
  }
  return { g1: candidates('g1'), g2: candidates('g2') };
}
