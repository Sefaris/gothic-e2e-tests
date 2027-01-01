import { readNpcFrame, type BridgeInfo, type NpcFrame } from './npc-frame.ts';
import { Trade } from './trade.ts';
import { fixtureName, fixtureReceipt, type TestFixtureReceipt } from './test-fixture.ts';
import { saveSlots } from './save-slots.ts';
import { overlaySet, overlayRemove, overlayWrite, type OverlayOptions } from './overlay.ts';
import {
  pointerCommand,
  pointerReply,
  type PointerDelta,
  type PointerSurface,
  type VirtualMouse,
  type PointerReceipt,
} from './virtual-mouse.ts';
import { character, gameplay, itemSlots } from './character.ts';
import { bounded, identifier } from './arguments.ts';
import { damageTypes } from './types.ts';
import { buttonCode, keyboardKey, menuKey, textKey } from './keys.ts';
import { Locator, field } from './locator.ts';
import type {
  Dialogue,
  DialogueSkipResult,
  Journal,
  JournalMenuState,
  Keyboard,
  HeroHit,
  Mouse,
  Inventory,
  MenuState,
  EscapeMenu,
  OpenJournal,
  TitleMenu,
  At,
  Awaitable,
  Character,
  CameraOptions,
  VobState,
  GameState,
  SaveOptions,
  LoadOptions,
  LoadingScreenshot,
  JournalTopic,
  Path,
  Request,
  Step,
  VideoOptions,
  WaitOptions,
} from './types.ts';

function loadingTargets(value: LoadOptions['loadingScreenshots'] = false): number[] {
  if (typeof value === 'boolean') return value ? [0, 50, 100] : [];
  if (!Array.isArray(value) || !value.length || value.length > 8)
    throw RangeError('Expected one to eight loading percentages');
  const targets: number[] = [];
  let previous = -1;
  for (const point of value) {
    if (!Number.isInteger(point) || point <= previous || point > 100)
      throw RangeError('Expected increasing loading percentages from 0 to 100');
    targets.push(point);
    previous = point;
  }
  return targets;
}

function mouseMotion(dx: number, dy: number) {
  return 'mousemove ' + bounded(dx, 32767, -32768) + ' ' + bounded(dy, 32767, -32768);
}

function cameraCommand({ position, target, fov = 65 }: CameraOptions) {
  const coordinates = [position.x, position.y, position.z, target.x, target.y, target.z];
  if (coordinates.some((value) => !Number.isFinite(value) || Math.abs(value) > 1000000))
    throw RangeError('Invalid camera coordinates');
  if (
    Math.fround(position.x) === Math.fround(target.x) &&
    Math.fround(position.z) === Math.fround(target.z)
  )
    throw RangeError('Camera target must differ horizontally from the position');
  if (!Number.isFinite(fov) || fov < 15 || fov > 110)
    throw RangeError('Expected horizontal FOV 15..110');
  return 'camera ' + [...coordinates, fov].map((v) => Number(v.toPrecision(9))).join(' ');
}

function isJournalMenu(value: unknown): value is JournalMenuState {
  if (
    !value ||
    typeof value !== 'object' ||
    !('tab' in value) ||
    !['active', 'completed', 'failed', 'notes', 'custom'].some((tab) => tab === value.tab) ||
    !('focus' in value) ||
    !['tabs', 'list', 'content'].some((focus) => focus === value.focus) ||
    !('count' in value) ||
    typeof value.count !== 'number' ||
    !Number.isSafeInteger(value.count) ||
    value.count < 0 ||
    !('index' in value) ||
    !('title' in value) ||
    !('content' in value)
  )
    return false;
  if (value.tab === 'custom' && (value.focus !== 'tabs' || value.count !== 0)) return false;
  if (value.count === 0)
    return value.index === null && value.title === null && value.content === null;
  return (
    typeof value.index === 'number' &&
    Number.isSafeInteger(value.index) &&
    value.index >= 0 &&
    value.index < value.count &&
    typeof value.title === 'string' &&
    typeof value.content === 'string'
  );
}

function isVob(value: unknown): value is VobState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return (
    'visual' in value &&
    (value.visual === null || typeof value.visual === 'string') &&
    'showVisual' in value &&
    typeof value.showVisual === 'boolean' &&
    'animation' in value &&
    'frame' in value &&
    ((value.animation === null && value.frame === null) ||
      (typeof value.animation === 'string' && Number.isFinite(value.frame)))
  );
}

interface Queries {
  npc: readonly Character[];
  item: number;
  global: number;
  distance: number;
  offers: boolean;
  knows: boolean;
}

/** Controls for a custom Game transport. Most tests use the wrapper supplied by the runner. */
interface Playback {
  /** Get the negotiated hello, allowing process replacement between tests. */
  bridge?: () => BridgeInfo | undefined;
  /** Whether a visible window is driving playback and intermediate state updates. */
  headed?: boolean;
  /** Default slot for load() and saveSlot(). Falls back to slot 1. */
  slot?: number;
  /** Whether explicit screenshots can be written to the report. */
  screenshots?: boolean;
  /** Evaluate before each dialogue tick so Studio can change the setting during speech. */
  skipDialogs?: () => boolean;
  /** Return true to interrupt long dialogue and assertion loops. */
  stopped?: () => boolean;
  /** Observe state updates in a visible run, including intermediate dialogue frames. */
  onState?: (state: GameState) => void;
  /** Start a named report recording, using the active test and step for its file name. */
  startVideo?: (name: string, options: Required<VideoOptions>) => Promise<void>;
  /** Finalize the recording and return its report-relative file name. */
  stopVideo?: () => Promise<string>;
}

/**
 * Per-test handle to the active Gothic session. Await commands in order.
 * @example
 * await game.load();
 * await expect(game.locator('hero.hp')).toBeGreaterThan(0);
 */
export class Game {
  private readonly request: Request;
  private readonly playback: Playback;
  private loadingImages: LoadingScreenshot[] = [];
  /** Saved PNGs for the last load. Empty if capture was disabled or not requested. */
  get loadingScreenshots(): readonly LoadingScreenshot[] {
    return this.loadingImages;
  }
  /** Record one low-level operation in the debugger and report. */
  readonly step: Step;
  /** Last command snapshot. Undefined until the first state-bearing command. */
  current?: GameState;
  /** Last menu selection. Cleared when entering or resuming gameplay. */
  menuState?: MenuState;
  private sceneSlots = { secondSword: 'ZS_SWORD_LEFT', shield: 'ZS_SHIELD' };
  /** Inspect the title screen, pause menu or in-game journal. */
  readonly menu: TitleMenu = {
    camera: {
      set: (options) => this.menuCommand(cameraCommand(options)),
      reset: () => this.menuCommand('camera reset'),
    },
    mapSlots: ({ secondSword, shield }) => {
      if (secondSword !== undefined) this.sceneSlots.secondSword = identifier(secondSword);
      if (shield !== undefined) this.sceneSlots.shield = identifier(shield);
    },
    open: () => this.menuCommand('open'),
    pause: () => this.menuCommand('pause'),
    escape: () => this.menuCommand('escape'),
    journal: () => this.menuCommand('journal'),
    advance: (frames = 1) => this.menuCommand('advance ' + bounded(frames, 300)),
    press: (key) => this.menuCommand(menuKey(key)),
    moveMouse: (dx, dy) => this.menuCommand(mouseMotion(dx, dy)),
  };
  private menuCommand(operation: 'journal'): Promise<OpenJournal>;
  private menuCommand(operation: 'escape'): Promise<EscapeMenu>;
  private menuCommand(operation: string): Promise<MenuState>;
  private menuCommand(operation: string): Promise<MenuState> {
    const command = 'menu ' + operation;
    return this.step(command, async () => {
      const opening =
        operation === 'open' ||
        operation === 'pause' ||
        operation === 'escape' ||
        operation === 'journal';
      if (operation === 'open' && this.current) throw Error('Start menu requires a fresh session');
      if (operation === 'pause' && !this.current) throw Error('Load a game before pausing');
      if (operation === 'escape' && !this.current) throw Error('Load a game before pressing Esc');
      if (operation === 'journal' && !this.current)
        throw Error('Load a game before opening the journal');
      if (!opening && !this.menuState)
        throw Error(
          'Call game.menu.open(), game.menu.pause(), game.menu.escape() or game.menu.journal() first',
        );
      if (opening && this.menuState) throw Error('Menu already open');
      if (operation.startsWith('camera ') && this.current)
        throw Error('Camera requires the title menu');
      return this.acceptMenu(await this.request(command), operation, command, opening);
    });
  }
  private acceptMenu(
    reply: unknown,
    operation: string,
    command: string,
    opening: boolean,
  ): MenuState {
    if (
      !reply ||
      typeof reply !== 'object' ||
      !('name' in reply) ||
      typeof reply.name !== 'string' ||
      !('item' in reply) ||
      (reply.item !== null && typeof reply.item !== 'string') ||
      !('label' in reply) ||
      (reply.label !== null && typeof reply.label !== 'string')
    )
      throw Error('Invalid menu state from GothicTest.dll');
    if (!reply.name) {
      if ('started' in reply && !this.current && reply.item === null && reply.label === null) {
        this.loadingImages = [];
        const started = this.acceptState(reply.started, command);
        return { name: '', item: null, label: null, started };
      }
      const customEnter = operation === 'ENTER' && this.menuState?.journal?.tab === 'custom';
      const resumed = !opening && 'resumed' in reply && reply.resumed === true;
      if (
        !this.current ||
        (operation !== 'ESC' && !customEnter && !resumed) ||
        reply.item !== null ||
        reply.label !== null
      )
        throw Error('Invalid menu state from GothicTest.dll');
      delete this.menuState;
      return { name: '', item: null, label: null };
    }
    const menu: MenuState = { name: reply.name, item: reply.item, label: reply.label };
    const mode = 'inGame' in reply ? reply.inGame : undefined;
    if (typeof mode === 'boolean') menu.inGame = mode;
    else if ('inGame' in reply || operation === 'escape')
      throw Error('Invalid menu mode from GothicTest.dll');
    if ('value' in reply) {
      if (
        typeof reply.value !== 'string' &&
        (typeof reply.value !== 'number' || !Number.isFinite(reply.value))
      )
        throw Error('Invalid menu option from GothicTest.dll');
      menu.value = reply.value;
    }
    if ('journal' in reply) {
      if (!isJournalMenu(reply.journal))
        throw Error('Invalid journal selection from GothicTest.dll');
      menu.journal = { ...reply.journal };
    } else if (operation === 'journal' || this.menuState?.journal)
      throw Error('Missing journal selection from GothicTest.dll');
    if ('scene' in reply) {
      const scene = reply.scene;
      if (
        !scene ||
        typeof scene !== 'object' ||
        !('world' in scene) ||
        typeof scene.world !== 'string' ||
        !('actor' in scene) ||
        typeof scene.actor !== 'string' ||
        !('armor' in scene) ||
        (scene.armor !== null && typeof scene.armor !== 'string') ||
        !('x' in scene) ||
        typeof scene.x !== 'number' ||
        !('y' in scene) ||
        typeof scene.y !== 'number' ||
        !('z' in scene) ||
        typeof scene.z !== 'number' ||
        ![scene.x, scene.y, scene.z].every(Number.isFinite)
      )
        throw Error('Invalid menu scene from GothicTest.dll');
      const slots = itemSlots('slots' in scene ? scene.slots : undefined);
      const melee = 'melee' in scene ? scene.melee : null;
      if (melee !== null && typeof melee !== 'string') throw Error('Invalid menu scene weapon');
      menu.scene = {
        slots,
        melee,
        secondSword: slots[this.sceneSlots.secondSword] ?? null,
        shield: slots[this.sceneSlots.shield] ?? null,
        world: scene.world,
        actor: scene.actor,
        armor: scene.armor,
        x: scene.x,
        y: scene.y,
        z: scene.z,
      };
    }
    this.menuState = menu;
    return this.menuState;
  }
  /** Press a key or combination in one game step. Equivalent to game.keyboard.press(). */
  readonly press: Keyboard['press'] = (key, { frames = 1 } = {}) => {
    const keys = Array.from(Array.isArray(key) ? key : [key], keyboardKey);
    if (!keys.length) throw Error('Expected supported keyboard keys');
    if (new Set(keys).size !== keys.length) throw Error('Duplicate key');
    return this.action('key ' + keys.join('+') + ' ' + bounded(frames, 300));
  };
  /** Simulate keyboard input for a fixed number of frames. */
  readonly keyboard: Keyboard = {
    type: async (text, { mode = 'auto' } = {}) => {
      if (typeof text !== 'string' || !text || /[\p{Cc}\p{Cs}]/u.test(text))
        throw TypeError('Expected a non-empty line of printable text');
      if (mode !== 'auto' && mode !== 'text') throw TypeError('Expected auto or text input mode');
      const consoleOpen = this.current?.consoleOpen;
      if (consoleOpen || mode === 'text' || /[^ -~]/u.test(text)) {
        if (consoleOpen && Buffer.byteLength(text) > 255)
          throw RangeError('Console text exceeds 255 UTF-8 bytes');
        // Keep UTF-8 scalars intact within the 128-byte protocol line limit.
        const command = consoleOpen ? 'type ' : 'text ';
        const parts = text.match(/.{1,14}/gsu)!;
        const send = (part: string) =>
          this.action(command + Buffer.from(part, 'utf8').toString('hex'));
        let state = await send(parts[0]!);
        for (const part of parts.slice(1)) state = await send(part);
        return state;
      }
      const keys = Array.from(text, textKey);
      let state = await this.press(keys[0]!);
      for (const key of keys.slice(1)) state = await this.press(key);
      return state;
    },
    press: this.press,
    down: (key) => this.action('keydown ' + keyboardKey(key)),
    up: (key) => this.action('keyup ' + keyboardKey(key)),
  };
  private lastPointerId = 0;
  /** Opt-in, foreground-only polling with a read receipt for each render. */
  readonly virtualMouse: VirtualMouse = {
    move: (surface, dx, dy) => this.pointer(surface, 'move', [[dx, dy]]),
    click: (surface) => this.pointer(surface, 'click', []),
    drag: (surface, moves) => this.pointer(surface, 'drag', moves),
  };
  private async pointer(
    surface: PointerSurface,
    gesture: 'move' | 'click' | 'drag',
    moves: readonly PointerDelta[],
  ): Promise<PointerReceipt> {
    const plan = pointerCommand(surface, gesture, moves);
    return this.step(plan.command, async () => {
      if (!this.playback.headed) throw Error('Virtual mouse requires a headed test');
      if (
        surface === 'menu'
          ? !this.menuState || this.menuState.journal
          : !this.current || this.menuState
      )
        throw Error('Wrong virtual mouse surface');
      const request = await this.request(plan.command).catch((error: unknown) => {
        if (error instanceof Error && error.message === 'Unknown command')
          throw Error('This GothicTest.dll does not support virtual mouse receipts', {
            cause: error,
          });
        throw error;
      });
      const result = pointerReply(request, plan, this.lastPointerId);
      const last = result.polls.at(-1);
      if (!last) throw Error('Missing virtual mouse poll');
      const raw = result.state;
      if (
        surface === 'menu'
          ? !raw.name || raw.name !== this.menuState?.name
          : !this.current || raw.frame !== this.current.frame + result.polls.length
      )
        throw Error('Virtual mouse state changed or did not advance');
      const state =
        surface === 'menu'
          ? this.acceptMenu(raw, 'virtualmouse', plan.command, false)
          : this.acceptState(raw, plan.command);
      this.lastPointerId = last.id;
      return { ...result, state };
    });
  }
  /** Relative movement, wheel and mouse buttons within the game. */
  readonly mouse: Mouse = {
    move: (dx, dy) => this.action(mouseMotion(dx, dy)),
    wheel: (direction) => {
      if (direction !== 'up' && direction !== 'down') throw Error('Expected up or down');
      return this.action('mousewheel ' + direction.toUpperCase());
    },
    down: (button) => this.action('keydown ' + buttonCode(button)),
    up: (button) => this.action('keyup ' + buttonCode(button)),
    click: (button, { frames = 1 } = {}) =>
      this.action('key ' + buttonCode(button) + ' ' + bounded(frames, 300)),
  };
  /** Override the world camera during rendering until reset or a new load. Each call advances one tick. */
  readonly camera = {
    /** Fix the camera in world coordinates without moving the player. */
    set: (options: CameraOptions) => this.action(cameraCommand(options)),
    /** Return control to the active game camera. */
    reset: () => this.action('camera reset'),
  };
  /** Up to eight session-local labels. Applied on the next gameplay render. */
  readonly overlay = {
    /** Add or replace one label by ID. */
    set: (id: string, text: string, options?: OverlayOptions) =>
      this.step('overlay set', () => overlayWrite(overlaySet(id, text, options), this.request)),
    /** Remove one label if present. */
    remove: (id: string) =>
      this.step('overlay remove', () => overlayWrite(overlayRemove(id), this.request)),
    /** Remove all custom labels and leave command cards alone. */
    clear: () => this.step('overlay clear', () => overlayWrite('overlay clear', this.request)),
  };
  /** Control the native player status display during gameplay. Custom plugin overlays may draw independently. */
  readonly hud = {
    /** Suppress player status while rendering. */
    hide: () => this.action('hud hide'),
    /** Restore the game's own HUD policy. */
    show: () => this.action('hud show'),
  };
  /** Wait for consecutive world renders with no load screen. DX11 also requires presentation. */
  async waitForWorldReady({
    stableFrames = 3,
    timeout = 30000,
    maxFrames = 3000,
    name = 'waitForWorldReady',
  }: WaitOptions & {
    /** Number of consecutive ready frames required. Defaults to three. */
    stableFrames?: number;
  } = {}): Promise<GameState> {
    bounded(stableFrames, 100000);
    if (!this.current || this.menuState) throw Error('Wait for a world during gameplay');
    let consecutive = 0;
    await this.poll(
      name,
      async () => {
        const ready = await this.request('worldready');
        if (typeof ready !== 'boolean') throw Error('Invalid world readiness response');
        consecutive = ready ? consecutive + 1 : 0;
        return consecutive;
      },
      (count) => count >= stableFrames,
      { timeout, maxFrames },
    );
    return this.current;
  }
  /** Query and move the hero's inventory cursor. */
  readonly inventory: Inventory = {
    selected: () =>
      this.step('inventory', async () => {
        const item = await this.request('inventory');
        if (item === null || typeof item === 'string') return item;
        throw Error('Invalid inventory selection');
      }),
    select: (instance) => this.action('inventory ' + identifier(instance)),
  };
  /** Start conversations and select responses by script identifier. */
  readonly dialog: Dialogue = {
    talk: (npc, options) => this.converse('talk', npc, options?.wait),
    choose: (option, options) => this.converse('choose', option, options?.wait),
    skip: () => this.skip(),
    skipAll: () => this.skipAll(),
    offers: (option: string) => this.query('offers', option),
    knows: (info: string) => this.query('knows', info),
  };
  /** Inspect quests, notes and localized journal entries. */
  readonly journal: Journal = {
    topics: () => this.journalTopics(),
    topic: (title: string) => {
      const topics = this.journalTopics(title);
      return new Locator<JournalTopic | null>(
        this,
        topics.name,
        async () => (await topics.read())[0] ?? null,
      );
    },
    status: (title: string) => {
      const topics = this.journalTopics(title);
      return new Locator<JournalTopic['status'] | null>(
        this,
        topics.name + ' status',
        async () => (await topics.read())[0]?.status ?? null,
      );
    },
    hasEntry: (text: string | RegExp, title?: string) => {
      if (typeof text === 'string' && !text.trim()) throw Error('Expected journal entry text');
      const topics = this.journalTopics(title);
      const matches =
        typeof text === 'string'
          ? (entry: string) => entry.toLowerCase().includes(text.toLowerCase())
          : (entry: string) => new RegExp(text.source, text.flags).test(entry);
      return new Locator(this, topics.name + ' hasEntry ' + text, async () =>
        (await topics.read()).some((topic) => topic.entries.some(matches)),
      );
    },
  };

  private journalTopics(title?: string): Locator<readonly JournalTopic[]> {
    if (title !== undefined && !title.trim()) throw Error('Expected a journal topic');
    const symbol = title && /^TOPIC_/i.test(title) ? identifier(title) : undefined;
    const command = symbol ? 'journal ' + symbol : 'journal';
    return new Locator(this, 'journal ' + (title ?? 'topics'), async () => {
      const reply = await this.request(command);
      if (!Array.isArray(reply)) throw Error('Invalid journal response');
      const topics: readonly JournalTopic[] = reply;
      return !title || symbol
        ? topics
        : topics.filter((topic) => topic.title.toLowerCase() === title.toLowerCase());
    });
  }

  /** Trade through the active merchant window. The engine applies prices and acceptance rules. */
  readonly trade: Trade;

  /** The runner provides this instance. Supply a request transport and step recorder for isolated unit tests. */
  constructor(request: Request, step: Step, playback: Playback = {}) {
    this.request = request;
    this.trade = new Trade(this, request, (command) => this.action(command));
    this.step = step;
    this.playback = playback;
  }
  private async update(command: string) {
    return this.acceptState(await this.request(command), command);
  }
  private acceptState(state: unknown, command: string) {
    if (!state || typeof state !== 'object' || Array.isArray(state))
      throw Error('Invalid game state after ' + command);
    // Older protocol 1 bridges omit these fields. Keep unavailable readings
    // distinct from a measured zero or a renderer reporting spare capacity.
    const count = 'numAlphaPolys' in state ? state.numAlphaPolys : null;
    const limit = 'alphaLimitReached' in state ? state.alphaLimitReached : null;
    const mode = 'game_testmode' in state ? state.game_testmode : null;
    const consoleOpen = 'consoleOpen' in state ? state.consoleOpen : null;
    const consoleInput = 'consoleInput' in state ? state.consoleInput : null;
    if (consoleInput !== null && typeof consoleInput !== 'string')
      throw Error('Invalid console input');
    if (mode !== null && (typeof mode !== 'number' || !Number.isSafeInteger(mode)))
      throw Error('Invalid game_testmode');
    if (consoleOpen !== null && typeof consoleOpen !== 'boolean')
      throw Error('Invalid console visibility');
    if (
      (count !== null &&
        (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)) ||
      (limit !== null && typeof limit !== 'boolean')
    )
      throw Error('Invalid alpha statistics after ' + command);
    delete this.menuState;
    this.current = gameplay({
      ...(state as GameState),
      game_testmode: mode,
      testMode: mode === null ? null : mode !== 0,
      consoleOpen,
      consoleInput,
      numAlphaPolys: count,
      alphaLimitReached: limit,
    });
    if (this.playback.headed) this.playback.onState?.(this.current);
    return this.current;
  }
  private action(command: string) {
    return this.step(command, () => this.update(command));
  }
  /** Skip the current spoken line. Equivalent to game.dialog.skip(). */
  skip(): Promise<DialogueSkipResult> {
    return this.skipDialogue(false);
  }
  /** Skip to the next dialogue decision, trade or end. Equivalent to game.dialog.skipAll(). */
  skipAll(): Promise<DialogueSkipResult> {
    return this.skipDialogue(true);
  }
  private skipDialogue(all: boolean) {
    return this.step(all ? 'dialog skip all' : 'dialog skip', async () => {
      if (!this.current || this.menuState) throw Error('Expected gameplay outside menus');
      let state = this.current;
      const start = performance.now();
      let partner = state.dialogNpc;
      let skippedLines = 0;
      for (let count = 0; state.dialog && !state.trade && !state.selecting; ++count) {
        if (this.playback.stopped?.()) throw Error('Stopped by user');
        if (count >= 1000 || performance.now() - start > 120000)
          throw Error('Dialogue skip timed out at ' + (state.dialogInfo ?? 'speech'));
        const previous = state.frame;
        try {
          const r = await this.request('skipline');
          if (
            !r ||
            typeof r !== 'object' ||
            !('skipped' in r) ||
            typeof r.skipped !== 'boolean' ||
            !('state' in r) ||
            !r.state ||
            typeof r.state !== 'object' ||
            !('frame' in r.state) ||
            typeof r.state.frame !== 'number' ||
            !Number.isSafeInteger(r.state.frame) ||
            r.state.frame <= previous ||
            r.state.frame > previous + 8
          )
            throw Error('Invalid dialogue skip response or no frame progress');
          state = this.acceptState(r.state, 'skipline');
          if (r.skipped) ++skippedLines;
        } catch (error) {
          if (error instanceof Error && error.message === 'Unknown command')
            throw Error('Update GothicTest.dll to 0.1.22 or later for dialogue skipping', {
              cause: error,
            });
          throw error;
        }
        if ((!all && skippedLines) || (partner && state.dialogNpc !== partner)) break;
        partner ??= state.dialogNpc;
      }
      return { ...state, skippedLines };
    });
  }
  private converse(op: 'talk' | 'choose', name: string, wait = true) {
    const command = op + ' ' + identifier(name);
    return this.step(command, async () => {
      const live = this.playback.headed;
      const skip = () => this.playback.skipDialogs?.() ?? !live;
      // Give the viewer time to see the choices before simulating Enter.
      if (wait && live && !skip() && op === 'choose') await this.update('advance 24');
      let state = await this.update(command);
      if (!wait) return state;
      const start = performance.now();
      // NPCs can still be entering their routine just after a teleport.
      // Retry the greeting only until the first conversation actually starts.
      let started = state.dialog;
      for (
        let tick = 1;
        !state.trade && !state.selecting && (state.dialog || (!started && op === 'talk'));
        ++tick
      ) {
        if (this.playback.stopped?.()) throw Error('Stopped by user');
        if (performance.now() - start > (live || !skip() ? 180000 : 20000))
          throw Error('Dialogue timed out at ' + (state.dialogInfo ?? command));
        if (!started && tick > 30) throw Error('NPC did not start a conversation: ' + name);
        const next = skip() ? 'skip' : 'advance 8';
        state = await this.update(!started && tick % 8 === 0 ? command : next);
        started ||= state.dialog;
      }
      return state;
    });
  }

  private loadWorld(
    slot: number,
    { loadingScreenshots = false, recordLoading = false }: LoadOptions,
  ) {
    if (typeof recordLoading !== 'boolean')
      throw TypeError('Expected recordLoading to be a boolean');
    const points = loadingTargets(loadingScreenshots);
    const command = slot ? 'load ' + slot : 'newgame';
    const selected = this.playback.screenshots === false ? [] : points;
    if (!selected.length && !recordLoading) {
      return this.step(command, async () => {
        this.loadingImages = [];
        return this.update(command);
      });
    }
    return this.captureLoad(command, slot, selected, recordLoading);
  }
  private async captureLoad(command: string, slot: number, targets: number[], video: boolean) {
    const request =
      'loadframes ' + slot + ' ' + (targets.join(',') || '-') + (video ? ' video' : '');
    const percentages: number[] = [];
    const state = await this.step(command, async () => {
      this.loadingImages = [];
      const reply = await this.request(request);
      if (
        !reply ||
        typeof reply !== 'object' ||
        !('state' in reply) ||
        !('percentages' in reply) ||
        !Array.isArray(reply.percentages) ||
        reply.percentages.length !== targets.length
      )
        throw Error('Invalid loading capture response');
      for (const percent of reply.percentages) percentages.push(bounded(percent, 100, 0));
      return this.acceptState(reply.state, command);
    });
    for (const [index, target] of targets.entries()) {
      const percent = percentages[index]!;
      await this.step(command + ' loading ' + target + '% at ' + percent + '%', () => undefined, {
        loadingShot: index,
        screenshot: (image) => {
          if (image) this.loadingImages.push({ target, percent, image });
        },
      });
    }
    return state;
  }
  /** Start the initial world. Pass { loadingScreenshots: true } to save three loading frames. */
  newGame(options: LoadOptions = {}): Promise<GameState> {
    return this.loadWorld(0, options);
  }
  /**
   * Load a save and return the first ready snapshot. This resets the frame counter.
   * @param slot Slot from 1 to 15 in Gothic I or 1 to 20 in Gothic II, or capture options for the project slot.
   * @param options Loading screenshots and recording settings when the first argument is a slot.
   * @throws If the slot is empty or the world cannot be loaded.
   * @example
   * beforeEach(async ({ game }) => { await game.load(); });
   */
  load(
    slot: number | LoadOptions = this.playback.slot ?? 1,
    options: LoadOptions = {},
  ): Promise<GameState> {
    if (typeof slot !== 'number') {
      if (!slot || typeof slot !== 'object' || Array.isArray(slot))
        throw RangeError('Expected a save slot or load options');
      return this.loadWorld(bounded(this.playback.slot ?? 1, 20), slot);
    }
    return this.loadWorld(bounded(slot, 20), options);
  }
  /** Read regular slots from the game's save manager and check their files. */
  saveSlots() {
    return this.step('saveslots', () => saveSlots(this.request));
  }
  /**
   * Save the current world to an empty slot. Replacement requires an explicit number and overwrite: true.
   * @param slot Slot from 1 to 15 in Gothic I or 1 to 20 in Gothic II. Defaults to the project slot.
   * @returns The state after saving, without resetting the frame counter.
   * @throws If replacement was not authorized or the engine cannot confirm the write.
   * @example
   * await game.newGame();
   * await game.saveSlot(10);
   * await game.load(10);
   */
  saveSlot(slot?: number, options: SaveOptions = {}): Promise<GameState> {
    if (
      !options ||
      typeof options !== 'object' ||
      Array.isArray(options) ||
      Object.keys(options).some((k) => k !== 'overwrite') ||
      (options.overwrite !== undefined && typeof options.overwrite !== 'boolean')
    )
      throw TypeError('Expected { overwrite: true | false }');
    const replace = Object.hasOwn(options, 'overwrite') && options.overwrite === true;
    if (slot === undefined && replace) throw Error('Overwrite requires an explicit regular slot');
    return this.action(
      'save ' +
        bounded(slot === undefined ? (this.playback.slot ?? 1) : slot, 20) +
        (replace ? ' overwrite' : ''),
    );
  }
  /** Advance 1–300 simulation ticks. Normal gameplay uses 40 ticks per second at either recording rate. */
  advance(frames = 1): Promise<GameState> {
    return this.action('advance ' + bounded(frames, 300));
  }
  /** Set the in-game clock (00:00–23:59). An earlier time advances to the next day. */
  waitUntil(hour: number, minute = 0): Promise<GameState> {
    return this.action('waituntil ' + bounded(hour, 23, 0) + ' ' + bounded(minute, 59, 0));
  }
  /** Equip owned melee weapons, ranged weapons or armor subject to the hero's requirements. */
  equip(instance: string): Promise<GameState> {
    return this.action('equip ' + identifier(instance));
  }
  /** Simulate a lethal hit by the hero on the nearest living monster of this instance within 20 m. */
  simulateKill(monster: string): Promise<GameState> {
    return this.action('simulatekill ' + identifier(monster));
  }
  /** Simulate a high damage hit on a nearby NPC, including talking opponents. Check the outcome separately. */
  simulateHit(npc: string): Promise<GameState> {
    return this.action('simulatehit ' + identifier(npc));
  }
  /** Deliver one simulated hit through the engine's damage handler and advance one tick. */
  hitHero({ attacker, damage, type }: HeroHit): Promise<GameState> {
    if (!damageTypes.includes(type)) throw Error('Unsupported damage type');
    const source = attacker === undefined ? '-' : identifier(attacker);
    return this.action(
      'hithero ' + source + ' ' + bounded(damage, 1000000) + ' ' + type.toUpperCase(),
    );
  }
  /** Pick up an existing loose item within 350 world units. */
  takeItem(instance: string): Promise<GameState> {
    return this.action('take ' + identifier(instance));
  }
  /** Transfer one item from the nearest dead or unconscious NPC carrying it within 600 world units. */
  lootItem(instance: string): Promise<GameState> {
    return this.action('loot ' + identifier(instance));
  }
  /** Use an item the hero already owns. The animation can take several frames. */
  useItem(instance: string): Promise<GameState> {
    return this.action('useitem ' + identifier(instance));
  }
  /** Start interacting with a nearby object such as an alchemy bench by its scheme name. */
  useMob(scheme: string): Promise<GameState> {
    return this.action('usemob ' + identifier(scheme));
  }
  /** Read a fresh snapshot without advancing the simulation. */
  state(): Promise<GameState> {
    return this.action('state');
  }
  /** Teleport to a named waypoint and settle for 60 frames by default. Finish any dialogue first. */
  gotoWaypoint(
    wp: string,
    {
      settleFrames,
    }: {
      /** Frames to simulate after teleporting, from 1 to 300. Defaults to 60. */
      settleFrames?: number;
    } = {},
  ): Promise<GameState> {
    const wait = settleFrames === undefined ? '' : ' ' + bounded(settleFrames, 300);
    return this.action('goto ' + identifier(wp) + wait);
  }
  /** Place the hero at integer world coordinates (±1,000,000) and render 20 frames. Y is the height. */
  gotoPosition({ x, y, z }: Pick<Character, 'x' | 'y' | 'z'>): Promise<GameState> {
    return this.action('place ' + [x, y, z].map((n) => bounded(n, 1000000, -1000000)).join(' '));
  }
  /** Walk toward a waypoint or horizontal position. The arrival radius is 30–1000 engine units, default 150. */
  walkTo(target: string | Pick<Character, 'x' | 'z'>, radius = 150): Promise<GameState> {
    const dest =
      typeof target === 'string'
        ? 'walk ' + identifier(target)
        : 'move ' + [target.x, target.z].map((n) => bounded(n, 1000000, -1000000)).join(' ');
    return this.action(dest + ' ' + bounded(radius, 1000, 30));
  }
  /** Add 1–10000 units directly to the hero for fixture setup. This skips acquisition and payment. */
  giveItem(instance: string, count = 1): Promise<GameState> {
    return this.action('give ' + identifier(instance) + ' ' + bounded(count, 10000));
  }
  /** Label a capture step. Resolves to the report image name or undefined when the capture policy skips it. */
  async screenshot(name = 'screenshot'): Promise<string | undefined> {
    let image: string | undefined;
    await this.step(name, () => undefined, {
      screenshot: (path) => {
        image = path;
      },
    });
    return image;
  }
  /**
   * Record rendered frames until stopVideo() or test cleanup. Loading adds frames only with
   * recordLoading on newGame() or load(). Debugger pauses and screenshots add no frames.
   * Pass { audio: true } to include sound or { video: false } for M4A audio only.
   * Enable sound before launch with --headed or --headless-audio.
   * @example
   * await game.startVideo('Harbor');
   * await game.advance(80);
   * const clip = await game.stopVideo();
   */
  startVideo(
    name = 'video',
    { fps = 60, video = true, audio = !video }: VideoOptions = {},
  ): Promise<void> {
    if (typeof name !== 'string' || !name.trim()) throw Error('Expected a video name');
    if (fps !== 40 && fps !== 60) throw RangeError('Expected video fps 40 or 60');
    if (typeof audio !== 'boolean') throw TypeError('Expected video audio to be a boolean');
    if (typeof video !== 'boolean' || (!audio && !video))
      throw TypeError('Enable video or audio recording');
    return this.step('startVideo ' + name, () => {
      if (!this.playback.startVideo) throw Error('Video recording requires the test runner');
      return this.playback.startVideo(name, { fps, audio, video });
    });
  }
  /** Finish the active clip and return its MP4 or M4A file name relative to the report directory. */
  stopVideo(): Promise<string> {
    return this.step('stopVideo', () => {
      if (!this.playback.stopVideo) throw Error('Video recording requires the test runner');
      return this.playback.stopVideo();
    });
  }
  /** Pause before this step in Debug mode. Regular runs continue through it. */
  pause(name = 'Breakpoint'): Promise<void> {
    return this.step(name, () => {}, { pause: true });
  }

  /**
   * Locate a typed snapshot field. Each read fetches fresh state.
   * @param path A dotted path into GameState, including array indices.
   * @example
   * await expect(game.locator('hero.hp')).toBeGreaterThan(0);
   */
  locator<P extends Path<GameState>>(path: P): Locator<At<GameState, P>> {
    return new Locator(this, path, async () => field(await this.update('state'), path));
  }
  private query<K extends keyof Queries>(type: K, name: string): Locator<Queries[K]> {
    const command = type + ' ' + identifier(name);
    return new Locator(this, command, async () => {
      const value = await this.request(command);
      const valid =
        type === 'npc'
          ? Array.isArray(value)
          : type === 'knows' || type === 'offers'
            ? typeof value === 'boolean'
            : typeof value === 'number' && Number.isFinite(value);
      if (!valid) throw Error('Invalid response to ' + command);
      return (type === 'npc' && Array.isArray(value) ? value.map(character) : value) as Queries[K];
    });
  }
  /**
   * Locate the first VOB with this world object name. A missing object returns null.
   * Each read resolves the name again, including after loading a save.
   * @example
   * const flag = await game.vob('FLAG_01').value();
   */
  vob(name: string): Locator<VobState | null> {
    const command = 'vob ' + identifier(name);
    return new Locator(this, command, async () => {
      const value = await this.request(command);
      if (value === null || isVob(value)) return value;
      throw Error('Invalid response to ' + command);
    });
  }
  /** Current native transport metadata. Older custom transports can omit it. */
  get bridge(): BridgeInfo | undefined {
    return this.playback.bridge?.();
  }
  /** Prepare a named mod-provided test fixture in one render. Assert the real postcondition independently. */
  async testFixture(name: string): Promise<TestFixtureReceipt> {
    name = fixtureName(name);
    return this.step('testfixture ' + name, async () => {
      if (this.bridge?.testFixture !== 1)
        throw Error('Start with --allow-test-fixtures and a compatible DLL');
      if (!this.current?.stateGeneration || this.menuState) throw Error('Load idle game first');
      const generation = this.current.stateGeneration,
        frame = this.current.frame + 1;
      const receipt = fixtureReceipt(
        await this.request('testfixture ' + name),
        name,
        generation,
        frame,
      );
      const state = await this.update('state');
      if (state.frame !== frame || state.stateGeneration !== generation)
        throw Error('Fixture state changed');
      return receipt;
    });
  }
  /** Read all matches in one native frame without advancing simulation. Classic tests only. */
  npcFrame(...instances: string[]): Promise<NpcFrame> {
    return readNpcFrame(this.request, this.bridge, instances);
  }
  /** Locate matching NPC instances. After loading a world, distant NPCs can still be inactive. */
  npc(name: string): Locator<readonly Character[]> {
    return this.query('npc', name);
  }
  /** Locate the hero’s current quantity of a script item, including stacks. */
  item(name: string): Locator<number> {
    return this.query('item', name);
  }
  /** Locate a scalar Daedalus integer by script symbol. */
  global(name: string): Locator<number> {
    return this.query('global', name);
  }
  /** Locate a zero-based element of a Daedalus global integer array. */
  globalAt(name: string, index: number): Locator<number> {
    const command = 'globalat ' + identifier(name) + ' ' + bounded(index, 4094, 0);
    return new Locator(this, command, async () => {
      const value = await this.request(command);
      if (typeof value !== 'number' || !Number.isInteger(value))
        throw Error('Invalid response to ' + command);
      return bounded(value, 2147483647, -2147483648);
    });
  }
  /** Force one writable array element, verify it and mark the report as forced. */
  setVarAt(name: string, index: number, value: number): Promise<number> {
    const key = identifier(name);
    bounded(index, 4094, 0);
    bounded(value, 2147483647, -2147483648);
    return this.step(`game.setVarAt('${key}', ${index}, ${value})`, async () => {
      const actual = await this.request(`setglobalat ${key} ${index} ${value}`);
      if (actual !== value) throw Error(`Could not set ${key}[${index}]`);
      return value;
    });
  }
  /**
   * Force a signed 32-bit Daedalus integer and verify the result. The report flags the intervention.
   * @param name Writable global symbol from the active profile.
   * @param value Integer from -2147483648 to 2147483647.
   * @returns The value confirmed by the game. No quest actions or rewards are triggered by the runner.
   * @example
   * await game.setVar('KAPITEL', 2);
   */
  setVar(name: string, value: number): Promise<number> {
    const key = identifier(name);
    bounded(value, 2147483647, -2147483648);
    return this.step(`game.setVar('${key}', ${value})`, async () => {
      const actual = await this.request('setglobal ' + key + ' ' + value);
      if (actual !== value) throw Error('Could not set ' + name);
      return value;
    });
  }
  /** Alias for {@link Game.setVar}. The report marks the test as using forced state. */
  setGlobal(name: string, value: number): Promise<number> {
    return this.setVar(name, value);
  }
  /** Locate the horizontal X/Z distance to a waypoint in world units. Height is ignored. */
  distanceTo(wp: string): Locator<number> {
    return this.query('distance', wp);
  }

  /**
   * Read successive snapshots until the predicate succeeds or a polling limit is reached.
   * @param predicate Return true when the snapshot satisfies the condition.
   * @param options Stop at the first elapsed time or frame limit.
   * @returns The first matching snapshot.
   * @throws If the condition is still false when a limit is reached.
   * @example
   * await game.waitFor(state => state.dialogNpc === 'PC_THIEF', { timeout: 5000 });
   */
  waitFor(
    predicate: (s: GameState) => Awaitable<boolean>,
    options?: WaitOptions,
  ): Promise<GameState> {
    return this.poll(options?.name ?? 'waitFor', () => this.update('state'), predicate, options);
  }
  /** Run a custom condition with one simulated frame per failed read. A timeout of zero tests once. */
  poll<T>(
    title: string,
    read: () => Promise<T>,
    predicate: (value: T) => Awaitable<boolean>,
    { timeout = 3000, maxFrames = 180 }: WaitOptions = {},
  ): Promise<T> {
    bounded(maxFrames, 100000);
    if (!Number.isFinite(timeout) || timeout < 0) throw RangeError('Invalid timeout');
    return this.step(title, async () => {
      const start = performance.now();
      for (let frame = 0; ; ++frame) {
        if (this.playback.stopped?.()) throw Error('Stopped by user');
        const value = await read();
        if (await predicate(value)) return value;
        if (frame >= maxFrames || performance.now() - start >= timeout) {
          throw Error(
            title +
              ' after ' +
              frame +
              ' frames. Received ' +
              (JSON.stringify(value) ?? String(value)).slice(0, 1200),
          );
        }
        await this.update('advance 1');
      }
    });
  }
}
