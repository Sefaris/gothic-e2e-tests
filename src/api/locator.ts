import { isDeepStrictEqual } from 'node:util';
import type { Game } from './game.ts';
import type { At, Matchers, Path, WaitOptions } from './types.ts';

export function field<T, P extends Path<T>>(object: T, path: P): At<T, P> {
  let current: unknown = object;
  for (const key of path.split('.')) {
    if (current == null || !Object.hasOwn(current, key)) throw Error('Unknown field: ' + path);
    current = (current as Record<string, unknown>)[key];
  }
  return current as At<T, P>;
}

/** A lazy query bound to a game session. Pass it to {@link expect} to wait for a matching value. */
export class Locator<T> {
  /** Session that advances frames between unsuccessful assertions. */
  readonly game: Game;
  /** Human-readable query label used in the report and timeout errors. */
  readonly name: string;
  /** Read directly for a composed locator. Use value() for a standalone step. */
  readonly read: () => Promise<T>;

  /** Build a custom locator from a session, a report label and a repeatable read function. */
  constructor(game: Game, name: string, read: () => Promise<T>) {
    this.game = game;
    this.name = name;
    this.read = read;
  }
  /** Read once and record the result in the report. No polling occurs. */
  value(): Promise<T> {
    return this.game.step(this.name, this.read);
  }
  /**
   * Select a typed subfield. A missing field throws when read.
   * @example
   * await expect(game.npc('PC_THIEF').field('0.active')).toBe(true);
   */
  field<P extends Path<T>>(path: P): Locator<At<T, P>> {
    return new Locator(this.game, this.name + '.' + path, async () =>
      field<T, P>(await this.read(), path),
    );
  }
}

/** Create type-aware assertions. Always await the matcher. Set `timeout: 0` to disable retries. */
export function expect<T>(locator: Locator<T>): Matchers<T>;
export function expect<T>(locator: Locator<T>) {
  if (!(locator instanceof Locator)) throw TypeError('Expected a game locator');
  function match(method: string, predicate: (a: unknown, b: unknown) => boolean) {
    return (wanted: unknown, options?: WaitOptions) =>
      locator.game.poll(
        locator.name + ' ' + method + ' ' + JSON.stringify(wanted),
        locator.read,
        (actual) => predicate(actual, wanted),
        options,
      );
  }
  return {
    toBe: match('toBe', isDeepStrictEqual),
    toBeGreaterThan: match(
      'toBeGreaterThan',
      (a, b) => typeof a === 'number' && typeof b === 'number' && a > b,
    ),
    toBeLessThan: match(
      'toBeLessThan',
      (a, b) => typeof a === 'number' && typeof b === 'number' && a < b,
    ),
    toContain: match('toContain', (a, b) =>
      Array.isArray(a)
        ? a.includes(b)
        : typeof a === 'string' && typeof b === 'string' && a.includes(b),
    ),
    toHaveCount: match('toHaveCount', (a, b) => Array.isArray(a) && a.length === b),
  };
}
