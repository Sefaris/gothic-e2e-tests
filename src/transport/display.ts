import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { locate } from '../project/locate.ts';
import type { Resolution } from '../project/resolution.ts';

interface Override {
  key: string;
  value: string;
  previous?: string;
}

// Preserve comments, CRLF and non-UTF-8 data. Only undo values still owned by this launch.
function patch(text: string, changes: Override[], restore: boolean) {
  const lines = text.split(/(?<=\n)/);
  const section = lines.findIndex((line) => /^\s*\[Display\]/i.test(line));
  if (section < 0 && restore) return text;
  const eol = !text || text.includes('\r\n') ? '\r\n' : '\n';
  if (section < 0) lines.push((text && !text.endsWith('\n') ? eol : '') + '[Display]' + eol);
  const start = section < 0 ? lines.length : section + 1;
  for (const change of changes) {
    const pattern = new RegExp('^(\\s*' + change.key + '\\s*=\\s*)(\\d+)(?=\\s*(?:[;#]|$))', 'i');
    let index = start;
    while (index < lines.length && !/^\s*\[/.test(lines[index]!)) {
      const match = pattern.exec(lines[index]!);
      if (match) {
        if (!restore) change.previous = match[2]!;
        else if (match[2] !== change.value) break;
        const value = restore ? change.previous : change.value;
        lines[index] =
          value === undefined ? '' : lines[index]!.replace(pattern, () => match[1] + value);
        break;
      }
      ++index;
    }
    if (!restore && (index === lines.length || /^\s*\[/.test(lines[index]!))) {
      const prefix = lines[index - 1]?.endsWith('\n') ? '' : eol;
      lines.splice(index, 0, prefix + change.key + '=' + change.value + eol);
    }
  }
  return lines.join('');
}

export function prepareDisplay(system: string, resolution: Resolution) {
  const folder = locate(system, 'GD3D11');
  if (!existsSync(folder)) return () => {};
  const path = locate(folder, 'UserSettings.ini');
  const [width, height] = resolution.split('x');
  const changes = [
    { key: 'Width', value: width! },
    { key: 'Height', value: height! },
    { key: 'StretchWindow', value: '0' },
  ];
  const exists = existsSync(path);
  const original = exists ? readFileSync(path, 'latin1') : '';
  const prepared = patch(original, changes, false);
  if (prepared === original) return () => {};
  writeFileSync(path, prepared, { encoding: 'latin1', flag: exists ? 'w' : 'wx' });
  let active = true;
  function restore() {
    if (!active) return;
    active = false;
    process.off('exit', restore);
    if (!existsSync(path)) return;
    try {
      const current = readFileSync(path, 'latin1');
      if (!exists && current === prepared) unlinkSync(path);
      else {
        const updated = current === prepared ? original : patch(current, changes, true);
        if (updated !== current) writeFileSync(path, updated, 'latin1');
      }
    } catch (error) {
      console.warn('GD3D11 ' + path, error);
    }
  }
  process.once('exit', restore);
  return restore;
}

// Gothic II can persist a 16-bit fallback for -zRes:640,480,32. Restore just
// the three video mode keys the engine may save, keeping other INI edits.
export function rememberVideoMode(system: string, resolution: Resolution) {
  const path = locate(system, 'Gothic.ini');
  const mode = /^([ \t]*zVidResFullscreen(X|Y|BPP)[ \t]*=[ \t]*)(\d+)/gim;
  const before = new Map<string, string>();
  for (const match of readFileSync(path, 'latin1').matchAll(mode))
    before.set(match[2]!.toUpperCase(), match[3]!);
  const [width, height] = resolution.split('x');
  return () => {
    try {
      const current = readFileSync(path, 'latin1');
      const restored = current.replace(
        mode,
        (line, prefix: string, field: string, value: string) => {
          const key = field.toUpperCase();
          const previous = before.get(key);
          const owned =
            key === 'X'
              ? value === width
              : key === 'Y'
                ? value === height
                : ['16', '32'].includes(value);
          return owned && previous ? prefix + previous : line;
        },
      );
      if (current !== restored) writeFileSync(path, restored, 'latin1');
    } catch (error) {
      console.warn('Gothic.ini ' + path, error);
    }
  };
}
