import { readFile } from 'node:fs/promises';
import { locate } from '../project/locate.ts';
import type { GameLanguage, Language } from './index.ts';

const aliases: Record<string, Language> = {
  eng: 'en',
  en: 'en',
  english: 'en',
  pol: 'pl',
  pl: 'pl',
  polish: 'pl',
  deu: 'de',
  ger: 'de',
  de: 'de',
  german: 'de',
  rus: 'ru',
  ru: 'ru',
  russian: 'ru',
};

export function systemLanguage(ini: string): GameLanguage {
  let core = false;
  for (const line of ini.split(/\r?\n/)) {
    const section = /^\s*\[([^\]]+)\]/.exec(line);
    if (section) core = section[1]?.trim().toLowerCase() === 'core';
    if (!core) continue;
    const value = /^\s*Language\s*=\s*(\w+)\s*(?:[;#].*)?$/i.exec(line)?.[1]?.toLowerCase();
    if (value) return Object.hasOwn(aliases, value) ? aliases[value]! : 'auto';
  }
  return 'auto';
}

export async function resolveGameLanguage(
  game: string,
  setting: GameLanguage = 'auto',
): Promise<GameLanguage> {
  if (setting !== 'auto' || !game) return setting;
  try {
    return systemLanguage(await readFile(locate(game, 'System', 'SystemPack.ini'), 'latin1'));
  } catch {
    // Older installs and custom code pages keep the system ANSI default.
    return 'auto';
  }
}
