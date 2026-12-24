import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function sameName(folder: string, name: string) {
  try {
    return readdirSync(folder).find((entry) => entry.toLowerCase() === name.toLowerCase());
  } catch {
    // The folder may not exist yet.
    return undefined;
  }
}

/**
 * Join a path inside a game folder. File names on Linux are case-sensitive,
 * while installers and mods write System as system or Gothic.ini as GOTHIC.INI.
 */
export function locate(root: string, ...parts: string[]): string {
  let path = root;
  for (const part of parts.join('/').split('/')) {
    const next = join(path, part);
    path = existsSync(next) ? next : join(path, sameName(path, part) ?? part);
  }
  return path;
}
