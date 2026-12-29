import type { GameState } from '../api/types.ts';
import { measuredPassage, passage } from './passages.ts';
import type { Request } from '../api/types.ts';

export type SteeringResult = 'legacy' | 'held-turn' | 'stopped' | 'blocked';

type Snapshot = GameState & { sampledAt: number };

export interface SteeringDriver {
  batchedArc?: boolean;
  state(): Snapshot;
  forwardHeld(): boolean;
  request: Request;
  clearRisk(tick: number): Promise<boolean>;
  turn(key: 'ACTION_TURN_LEFT' | 'ACTION_TURN_RIGHT'): Promise<void>;
  stop(): Promise<void>;
  now(): number;
}

const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
function heading(s: Snapshot) {
  const d = s.hero.direction;
  return d && Number.isFinite(d.x) && Number.isFinite(d.z) && Math.hypot(d.x, d.z) > 0.1
    ? Math.atan2(d.x, d.z)
    : null;
}

function safeState(s: Snapshot) {
  return (
    !!s.world &&
    s.stateGeneration != null &&
    !s.dialog &&
    !s.trade &&
    s.inventoryOpen === false &&
    s.consoleOpen === false &&
    s.menuOpen === false &&
    s.characterScreenOpen === false &&
    Number.isFinite(s.hero.hp) &&
    s.hero.hp > 0 &&
    s.hero.weaponMode === 0 &&
    [s.hero.x, s.hero.y, s.hero.z].every(Number.isFinite)
  );
}

/**
 * Experimental one-pulse continuity. Discrete passage rays are not a proof of
 * a continuous swept capsule on arbitrary terrain. Keep disabled by default
 * until actual G1/G2 engine motion, frame pacing and braking are measured.
 */
export class SteeringContinuity {
  private disabled = false;

  async attempt(driver: SteeringDriver, target: number): Promise<SteeringResult> {
    if (this.disabled || !driver.forwardHeld()) return 'legacy';
    const before = driver.state();
    const current = heading(before);
    if (!safeState(before) || current === null || !Number.isFinite(target)) return 'legacy';
    const delta = wrap(target - current);
    if (Math.abs(delta) < 0.14 || Math.abs(delta) > (driver.batchedArc ? 0.5 : 0.2))
      return 'legacy';

    const same = () => {
      const now = driver.state();
      return (
        safeState(now) &&
        driver.forwardHeld() &&
        now.world === before.world &&
        now.stateGeneration === before.stateGeneration &&
        now.frame === before.frame &&
        now.hero.x === before.hero.x &&
        now.hero.y === before.hero.y &&
        now.hero.z === before.hero.z &&
        heading(now) === current &&
        driver.now() - before.sampledAt >= 0 &&
        driver.now() - before.sampledAt <= 150
      );
    };
    const stop = async (result: 'stopped' | 'blocked') => {
      await driver.stop();
      return result;
    };
    try {
      if (!same() || !(await driver.clearRisk(before.frame)) || !same()) return stop('blocked');
      // The CLI opt-in samples seven three-lane headings in one native tick.
      // Keep the older four separate probes for the environment experiment.
      // No hidden route expansion, fan detour or movement during reads.
      if (driver.batchedArc) {
        const clear = await driver.request('sense arc ' + Math.round(delta * 1000));
        if (!same()) return stop('blocked');
        if (clear !== true) return stop('stopped');
      } else
        for (const offset of [0, delta / 2, delta, delta + Math.sign(delta) * 0.1]) {
          const scan = measuredPassage(
            await driver.request(passage(current + offset, 135, false, false)),
          );
          if (!same()) return stop('blocked');
          if (scan.directions[0]?.obstacle !== null) return stop('stopped');
        }
      await driver.turn(delta > 0 ? 'ACTION_TURN_RIGHT' : 'ACTION_TURN_LEFT');
      const after = driver.state();
      const direction = heading(after);
      const travel = Math.hypot(after.hero.x - before.hero.x, after.hero.z - before.hero.z);
      // One key pulse may render both press and release. A running hero can
      // cover 60 cm in those two ticks. Keep the displacement budget within
      // one native floor probe interval per tick and under half the 135 cm arc.
      const ticks = after.frame - before.frame;
      const travelLimit = driver.batchedArc ? 32 * ticks : 30;
      if (
        !safeState(after) ||
        after.world !== before.world ||
        after.stateGeneration !== before.stateGeneration ||
        after.hero.hp < before.hero.hp
      ) {
        this.disabled = true;
        return stop('blocked');
      }
      if (
        direction === null ||
        driver.now() - before.sampledAt > 250 ||
        !Number.isInteger(ticks) ||
        ticks < 1 ||
        ticks > 2 ||
        !driver.forwardHeld() ||
        !Number.isFinite(travel) ||
        travel > travelLimit ||
        Math.abs(after.hero.y - before.hero.y) > 25 ||
        Math.abs(wrap(target - direction)) >= Math.abs(delta) - 0.01 ||
        Math.abs(wrap(direction - current)) > Math.abs(delta) + 0.1
      ) {
        this.disabled = true;
        return stop('stopped');
      }
      return 'held-turn';
    } catch (error) {
      // The input may have reached the bridge even when its reply failed.
      // Release all owned keys (not just the turn), then surface the failure.
      this.disabled = true;
      await driver.stop();
      throw error;
    }
  }
}
