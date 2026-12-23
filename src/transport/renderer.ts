import { readFileSync, openSync, writeSync, closeSync } from 'node:fs';
import { message } from '../errors.ts';
import { locate } from '../project/locate.ts';

// GD3D11 reads this switch before Union enters the main menu. Change only
// the single ASCII digit in an existing [General] entry. The rest of the
// INI may be in the game's local encoding, or edited while the game starts.
function toggle(path: string, from: '0' | '1', to: '0' | '1') {
  const text = readFileSync(path, 'latin1');
  let general = false;
  for (const { 0: line, index } of text.matchAll(/[^\r\n]+/g)) {
    const section = /^\s*\[([^\]]+)\]/.exec(line);
    if (section) general = section[1]?.trim().toLowerCase() === 'general';
    if (!general) continue;
    const match = /^(\s*EnableInactiveFpsLock\s*=\s*)([01])\s*(?:[;#].*)?$/i.exec(line);
    if (!match || match[2] !== from) continue;
    const fd = openSync(path, 'r+');
    try {
      writeSync(fd, to, index + match[1]!.length, 'ascii');
    } finally {
      closeSync(fd);
    }
    return true;
  }
  return false;
}

export function unlockBackground(
  system: string,
  logger: Pick<Console, 'warn'> = console,
): () => void {
  const path = locate(system, 'GD3D11', 'UserSettings.ini');
  const warn = (error: unknown) => logger.warn('GD3D11 EnableInactiveFpsLock: ' + message(error));
  try {
    if (!toggle(path, '1', '0')) return () => {};
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) warn(error);
    return () => {};
  }
  const restore = () => {
    process.off('exit', restore);
    try {
      toggle(path, '0', '1');
    } catch (error) {
      warn(error);
    }
  };
  process.once('exit', restore);
  return restore;
}
