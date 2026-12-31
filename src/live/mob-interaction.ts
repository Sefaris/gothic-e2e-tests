import type { GameState, Request } from '../api/types.ts';

export interface HeroMobState {
  stateGeneration: number;
  tick: number;
  world: string;
  bodyState: number;
  standing: boolean;
  status: 'idle' | 'active' | 'transition' | 'unknown';
  pointerPresent: boolean;
  owner: 'hero' | null;
  mobId: string | null;
  occupied: boolean | null;
  state: number | null;
  targetState: number | null;
  releaseRequested: boolean;
  releaseSupported: boolean;
  baseDownAnimationAvailable?: boolean | null;
  mobReleaseTraceSupported?: boolean;
  logicalDownReads?: number;
  logicalDownFrames?: number;
  logicalDownSeconds?: number;
}
export function mobBodyBlocked(body: unknown) {
  return typeof body === 'number' && [11, 12, 15, 16].includes(body & 31);
}
export async function readHeroMob(request: Request, frame: GameState): Promise<HeroMobState> {
  const s = (await request('sense mobstate')) as HeroMobState;
  if (
    !s ||
    s.stateGeneration !== frame.stateGeneration ||
    !Number.isSafeInteger(s.stateGeneration) ||
    s.stateGeneration <= 0 ||
    s.tick !== frame.frame ||
    s.world !== frame.world ||
    !Number.isSafeInteger(s.bodyState) ||
    (Number.isSafeInteger(frame.hero?.bodyState) && s.bodyState !== frame.hero.bodyState) ||
    !['idle', 'active', 'transition', 'unknown'].includes(s.status) ||
    typeof s.standing !== 'boolean' ||
    typeof s.pointerPresent !== 'boolean' ||
    typeof s.releaseRequested !== 'boolean' ||
    typeof s.releaseSupported !== 'boolean' ||
    ![null, 'hero'].includes(s.owner) ||
    (s.owner === 'hero'
      ? !s.pointerPresent ||
        typeof s.mobId !== 'string' ||
        !/^mob:[1-9]\d*$/.test(s.mobId) ||
        typeof s.occupied !== 'boolean' ||
        !Number.isSafeInteger(s.state) ||
        !Number.isSafeInteger(s.targetState)
      : s.mobId !== null || s.occupied !== null || s.state !== null || s.targetState !== null) ||
    (s.status === 'idle' && (s.pointerPresent || mobBodyBlocked(s.bodyState))) ||
    (s.status === 'active' && s.owner !== 'hero')
  )
    throw Error('Invalid or stale own MOB state');
  if (s.mobReleaseTraceSupported !== undefined && typeof s.mobReleaseTraceSupported !== 'boolean')
    throw Error('Invalid MOB callsite support');
  const hasTrace =
    s.logicalDownReads !== undefined ||
    s.logicalDownFrames !== undefined ||
    s.logicalDownSeconds !== undefined;
  if (
    hasTrace &&
    (!Number.isSafeInteger(s.logicalDownReads) ||
      s.logicalDownReads! < 0 ||
      !Number.isSafeInteger(s.logicalDownFrames) ||
      s.logicalDownFrames! < 0 ||
      !Number.isFinite(s.logicalDownSeconds) ||
      s.logicalDownSeconds! < 0 ||
      ![true, false, null].includes(s.baseDownAnimationAvailable!))
  )
    throw Error('Invalid MOB release telemetry');
  return s;
}
export function assertMobSave(state: HeroMobState) {
  if (state.status !== 'idle' || state.pointerPresent || mobBodyBlocked(state.bodyState))
    throw Error('Checkpoint save requires the hero to finish MOB interaction');
}
interface ReleaseDriver {
  sample(): Promise<HeroMobState>;
  safe(): Promise<boolean>;
  press(): Promise<void>;
  advance(): Promise<void>;
  release(): Promise<void>;
  now(): number;
  wait(ms: number): Promise<void>;
}
const cadenceMs = 25;
const maxHoldMs = 500;
const maxAdvances = 20;

export async function releaseHeroMob(driver: ReleaseDriver, id: string, generation: number) {
  const initial = await driver.sample();
  const same = (s: HeroMobState) => s.world === initial.world && s.stateGeneration === generation;
  const owned = (s: HeroMobState) =>
    same(s) && s.owner === 'hero' && s.mobId === id && s.pointerPresent && s.occupied === true;
  const released = (s: HeroMobState) =>
    same(s) && s.status === 'idle' && !s.pointerPresent && s.standing && (s.bodyState & 31) === 0;
  if (!initial.releaseSupported) throw Error('Ordinary MOB release not verified for this engine');
  if (!owned(initial)) throw Error('Expected the current hero-owned MOB and generation');
  if (initial.status !== 'active' || initial.releaseRequested)
    return {
      status: 'pending',
      proof: false,
      before: initial,
      after: initial,
      inputReleased: null,
    };
  if (
    initial.logicalDownReads === undefined ||
    initial.logicalDownFrames === undefined ||
    initial.logicalDownSeconds === undefined
  )
    throw Error('Update GothicTest.dll for paced release telemetry');
  if (initial.mobReleaseTraceSupported !== true)
    throw Error('Verified MOB input callsite unavailable; release withheld');
  if (initial.baseDownAnimationAvailable !== true)
    throw Error('Downward MOB animation not proven; release withheld');
  if (!(await driver.safe())) throw Error('MOB release requires safe current gameplay');
  let after: HeroMobState,
    bounded = false,
    interrupted = false,
    advances = 0;
  const start = driver.now();
  let lastFrame = start,
    holdEnd: number;
  const check = (s: HeroMobState) => {
    if (!same(s) || (s.pointerPresent && !owned(s)))
      throw Error('MOB identity changed during release');
    if (
      s.logicalDownReads === undefined ||
      s.logicalDownReads < initial.logicalDownReads! ||
      s.logicalDownFrames === undefined ||
      s.logicalDownFrames < initial.logicalDownFrames! ||
      s.logicalDownSeconds === undefined ||
      s.logicalDownSeconds < initial.logicalDownSeconds!
    )
      throw Error('MOB telemetry changed generation');
  };
  try {
    await driver.press();
    while (true) {
      after = await driver.sample();
      check(after);
      if (released(after) || after.status !== 'active' || after.releaseRequested) break;
      if (
        !(await driver.safe()) ||
        after.baseDownAnimationAvailable !== true ||
        after.mobReleaseTraceSupported !== true
      ) {
        interrupted = true;
        break;
      }
      if (advances >= maxAdvances || driver.now() - start >= maxHoldMs) {
        bounded = true;
        break;
      }
      const delay = Math.min(
        maxHoldMs - (driver.now() - start),
        Math.max(0, cadenceMs - (driver.now() - lastFrame)),
      );
      if (delay > 0) await driver.wait(delay);
      if (driver.now() - start >= maxHoldMs) {
        bounded = true;
        break;
      }
      // A fresh sample and safety check precede the next render with the key held.
      after = await driver.sample();
      check(after);
      if (released(after) || after.status !== 'active' || after.releaseRequested) break;
      if (
        !(await driver.safe()) ||
        after.baseDownAnimationAvailable !== true ||
        after.mobReleaseTraceSupported !== true
      ) {
        interrupted = true;
        break;
      }
      if (driver.now() - start >= maxHoldMs) {
        bounded = true;
        break;
      }
      lastFrame = driver.now();
      await driver.advance();
      advances++;
    }
  } finally {
    holdEnd = driver.now();
    await driver.release();
  }
  after = await driver.sample();
  check(after);
  const proof = !interrupted && released(after);
  const reads = after.logicalDownReads! - initial.logicalDownReads;
  const frames = after.logicalDownFrames! - initial.logicalDownFrames;
  const simulatedSeconds = after.logicalDownSeconds! - initial.logicalDownSeconds;
  return {
    status: proof
      ? 'released'
      : interrupted
        ? 'blocked'
        : bounded && after.status === 'active'
          ? 'timeout'
          : 'pending',
    proof,
    before: initial,
    after,
    inputReleased: true,
    diagnostics: {
      reads,
      frames,
      simulatedSeconds,
      elapsedMs: holdEnd - start,
      advances,
      logicalCheckObserved: reads > 0,
    },
  };
}
