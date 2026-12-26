import { readFile, readdir } from 'node:fs/promises';
import { locate } from '../project/locate.ts';
import type { GameEncoding, GameLanguage, Language } from './index.ts';

const pages = {
  pl: 'windows-1250',
  ru: 'windows-1251',
  en: 'windows-1252',
  de: 'windows-1252',
  auto: 'auto',
} as const;

export function resolveGameEncoding(
  language: GameLanguage = 'auto',
  encoding: GameEncoding = 'auto',
): GameEncoding {
  return encoding === 'auto' ? pages[language] : encoding;
}

// Protocol 1 DLLs use this environment value solely to select the ANSI code
// page for engine strings and GetChar. Keep the actual locale for text().
export function bridgeLanguage(
  language: GameLanguage = 'auto',
  encoding: GameEncoding = 'auto',
): GameLanguage {
  if (encoding === 'auto' || pages[language] === encoding) return language;
  return encoding === 'windows-1250' ? 'pl' : encoding === 'windows-1251' ? 'ru' : 'en';
}

const aliases: Record<string, Language> = {
  eng: 'en',
  en: 'en',
  english: 'en',
  pol: 'pl',
  pl: 'pl',
  polish: 'pl',
  polski: 'pl',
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
    const value = /^\s*Language\s*=\s*"?([a-z]+)(?:[-_][a-z]{2})?"?\s*(?:[;#].*)?$/i
      .exec(line)?.[1]
      ?.toLowerCase();
    if (value) return Object.hasOwn(aliases, value) ? aliases[value]! : 'auto';
  }
  return 'auto';
}

export async function resolveGameLanguage(
  game: string,
  setting: GameLanguage = 'auto',
): Promise<GameLanguage> {
  if (setting !== 'auto' || !game) return setting;
  // New Balance translations ship a separate script archive. The base mod
  // often leaves Union in Russian even when all game text is Polish.
  const files = await readdir(locate(game, 'Data'), { withFileTypes: true }).catch(() => []);
  if (files.some((file) => file.isFile() && /^AB_Scripts\.vdf$/i.test(file.name))) {
    const translations = files.filter(
      (file) => file.isFile() && /^AB_Scripts_[a-z]{2}\.vdf$/i.test(file.name),
    );
    if (translations.length === 1) {
      const locale = translations[0]!.name.slice('AB_Scripts_'.length, -4).toLowerCase();
      if (Object.hasOwn(aliases, locale)) return aliases[locale]!;
    }
  }
  try {
    const bytes = await readFile(locate(game, 'System', 'SystemPack.ini'));
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return systemLanguage(bytes.toString('utf16le'));
    if (bytes[0] === 0xfe && bytes[1] === 0xff)
      return systemLanguage(new TextDecoder('utf-16be').decode(bytes));
    // Section names and language tags are ASCII in both UTF-8 and ANSI files.
    return systemLanguage(bytes.toString('utf8'));
  } catch {
    // Older installs and custom code pages keep the system ANSI default.
    return 'auto';
  }
}
