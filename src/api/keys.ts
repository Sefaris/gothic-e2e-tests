import { identifier } from './arguments.ts';

// DirectInput scan codes from zInput_Const.h, shared by Classic and Night of the Raven.
// The bridge understands SC_<decimal> without a second per-key mapping.
const scanCodes = {
  Escape: 0x01,
  1: 0x02,
  2: 0x03,
  3: 0x04,
  4: 0x05,
  5: 0x06,
  6: 0x07,
  7: 0x08,
  8: 0x09,
  9: 0x0a,
  0: 0x0b,
  Minus: 0x0c,
  Equals: 0x0d,
  Backspace: 0x0e,
  Tab: 0x0f,
  Q: 0x10,
  W: 0x11,
  E: 0x12,
  R: 0x13,
  T: 0x14,
  Y: 0x15,
  U: 0x16,
  I: 0x17,
  O: 0x18,
  P: 0x19,
  LeftBracket: 0x1a,
  RightBracket: 0x1b,
  Enter: 0x1c,
  Ctrl: 0x1d,
  A: 0x1e,
  S: 0x1f,
  D: 0x20,
  F: 0x21,
  G: 0x22,
  H: 0x23,
  J: 0x24,
  K: 0x25,
  L: 0x26,
  Semicolon: 0x27,
  Apostrophe: 0x28,
  Grave: 0x29,
  Shift: 0x2a,
  Backslash: 0x2b,
  Z: 0x2c,
  X: 0x2d,
  C: 0x2e,
  V: 0x2f,
  B: 0x30,
  N: 0x31,
  M: 0x32,
  Comma: 0x33,
  Period: 0x34,
  Slash: 0x35,
  RightShift: 0x36,
  NumpadMultiply: 0x37,
  Alt: 0x38,
  Space: 0x39,
  CapsLock: 0x3a,
  F1: 0x3b,
  F2: 0x3c,
  F3: 0x3d,
  F4: 0x3e,
  F5: 0x3f,
  F6: 0x40,
  F7: 0x41,
  F8: 0x42,
  F9: 0x43,
  F10: 0x44,
  NumLock: 0x45,
  ScrollLock: 0x46,
  Numpad7: 0x47,
  Numpad8: 0x48,
  Numpad9: 0x49,
  NumpadSubtract: 0x4a,
  Numpad4: 0x4b,
  Numpad5: 0x4c,
  Numpad6: 0x4d,
  NumpadAdd: 0x4e,
  Numpad1: 0x4f,
  Numpad2: 0x50,
  Numpad3: 0x51,
  Numpad0: 0x52,
  NumpadDecimal: 0x53,
  IntlBackslash: 0x56,
  F11: 0x57,
  F12: 0x58,
  F13: 0x64,
  F14: 0x65,
  F15: 0x66,
  Kana: 0x70,
  ABNT_C1: 0x73,
  Convert: 0x79,
  NoConvert: 0x7b,
  Yen: 0x7d,
  ABNT_C2: 0x7e,
  NumpadEquals: 0x8d,
  PrevTrack: 0x90,
  At: 0x91,
  Colon: 0x92,
  Underline: 0x93,
  Kanji: 0x94,
  Stop: 0x95,
  AX: 0x96,
  Unlabeled: 0x97,
  NextTrack: 0x99,
  NumpadEnter: 0x9c,
  RightCtrl: 0x9d,
  Mute: 0xa0,
  Calculator: 0xa1,
  PlayPause: 0xa2,
  MediaStop: 0xa4,
  VolumeDown: 0xae,
  VolumeUp: 0xb0,
  WebHome: 0xb2,
  NumpadComma: 0xb3,
  NumpadDivide: 0xb5,
  PrintScreen: 0xb7,
  RightAlt: 0xb8,
  Pause: 0xc5,
  Home: 0xc7,
  Up: 0xc8,
  PageUp: 0xc9,
  Left: 0xcb,
  Right: 0xcd,
  End: 0xcf,
  Down: 0xd0,
  PageDown: 0xd1,
  Insert: 0xd2,
  Delete: 0xd3,
  LeftWin: 0xdb,
  RightWin: 0xdc,
  Apps: 0xdd,
  Power: 0xde,
  Sleep: 0xdf,
  Wake: 0xe3,
  WebSearch: 0xe5,
  WebFavorites: 0xe6,
  WebRefresh: 0xe7,
  WebStop: 0xe8,
  WebForward: 0xe9,
  WebBack: 0xea,
  MyComputer: 0xeb,
  Mail: 0xec,
  MediaSelect: 0xed,
} as const;

const aliases = {
  LeftCtrl: 'Ctrl',
  LeftShift: 'Shift',
  LeftAlt: 'Alt',
  Esc: 'Escape',
  Return: 'Enter',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  PgUp: 'PageUp',
  PgDn: 'PageDown',
  Del: 'Delete',
  Ins: 'Insert',
  NumpadPlus: 'NumpadAdd',
  NumpadMinus: 'NumpadSubtract',
  NumpadStar: 'NumpadMultiply',
  NumpadSlash: 'NumpadDivide',
  NumpadPeriod: 'NumpadDecimal',
} as const satisfies Record<string, keyof typeof scanCodes>;

function keyNames<T extends object>(table: T) {
  return Object.keys(table) as `${keyof T & (string | number)}`[];
}

/** All named keys accepted by the keyboard API. */
export const keyboardKeys = Object.freeze([...keyNames(scanCodes), ...keyNames(aliases)]);

/** Physical Gothic keys and their accepted aliases. */
export type Key = (typeof keyboardKeys)[number];

// Preserve protocol 1 spellings so older DLLs and report command names still work.
const legacy = new Set(
  'W X A S D E Q R I L M B C V N U J UP DOWN LEFT RIGHT ENTER TAB SPACE BACKSPACE ESCAPE INSERT CTRL SHIFT ALT F2 F7 1 2 3 4'.split(
    ' ',
  ),
);
const names = new Map<string, { name: string; scan: string }>();
for (const [name, code] of Object.entries(scanCodes)) {
  const upper = name.toUpperCase();
  names.set(upper, { name: upper, scan: 'SC_' + code });
}
for (const [name, target] of Object.entries(aliases))
  names.set(name.toUpperCase(), names.get(target.toUpperCase())!);

export function keyboardKey(name: string) {
  const code = names.get(identifier(name));
  if (!code) throw Error('Expected supported keyboard keys');
  return legacy.has(code.name) ? code.name : code.scan;
}

/** Menu shortcuts and their corresponding gameplay mouse buttons. */
const menuButtons = {
  /** Primary mouse button. */
  LMB: 'left',
  /** Middle mouse button. */
  MMB: 'middle',
  /** Secondary mouse button. */
  RMB: 'right',
} as const;
/** Short names for the mouse buttons in menu.press(). */
export type MenuButton = keyof typeof menuButtons;
/** Physical mouse buttons shared by gameplay and menus. */
export type MouseButton = (typeof menuButtons)[MenuButton];

export function buttonCode(button: MouseButton = 'left') {
  if (!Object.values(menuButtons).includes(button)) throw Error('Expected left, middle or right');
  return 'MOUSE_' + button.toUpperCase();
}

// Keep the original menu wire spellings for protocol 1. Mod shortcuts use
// the same physical key table (including aliases) as gameplay.
export function menuKey(key: string) {
  const name = identifier(key);
  if (name === 'WHEELUP' || name === 'WHEELDOWN') return name;
  if (Object.hasOwn(menuButtons, name)) return buttonCode(menuButtons[name as MenuButton]);
  const code = names.get(name);
  if (!code) throw Error('Unsupported menu key');
  if (code.name === 'ESCAPE') return 'ESC';
  return ['UP', 'DOWN', 'LEFT', 'RIGHT', 'ENTER'].includes(code.name) ? code.name : code.scan;
}

// Only ASCII gameplay codes reach this mapping. Editors and F2 receive text.
const plain = "1234567890-=[];'`,./\\";
const shifted = '!@#$%^&*()_+{}:"~<>?|';
const punctuation: readonly Key[] = [
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '0',
  'Minus',
  'Equals',
  'LeftBracket',
  'RightBracket',
  'Semicolon',
  'Apostrophe',
  'Grave',
  'Comma',
  'Period',
  'Slash',
  'Backslash',
];

export function textKey(char: string): Key | readonly Key[] {
  if (char === ' ') return 'Space';
  if (/^[A-Za-z]$/.test(char)) return char.toUpperCase() as Key;
  const index = plain.indexOf(char);
  if (index >= 0) return punctuation[index]!;
  const shift = shifted.indexOf(char);
  if (shift >= 0) return ['Shift', punctuation[shift]!];
  throw Error('No physical key mapping for this character');
}
