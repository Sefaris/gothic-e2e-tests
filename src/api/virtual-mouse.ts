import { bounded } from './arguments.ts';
import type { GameState, MenuState } from './types.ts';

/** Explicit renderer to advance. Paused is a game-owned modal outside a native menu. */
export type PointerSurface = 'world' | 'menu' | 'paused';
/** Signed relative movement in Gothic input units. */
export type PointerDelta = readonly [dx: number, dy: number];
/** Getter observations for one isolated render, after ProcessInputEvents returned. */
export interface PointerPoll {
  /** Monotonic within this bridge session, including across world reloads. */
  readonly id: number;
  /** Requested horizontal delta. */
  readonly dx: number;
  /** Requested vertical delta. */
  readonly dy: number;
  /** Offered left button state. */
  readonly left: boolean;
  /** Calls to the left button getters during this render. */
  readonly leftReads: number;
  /** Calls to GetMousePos during this render. */
  readonly positionReads: number;
  /** Calls to GetDeviceEnabled for the virtual mouse during this render. */
  readonly deviceReads: number;
  /** Observed UpdateDInput returns inside the refresh. Zero means unobserved, not a hardware result. */
  readonly inputUpdates: number;
  /** True when a render consumer read the offered position. */
  readonly positionRead: boolean;
  /** Foreground was actually observed at the sample boundaries and getter reads. */
  readonly focused: boolean;
  /** The physical mouse was disabled at the sample boundaries. */
  readonly isolated: true;
  /** The normal input pump returned before arming this sample. */
  readonly inputProcessed: true;
}

/** A read does not prove that a particular UI used the delta. Check the visible result too. */
export interface PointerReceipt {
  /** Renderer requested by the caller. */
  readonly surface: PointerSurface;
  /** Classic foreground ownership or explicitly scoped Live window ownership. */
  readonly scope: 'foreground-classic' | 'owned-live';
  /** Observed after the last render. Null at the title screen. */
  readonly paused: boolean | null;
  /** Physical mouse enable state before this gesture. */
  readonly physicalBefore: boolean;
  /** Previous physical enable state verified after disarming the provider. */
  readonly restored: true;
  /** No synthetic hold survives the request. */
  readonly released: true;
  /** Individual observations, including stationary press and release for a drag. */
  readonly polls: readonly PointerPoll[];
  /** Every requested sample had position reads and, for a button gesture, button reads. */
  readonly readsComplete: boolean;
  /** Actual state at the end of the gesture, also stored on the game object. */
  readonly state: GameState | MenuState;
}

/** Relative, poll-only input for a headed, foreground classic session. */
export interface VirtualMouse {
  /** Offer one signed delta in a single render. */
  move(surface: PointerSurface, dx: number, dy: number): Promise<PointerReceipt>;
  /** Offer one stationary left press and one release. */
  click(surface: PointerSurface): Promise<PointerReceipt>;
  /** Press left, offer one to six deltas while held, and release. */
  drag(surface: PointerSurface, moves: readonly PointerDelta[]): Promise<PointerReceipt>;
}

type Gesture = 'move' | 'drag' | 'click';
export function pointerCommand(
  surface: PointerSurface,
  gesture: Gesture,
  deltas: readonly PointerDelta[],
) {
  if (surface !== 'world' && surface !== 'menu' && surface !== 'paused')
    throw Error('Expected world, menu or paused');
  if (
    !Array.isArray(deltas) ||
    deltas.length > 6 ||
    (gesture === 'move' && deltas.length !== 1) ||
    (gesture === 'click') !== (deltas.length === 0)
  )
    throw RangeError('Invalid virtual mouse path');
  const args = ['virtualmouse', surface, gesture];
  const moves: PointerDelta[] = [];
  for (const pair of deltas) {
    if (!Array.isArray(pair) || pair.length !== 2) throw Error('Expected a mouse delta pair');
    const x = bounded(pair[0], 32767, -32768),
      y = bounded(pair[1], 32767, -32768);
    args.push(String(x), String(y));
    moves.push([x, y]);
  }
  return { command: args.join(' '), surface, button: gesture !== 'move', moves };
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw Error('Invalid virtual mouse counter');
  return value;
}

export function pointerReply(
  response: unknown,
  plan: ReturnType<typeof pointerCommand>,
  previous: number,
  ownedLive = false,
) {
  const { surface, button, moves } = plan;
  if (
    !record(response) ||
    (ownedLive
      ? response.scope !== 'owned-live' || response.sessionOwned !== true
      : response.scope !== undefined && response.scope !== 'foreground-classic') ||
    response.surface !== surface ||
    (surface === 'menu'
      ? response.paused !== true && response.paused !== null
      : response.paused !== (surface === 'paused')) ||
    response.restored !== true ||
    response.released !== true ||
    typeof response.physicalBefore !== 'boolean' ||
    !record(response.state) ||
    !Array.isArray(response.polls)
  )
    throw Error('Invalid virtual mouse receipt');
  const length = response.polls.length;
  if (button ? length < 2 || length > moves.length + 2 : length !== 1)
    throw Error('Unexpected virtual mouse render count');
  let id = previous;
  let unread = false;
  const polls: PointerPoll[] = [];
  for (let i = 0; i < length; i++) {
    const raw: unknown = response.polls[i];
    const release = button && i === length - 1;
    const pair: PointerDelta | undefined =
      button && (i === 0 || release) ? [0, 0] : moves[i - Number(button)];
    if (!pair) throw Error('Unexpected virtual mouse delta');
    const [dx, dy] = pair;
    if (
      !record(raw) ||
      (ownedLive ? typeof raw.focused !== 'boolean' : raw.focused !== true) ||
      raw.isolated !== true ||
      raw.inputProcessed !== true ||
      raw.dx !== dx ||
      raw.dy !== dy ||
      raw.left !== (button && !release) ||
      integer(raw.id) <= id ||
      (i > 0 && raw.id !== id + 1) ||
      (unread && !release)
    )
      throw Error('Stale or mismatched virtual mouse poll');
    id = integer(raw.id);
    const positionReads = integer(raw.positionReads),
      leftReads = integer(raw.leftReads);
    if (!release && (!positionReads || (button && !leftReads))) unread = true;
    polls.push({
      id,
      dx,
      dy,
      left: button && !release,
      positionReads,
      positionRead: positionReads > 0,
      leftReads,
      deviceReads: integer(raw.deviceReads),
      inputUpdates: integer(raw.inputUpdates),
      focused: raw.focused as boolean,
      isolated: true,
      inputProcessed: true,
    });
  }
  if (button && length < moves.length + 2 && !unread)
    throw Error('Incomplete virtual mouse gesture');
  return {
    surface,
    scope: ownedLive ? ('owned-live' as const) : ('foreground-classic' as const),
    paused: response.paused as boolean | null,
    physicalBefore: response.physicalBefore,
    restored: true as const,
    released: true as const,
    polls,
    readsComplete: polls.every((p) => p.positionRead && (!button || p.leftReads > 0)),
    state: response.state,
  };
}
