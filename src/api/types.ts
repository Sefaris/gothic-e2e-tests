import type { Engine } from '../project/engine.ts';
import type { GameLanguage, Language, Localized } from '../i18n/index.ts';
import type { mock } from 'node:test';
import type { Locator } from './locator.ts';
import type { Game } from './game.ts';
import type { Key, MenuButton, MouseButton } from './keys.ts';
export { keyboardKeys, type Key } from './keys.ts';

/** A named world object sampled on the current frame. */
export interface VobState {
  /** Engine visual name, which may omit the source extension. */
  readonly visual: string | null;
  /** The showVisual flag, independent of camera culling. */
  readonly showVisual: boolean;
  /** Active animation on the first morph channel, or null without one. */
  readonly animation: string | null;
  /** Fractional frame of that animation, or null without one. */
  readonly frame: number | null;
}

/** A forward vector in world space. Y is the vertical component. */
export interface Direction {
  /** Component along the world's X axis. */
  readonly x: number;
  /** Component along the world's vertical axis. */
  readonly y: number;
  /** Component along the world's Z axis. */
  readonly z: number;
}

/** One active model channel. Several channels may overlap during a transition. */
export interface CharacterAnimation {
  /** ZenGin animation name, for example S_RUN. */
  readonly name: string;
  /** Animation layer defined in the model script. */
  readonly layer: number;
  /** Current fractional animation frame, independent of the simulation tick. */
  readonly frame: number;
  /** Number of frames in the animation prototype. */
  readonly frameCount: number;
  /** True while this channel is blending out. Null on older bridges. */
  readonly isFadingOut: boolean | null;
}

/** A fixed world-space camera for screenshots and recording. */
export interface CameraOptions {
  /** Camera origin in world coordinates. */
  position: Direction;
  /** Point the camera should face. Must differ horizontally from the origin. */
  target: Direction;
  /** Horizontal field of view in degrees, from 15 through 110. Defaults to 65. */
  fov?: number;
}

/** A hero or NPC snapshot. Coordinates use the active world's engine units. */
export interface Character {
  /** Native Gothic II hit chances, starting with unarmed combat. Empty in Gothic I or on older bridges. */
  readonly hitChance: readonly number[];
  /** Head visual name, or null if unavailable. */
  readonly head: string | null;
  /** Face texture variant, or null if unavailable. */
  readonly faceTex: number | null;
  /** Body texture variant, or null if unavailable. */
  readonly bodyTex: number | null;
  /** Current hit points. Compare with maxHp after healing or damage. */
  readonly hp: number;
  /** Hit point cap from the character’s current attributes. */
  readonly maxHp: number;
  /** Mana currently available for spells. */
  readonly mana: number;
  /** Maximum mana from the current attributes. */
  readonly maxMana: number;
  /** Numeric guild ID. Compare with the active scripts’ GIL_* constants. */
  readonly guild: number;
  /** Current character level, including level zero. */
  readonly level: number;
  /** Accumulated experience points. Compare before and after the reward. */
  readonly xp: number;
  /** Unspent learning points available for training. */
  readonly lp: number;
  /** Current strength attribute, including active bonuses. */
  readonly strength: number;
  /** One-handed talent value in Gothic I, hit chance including equipment in Gothic II. */
  readonly oneHanded: number;
  /** Current NPC_ATR_DEXTERITY including bonuses, independent of script AI variables. Null before GothicTest 0.1.7. */
  readonly dexterity: number | null;
  /** Two-handed talent value in Gothic I or hit chance in Gothic II. */
  readonly twoHanded: number | null;
  /** Bow talent value in Gothic I or hit chance in Gothic II. */
  readonly bow: number | null;
  /** Crossbow talent value in Gothic I or hit chance in Gothic II. */
  readonly crossbow: number | null;
  /** Body orientation in world space, separate from the camera. Null if unavailable. */
  readonly direction: Direction | null;
  /** All active model channels. Empty if no model or animation data is available. */
  readonly animations: readonly CharacterAnimation[];
  /** Item instances by native slot name, including mod slots. Null means no item, undefined means no such slot. */
  readonly slots: Readonly<Record<string, string | null | undefined>>;
  /** True when the NPC is currently attached to the loaded world. Distant NPCs may be inactive. */
  readonly active: boolean;
  /** True when the engine reports the swimming body state. */
  readonly swimming: boolean;
  /** Numeric engine body state. Use swimming for a portable swim check. */
  readonly bodyState: number;
  /** Horizontal X position in world units. Inactive NPCs may have no usable position. */
  readonly x: number;
  /** Vertical position in world units. Higher values are above lower ones. */
  readonly y: number;
  /** Horizontal Z position in world units. Together with X it defines the walking plane. */
  readonly z: number;
  /** Snapshot of AI script variables. Read the correct index from a script constant such as AIV_PASSGATE. */
  readonly aivar: readonly number[];
  /** Whether the engine is configured to draw the model. This does not guarantee visibility on screen. */
  readonly showVisual: boolean;
  /** Raw dynamic shadow setting from the character’s world object. */
  readonly castDynShadow: number;
}

/** Mission state read from the log manager. Unrecognized codes map to `unknown`. */
export type JournalStatus = 'free' | 'running' | 'success' | 'failed' | 'obsolete' | 'unknown';
/** A journal topic with its localized title and entries in engine order. */
export interface JournalTopic {
  /** Localized journal heading as displayed by the game. */
  readonly title: string;
  /** Whether the log manager stores this as a quest or a note. */
  readonly section: 'mission' | 'note';
  /** Current quest state. A missing topic is handled separately by journal.status(). */
  readonly status: JournalStatus;
  /** Localized entry text in the order returned by the log manager. */
  readonly entries: readonly string[];
}

/** A regular save manager entry. Empty slots have no title or world. */
export interface SaveSlot {
  /** One-based regular slot number, excluding quicksave. */
  readonly slot: number;
  /** The game or the slot directory has data. */
  readonly occupied: boolean;
  /** False for a stale manager entry or incomplete files. Do not retry a write. */
  readonly consistent: boolean;
  /** Opaque file metadata stamp, not a content digest. Null if unavailable. */
  readonly revision: string | null;
  /** Save title from the game manager. */
  readonly title?: string;
  /** World stored by the game. */
  readonly world?: string;
  /** In-game day counter. */
  readonly day?: number;
  /** In-game hour. */
  readonly hour?: number;
  /** In-game minute. */
  readonly minute?: number;
  /** Save date in the game's local format. */
  readonly savedAt?: string;
  /** Play time recorded by the game, in seconds. */
  readonly playTimeSeconds?: number;
  /** False when the game marks the save as incompatible. */
  readonly compatible?: boolean;
}

/** Replacement policy for a numbered save. */
export interface SaveOptions {
  /** Only true permits replacing an occupied regular slot. */
  overwrite?: boolean;
}

/** Native document modality; content and addresses are never exposed. */
export interface DocumentModalState {
  /** Whether the engine identity can be recognized safely. */
  readonly supported: boolean;
  /** Known document open, or null when unsupported. */
  readonly open: boolean | null;
  /** Whether that document owns the top native callback. */
  readonly top: boolean | null;
  /** True only when a distinct current document can receive normal close input. */
  readonly closeable: boolean;
  /** Native document UI family, or null if absent/unknown. */
  readonly kind: 'manager' | 'legacy' | null;
  /** Opaque current document revision (not its address). */
  readonly revision: number | null;
  /** Current native world generation. */
  readonly stateGeneration: number;
  /** Current observed native tick. */
  readonly tick: number;
  /** Observed movement lock, never mutated by this API. */
  readonly movementLocked: boolean | null;
}
/** Snapshot after one game command. Use a locator to track values over time. */
export interface GameState {
  /** Native metadata, only on the frame returned by a successful save. */
  readonly savedSlot?: SaveSlot;
  /** Session-local epoch changed by native loads and world transitions. */
  readonly stateGeneration?: number;
  /** Native journal currently serviced inside a synchronous gameplay key dispatch. */
  readonly journalScreen?: Omit<MenuState, 'started'>;
  /** Current in-game day counter, as reported by the engine. */
  readonly day: number;
  /** Hour of the in-game day, from 0 to 23. */
  readonly hour: number;
  /** Minute within the current in-game hour, from 0 to 59. */
  readonly minute: number;
  /** Logical game ticks since the last load or new game, independent of recording rate. */
  readonly frame: number;
  /** World identifier reported by the active game, for example WORLD or NEWWORLD. */
  readonly world: string;
  /** Active camera's forward vector in world space, or null if unavailable. */
  readonly cameraDirection: Direction | null;
  /** Hero attributes, position and equipped items at the time of this snapshot. */
  readonly hero: Character & {
    /** Native melee equipment slot. It can be empty while a weapon is drawn. */
    readonly melee: string | null;
    /** Equipped ranged instance, including a drawn bow or crossbow in either hand. */
    readonly ranged: string | null;
    /** Item instance currently in the left hand, or null for an empty or non-item slot. */
    readonly leftHand: string | null;
    /** Item instance currently in the right hand, or null for an empty or non-item slot. */
    readonly rightHand: string | null;
    /** Native NPC_WEAPON_* mode, zero when sheathed. Null on an older bridge. */
    readonly weaponMode: number | null;
    /** The observed mode and weapon instances. Older bridges omit this object. */
    readonly weaponState?: {
      /** Mode reported by the engine. A mode alone does not confirm the end of a draw animation. */
      readonly mode: 'sheathed' | 'fist' | 'melee' | 'ranged' | 'spell' | 'unknown';
      /** Native melee equipment slot, falling back to an unambiguous drawn melee weapon. */
      readonly equippedMelee: string | null;
      /** Native ranged equipment slot, falling back to an unambiguous drawn ranged weapon. */
      readonly equippedRanged: string | null;
      /** One hand-held weapon matching the active mode, null for fists, spells or ambiguous hands. */
      readonly drawn: string | null;
    };
    /** Equipped armor instance, or null when no armor is worn. */
    readonly armor: string | null;
    /** Active native belt in Gothic II, null if unavailable or ambiguous. Older bridges omit this. */
    readonly belt?: string | null;
  };
  /** Up to 128 text lines from the game’s UI tree. Use screenshots to check visible rendering. */
  readonly hud: readonly string[];
  /** Script instance name of the NPC in focus, or null when no NPC is targeted. */
  readonly focus: string | null;
  /** True while the hero’s inventory is open. */
  readonly inventoryOpen: boolean;
  /** True while the native character screen owns input. Null on older bridges. */
  readonly characterScreenOpen: boolean | null;
  /** Same-frame Live engine indicators. Null for a missing or invalid negotiated
   * sample. Neither a panel identity nor proof that movement is safe. */
  readonly worldView?: {
    /** Whether the engine reports a pause at this sample. */
    readonly paused: boolean;
    /** Whether the game requests the player status HUD. */
    readonly showPlayerStatus: boolean;
  } | null;
  /** A cooperating visible panel reported input capture this frame. Null means no current report. */
  readonly publicModal?: {
    /** Frame of the report. */
    readonly tick: number;
    /** World generation of the report. */
    readonly stateGeneration: number;
    /** Supported Back input, if reported. This does not guarantee closure. */
    readonly backKey: 'esc' | null;
    /** Explicit single-frame Back provider; only available in opted-in assisted Live. */
    readonly backMethod?: 'scoped';
  } | null;
  /** One consumed scoped modal Back; proof:false is not a closure guarantee. */
  readonly modalBack?: {
    /** The matching provider consumed exactly one dispatch. */
    readonly consumed: true;
    /** A dispatch receipt is not independent proof of UI closure. */
    readonly proof: false;
    /** World generation at dispatch and receipt. */
    readonly stateGeneration: number;
    /** Current modal render tick used to arm the request. */
    readonly fromTick: number;
    /** Exact next render tick where the request was consumed. */
    readonly tick: number;
  };
  /** A native menu is currently handling game input, when reported by the bridge. */
  readonly menuOpen?: boolean;
  /** Native document modal when the installed engine identity is recognized. Unknown is null. */
  readonly document?: DocumentModalState;
  /** Raw oCGame::game_testmode value. Null on older bridges. */
  readonly game_testmode: number | null;
  /** Whether the engine's test mode is enabled. Null on older bridges. */
  readonly testMode: boolean | null;
  /** Whether the active ZenGin console is visible. Null on older bridges. */
  readonly consoleOpen: boolean | null;
  /** Current F2 edit buffer, or null if hidden or unavailable. */
  readonly consoleInput: string | null;
  /** Active merchant window. Returns null during ordinary dialogue. */
  readonly trade: 'barter' | 'gold' | null;
  /** Whether a conversation is in progress, including speech and merchant interactions. */
  readonly dialog: boolean;
  /** Instance of the current conversation partner, or null outside a conversation. */
  readonly dialogNpc: string | null;
  /** Name of the active dialogue information record, or null if none is active. */
  readonly dialogInfo: string | null;
  /** True while the player can choose a dialogue response. */
  readonly selecting: boolean;
  /** Localized lines in the active choice window. Select answers using script IDs with dialog.choose(). */
  readonly choices: readonly string[];
  /** Whether the renderer supplied a Direct3D frame for capture. */
  readonly dxFrame: boolean;
  /** ZenGin alpha polygon count on the last gameplay render. Null if unavailable. */
  readonly numAlphaPolys: number | null;
  /** ZenGin's GetAlphaLimitReached() result for that render. Null in Gothic I or on older bridges. */
  readonly alphaLimitReached: boolean | null;
  /** Whether physics simulation is enabled for the hero. */
  readonly physics: boolean;
  /** Whether the hero checks collisions against static world geometry. */
  readonly staticCollision: boolean;
  /** Whether the hero checks collisions against dynamic world objects. */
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

/** Add a parent key to the supported nested paths of its value. */
type Append<K extends string, T> = K | `${K}.${Path<T>}`;
/** Valid dotted paths into a snapshot, including numeric array indices. */
export type Path<T> = T extends readonly (infer U)[]
  ? Append<`${number}`, U>
  : T extends object
    ? { [K in keyof T & string]: Append<K, T[K]> }[keyof T & string]
    : never;

/** Resolve one locator path component, including an array index. */
type Value<T, K extends string> = T extends readonly (infer U)[]
  ? U
  : K extends keyof T
    ? T[K]
    : never;
/** Type of the value at a dotted path in a locator. */
export type At<T, P extends string> = P extends `${infer K}.${infer Tail}`
  ? At<Value<T, K>, Tail>
  : Value<T, P>;

/** Compare a value to the expected operand and resolve to the actual observed value. */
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
        /** Wait for an array element using includes(). Objects match by reference. */
        toContain: Match<T, U>;
        /** Wait for the exact array length. */
        toHaveCount: Match<T, number>;
      }
    : unknown);

/** Selection in the native journal. The title and content come from the displayed list. */
export interface JournalMenuState {
  /** A custom tab has no native list. Identify it by the menu's item and label. */
  tab: 'active' | 'completed' | 'failed' | 'notes' | 'custom';
  /** Which part of the journal receives navigation keys. */
  focus: 'tabs' | 'list' | 'content';
  /** Number of topics on the current tab. */
  count: number;
  /** Zero-based selection, or null on an empty tab. */
  index: number | null;
  /** Localized title of the selected topic, or null without a selection. */
  title: string | null;
  /** Full text of the selected topic, or null without a selection. */
  content: string | null;
}

/** Native title, pause or journal menu selection. */
export interface MenuState {
  /** Initial world state when a title menu action started a new game. */
  started?: GameState;
  /** Menu script symbol such as MENU_MAIN, or an empty string after resuming. */
  name: string;
  /** Native in-game menu mode. Absent after closing a menu and on older bridges. */
  inGame?: boolean;
  /** Selected item symbol, or null if nothing can be selected. */
  item: string | null;
  /** Localized visible text, or null without a selection. */
  label: string | null;
  /** Selected choice text or numeric slider value on an adjustable option. */
  value?: string | number;
  /** Present while the native journal is open. */
  journal?: JournalMenuState;
  /** Present when the engine has a world and an actor behind the menu. */
  scene?: {
    /** Loaded world symbol. */
    world: string;
    /** Actor instance used by the engine. */
    actor: string;
    /** Equipped armor instance, or null when unequipped. */
    armor: string | null;
    /** Equipped melee weapon, if any. */
    melee: string | null;
    /** Item instance names keyed by the actor's model slots. */
    slots: Readonly<Record<string, string | null>>;
    /** Item in the configured second sword slot. */
    secondSword: string | null;
    /** Item in the configured shield slot. */
    shield: string | null;
    /** Horizontal engine coordinate in centimeters. */
    x: number;
    /** Height in centimeters. */
    y: number;
    /** Depth in centimeters. */
    z: number;
  };
}

/** The result of opening a menu through the game manager's Esc handler. */
export interface EscapeMenu extends MenuState {
  /** The mode chosen by the game for this Esc event. */
  inGame: boolean;
}

/** The result of opening the journal, with a guaranteed selection snapshot. */
export interface OpenJournal extends MenuState {
  /** Current journal tab and topic, including an empty tab. */
  journal: JournalMenuState;
}

/** Physical keys, LMB, MMB, RMB and wheel directions accepted by the menu navigator. */
export type MenuKey =
  | Key
  | Uppercase<Key>
  | Lowercase<Key>
  | MenuButton
  | Lowercase<MenuButton>
  | 'WHEELUP'
  | 'WHEELDOWN'
  | 'wheelup'
  | 'wheeldown';

/** Navigate the title menu, pause menu or journal. */
export interface TitleMenu {
  /** Control a rendered 3D title scene before loading a game. */
  readonly camera: {
    /** Fix the camera in world coordinates and draw one menu frame. */
    set(options: CameraOptions): Promise<MenuState>;
    /** Release the override and draw the original title view. */
    reset(): Promise<MenuState>;
  };
  /** Map equipment roles to your mod's model slots before inspecting a scene. */
  mapSlots(names: {
    /** Secondary weapon mount. Defaults to ZS_SWORD_LEFT. */
    secondSword?: string;
    /** Shield mount. Defaults to ZS_SHIELD. */
    shield?: string;
  }): void;
  /** Render the title screen in a fresh session. */
  open(): Promise<MenuState>;
  /** Force the in-game pause menu. Use escape() to let the game choose its mode. */
  pause(): Promise<MenuState>;
  /** Send Esc to the game manager during gameplay and open the menu in the mode it requests. */
  escape(): Promise<EscapeMenu>;
  /** Open the native journal after newGame() or load(), outside dialogue and inventory. */
  journal(): Promise<OpenJournal>;
  /** Send a key, mouse button (LMB, MMB, RMB) or one wheel notch to the active menu control. A mod shortcut can resume gameplay. */
  press(key: MenuKey): Promise<MenuState>;
  /** Expose signed relative mouse movement to the menu for one render, leaving the desktop pointer alone. */
  moveMouse(dx: number, dy: number): Promise<MenuState>;
  /** Render 1–300 more menu frames without advancing gameplay. */
  advance(frames?: number): Promise<MenuState>;
}

/** Damage channels understood by both supported engines. */
export const damageTypes = [
  'barrier',
  'blunt',
  'edge',
  'fire',
  'fly',
  'magic',
  'point',
  'fall',
] as const;
/** Parameters for a simulated incoming hit. The engine determines the final HP change. */
export interface HeroHit {
  /** Nearest living NPC of this instance within 20 m. Omit for a hit without an attacker. */
  attacker?: string;
  /** Raw damage before armor, scripts and other engine adjustments. */
  damage: number;
  /** Native damage channel. */
  type: (typeof damageTypes)[number];
}

/** Input is held for rendered game frames, independently of desktop focus. */
export interface Keyboard {
  /** Type a gameplay code, send Unicode to an editor or append to F2. Use mode 'text' for ASCII editor input. */
  type(
    text: string,
    options?: {
      /** Auto uses physical keys for ASCII gameplay codes. Text sends characters to the focused editor. */
      mode?: 'auto' | 'text';
    },
  ): Promise<GameState>;
  /** Hold a key until up(), including across commands. Advances one tick. */
  down(key: Key | Uppercase<Key>): Promise<GameState>;
  /** Release one held key and advance one tick. */
  up(key: Key | Uppercase<Key>): Promise<GameState>;
  /** Press a key or hold several together, e.g. ['Ctrl', 'Up']. The default is one frame. */
  press(
    key: Key | Uppercase<Key> | readonly (Key | Uppercase<Key>)[],
    options?: {
      /** Hold for 1–300 rendered frames. One additional frame is rendered after release. */
      frames?: number;
    },
  ): Promise<GameState>;
}

export type { MouseButton };

/** Simulated game input that leaves the desktop pointer alone. */
export interface Mouse {
  /** Send signed relative motion for one game render. Each delta is an integer from -32768 to 32767. */
  move(dx: number, dy: number): Promise<GameState>;
  /** Scroll one notch at the current in-game pointer and advance one tick. For native menus use menu.press(). */
  wheel(direction: 'up' | 'down'): Promise<GameState>;
  /** Hold the button (default left) and advance one tick. */
  down(button?: MouseButton): Promise<GameState>;
  /** Release the button (default left) and advance one tick. */
  up(button?: MouseButton): Promise<GameState>;
  /** Hold the button for 1–300 ticks, then release for one tick. Defaults to a left click. */
  click(
    button?: MouseButton,
    options?: {
      /** Duration of the hold in ticks, from 1 to 300. Defaults to one. */
      frames?: number;
    },
  ): Promise<GameState>;
}

/** Native hero inventory outside trade and dialogue. */
export interface Inventory {
  /** Read the highlighted item instance without advancing time. Returns null when closed or empty. */
  selected(): Promise<string | null>;
  /** Highlight an item by instance in the open inventory and render one tick without using it. */
  select(instance: string): Promise<GameState>;
}

/** Dialogue identifiers are Daedalus symbols from the active game scripts. */
export interface Dialogue {
  /** Start a conversation with a nearby NPC and wait for a choice, merchant window or dialogue end. */
  talk(npc: string, options?: DialogueOptions): Promise<GameState>;
  /** Select an available info symbol and wait for the next choice, merchant window or dialogue end. */
  choose(option: string, options?: DialogueOptions): Promise<GameState>;
  /** Skip at most one spoken line. Choices, trade and idle gameplay stay untouched. */
  skip(): Promise<DialogueSkipResult>;
  /** Skip speech until a choice, merchant window or the end of the current conversation. */
  skipAll(): Promise<DialogueSkipResult>;
  /** Check whether the player can currently select this response. */
  offers(option: string): Locator<boolean>;
  /** Check whether this dialogue information is already known to the hero. */
  knows(info: string): Locator<boolean>;
}

/** State at the end of an explicit skip, including evidence from the engine. */
export interface DialogueSkipResult extends GameState {
  /** Number of active speech units actually stopped during this request. */
  readonly skippedLines: number;
}

/** Optional control over the dialogue wait after talking or choosing. */
export interface DialogueOptions {
  /** Set false to return after the initial command and control speech manually. Defaults to true. */
  wait?: boolean;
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

/** Synchronous result or a promise for the same result. */
export type Awaitable<T> = T | Promise<T>;
/** Metadata available to suite hooks even before a game process exists. */
export interface SuiteContext {
  /** Resolved edition for this run. Use g1 for Classic and g2 for Night of the Raven. */
  readonly engine: Engine;
  /** Language used for Studio and the report. */
  readonly language: Language;
  /** Game text language after detection. An unresolved auto uses the system code page. */
  readonly gameLanguage: GameLanguage;
  /** Pick a game string. Fall back to the interface language if detection was inconclusive. */
  readonly text: <T>(translations: Localized<T>) => T;
  /** Configured slot used by game.load() and game.saveSlot() without arguments. */
  readonly slot: number;
  /** INI filename selected from the game’s System directory. */
  readonly profile: string;
  /** Selected count for the current scope in suite hooks, or the full run in a test. */
  readonly total: number;
}
/** Each selected test receives a new Game wrapper and a scoped Node.js mock tracker. */
export interface TestContext extends SuiteContext {
  /** Full scenario title including enclosing groups, as shown in the report. */
  readonly name: string;
  /** Session for this test. Start with load() or newGame() before reading the world. */
  readonly game: Game;
  /** Node.js mock tracker for test-side functions. The runner resets it between tests. */
  readonly mock: typeof mock;
}
/** Setup or teardown callback bound to a suite or an individual test. */
export type Hook<C> = (context: C) => Awaitable<void>;
/** Registered lifecycle callbacks for a file or describe group, in registration order. */
export interface Hooks {
  /** Callbacks run once when the selected scope begins. */
  beforeAll: Hook<SuiteContext>[];
  /** Callbacks run once when the selected scope ends, including after setup errors. */
  afterAll: Hook<SuiteContext>[];
  /** Setup callbacks run for each selected case, outermost scope first. */
  beforeEach: Hook<TestContext>[];
  /** Cleanup callbacks run for each selected case, innermost scope first. */
  afterEach: Hook<TestContext>[];
}
/** A describe block retained by each scenario declared inside it. */
export interface Group {
  /** Title of this group only, excluding parent names. */
  title: string;
  /** Lifecycle hooks declared directly in this group. */
  hooks: Hooks;
}
/** Registered test definition before execution. */
export interface Spec {
  /** Full test path including parent groups. Used for filtering and reporting. */
  name: string;
  /** Local title supplied to test() or it(). */
  title?: string;
  /** Enclosing groups, ordered from outermost to innermost. */
  groups?: readonly Group[];
  /** Callback invoked with this test’s session and mock tracker. */
  fn: Hook<TestContext>;
  /** Registration stack used to map the scenario to its source line in Studio. */
  location?: string;
}
/** Optional loading screen capture for newGame() and load(). */
export interface LoadOptions {
  /** Save the first, middle and last progress frames, or up to eight increasing percentages (0–100). */
  loadingScreenshots?: boolean | readonly number[];
  /** Include each progress redraw in the active recording. Requires startVideo() first. Defaults to false. */
  recordLoading?: boolean;
}

/** A PNG from the most recent load, available after the world is ready. */
export interface LoadingScreenshot {
  /** Requested position in the progress bar, from 0 to 100. */
  readonly target: number;
  /** Actual percentage shown on the captured frame. The engine can skip values. */
  readonly percent: number;
  /** PNG file name relative to the report directory. */
  readonly image: string;
}

/** Settings for a game recording in MP4 or audio-only M4A. */
export interface VideoOptions {
  /** Render 60 frames per second by default. Choose 40 to preserve the normal simulation step. */
  fps?: 40 | 60;
  /** Disable video capture to write audio alone as M4A. Defaults to true. */
  video?: boolean;
  /** Record game sound in real time. Requires --headed or --headless-audio. Defaults to true only for video: false. */
  audio?: boolean;
}

/** Optional controls for a low-level report step. */
export interface StepFlags {
  /** Request a pause before the operation when debugging. */
  pause?: boolean;
  /** Receives the report image filename, or undefined when capture is skipped. */
  screenshot?: (path: string | undefined) => void;
  /** Read a buffered loading screen instead of the current gameplay frame. */
  loadingShot?: number;
}

/** Record one operation with its title and result. Await each operation before starting the next. */
export type Step = <T>(name: string, run: () => Awaitable<T>, flags?: StepFlags) => Promise<T>;
/** Send one command to the bridge. The caller validates the decoded response. */
export type Request = (command: string) => Promise<unknown>;
/** A stack in a merchant's inventory or in a Classic barter tray. */
export interface TradeItem {
  /** Daedalus item instance used by trade.item(), buy(), sell(), request() and offer(). */
  readonly instance: string;
  /** Number of units in this stack. The merchant may have several stacks of one item. */
  readonly amount: number;
  /** Base item value before merchant-specific multipliers. */
  readonly value: number;
}

/** Narrow on mode before inspecting Gothic I's two barter trays. */
export type TradeState = {
  /** Stacks currently available in the merchant window, excluding goods in the barter tray. */
  readonly stock: readonly TradeItem[];
} & (
  | {
      /** Gothic II settles each accepted purchase or sale immediately in gold. */
      readonly mode: 'gold';
    }
  | {
      /** Gothic I holds both trays until the merchant accepts or the exchange is reset. */
      readonly mode: 'barter';
      /** Goods moved from merchant stock into the pending exchange. */
      readonly requested: readonly TradeItem[];
      /** Payment moved from the hero’s inventory into the pending exchange. */
      readonly offered: readonly TradeItem[];
      /** Engine valuation of all goods requested from the merchant. */
      readonly requestedValue: number;
      /** Engine valuation of the hero’s offer. Compare with requestedValue before accepting. */
      readonly offeredValue: number;
    }
);
