import type { Engine } from '../project/engine.ts';
import type { GameLanguage, Language, Localized } from '../i18n/index.ts';
import type { mock } from 'node:test';
import type { Locator } from './locator.ts';
import type { Game } from './game.ts';

/** A hero or NPC snapshot. Coordinates use the active world's engine units. */
export interface Character {
  readonly hp: number;
  readonly maxHp: number;
  readonly mana: number;
  readonly maxMana: number;
  readonly guild: number;
  readonly level: number;
  readonly xp: number;
  readonly lp: number;
  readonly strength: number;
  /** One-handed talent value in Gothic I, hit chance including equipment in Gothic II. */
  readonly oneHanded: number;
  readonly active: boolean;
  readonly swimming: boolean;
  readonly bodyState: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly aivar: readonly number[];
  readonly showVisual: boolean;
  readonly castDynShadow: number;
}

/** Mission state read from the log manager. Unrecognized codes map to `unknown`. */
export type JournalStatus = 'free' | 'running' | 'success' | 'failed' | 'obsolete' | 'unknown';
/** A journal topic with its localized title and entries in engine order. */
export interface JournalTopic {
  readonly title: string;
  readonly section: 'mission' | 'note';
  readonly status: JournalStatus;
  readonly entries: readonly string[];
}

/** Snapshot after one game command. Use a locator to track values over time. */
export interface GameState {
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  /** Frames rendered by this session since the last load or new game. */
  readonly frame: number;
  readonly world: string;
  readonly hero: Character & { readonly melee: string | null; readonly armor: string | null };
  readonly hud: readonly string[];
  readonly focus: string | null;
  readonly inventoryOpen: boolean;
  /** Active merchant window. Returns null during ordinary dialogue. */
  readonly trade: 'barter' | 'gold' | null;
  readonly dialog: boolean;
  readonly dialogNpc: string | null;
  readonly dialogInfo: string | null;
  /** True while the player can choose a dialogue response. */
  readonly selecting: boolean;
  readonly choices: readonly string[];
  /** Whether the renderer supplied a Direct3D frame for capture. */
  readonly dxFrame: boolean;
  readonly physics: boolean;
  readonly staticCollision: boolean;
  readonly dynamicCollision: boolean;
}

/** Polling stops at the first elapsed limit. The initial read always runs. */
export interface WaitOptions {
  /** Wall-clock budget in milliseconds. Defaults to 3000. Use zero for a single read. */
  timeout?: number;
  /** Maximum simulated frames for the entire wait. Defaults to 180. */
  maxFrames?: number;
  /** Step label for game.waitFor in Studio and the HTML report. */
  name?: string;
}

/** Keys accepted by the native input adapter. Bindings depend on the game profile. */
export type Key =
  | 'W'
  | 'A'
  | 'S'
  | 'D'
  | 'E'
  | 'Q'
  | 'R'
  | 'I'
  | 'L'
  | 'M'
  | 'U'
  | 'J'
  | 'Up'
  | 'Down'
  | 'Left'
  | 'Right'
  | 'Enter'
  | 'Tab'
  | 'Space'
  | 'Backspace'
  | 'Insert'
  | 'Ctrl'
  | 'Shift'
  | 'Alt'
  | 'F7'
  | '1'
  | '2'
  | '3';

type Append<K extends string, T> = K | `${K}.${Path<T>}`;
export type Path<T> = T extends readonly (infer U)[]
  ? Append<`${number}`, U>
  : T extends object
    ? { [K in keyof T & string]: Append<K, T[K]> }[keyof T & string]
    : never;

type Value<T, K extends string> = T extends readonly (infer U)[]
  ? U
  : K extends keyof T
    ? T[K]
    : never;
export type At<T, P extends string> = P extends `${infer K}.${infer Tail}`
  ? At<Value<T, K>, Tail>
  : Value<T, P>;

type Match<T, V> = (wanted: V, options?: WaitOptions) => Promise<T>;
/** Only operations supported by the locator's value type are exposed. */
export type Matchers<T> = {
  /** Wait for strict deep equality. Resolves to the observed value. */
  toBe: Match<T, T>;
} & ([T] extends [number]
  ? {
      /** Wait for a value strictly above the bound. */
      toBeGreaterThan: Match<T, number>;
      /** Wait for a value strictly below the bound. */
      toBeLessThan: Match<T, number>;
    }
  : unknown) &
  ([T] extends [string]
    ? {
        /** Wait for a case-sensitive substring. */
        toContain: Match<T, string>;
      }
    : unknown) &
  (T extends readonly (infer U)[]
    ? {
        /** Wait for an element that is deeply equal to the expected value. */
        toContain: Match<T, U>;
        /** Wait for the exact array length. */
        toHaveCount: Match<T, number>;
      }
    : unknown);

/** Input is held for rendered game frames, independently of desktop focus. */
export interface Keyboard {
  /** Press a supported key for 1–300 frames. The default is one frame. */
  press(key: Key | Uppercase<Key>, options?: { frames?: number }): Promise<GameState>;
}

/** Dialogue identifiers are Daedalus symbols from the active game scripts. */
export interface Dialogue {
  /** Start a conversation with a nearby NPC and wait for choices or its end. */
  talk(npc: string): Promise<GameState>;
  /** Select an available info symbol and wait for the next decision or dialogue end. */
  choose(option: string): Promise<GameState>;
  /** Check whether the player can currently select this response. */
  offers(option: string): Locator<boolean>;
  /** Check whether this dialogue information is already known to the hero. */
  knows(info: string): Locator<boolean>;
}

/** Inspect the active game's journal by localized title or TOPIC_ symbol. */
export interface Journal {
  /** Locate all recorded topics. */
  topics(): Locator<readonly JournalTopic[]>;
  /** Locate a topic. A missing topic yields null. */
  topic(title: string): Locator<JournalTopic | null>;
  /** Locate the current status. A missing topic yields null. */
  status(title: string): Locator<JournalStatus | null>;
  /** Match an entry by case-insensitive substring or regular expression, optionally within one topic. */
  hasEntry(text: string | RegExp, title?: string): Locator<boolean>;
}

export type Awaitable<T> = T | Promise<T>;
/** Metadata available to suite hooks even before a game process exists. */
export interface SuiteContext {
  readonly engine: Engine;
  readonly language: Language;
  readonly gameLanguage: GameLanguage;
  /** Pick a game string. Fall back to the interface language if detection was inconclusive. */
  readonly text: <T>(translations: Localized<T>) => T;
  readonly slot: number;
  readonly profile: string;
  /** Number of selected tests in this scope. */
  readonly total: number;
}
/** Each selected test receives a new Game wrapper and a scoped Node.js mock tracker. */
export interface TestContext extends SuiteContext {
  readonly name: string;
  readonly game: Game;
  readonly mock: typeof mock;
}
export type Hook<C> = (context: C) => Awaitable<void>;
export interface Hooks {
  beforeAll: Hook<SuiteContext>[];
  afterAll: Hook<SuiteContext>[];
  beforeEach: Hook<TestContext>[];
  afterEach: Hook<TestContext>[];
}
export interface Group {
  title: string;
  hooks: Hooks;
}
export interface Spec {
  name: string;
  title?: string;
  groups?: readonly Group[];
  fn: Hook<TestContext>;
  location?: string;
}
export interface StepFlags {
  pause?: boolean;
  screenshot?: (path: string | undefined) => void;
}

export type Step = <T>(name: string, run: () => Awaitable<T>, flags?: StepFlags) => Promise<T>;
export type Request = (command: string) => Promise<unknown>;
/** A stack in a merchant's inventory or in a Classic barter tray. */
export interface TradeItem {
  readonly instance: string;
  readonly amount: number;
  /** Base item value before merchant-specific multipliers. */
  readonly value: number;
}

/** Narrow on mode before inspecting Gothic I's two barter trays. */
export type TradeState = { readonly stock: readonly TradeItem[] } & (
  | { readonly mode: 'gold' }
  | {
      readonly mode: 'barter';
      readonly requested: readonly TradeItem[];
      readonly offered: readonly TradeItem[];
      readonly requestedValue: number;
      readonly offeredValue: number;
    }
);
