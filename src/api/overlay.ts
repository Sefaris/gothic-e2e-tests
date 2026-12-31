import { bounded } from './arguments.ts';
import type { Request } from './types.ts';

/** Placement and lifetime of a single gameplay label. */
export interface OverlayOptions {
  /** Percentage of the free width, 0 to 100. */
  x?: number;
  /** Percentage of the free height, 0 to 100. */
  y?: number;
  /** Milliseconds, 0 stays until removed or the session ends. Default 3000. */
  ttl?: number;
  /** Six hexadecimal RGB digits, with optional #. */
  color?: string;
}

function labelId(id: string) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,16}$/.test(id))
    throw Error('Invalid overlay ID');
  return id;
}
export function overlaySet(
  id: string,
  text: string,
  { x = 0, y = 0, ttl = 3000, color = 'FFFFFF' }: OverlayOptions = {},
) {
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text) ||
    Buffer.byteLength(text) > 64
  )
    throw Error('Expected printable overlay text up to 64 UTF-8 bytes');
  if (typeof color !== 'string' || !/^#?[\da-f]{6}$/i.test(color))
    throw Error('Expected RRGGBB overlay color');
  return [
    'overlay set',
    labelId(id),
    bounded(x, 100, 0),
    bounded(y, 100, 0),
    bounded(ttl, 600000, 0),
    color.replace(/^#/, ''),
    text,
  ].join(' ');
}
export function overlayRemove(id: string) {
  return 'overlay remove ' + labelId(id);
}
export async function overlayWrite(command: string, request: Request) {
  if ((await request(command)) !== true) throw Error('Overlay update not confirmed');
  return true;
}

export function liveOverlay(command: string) {
  if (/^overlay\s+clear$/i.test(command)) return 'overlay clear';
  const remove = /^overlay\s+remove\s+(\S+)$/i.exec(command);
  if (remove) return overlayRemove(remove[1]!);
  const parsed = /^overlay\s+set\s+(\S+)\s+(.+)$/i.exec(command);
  if (!parsed)
    throw Error('Expected overlay set ID [x=N y=N ttl=MS color=RRGGBB] TEXT | remove ID | clear');
  let text = parsed[2]!;
  const options: OverlayOptions = {};
  for (;;) {
    const option = /^(x|y|ttl|color)=(\S+)(?:\s+|$)/.exec(text);
    if (!option) break;
    const [, key, value] = option;
    if (Object.hasOwn(options, key!)) throw Error('Duplicate overlay option');
    if (key === 'color') options.color = value!;
    else {
      if (!/^\d+$/.test(value!)) throw Error('Expected integer overlay option');
      options[key as 'x' | 'y' | 'ttl'] = Number(value);
    }
    text = text.slice(option[0].length);
  }
  return overlaySet(parsed[1]!, text.replace(/^--\s+/, ''), options);
}
