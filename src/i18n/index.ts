import { en } from './en.ts';
import { pl } from './pl.ts';
import { de } from './de.ts';
import { ru } from './ru.ts';

export const languages = ['en', 'pl', 'de', 'ru'] as const;
export type Language = (typeof languages)[number];
export type GameLanguage = Language | 'auto';
export type Localized<T = string> = Readonly<Record<Language, T>>;
export const catalog = { en, pl, de, ru };
export function isLanguage(value: unknown): value is Language {
  return languages.some((language) => language === value);
}
export function messages(language: unknown) {
  return isLanguage(language) ? catalog[language] : en;
}
