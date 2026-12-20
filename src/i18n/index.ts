import { en } from './en.ts';
import { pl } from './pl.ts';
import { de } from './de.ts';
import { ru } from './ru.ts';

/** Supported interface and translation keys in display order. */
export const languages = ['en', 'pl', 'de', 'ru'] as const;
/** Locale code used by the interface, CLI and HTML reports. */
export type Language = (typeof languages)[number];
/** Explicit text language or automatic detection from SystemPack.ini. */
export type GameLanguage = Language | 'auto';
/** One value for each supported language, selected by the test context’s text() helper. */
export type Localized<T = string> = Readonly<Record<Language, T>>;
export const catalog = { en, pl, de, ru };
export function isLanguage(value: unknown): value is Language {
  return languages.some((language) => language === value);
}
export function messages(language: unknown) {
  return isLanguage(language) ? catalog[language] : en;
}
