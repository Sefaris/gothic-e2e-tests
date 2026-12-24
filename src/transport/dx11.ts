import { existsSync, linkSync, statSync, readFileSync, unlinkSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { locate } from '../project/locate.ts';

// Other DirectDraw wrappers use the same filename. A leftover GD3D11 directory
// alone is not evidence that the current loader belongs to GD3D11.
export function isGd3d11(path: string) {
  const file = statSync(path, { throwIfNoEntry: false });
  if (!file || file.size > 32 * 1024 * 1024 || !file.isFile()) return false;
  const bytes = readFileSync(path);
  return /gd3d11/i.test(bytes.toString('latin1')) || /gd3d11/i.test(bytes.toString('utf16le'));
}

// Creating a link first makes both directions exclusive. Never replace a
// backup or a new ddraw.dll installed while the game was starting.
function moveExclusive(from: string, to: string) {
  linkSync(from, to);
  try {
    unlinkSync(from);
  } catch (error) {
    unlinkSync(to);
    throw error;
  }
}

// The original filename can no longer be discovered once it has been hidden.
export function backupPath(path: string) {
  return locate(dirname(path), basename(path) + '.gothic-test-disabled');
}

export function prepareDx11(system: string, disable: boolean, platform = process.platform) {
  const path = locate(system, 'ddraw.dll');
  const backup = backupPath(path);
  if (existsSync(backup)) throw Error('GD3D11 startup backup already exists: ' + backup);
  if (!disable || !isGd3d11(path)) return;
  if (platform === 'linux') {
    // Override only this child's ddraw. Keep other Wine DLL preferences.
    const overrides = process.env.WINEDLLOVERRIDES;
    return { env: { WINEDLLOVERRIDES: (overrides ? overrides + ';' : '') + 'ddraw=b' } };
  }

  return { restore: hideFile(path) };
}

export function hideFile(path: string) {
  const backup = backupPath(path);
  moveExclusive(path, backup);
  let active = true;
  function restore() {
    if (!active) return;
    try {
      moveExclusive(backup, path);
    } catch (error) {
      // A loaded Windows DLL may need a short retry after the helper exits.
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        active = false;
        process.off('exit', onExit);
      }
      throw error;
    }
    active = false;
    process.off('exit', onExit);
  }
  function onExit() {
    try {
      restore();
    } catch (error) {
      console.error(backup, error);
    }
  }
  process.once('exit', onExit);
  return restore;
}
