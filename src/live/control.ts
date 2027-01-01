import { captureAssessment } from '../transport/png.ts';
import { readHeroMob, assertMobSave, releaseHeroMob } from './mob-interaction.ts';
import { pointerCommand, pointerReply, type PointerDelta } from '../api/virtual-mouse.ts';
import { fixtureName, fixtureReceipt } from '../api/test-fixture.ts';
import { readDocument, closeDocument, knownDocumentOpen } from './document.ts';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { saveSlots } from '../api/save-slots.ts';
import { liveOverlay, overlayWrite } from '../api/overlay.ts';
import { bounded, identifier } from '../api/arguments.ts';
import { Exploration, pageOptions } from './exploration.ts';
import { fairCommand, fairPassageLimit, fairRequest } from './fair.ts';
import { DrawSlot } from './draw-slot.ts';
import { Cast, loot, type LootContext } from './player-actions.ts';
import { SpellGesture } from './spell-gesture.ts';
import { Decisions } from './decisions.ts';
import type { TransportTrace } from '../transport/trace.ts';
import { NavigationLog } from './navigation-log.ts';
import { MouseHandoff } from './physical-mouse.ts';
import { DialogReceipts } from './dialog-receipts.ts';
import { Sequence, checkPlanCombat, parsePlan, retreat } from './sequence.ts';
import { InventoryUI, heroSummary } from './inventory-ui.ts';
import { Combat, Escort, Shot } from './combat.ts';
import {
  travelHazard,
  watchOptions,
  watchHistory,
  type WatchScan,
  type WatchInterruption,
} from './combat-watch.ts';
import { measuredPassage, RouteMemory, type Route } from './passages.ts';
import { LiveTasks } from './tasks.ts';
import { SteeringContinuity } from './steering-continuity.ts';
import { storyQuery } from './story.ts';
import { entityId, query, type Dialog, currentPublicModal, WitnessedNames } from './perception.ts';
import { keyboardKey, buttonCode, type MouseButton } from '../api/keys.ts';
import { gameplay } from '../api/character.ts';
import type { GameState, Request } from '../api/types.ts';
import { message } from '../errors.ts';
import { connectLive, sessionName, type LiveInfo } from './ipc.ts';

interface Snapshot extends GameState {
  session: LiveInfo;
  sampledAt: number;
  observationId?: string;
  sync: Record<string, number> | null;
  syncAt: number | null;
}

type Follow = {
  send: Awaited<ReturnType<typeof connectLive>>;
  name: string;
  distance: number;
  next: number;
};

function separation(a: Pick<GameState, 'hero'>, b: Pick<GameState, 'hero'>) {
  return Math.hypot(a.hero.x - b.hero.x, a.hero.z - b.hero.z);
}

function number(value: string, max: number, min = 1) {
  if (!/^-?\d+$/.test(value)) throw Error('Expected integer');
  return bounded(Number(value), max, min);
}

const taps = ['jump', 'sneak', 'inventory', 'weapon'];
const gameActions = new Set([...taps, 'draw', 'sheath', 'turn', 'attack', 'block']);

function combat(words: string[]) {
  const [op, dir = ''] = words;
  const directed = op === 'attack' && ['forward', 'left', 'right'].includes(dir);
  const index = directed ? 2 : 1;
  const ms = words[index];
  if (words.length > index + 1 || (ms && !/^\d+$/.test(ms)))
    throw Error('Expected attack [forward|left|right] [ms] or block [ms]');
  if (op === 'block') return { key: 'BLOCK', duration: ms ? number(ms, 60000) : 500 };
  const key = directed && dir !== 'forward' ? 'ATTACK_' + dir.toUpperCase() : 'ATTACK';
  return { key, duration: ms ? number(ms, 60000) : 150 };
}

function heldKey(key: string) {
  return key === '3' ? key : 'ACTION_' + key;
}

function input(words: string[]) {
  const [op, arg = '', value = '', dy = ''] = words;
  if (op === 'interact' && words.length === 1) return 'key ACTION_USE 1';
  if (op && words.length === 1 && taps.includes(op)) return 'key ACTION_' + op.toUpperCase() + ' 1';
  if (op === 'press' && words.length === 2) {
    const keys = arg.split('+').map(keyboardKey);
    if (new Set(keys).size !== keys.length) throw Error('Duplicate key');
    const command = 'key ' + keys.join('+') + ' 1';
    if (command.length > 128) throw Error('Key combination exceeds the bridge command limit');
    return command;
  }
  if ((op === 'down' || op === 'up') && words.length === 2)
    return 'key' + op + ' ' + keyboardKey(arg);
  if (op === 'mouse') {
    if (arg === 'move' && words.length === 4)
      return 'mousemove ' + number(value, 32767, -32768) + ' ' + number(dy, 32767, -32768);
    if (words.length === 3) {
      if (arg === 'wheel' && ['up', 'down'].includes(value))
        return 'mousewheel ' + value.toUpperCase();
      const code = buttonCode(value as MouseButton);
      if (arg === 'click') return 'key ' + code + ' 1';
      if (arg === 'down' || arg === 'up') return 'key' + arg + ' ' + code;
    }
  }
  throw Error(
    'Expected get_state, move, turn, draw, sheath, weapon, attack, block, jump, sneak, inventory, interact, follow, compare, press, down, up, mouse, shot, stop or quit',
  );
}

export class LiveControl {
  readonly info: LiveInfo;
  private readonly request: Request;
  private readonly bridge: Request;
  private readonly map: Exploration;
  private readonly folder: string;
  private readonly symbols: string[];
  private snapshot!: Snapshot;
  private held: { key: string; until: number; combat: boolean } | undefined;
  private following: Follow | undefined;
  private lastError: string | null = null;
  private readonly tasks = new LiveTasks();
  private readonly steering = new SteeringContinuity();
  private readonly combat: Combat;
  private readonly inventoryUI = new InventoryUI();
  private readonly routes = new RouteMemory();
  private watching = false;
  private watchSettings = { radius: 0, interrupt: false };
  private lastInterruption: WatchInterruption | undefined;
  private legacyScreen = false;
  private readonly decisions = new Decisions();
  private readonly names = new WitnessedNames();
  private readonly handoff = new MouseHandoff();
  private readonly navLog: NavigationLog;
  private readonly receipts = new DialogReceipts();
  private generationPending = false;
  private readonly lootContext: LootContext = { state: () => this.snapshot };
  private readonly manualKeys = new Set<string>();
  private lastPointerId = 0;
  private checkpointResult: object = { status: 'idle' };

  get checkpointStatus() {
    return this.checkpointResult;
  }
  actionStatus(id?: string) {
    return this.tasks.status(id);
  }

  private restartResult: object = { status: 'idle' };
  get newGameStatus() {
    return this.restartResult;
  }
  private async newGame() {
    const previousGeneration = this.snapshot.stateGeneration;
    if (!this.info.dialogReceipts || !previousGeneration || this.generationPending)
      throw Error('Live newgame requires a confirmed native generation');
    if (
      this.snapshot.menuOpen &&
      !this.snapshot.characterScreenOpen &&
      !this.snapshot.journalScreen
    )
      throw Error('Resume gameplay before newgame');
    const meta = { sessionId: this.info.id, pid: this.info.pid, previousGeneration };
    const start = Date.now();
    this.restartResult = { ...meta, status: 'loading' };
    try {
      await this.stop();
      this.routes.clear();
      await this.frame('newgame');
      const { world, frame, stateGeneration, observationId, hero, sampledAt } = this.snapshot;
      if (
        !world ||
        !stateGeneration ||
        stateGeneration === previousGeneration ||
        !observationId ||
        frame < 3 ||
        !(hero.hp > 0) ||
        this.snapshot.menuOpen
      )
        throw Error('New game not confirmed. Inspect get_state before retry');
      const stateHash = createHash('sha256')
        .update(
          JSON.stringify([
            world,
            stateGeneration,
            frame,
            hero.hp,
            hero.xp,
            hero.level,
            hero.x,
            hero.y,
            hero.z,
          ]),
        )
        .digest('hex');
      return (this.restartResult = {
        ...meta,
        status: 'completed',
        started: true,
        elapsedMs: Date.now() - start,
        stateGeneration,
        observationId,
        sampledAt,
        stateHash,
        world,
        frame,
        hp: hero.hp,
        xp: hero.xp,
      });
    } catch (error) {
      this.restartResult = {
        ...meta,
        status: 'failed',
        elapsedMs: Date.now() - start,
        reason: message(error),
      };
      throw error;
    }
  }

  private async checkpoint(op: 'save' | 'load', slot: number, overwrite = false) {
    const started = Date.now();
    const meta = { slot, op, started };
    this.checkpointResult = { ...meta, status: 'pending' };
    try {
      if (op === 'load') {
        if (this.snapshot.inventoryOpen)
          throw Error('Close inventory or loot before checkpoint load');
        this.invalidateDialog();
        this.combat.reset();
        this.lastInterruption = undefined;
        this.map.enter(this.snapshot.world);
        this.routes.clear();
      }
      if (op === 'save' && knownDocumentOpen(this.snapshot))
        throw Error('Close the document before saving');
      if (op === 'save' && this.info.policy === 'assisted' && this.info.mobInteraction)
        assertMobSave(await readHeroMob(this.request, this.snapshot));
      const result = await this.decisions.checkpoint(
        op,
        slot,
        () => this.snapshot,
        this.request,
        (c) => this.frame(c),
        !!this.info.saveSlots,
        overwrite,
      );
      const { observationId, stateGeneration, world, frame, sampledAt } = this.snapshot;
      const response =
        op === 'load' && observationId && stateGeneration
          ? {
              ...result,
              observation: {
                sessionId: this.info.id,
                observationId,
                stateGeneration,
                world,
                tick: frame,
                sampledAt,
              },
            }
          : result;
      this.checkpointResult = {
        ...meta,
        status: 'restored' in result && !result.restored ? 'mismatch' : 'completed',
        elapsedMs: Date.now() - started,
        ...response,
      };
      return response;
    } catch (error) {
      this.checkpointResult = {
        ...meta,
        status: 'failed',
        elapsedMs: Date.now() - started,
        reason: message(error),
        restored: false,
        lastObserved: {
          world: this.snapshot.world,
          frame: this.snapshot.frame,
          hp: this.snapshot.hero.hp,
        },
      };
      throw error;
    }
  }

  constructor(
    info: LiveInfo,
    request: Request,
    folder: string,
    symbols: string[],
    saved?: unknown,
    trace?: TransportTrace,
  ) {
    this.info = info;
    this.combat = new Combat(info.policy === 'fair');
    if (
      info.fairMotor &&
      (info.policy !== 'fair' ||
        !info.localGeometry ||
        !info.passages ||
        !info.combatEvents ||
        !info.localWaypoints)
    )
      throw Error('Fair motor requires a fair Live session with local geometry');
    this.map = new Exploration(
      info.profile,
      saved,
      info.policy === 'fair',
      info.fairMotor ? () => this.snapshot : undefined,
    );
    this.navLog = new NavigationLog(
      this.tasks,
      trace,
      info.showCommands && info.navigationCards ? request : undefined,
    );
    request = this.navLog.observe(request);
    this.bridge = request;
    if (info.policy === 'fair' && symbols.length) throw Error('No globals in fair Live');
    this.request =
      info.policy === 'fair'
        ? fairRequest(
            request,
            this.map,
            () => this.snapshot,
            async (key) => {
              await this.hold();
              await this.frame('key ' + key + ' 1');
            },
          )
        : request;
    this.folder = folder;
    this.symbols = symbols;
  }

  private get movement() {
    return {
      moving: this.held && !this.held.combat ? this.held.key : null,
      actionId: this.tasks.running,
    };
  }

  get state() {
    return {
      ...this.snapshot,
      ...(this.generationPending && { stateGeneration: undefined, observationId: undefined }),
      ...(this.info.policy === 'fair' && {
        dxFrame: undefined,
        physics: undefined,
        staticCollision: undefined,
        dynamicCollision: undefined,
      }),
      ...this.movement,
      action: this.held?.combat ? this.held.key : null,
      progress: this.tasks.status(),
      ...(this.info.physicalMouse && {
        mouseHandoff: this.handoff.status,
        physicalMouseActive: this.handoff.status === 'active',
      }),
      following: this.following?.name ?? null,
      controlError: this.lastError,
      combatWatch: !this.watching ? 'off' : this.watchPause ? 'paused' : 'active',
      ...(this.watching && {
        watchSettings: { ...this.watchSettings },
        lastWarning: this.combat.lastWarning,
      }),
    };
  }

  private invalidateDialog() {
    this.names.reset();
    this.receipts.invalidate();
    this.decisions.invalidateChoice();
  }

  async frame(command: string) {
    if (/^(load|newgame)\b/.test(command)) {
      this.generationPending = true;
      this.lastInterruption = undefined;
      this.invalidateDialog();
    }
    const raw = (await this.request(command)) as GameState;
    if (/^(load|newgame)\b/.test(command)) this.combat.reset();
    if (!command.startsWith('advance ')) this.inventoryUI.invalidate();
    await this.update(raw);
    this.generationPending = false;
    if (/^(load|newgame)\b/.test(command)) this.map.enter(this.snapshot.world);
    // Older bridges do not expose the modal state. Only input or a load can
    // close the character screen, so do not poll a rejected scan each tick.
    if (/^(key|keydown|load|newgame)\b/.test(command)) this.legacyScreen = false;
  }

  private async update(raw: GameState) {
    if (this.info.physicalMouse) this.handoff.sample(raw);
    if (!raw?.hero || typeof raw.world !== 'string' || !Number.isSafeInteger(raw.frame))
      throw Error('Invalid live game state');
    if (
      this.snapshot &&
      (this.snapshot.world !== raw.world ||
        this.snapshot.stateGeneration !== raw.stateGeneration ||
        raw.frame < this.snapshot.frame)
    ) {
      this.invalidateDialog();
      this.combat.reset();
      this.lastInterruption = undefined;
    }
    if (
      this.snapshot?.world !== raw.world ||
      (this.info.fairMotor &&
        (raw.stateGeneration !== this.snapshot.stateGeneration || raw.frame < this.snapshot.frame))
    ) {
      this.map.enter(raw.world);
      this.routes.clear();
      this.legacyScreen = false;
    }
    this.combat.frame(raw.world, raw.frame, raw.hero.hp);
    if (
      !raw.inventoryOpen ||
      raw.dialog ||
      raw.trade ||
      raw.menuOpen ||
      raw.consoleOpen ||
      raw.characterScreenOpen ||
      this.combat.hurt
    )
      this.inventoryUI.invalidate();
    const sampledAt = Date.now();
    let sync = this.snapshot?.sync ?? null;
    let syncAt = this.snapshot?.syncAt ?? null;
    if (this.symbols.length && (this.generationPending || !syncAt || sampledAt - syncAt >= 250)) {
      sync = {};
      for (const symbol of this.symbols) {
        const value = await this.request('global ' + symbol);
        if (typeof value !== 'number' || !Number.isSafeInteger(value))
          throw Error('Invalid global: ' + symbol);
        sync[symbol] = value;
      }
      syncAt = sampledAt;
    }
    this.info.world = raw.world;
    const { worldView: surface, publicModal, ...view } = gameplay(raw);
    this.snapshot = {
      ...view,
      ...(this.info.publicModal === 1 && {
        publicModal: publicModal ? currentPublicModal(raw, this.info) : null,
      }),
      ...(this.info.worldView === 1 && {
        worldView:
          typeof surface?.paused === 'boolean' && typeof surface.showPlayerStatus === 'boolean'
            ? { paused: surface.paused, showPlayerStatus: surface.showPlayerStatus }
            : null,
      }),
      ...(this.info.policy === 'fair' && {
        focus: null,
        dialogInfo: null,
        game_testmode: null,
        testMode: null,
        consoleInput: null,
        numAlphaPolys: null,
        alphaLimitReached: null,
        hero: { ...view.hero, aivar: [] },
      }),
      session: { ...this.info },
      sampledAt,
      ...(this.info.dialogReceipts && raw.stateGeneration && { observationId: randomUUID() }),
      sync,
      syncAt,
    };
  }

  private get watchPause() {
    if (this.snapshot.characterScreenOpen || this.legacyScreen) return 'character-screen';
    if (this.snapshot.trade) return 'trade';
    if (this.snapshot.dialog) return 'dialog';
    if (this.snapshot.inventoryOpen) return 'inventory';
    if (this.snapshot.menuOpen) return 'menu';
    if (this.snapshot.consoleOpen) return 'console';
    if (this.snapshot.hero.hp <= 0) return 'dead';
    if (currentPublicModal(this.snapshot, this.info)) return 'public-modal';
    if (this.snapshot.worldView?.paused === true) return 'unknown-screen';
    return null;
  }

  private legacyScreenError(error: unknown) {
    return (
      this.snapshot.characterScreenOpen == null &&
      message(error) === 'Close the character screen first'
    );
  }

  private async watch(fresh = false, compact = false) {
    const reason = this.watchPause;
    if (reason) return { watching: true, paused: true, reason, safe: null };
    try {
      return await this.combat.sample(
        this.request,
        fresh,
        compact && fresh ? this.snapshot.frame : undefined,
        compact && this.info.policy === 'fair',
        compact,
      );
    } catch (error) {
      if (!this.legacyScreenError(error)) throw error;
      this.legacyScreen = true;
      return { watching: true, paused: true, reason: 'character-screen', safe: null };
    }
  }

  private async guardTravel(scan?: WatchScan) {
    const actionId = this.tasks.running;
    if (!this.watchSettings.interrupt || !actionId || !this.tasks.guardedTravel) return false;
    const sample = scan ?? (await this.watch(true, true));
    const cause = travelHazard(sample, this.combat, this.snapshot.frame);
    if (!cause) return false;
    const blocked = cause.kind === 'ui' || cause.kind === 'stale';
    const observedAt = Date.now();
    try {
      await this.releaseInputs(true);
    } catch (error) {
      this.tasks.end('failed', message(error), this.snapshot);
      throw error;
    }
    this.lastInterruption = {
      ...cause,
      actionId,
      observedAt,
      releasedAt: Date.now(),
      released: true,
    };
    this.tasks.end(
      blocked ? 'blocked' : 'interrupted',
      'Combat watch: ' + cause.kind,
      this.snapshot,
      this.lastInterruption,
    );
    return true;
  }

  private async requireSafeTravel() {
    if (!this.watchSettings.interrupt) return;
    const scan = await this.watch(true, true);
    const cause = travelHazard(scan, this.combat, this.snapshot.frame);
    if (!cause) return;
    await this.guardTravel(scan);
    throw Error('Combat watch: ' + cause.kind);
  }

  private async threatSnapshot(parts: string[], queuedAt: number) {
    const start = performance.now();
    const { options, after } = watchOptions(parts, this.watchSettings, !!this.info.combatCursor);
    this.watchSettings = options;
    this.combat.configureWatch(options.radius, options.interrupt);
    this.watching = true;
    const s = this.snapshot;
    const scan = await this.watch(true, true);
    const interruptedId = this.tasks.running;
    const interrupted = await this.guardTravel(scan);
    const history =
      after !== undefined && (!('paused' in scan) || scan.reason === 'dead')
        ? watchHistory(
            await this.bridge(
              'sense contacts ' + after + ' ' + Number(this.info.policy === 'fair'),
            ),
            s.frame,
            scan,
          )
        : undefined;
    const base = {
      tick: s.frame,
      world: s.world,
      ...(s.stateGeneration !== undefined && { stateGeneration: s.stateGeneration }),
      sessionId: this.info.id,
      hero: heroSummary(s),
      ...this.movement,
      watchSettings: { ...options },
      lastWarning: this.combat.lastWarning,
      lastInterruption:
        this.lastInterruption && Date.now() - this.lastInterruption.observedAt <= 15000
          ? this.lastInterruption
          : null,
      ...(interrupted && interruptedId && { interruptedActionId: interruptedId }),
      timing: {
        queuedMs: Math.max(0, Math.round(start - queuedAt)),
        elapsedMs: Math.round(performance.now() - start),
        scanMs: 'paused' in scan ? null : Math.round(scan.scanMs),
        frameAgeMs: Math.max(0, Date.now() - s.sampledAt),
        repliedAt: Date.now(),
      },
      lastDamage: this.combat.lastDamage,
      dialog: !!s.dialog,
      inventoryOpen: !!s.inventoryOpen,
    };
    if ('paused' in scan)
      return {
        ...base,
        ...scan,
        sampledAt: s.sampledAt,
        risk: s.hero.hp <= 0 || this.combat.hurt ? 'unsafe' : 'unknown',
        danger: [],
        contacts: [],
        lost: [],
        ...history,
      };
    if (scan.tick !== s.frame) throw Error('Stale combat sample');
    return {
      ...base,
      paused: false,
      sampledAt: scan.sampledAt,
      safe: scan.safe,
      risk: scan.risk,
      truncated: scan.truncated,
      cursor: scan.cursor,
      ...history,
      danger: scan.danger,
      contacts: scan.visible
        .filter((n) => n.danger || (n.hostile && !n.dead && !n.knockout))
        .map(({ id, distance, disposition, trend, danger, preContact }) => ({
          id,
          distance,
          disposition,
          trend,
          danger,
          preContact,
        })),
      lost: scan.lost
        .filter((n) => n.danger)
        .map(({ id, last, tick, seenAt, ageMs }) => ({
          id,
          last,
          tick,
          seenAt,
          ageMs,
          danger: true,
        })),
    };
  }

  async stop() {
    if (this.handoff.status !== 'off') await this.handoff.change('off', this.bridge);
    this.tasks.end('cancelled', 'Stopped', this.snapshot);
    await this.releaseInputs();
    await this.navLog.sample(this.snapshot.frame);
  }

  private async releaseInputs(requireReceipt = false) {
    this.inventoryUI.invalidate();
    this.following = undefined;
    const held = this.held?.key;
    this.held = undefined;
    this.lastError = null;
    try {
      const released = await this.request('releasekeys');
      if ((requireReceipt || this.info.physicalMouse) && released !== true)
        throw Error('Combat watch release not confirmed');
    } catch (error) {
      // The old status loop accepts individual key releases only.
      if (!this.legacyScreenError(error)) throw error;
      this.legacyScreen = true;
      const keys = new Set(this.manualKeys);
      if (held === 'SHOOT') {
        keys.add('ACTION_FORWARD');
        keys.add('ACTION_USE');
      } else if (held) keys.add(heldKey(held));
      for (const key of keys) await this.request('keyup ' + key);
    }
    this.manualKeys.clear();
  }

  // Classic attacks share keys with walking and turning. Release the previous
  // chord first. Repeating an attack must create a new key edge.
  private async hold(key?: string, duration = Infinity, combat = false) {
    if (key === 'SHOOT' && this.held?.key === 'USE') {
      const pressed = await this.request('keydown ACTION_FORWARD');
      this.held.key = 'SHOOT';
      await this.update(pressed as GameState);
      return;
    }
    if (this.held?.key === 'SHOOT') {
      await this.request('releasekeys');
      this.held = undefined;
    }
    // Track acknowledged holds even if a subsequent sync sample fails.
    if (this.held && (this.held.key !== key || combat)) {
      const released = await this.request('keyup ' + heldKey(this.held.key));
      this.held = undefined;
      await this.update(released as GameState);
    }
    if (!key) return;
    if (this.held) {
      this.held.until = performance.now() + duration;
      return;
    }
    const pressed = await this.request('keydown ' + heldKey(key));
    this.held = { key, until: performance.now() + duration, combat };
    await this.update(pressed as GameState);
  }

  private async steer(follow: Follow) {
    const peer = (await follow.send('get_state', 300)) as Snapshot;
    if (Date.now() - peer.sampledAt > 750) throw Error('Stale target state');
    if (this.info.world !== peer.world) throw Error('Different worlds');
    const distance = separation(this.snapshot, peer);
    if (!Number.isFinite(distance) || peer.hero.hp <= 0 || this.snapshot.hero.hp <= 0)
      throw Error('Invalid or dead player');
    if (distance <= follow.distance) await this.hold();
    else if (this.held || distance > follow.distance + 25) {
      await this.request('face ' + Math.round(peer.hero.x) + ' ' + Math.round(peer.hero.z));
      await this.hold('FORWARD');
    }
    follow.next = performance.now() + 125;
  }

  private async continueSteering(heading: number) {
    return this.steering.attempt(
      {
        batchedArc: !!this.info.fairMotor,
        state: () => this.snapshot,
        forwardHeld: () =>
          this.held?.key === 'FORWARD' &&
          !this.held.combat &&
          !this.manualKeys.size &&
          !this.watchPause,
        request: this.request,
        clearRisk: async (tick) => {
          const view = await this.watch(true, true);
          return (
            !('paused' in view) &&
            view.tick === tick &&
            view.risk === 'clear' &&
            view.safe &&
            Date.now() - view.sampledAt <= 150
          );
        },
        turn: (key) => this.frame('key ' + key + ' 1'),
        stop: async () => {
          if ((await this.request('releasekeys')) !== true)
            throw Error('Steering input release not confirmed');
          this.held = undefined;
          this.manualKeys.clear();
        },
        now: Date.now,
      },
      heading,
    );
  }

  async tick() {
    await this.step();
    await this.navLog.sample(this.snapshot.frame);
  }

  private async step() {
    try {
      if (await this.guardTravel()) return;
      if (this.held && performance.now() >= this.held.until) {
        await this.hold();
        this.tasks.end('completed', 'Input released', this.snapshot);
      }
      await this.tasks.tick(
        {
          ...(this.info.passages && { routes: this.routes }),
          state: () => this.snapshot,
          request: this.request,
          forward: (move) => this.hold(move ? 'FORWARD' : undefined),
          ...(this.info.fairMotor && {
            fairMotor: true,
            forwardHeld: () => this.held?.key === 'FORWARD',
          }),
          ...((this.info.fairMotor || process.env.GOTHIC_TEST_EXPERIMENTAL_STEERING === '1') &&
            this.info.policy === 'fair' &&
            this.info.passages &&
            this.info.combatEvents && {
              continueSteering: (heading: number) => this.continueSteering(heading),
            }),
          hold: (key, combat = false) => this.hold(key, Infinity, combat),
          press: () => this.frame('key ACTION_INTERACT 1'),
        },
        () => !!this.held && !this.held.combat,
      );
      if (this.watching && !this.watchPause) {
        const scan = await this.watch(
          this.watchSettings.interrupt || this.watchSettings.radius > 0,
          true,
        );
        if (await this.guardTravel(scan)) return;
      }
      if (this.following && performance.now() >= this.following.next)
        await this.steer(this.following);
    } catch (error) {
      // Another client may already have released a direction by physical key.
      this.tasks.end('failed', message(error), this.snapshot);
      await this.stop();
      this.lastError = message(error);
    }
  }

  private async journal(op: string) {
    if (!this.info.liveJournal) throw Error('Update GothicTest.dll for the Live journal');
    const active = () => {
      const s = this.snapshot;
      return s.menuOpen &&
        !s.characterScreenOpen &&
        !s.consoleOpen &&
        !s.inventoryOpen &&
        !s.dialog &&
        !s.trade &&
        s.journalScreen?.name === 'MENU_LOG' &&
        s.journalScreen.journal
        ? s.journalScreen
        : null;
    };
    const read = () => ({ open: !!active(), menu: active(), tick: this.snapshot.frame });
    if (op === 'state') return read();
    const s = this.snapshot;
    if (
      !active() &&
      (s.menuOpen ||
        s.characterScreenOpen ||
        s.inventoryOpen ||
        s.dialog ||
        s.consoleOpen ||
        s.trade)
    )
      throw Error('Another screen is active');
    if ((op === 'open') === !!active()) return read();
    await this.stop();
    if (op === 'open') {
      await this.frame('key ACTION_JOURNAL 1');
      if (!active()) throw Error('Game did not open the journal');
    } else {
      // Re-read after each native back action. Never dismiss a replacement menu.
      for (let n = 0; n < 3 && active(); ++n) await this.frame('key ESCAPE 1');
      if (active()) throw Error('Journal is still open');
    }
    return read();
  }

  private async requireWaypoints(names: string[]) {
    const reason = await this.map.waypointError(names, this.bridge, this.snapshot.frame);
    if (reason) throw Error(reason);
  }

  private get documentInputBusy() {
    return !!(
      this.tasks.running ||
      this.held ||
      this.following ||
      this.manualKeys.size ||
      this.handoff.status === 'active'
    );
  }

  private async world(words: string[]) {
    if (!this.info.perception)
      throw Error('Update GothicTest.dll to 0.1.14 or later for live world commands');
    const [op, arg = '', value = ''] = words;
    const name = words.join(' ');
    if (op === 'navigate' || op === 'interact' || (op === 'item' && arg === 'pick')) {
      const interact = op !== 'navigate';
      const waypoint = op === 'navigate' && arg === 'waypoint';
      if (
        words.length !== (op === 'interact' ? 2 : 3) ||
        (!interact && !waypoint && arg !== 'entity')
      )
        throw Error(
          'Expected navigate waypoint NAME, navigate entity ID, interact ID or item pick ID',
        );
      const id = waypoint ? identifier(value) : entityId(op === 'interact' ? arg : value);
      if (op === 'item' && !id.startsWith('item:')) throw Error('Expected an item ID');
      if (this.snapshot.dialog || this.snapshot.inventoryOpen || this.snapshot.hero.hp <= 0)
        throw Error('Navigation requires active gameplay');
      if (waypoint && this.info.policy === 'fair') await this.requireWaypoints([id]);
      await this.requireSafeTravel();
      await this.stop();
      return this.tasks.start(name, this.snapshot, {
        destination: { type: waypoint ? 'waypoint' : 'entity', id, interact },
      });
    }
    if (this.info.maneuvers && name === 'dialog verify')
      return this.decisions.verify(this.snapshot, this.request);
    if (
      this.info.maneuvers &&
      op === 'dialog' &&
      arg === 'choose' &&
      (words.length === 3 || words.length === 4)
    ) {
      if (this.tasks.skipping) await this.stop();
      await this.decisions.choose(value, words[3], this.snapshot, this.request);
      await this.frame('advance 1');
      return this.request('sense dialog');
    }
    if (op === 'dialog' && arg === 'choose' && words.length === 3) {
      if (!/^choice:\d{1,10}:\d{1,6}$/.test(value)) throw Error('Use an ID from dialog state');
      if (this.tasks.skipping) await this.stop();
      await this.request('sense choose ' + value);
      await this.frame('advance 1');
      return this.request('sense dialog');
    }
    if (name === 'dialog skip' || name === 'dialog skip all') {
      const d = (await this.request('sense dialog')) as Dialog | null;
      if (!d?.npc || d.phase === 'choice' || d.phase === 'trade')
        return { skipped: false, dialog: d };
      if (name === 'dialog skip all') {
        await this.stop();
        return this.tasks.start(name, this.snapshot, { speaker: d.npc });
      }
      if (this.tasks.skipping) await this.stop();
      return { skipped: await this.request('sense skip') };
    }
    if (op === 'item' && (arg === 'equip' || arg === 'use') && words.length === 3) {
      const instance = identifier(value);
      await this.request('sense ' + arg + ' ' + instance);
      return { requested: arg, instance };
    }
    if (op === 'trade' && arg !== 'stock') {
      if (!this.snapshot.trade) throw Error('No active trade');
      if (['close', 'accept', 'reset'].includes(arg) && words.length === 2)
        await this.frame(arg + 'trade');
      else if (
        ['buy', 'sell', 'offer', 'request'].includes(arg) &&
        (words.length === 3 || words.length === 4)
      )
        await this.frame(arg + ' ' + identifier(value) + ' ' + number(words[3] ?? '1', 10000));
      else throw Error('Expected trade stock|buy|sell|request|offer|accept|reset|close');
      return this.snapshot.trade ? this.request('stock') : { closed: true };
    }
    if (op === 'route' && this.info.passages && words.length === 4) {
      const base = (await query(words.slice(0, 3), this.request, this.snapshot)) as Route;
      const current = await this.routes.apply(this.request, base);
      if (this.info.policy === 'fair' && !current.available) return current;
      return this.routes.preview(this.request, current, words[3]!);
    }
    if (
      op === 'observe' &&
      (this.snapshot.characterScreenOpen ||
        this.snapshot.menuOpen ||
        this.snapshot.worldView?.paused === true ||
        currentPublicModal(this.snapshot, this.info))
    ) {
      return {
        paused: true,
        reason: this.watchPause,
        worldView: this.snapshot.worldView,
        publicModal: currentPublicModal(this.snapshot, this.info),
        stateGeneration: this.snapshot.stateGeneration,
        world: this.snapshot.world,
        tick: this.snapshot.frame,
        ...this.movement,
        nearby: [],
      };
    }
    const result = await query(words, this.request, this.snapshot, this.names, {
      info: this.info,
      busy: this.documentInputBusy,
      pending: this.generationPending,
    });
    if (op === 'actions' && this.info.policy === 'fair' && Array.isArray(result))
      return result.filter((action: string) => !action.startsWith('trade '));
    if (op === 'route' && this.info.passages)
      return this.routes.apply(this.request, result as Route);
    if (op === 'observe') return { ...(result as object), ...this.movement };
    return result;
  }

  private async show(command: string) {
    if (!this.info.showCommands) return;
    // Do not display polls, JSON plans, console strings, file names or IPC data.
    const short = command.trim().replace(/\s+/g, ' ');
    if (/^dialog verify /i.test(short) || / (?:observation|receipt)=/i.test(short)) return;
    if (
      !/^(?:press|down|up|mouse|jump|sneak|draw|sheath|weapon|attack|block|move|turn|interact|navigate|follow|stop|cancel|backstep|wait|inventory$|item (?:pick|equip|use)|trade (?:buy|sell|accept|reset|close|offer|request)|checkpoint (?:save|load)|ranged shoot|dialog (?:choose|skip|verify)|skip|await dialog)\b/i.test(
        short,
      )
    )
      return;
    if (this.snapshot.consoleOpen) return;
    const label = short.replace(/ snapshot=\d+$/i, '').replace(/[^a-zA-Z0-9 _:+.=-]/g, '?');
    await this.request('commandcard ' + (label.length > 98 ? label.slice(0, 95) + '...' : label));
  }

  requireController(command: string) {
    if (!this.handoff.permits(command))
      throw Error('Manual mouse handoff. Use mouse physical off or stop first');
  }

  async execute(command: string, queuedAt = performance.now()) {
    const result = await this.dispatch(command, queuedAt);
    if (/^navigate\s/i.test(command.trim())) {
      await this.navLog.start(
        command
          .trim()
          .split(/\s+/)[2]!
          .replace(/[^a-zA-Z0-9_:+.=-]/g, '?'),
        this.snapshot.frame,
      );
      if (!this.info.navigationCards) await this.show(command);
    } else await this.show(command);
    return result;
  }

  /** Execute one serialized command. Long operations return before the next game tick. */
  private async dispatch(command: string, queuedAt: number) {
    this.requireController(command);
    const raw = command.trim().split(/\s+/);
    const words = raw.map((word) => word.toLowerCase());
    if (words[0] === 'mouse' && words[1] === 'physical') {
      if (!this.info.physicalMouse || !this.info.headed)
        throw Error('Start Live with --headed --allow-physical-mouse and a compatible DLL');
      if (words.length !== 3) throw Error('Expected mouse physical on|off|status');
      if (words[2] === 'on') {
        if (this.watchPause) throw Error('Physical mouse requires active gameplay');
        await this.stop();
      }
      return this.handoff.change(words[2]!, this.bridge);
    }
    if (words[0] === 'skip') words.unshift('dialog');
    if (this.info.policy === 'fair') fairCommand(words);
    const panel = this.snapshot && currentPublicModal(this.snapshot, this.info);
    if (
      words[0] === 'press' &&
      words.length === 2 &&
      ['esc', 'escape'].includes(words[1]!) &&
      panel?.backMethod === 'scoped'
    ) {
      if (this.documentInputBusy || this.generationPending)
        throw Error('Stop active input before scoped modal Back');
      await this.frame('sense modalback ' + panel.stateGeneration + ' ' + panel.tick);
      const receipt = this.snapshot.modalBack;
      if (
        receipt?.consumed !== true ||
        receipt.proof !== false ||
        receipt.stateGeneration !== panel.stateGeneration ||
        receipt.fromTick !== panel.tick ||
        receipt.tick !== panel.tick + 1 ||
        this.snapshot.frame !== receipt.tick ||
        this.snapshot.stateGeneration !== receipt.stateGeneration
      )
        throw Error('Scoped modal Back not verified; observe current state');
      return this.state;
    }
    if (words[0] === 'virtualmouse') {
      if (this.info.policy !== 'assisted' || this.info.virtualPointer !== 1)
        throw Error('Start assisted Live with --virtual-pointer and a compatible DLL');
      if (this.documentInputBusy) throw Error('Stop active input before virtual pointer');
      const [, surface, gesture, ...rawDeltas] = words;
      if (
        (surface !== 'world' && surface !== 'paused') ||
        (gesture !== 'move' && gesture !== 'drag' && gesture !== 'click') ||
        rawDeltas.length % 2
      )
        throw Error('Expected virtualmouse world|paused move|drag|click [DX DY ...]');
      const moves: PointerDelta[] = [];
      for (let i = 0; i < rawDeltas.length; i += 2)
        moves.push([
          number(rawDeltas[i]!, 32767, -32768),
          number(rawDeltas[i + 1]!, 32767, -32768),
        ]);
      const plan = pointerCommand(surface, gesture, moves);
      const before = this.snapshot;
      const receipt = pointerReply(
        await this.request(plan.command),
        plan,
        this.lastPointerId,
        true,
      );
      const state = receipt.state as unknown as GameState;
      if (
        !before.stateGeneration ||
        state.stateGeneration !== before.stateGeneration ||
        state.world !== before.world ||
        state.frame !== before.frame + receipt.polls.length
      )
        throw Error('Virtual pointer state changed or did not advance');
      this.lastPointerId = receipt.polls.at(-1)!.id;
      await this.update(state);
      return { ...receipt, state: this.snapshot };
    }
    if (words[0] === 'testfixture') {
      if (this.info.policy !== 'assisted' || this.info.testFixture !== 1)
        throw Error('Start assisted Live with --allow-test-fixtures and a compatible DLL');
      if (words.length !== 2 || this.documentInputBusy || !this.snapshot.stateGeneration)
        throw Error('Expected idle gameplay and testfixture NAME');
      const name = fixtureName(raw[1]!);
      const generation = this.snapshot.stateGeneration,
        frame = this.snapshot.frame + 1;
      const receipt = fixtureReceipt(
        await this.request('testfixture ' + name),
        name,
        generation,
        frame,
      );
      await this.frame('state');
      if (this.snapshot.stateGeneration !== generation || this.snapshot.frame !== frame)
        throw Error('Fixture state changed');
      return receipt;
    }
    if (words[0] === 'overlay') {
      if (!this.info.debugOverlay) throw Error('Update GothicTest.dll for overlay labels');
      return overlayWrite(liveOverlay(command.trim()), this.request);
    }
    if (words[0] === 'document') {
      if (this.info.policy !== 'assisted') throw Error('Requires assisted Live');
      if (!this.info.documentModal) throw Error('Update GothicTest.dll for document modality');
      if (words[1] === 'state' && words.length === 2)
        return { ...(await readDocument(this.request, this.snapshot)), sessionId: this.info.id };
      if (
        words[1] !== 'close' ||
        words.length !== 5 ||
        !/^revision=[1-9]\d*$/.test(words[2]!) ||
        !/^generation=[1-9]\d*$/.test(words[3]!) ||
        !this.info.id ||
        words[4] !== 'session=' + this.info.id
      )
        throw Error(
          'Expected document close revision=N generation=N session=ID from document state',
        );
      if (this.documentInputBusy) throw Error('Stop active input before document close');
      return closeDocument(
        this.request,
        () => this.snapshot,
        (command) => this.frame(command),
        number(words[2]!.slice(9), 2147483647),
        number(words[3]!.slice(11), 2147483647),
      );
    }
    if (words[0] === 'mob') {
      if (this.info.policy !== 'assisted') throw Error('Requires assisted Live');
      if (!this.info.mobInteraction) throw Error('Update GothicTest.dll for own MOB state');
      if (words[1] === 'state' && words.length === 2)
        return readHeroMob(this.request, this.snapshot);
      if (
        words[1] !== 'release' ||
        words.length !== 4 ||
        !/^mob:[1-9]\d*$/.test(words[2]!) ||
        !/^generation=[1-9]\d*$/.test(words[3]!)
      )
        throw Error('Expected mob state or mob release mob:ID generation=N');
      if (
        this.tasks.running ||
        this.held ||
        this.following ||
        this.manualKeys.size ||
        this.handoff.status === 'active'
      )
        throw Error('Stop active input before MOB release');
      if (knownDocumentOpen(this.snapshot)) throw Error('Close the document before MOB release');
      const hp = this.snapshot.hero.hp;
      return releaseHeroMob(
        {
          sample: () => readHeroMob(this.request, this.snapshot),
          safe: async () => {
            const s = this.snapshot;
            return (
              hp > 0 &&
              s.hero.hp === hp &&
              s.hero.weaponMode === 0 &&
              !s.dialog &&
              !s.trade &&
              !s.menuOpen &&
              !s.inventoryOpen &&
              !s.consoleOpen &&
              !s.characterScreenOpen &&
              !knownDocumentOpen(s) &&
              this.info.maneuvers === true &&
              (await this.watch(true, true)).safe === true
            );
          },
          press: () => this.frame('keydown ACTION_BACK'),
          advance: () => this.frame('advance 1'),
          now: () => performance.now(),
          wait: (ms) => delay(ms),
          release: async () => {
            await this.releaseInputs(true);
            await this.frame('state');
          },
        },
        words[2]!,
        number(words[3]!.slice(11), 2147483647),
      );
    }
    if (words[0] === 'newgame') {
      if (words.length === 2 && words[1] === 'status') return this.newGameStatus;
      if (words.length !== 1) throw Error('Expected newgame or newgame status');
      return this.newGame();
    }
    if (words[0] === 'dialog') {
      if (words[1] === 'context' && words.length === 2)
        return this.receipts.context(this.info, this.snapshot, this.request);
      if (words[1] === 'verify' && words.length === 3)
        return this.receipts.verify(words[2]!, this.info, this.snapshot, this.request);
      if (words[1] === 'choose' && words.length >= 5) {
        if (this.tasks.running || this.held || this.following || this.manualKeys.size)
          throw Error('Stop active input before a bound dialogue choice');
        return this.receipts.choose(
          words,
          this.info,
          () => this.snapshot,
          this.request,
          () => this.decisions.invalidateChoice(),
          () => this.frame('advance 1'),
        );
      }
    }
    if (words[0] === 'inventory' && ['state', 'open', 'close', 'press'].includes(words[1] ?? '')) {
      if (!this.info.liveInventoryCursor)
        throw Error('Update GothicTest.dll for the Live inventory cursor');
      return this.inventoryUI.execute(words.slice(1), {
        state: () => this.snapshot,
        request: this.request,
        frame: (c) => this.frame(c),
        busy: () => !!(this.tasks.running || this.held || this.following || this.manualKeys.size),
        hurt: () => this.combat.hurt,
        safe: async () => !!this.info.maneuvers && (await this.watch(true, true)).safe === true,
      });
    }
    if (
      words[0] === 'journal' &&
      words.length === 2 &&
      ['open', 'state', 'close'].includes(words[1]!)
    )
      return this.journal(words[1]!);
    if (words[0] === 'dialog' && words[1] === 'history') {
      if (!this.info.dialogHistory) throw Error('Update GothicTest.dll for dialogue history');
      const { offset, limit } = pageOptions(words.slice(2), 'after');
      return this.request('sense history ' + offset + ' ' + limit);
    }
    if (words[0] === 'waypoints' && ['list', 'export'].includes(words[1] ?? '')) {
      if (!this.info.localWaypoints) throw Error('Update GothicTest.dll for map discovery');
      if (words[1] === 'export') {
        if (words.length !== 2) throw Error('Expected waypoints export');
        return this.map.export();
      }
      if (!words[2] || words[2].includes('=')) words.splice(2, 0, 'local');
      if (words[2] === 'all') {
        if (this.info.policy !== 'assisted') throw Error('Requires assisted Live');
        const { offset, limit } = pageOptions(words.slice(3));
        return this.bridge('sense graph ' + offset + ' ' + limit);
      }
      return this.map.list(words, await this.map.local(this.bridge, this.snapshot.frame));
    }
    if (words[0] === 'npc' && words[1] === 'find' && words.length === 3)
      return this.map.search(words[2]!);
    if (
      (words[0] === 'draw' &&
        (words.length === 2 ||
          (words.length === 3 &&
            /^(melee|ranged)$/.test(words[1]!) &&
            /^key=[0-9]$/.test(words[2]!)))) ||
      (words[0] === 'spell' && words[1] === 'select' && words.length === 3)
    ) {
      const mode = words[0] === 'spell' ? 'spell' : words[1];
      if (mode !== 'melee' && mode !== 'ranged' && mode !== 'spell')
        throw Error('Expected melee, ranged or spell');
      if (!this.info.playerActions) throw Error('Update GothicTest.dll for weapon slots');
      const action = new DrawSlot(
        mode,
        (c) => this.frame(c),
        mode === 'spell' ? words[2] : words[2]?.slice(4),
      );
      await this.stop();
      return this.tasks.start(words.join(' '), this.snapshot, { operation: action });
    }
    if (words[0] === 'spell' || words[0] === 'loot') {
      if (!this.info.playerActions) throw Error('Update GothicTest.dll for loot and spells');
      if (words[0] === 'spell') {
        if (words[1] === 'state' && words.length === 2) return this.request('sense spell');
        if (words[1] === 'cycle') {
          const direction = words[2] ?? 'next';
          if (
            words.length > 3 ||
            (direction !== 'next' && direction !== 'previous' && direction !== 'up')
          )
            throw Error('Expected spell cycle [next|previous|up]');
          const frame = (command: string) => this.frame(command);
          const operation =
            direction === 'up'
              ? new SpellGesture(frame)
              : new DrawSlot('spell', frame, undefined, direction);
          await this.stop();
          return this.tasks.start(words.join(' '), this.snapshot, { operation });
        }
        if (words[1] !== 'cast' || words.length > 3)
          throw Error('Expected spell state, spell select KEY, spell cycle or spell cast [ID]');
        const target = words[2] ? entityId(words[2]) : undefined;
        await this.stop();
        return this.tasks.start(words.join(' '), this.snapshot, { operation: new Cast(target) });
      }
      const op = words[1];
      const context = this.info.lootSource === 1 ? this.lootContext : undefined;
      if (context && this.generationPending) throw Error('Loot generation unavailable');
      const frame = (c: string) => this.frame(c);
      if (op === 'state' && words.length === 2) return loot(this.request, frame, op, '', context);
      const scoped =
        op === 'take' &&
        words.length === 5 &&
        /^source=(npc|mob):[1-9]\d{0,9}$/.test(words[3]!) &&
        /^generation=[1-9]\d*$/.test(words[4]!);
      if (!scoped && ((op !== 'open' && op !== 'take') || words.length !== 3))
        throw Error('Expected loot state|open ID|take INSTANCE [source=ID generation=N]');
      const target = op === 'open' ? entityId(words[2]!) : identifier(words[2]!);
      const expected = scoped
        ? { id: words[3]!.slice(7), generation: number(words[4]!.slice(11), 2147483647) }
        : undefined;
      if (expected && !context) throw Error('Update GothicTest.dll for verified loot sources');
      await this.stop();
      return loot(this.request, frame, op!, target, context, expected);
    }
    const [op = '', arg = '', value = ''] = words;
    if (
      ['quest_state', 'flag', 'flags', 'snapshot'].includes(op) ||
      (op === 'dialog' && arg === 'inspect') ||
      (op === 'journal' && arg !== 'active')
    ) {
      if (!this.info.perception)
        throw Error('Update GothicTest.dll to 0.1.14 or later for live story queries');
      return storyQuery(raw, this.snapshot, this.request);
    }
    if (op === 'geometry' && words.length <= 2) {
      if (!this.info.fairMotor) throw Error('Local geometry requires --fair-motor');
      const range = arg ? number(arg, fairPassageLimit) : 150;
      const sample = await this.request('sense geometry ' + range);
      return { ...(sample as object), ...this.movement };
    }
    if (op === 'passage' && words.length <= 2) {
      if (!this.info.passages) throw Error('Update GothicTest.dll for passage scans');
      const requested = arg ? number(arg, 1500) : 150;
      const forwardRange =
        this.info.policy === 'fair' ? Math.min(requested, fairPassageLimit) : requested;
      const scan = measuredPassage(
        await this.request('sense passage 0 0 ' + forwardRange + ' 1 0'),
      );
      return {
        ...scan,
        forwardRange,
        tick: this.snapshot.frame,
        world: this.snapshot.world,
        ...this.movement,
      };
    }
    if (op === 'checkpoint' && arg === 'status' && words.length === 2) return this.checkpointStatus;
    if (op === 'checkpoint' && arg === 'slots' && words.length === 2) {
      if (!this.info.saveSlots) throw Error('Update GothicTest.dll to 0.1.25 for slot metadata');
      return saveSlots(this.request);
    }
    if (
      op === 'checkpoint' &&
      ((words.length === 3 && ['save', 'load'].includes(arg)) ||
        (arg === 'save' && words.length === 4 && /^overwrite=(true|false)$/.test(words[3]!)) ||
        (arg === 'load' && words.length === 4 && words[3]!.startsWith('receipt=')))
    ) {
      if (!this.info.maneuvers) throw Error('Update GothicTest.dll for Live checkpoints');
      const slot = number(value, 20);
      const overwrite = words[3] === 'overwrite=true';
      if (overwrite && !this.info.saveSlots)
        throw Error('Update GothicTest.dll to 0.1.25 for explicit overwrite');
      if (words.length === 4 && arg === 'load') {
        this.decisions.requireCheckpoint(slot, words[3]!.slice(8));
        if (!this.snapshot.stateGeneration)
          throw Error('Update GothicTest.dll for generation-bound replay');
      }
      if (arg === 'load' && this.snapshot.inventoryOpen)
        throw Error('Close inventory or loot before checkpoint load');
      await this.stop();
      return this.checkpoint(arg === 'save' ? 'save' : 'load', slot, overwrite);
    }
    if (op === 'sequence' || op === 'escape' || (op === 'combat' && arg === 'retreat')) {
      if (!this.info.maneuvers) throw Error('Update GothicTest.dll for live maneuvers');
      const plan =
        op === 'sequence'
          ? parsePlan(command.trim().slice(8).trim())
          : retreat(words.slice(op === 'combat' ? 2 : 1));
      // Validate the entire plan before the first move or checkpoint.
      if (this.info.policy === 'fair') {
        const targets = [...(plan.emergency?.retreat ?? [])];
        for (const step of plan.steps) {
          const action = step.do.toLowerCase().trim().split(/\s+/);
          fairCommand(action);
          if (action[0] === 'navigate' && action[1] === 'waypoint') targets.push(action[2]!);
          targets.push(...(step.emergency?.retreat ?? []), ...(step.onFailure ?? []));
        }
        if (targets.length) await this.requireWaypoints(targets);
      }
      checkPlanCombat(plan, this.info);
      // Prime the animation baseline before the first tick. An existing stumble
      // is history, not a new stagger caused by this sequence.
      if ((plan.interruptOn || plan.steps.some((s) => s.interruptOn)) && !this.watchPause)
        await this.combat.sample(this.request, true, this.snapshot.frame);
      const sequence = new Sequence(plan, this.combat, this.snapshot.world, queuedAt, {
        decisions: this.decisions,
        checkpoint: (op, slot) => this.checkpoint(op, slot),
        frame: (c) => this.frame(c),
        combatEvents: !!this.info.combatEvents,
        acceptedTick: this.snapshot.frame,
        show: (c) => this.show(c),
      });
      await this.stop();
      return this.tasks.start(op === 'sequence' ? 'sequence' : words.join(' '), this.snapshot, {
        operation: sequence,
      });
    }
    if (
      op === 'combat' ||
      op === 'ranged' ||
      op === 'access' ||
      (op === 'follow' && arg.startsWith('npc:'))
    ) {
      if (!this.info.maneuvers) throw Error('Update GothicTest.dll for live maneuvers');
      if (op === 'combat' && arg === 'watch') return this.threatSnapshot(words.slice(2), queuedAt);
      if (
        op === 'combat' &&
        arg === 'state' &&
        (words.length === 2 || (words.length === 3 && /^after=\d+$/.test(value)))
      ) {
        if (value && !this.info.combatCursor)
          throw Error('Update GothicTest.dll for combat cursors');
        this.watching = true;
        const result = await this.watch(true);
        if (this.watchPause && this.watchPause !== 'dead') return result;
        if (!value && (!this.info.combatCursor || this.watchPause !== 'dead')) return result;
        const after = value ? number(value.slice(6), 2147483647, 0) : 0;
        const history = (await this.bridge(
          'sense contacts ' + after + ' ' + Number(this.info.policy === 'fair'),
        )) as object;
        return { ...result, ...history };
      }
      if (op === 'combat' && arg === 'off' && words.length === 2) {
        this.watching = false;
        this.lastInterruption = undefined;
        this.watchSettings = { radius: 0, interrupt: false };
        this.combat.configureWatch(0, false);
        // Switching polling off does not erase a recent hit or lost contact.
        if (this.info.policy !== 'fair') this.combat.reset();
        return { watching: false };
      }
      if (op === 'access' && arg === 'state' && words.length === 2)
        return this.request('sense access');
      if (op === 'follow' && words.length <= 3) {
        const follow = new Escort(
          this.combat,
          entityId(arg),
          value ? number(value, 1500, 100) : 250,
        );
        await this.requireSafeTravel();
        await this.stop();
        return this.tasks.start(words.join(' '), this.snapshot, { operation: follow });
      }
      if (
        op === 'ranged' &&
        ['shoot', 'state'].includes(arg) &&
        words.length === 3 &&
        value.startsWith('npc:')
      ) {
        const id = entityId(value);
        if (arg === 'state') return this.request('sense ranged ' + id);
        await this.stop();
        return this.tasks.start(words.join(' '), this.snapshot, { operation: new Shot(id) });
      }
      throw Error(
        'Expected combat state|watch, access state, ranged shoot|state npc:ID or follow npc:ID [distance]',
      );
    }
    if (op === 'cancel' && words.length === 2) {
      if (this.tasks.running === arg) await this.stop();
      return this.tasks.status(arg);
    }
    if ((op === 'navigation' || op === 'action') && arg === 'status' && words.length <= 3)
      return this.tasks.status(value || undefined);
    if (
      [
        'observe',
        'nearby',
        'inspect',
        'raycast',
        'waypoints',
        'route',
        'navigate',
        'dialog',
        'item',
        'actions',
        'journal',
        'trade',
      ].includes(op) ||
      (op === 'inventory' && words.length > 1) ||
      (op === 'interact' && words.length > 1)
    )
      return this.world(words);
    if (!this.info.gameActions && gameActions.has(op))
      throw Error('Update GothicTest.dll to 0.1.14 or later for live game actions');
    if (op === 'stop' && words.length === 1) await this.stop();
    else if (op === 'shot' && words.length === 1) {
      const bytes = await this.request('shot');
      if (!Buffer.isBuffer(bytes)) throw Error('Expected PNG');
      const assessment = captureAssessment(bytes);
      const file = join(
        this.folder,
        randomUUID() + (assessment ? '-diagnostic-' + assessment : '') + '.png',
      );
      await writeFile(file, bytes, { flag: 'wx' });
      return assessment
        ? { diagnosticFile: file, captureAssessment: assessment, frame: this.snapshot.frame }
        : { file, frame: this.snapshot.frame };
    } else if ((op === 'move' || op === 'turn') && words.length === 3) {
      const dirs = op === 'turn' ? ['left', 'right'] : ['forward', 'back', 'left', 'right'];
      if (!dirs.includes(arg)) throw Error('Expected ' + dirs.join(', '));
      const duration = number(value, 60000);
      if (op === 'move' && arg === 'forward') await this.requireSafeTravel();
      if (this.manualKeys.size) await this.stop();
      this.following = undefined;
      this.lastError = null;
      const before = this.snapshot;
      await this.hold((op === 'turn' ? 'TURN_' : '') + arg.toUpperCase(), duration);
      this.tasks.start(words.join(' '), this.snapshot, { before });
    } else if (op === 'attack' || op === 'block') {
      const action = combat(words);
      // Register currently observable participants before a first or lethal hit,
      // including when no background watch is running.
      if (this.info.combatCursor && !this.watchPause)
        await this.combat.sample(this.request, true, this.snapshot.frame);
      if (this.manualKeys.size) await this.stop();
      this.following = undefined;
      this.lastError = null;
      const before = this.snapshot;
      await this.hold(action.key, action.duration, true);
      this.tasks.start(words.join(' '), this.snapshot, { before });
    } else if ((op === 'draw' || op === 'sheath') && words.length === 1) {
      const mode = this.snapshot.hero.weaponMode;
      if (mode === null) throw Error('Weapon mode unavailable');
      const drawn = mode !== 0;
      if (drawn !== (op === 'draw')) await this.frame('key ACTION_WEAPON 1');
    } else if (op === 'follow' && (words.length === 2 || words.length === 3)) {
      const name = sessionName(arg);
      if (name === this.info.name) throw Error('Cannot follow self');
      const distance = value ? number(value, 10000, 50) : 200;
      const send = await connectLive(name);
      await this.requireSafeTravel();
      await this.stop();
      const follow = { name, distance, send, next: 0 };
      await this.steer(follow);
      this.following = follow;
      this.tasks.start(words.join(' '), this.snapshot);
    } else {
      const key = input(words);
      const [edge, code] = key.split(' ');
      if (this.tasks.automating || (edge === 'keydown' && (this.held || this.following)))
        await this.stop();
      await this.frame(key);
      if (edge === 'keydown' && code) {
        this.manualKeys.add(code);
        this.tasks.start(words.join(' '), this.snapshot);
      } else if (
        edge === 'keyup' &&
        code &&
        this.manualKeys.delete(code) &&
        !this.manualKeys.size
      ) {
        this.tasks.end('completed', 'Input released', this.snapshot);
      }
    }
    return this.state;
  }

  async compare(name: string) {
    if (this.info.policy === 'fair') throw Error('Requires assisted Live');
    if (sessionName(name) === this.info.name) throw Error('Cannot compare with self');
    const send = await connectLive(name);
    const other = (await send('get_state', 500)) as Snapshot;
    const local = this.state;
    const sameWorld = local.world === other.world;
    const common = Object.keys(local.sync ?? {}).filter((key) =>
      Object.hasOwn(other.sync ?? {}, key),
    );
    return {
      local,
      other,
      sameWorld,
      distance: sameWorld ? separation(local, other) : null,
      skewMs: Math.abs(local.sampledAt - other.sampledAt),
      syncDifferences: common.length
        ? common.filter((key) => local.sync![key] !== other.sync![key])
        : null,
    };
  }
}
