import { CombatEvents } from './combat-events.ts';
import type { Driver, Outcome } from './navigation.ts';
import { Navigation } from './navigation.ts';
import type { Entity, Observation } from './perception.ts';
import type { Request } from '../api/types.ts';

interface Fighter extends Entity {
  dead: boolean;
  hp: number;
  targetingHero: boolean;
  routine: boolean;
  hostile: boolean;
  moving: boolean;
  attacking: boolean;
  enemy: string | null;
  aiState: string;
}
type Sighting = Fighter & {
  seenAt: number;
  tick: number;
  disposition: 'dead' | 'knockout' | 'attacking' | 'pursuing' | 'targeting' | 'hostile' | 'neutral';
  trend: 'closing' | 'receding' | 'steady';
  danger: boolean;
  preContact: boolean;
};

/** Keep only witnessed positions. A missing NPC is never recorded as a kill. */
export class Combat {
  private readonly fair: boolean;
  constructor(fair = false) {
    this.fair = fair;
  }
  private readonly events = new CombatEvents();
  private memory = new Map<string, Sighting>();
  private world = '';
  private hp?: number;
  private damage?: { tick: number; at: number; hpBefore: number; hpAfter: number };
  private damagedUntil = 0;
  private radius = 0;
  private interrupt = false;
  private warning: {
    tick: number;
    sampledAt: number;
    kind: 'pre-contact' | 'engaged' | 'nearby';
    id: string;
    distance: number;
  } | null = null;
  get lastWarning() {
    return this.warning && Date.now() - this.warning.sampledAt <= 15000 ? this.warning : null;
  }
  configureWatch(radius: number, interrupt: boolean) {
    if (radius === this.radius && interrupt === this.interrupt) return;
    this.radius = radius;
    this.interrupt = interrupt;
    this.cached = undefined;
  }
  private cached: ReturnType<Combat['record']> | undefined;
  reset() {
    delete this.hp;
    delete this.damage;
    this.damagedUntil = 0;
    this.warning = null;
    this.memory.clear();
    this.events.reset();
    this.cached = undefined;
  }
  // A frame-to-frame HP loss is observable even when no attacker was in view.
  // Never attribute it to a particular NPC, attack, or cause.
  frame(world: string, tick: number, hp: number) {
    if (world !== this.world) {
      this.reset();
      this.world = world;
    }
    if (!Number.isFinite(hp)) return;
    if (this.hp !== undefined && hp < this.hp) {
      this.damage = { tick, at: Date.now(), hpBefore: this.hp, hpAfter: hp };
      this.damagedUntil = performance.now() + 2000;
      this.cached = undefined;
    }
    this.hp = hp;
  }
  get lastDamage() {
    return this.damage ?? null;
  }
  get hurt() {
    return performance.now() < this.damagedUntil;
  }
  async sample(
    request: Request,
    fresh = false,
    tick?: number,
    compactFair = false,
    strict = false,
  ) {
    if (tick !== undefined && this.cached?.tick === tick) return this.cached;
    if (
      !fresh &&
      this.cached &&
      performance.now() - this.cached.time < (this.cached.danger.length ? 20 : 100)
    )
      return this.cached;
    const started = performance.now();
    const view = (await request(
      compactFair ? 'sense watch' : 'sense scan npc 3000 360 100 0',
    )) as Observation;
    if (strict && tick !== undefined && (view.world !== this.world || view.tick !== tick))
      throw Error('Stale combat sample');
    this.cached = this.record(view, performance.now() - started);
    return this.cached;
  }
  private record(view: Observation, scanMs: number) {
    if (view.world !== this.world) {
      this.reset();
      this.world = view.world;
    }
    const now = Date.now(),
      visible: Sighting[] = [],
      ids = new Set<string>();
    for (const npc of view.nearby as Fighter[]) {
      if (!npc.visible || ids.has(npc.id)) continue;
      ids.add(npc.id);
      const old = this.memory.get(npc.id);
      const delta = old ? npc.distance - old.distance : 0;
      const trend = delta > 5 ? 'receding' : delta < -5 ? 'closing' : 'steady';
      // enemy can remain set even after the NPC has resumed its routine.
      const engaged = npc.targetingHero && (!npc.routine || npc.attacking);
      const disposition = npc.dead
        ? 'dead'
        : npc.knockout
          ? 'knockout'
          : engaged
            ? npc.attacking
              ? 'attacking'
              : npc.moving && trend !== 'receding'
                ? 'pursuing'
                : 'targeting'
            : npc.hostile
              ? 'hostile'
              : 'neutral';
      const preContact =
        this.radius > 0 &&
        !npc.dead &&
        !npc.knockout &&
        npc.hp > 0 &&
        !engaged &&
        npc.hostile &&
        npc.distance >= 0 &&
        npc.distance <= this.radius;
      const danger =
        !npc.dead &&
        !npc.knockout &&
        (preContact ||
          engaged ||
          (npc.hostile &&
            (this.fair
              ? npc.targetingHero || npc.attacking || npc.distance < 950
              : npc.distance < 600)));
      const entry: Sighting = {
        ...npc,
        disposition,
        trend,
        danger,
        preContact,
        seenAt: now,
        tick: view.tick,
      };
      visible.push(entry);
      this.memory.set(npc.id, entry);
    }
    const lost = [];
    for (const [id, n] of this.memory) {
      const ageMs = now - n.seenAt;
      if (ageMs > 15000) {
        this.memory.delete(id);
        continue;
      }
      if (!ids.has(id))
        lost.push({
          id,
          instance: n.instance,
          pos: n.pos,
          seenAt: n.seenAt,
          tick: n.tick,
          ageMs,
          last: n.disposition,
          status: n.dead ? 'dead' : 'lost',
          danger: n.danger,
        });
    }
    const danger = visible.filter((n) => n.danger).map((n) => n.id);
    let closest: Sighting | undefined;
    for (const npc of visible) {
      if (npc.danger && (!closest || npc.distance < closest.distance)) closest = npc;
    }
    if (closest)
      this.warning = {
        tick: view.tick,
        sampledAt: now,
        id: closest.id,
        distance: closest.distance,
        kind: closest.preContact
          ? 'pre-contact'
          : closest.disposition === 'hostile'
            ? 'nearby'
            : 'engaged',
      };
    // A lost threat is unresolved until seen again or forgotten. "Clear" only
    // describes the current scan. A full page may omit further contacts.
    const truncated = view.nearby.length >= 100;
    const monitorDamage = this.fair || this.radius > 0 || this.interrupt;
    const risk =
      danger.length || (monitorDamage && this.hurt) || view.hero?.hp <= 0
        ? 'unsafe'
        : truncated || lost.some((n) => n.danger && (this.fair || n.ageMs < 1800))
          ? 'unknown'
          : 'clear';
    const safe = risk === 'clear';
    const warnings = visible
      .filter((n) => /WARN|INTRUD|GETOUT|TRESPASS/i.test(n.aiState))
      .map((n) => ({ id: n.id, aiState: n.aiState }));
    return {
      tick: view.tick,
      time: performance.now(),
      sampledAt: now,
      scanMs,
      truncated,
      risk,
      dangerPresent: monitorDamage
        ? risk === 'unknown'
          ? null
          : risk === 'unsafe'
        : !!danger.length,
      lastDamage: this.lastDamage,
      hero: view.hero,
      ...(view.cursor !== undefined && { cursor: view.cursor }),
      events: this.events.record(view),
      visible,
      lost,
      danger,
      safe,
      warnings,
    };
  }
}

export class Escort {
  private nav: Navigation | undefined;
  private refresh = 0;
  private next = 0;
  private world = '';
  private readonly id: string;
  private readonly distance: number;
  private readonly combat: Combat;
  private report: object = {};
  private lastEnemy: string | null = null;
  constructor(combat: Combat, id: string, distance: number) {
    this.combat = combat;
    this.id = id;
    this.distance = distance;
  }
  get details() {
    return { ...this.nav?.details, target: this.id, escort: this.report };
  }
  async step(driver: Driver): Promise<Outcome | undefined> {
    const state = driver.state(),
      now = performance.now();
    if (state.hero.hp <= 0 || (this.world && this.world !== state.world))
      return { status: 'failed', reason: 'Hero died or changed world' };
    this.world = state.world;
    if (state.dialog || state.inventoryOpen || state.consoleOpen)
      return { status: 'blocked', reason: 'Gameplay interrupted' };
    if (now < this.next) return;
    this.next = now + 75;
    const scan = await this.combat.sample(driver.request);
    const partner = scan.visible.find((n) => n.id === this.id);
    if (!partner) {
      this.report = {
        ...this.report,
        visible: false,
        last: scan.lost.find((n) => n.id === this.id) ?? null,
      };
      return { status: 'blocked', reason: 'Lost sight of escort' };
    }
    if (partner.enemy) this.lastEnemy = partner.enemy;
    const foe = scan.visible.find((n) => n.id === this.lastEnemy);
    const threats = scan.visible.filter((n) => n.enemy === this.id && !n.dead);
    this.report = {
      visible: true,
      hp: partner.hp,
      distance: partner.distance,
      enemy: partner.enemy,
      attacking: partner.attacking,
      threats: threats.map((n) => ({ id: n.id, hp: n.hp, attacking: n.attacking })),
      heroDanger: scan.danger,
      outcome: partner.dead
        ? 'partner-dead'
        : foe?.dead
          ? 'enemy-dead'
          : partner.enemy || threats.length
            ? 'fighting'
            : this.lastEnemy
              ? 'unknown'
              : 'idle',
    };
    if (partner.dead || partner.hp <= 0)
      return { status: 'failed', reason: partner.dead ? 'Escort died' : 'Escort incapacitated' };
    const gap = threats.length || partner.enemy ? Math.min(this.distance, 150) : this.distance;
    if (partner.distance <= gap + (this.nav ? 0 : 45)) {
      this.nav = undefined;
      await driver.forward(false);
      return;
    }
    if (!this.nav || (now >= this.refresh && partner.moving)) {
      this.refresh = now + 2200;
      this.nav = new Navigation({ type: 'entity', id: this.id, interact: false, distance: gap });
    }
    const result = await this.nav.step(driver);
    if (result?.status === 'completed') {
      await driver.forward(false);
      this.nav = undefined;
      return;
    }
    return result;
  }
}

interface Aim {
  weapon: 'bow' | 'crossbow' | null;
  classic: boolean;
  ammo: number;
  ammoId: number;
  loaded: boolean;
  aiming: boolean;
  didShoot: boolean;
  projectile: boolean;
  focused: boolean;
  distance: number | null;
  inRange: boolean;
  hp: number | null;
}

/** Classic controls add forward to action. Modern controls aim automatically.
 * Releasing a key, or merely taking an arrow into hand, is not a shot. */
export class Shot {
  private readonly id: string;
  private initial: Aim | undefined;
  private last: Aim | undefined;
  private phase = 'focus';
  private since = 0;
  private released = false;
  private consumed = 0;
  private ready = false;
  private impact = 'unknown';
  private firedAt = 0;
  private inputAt = 0;
  constructor(id: string) {
    this.id = id;
  }
  get details() {
    return {
      target: this.id,
      shot: {
        phase: this.phase,
        sample: this.last,
        initialAmmo: this.initial ? this.initial.ammo + Number(this.initial.loaded) : null,
        released: this.released,
        consumed: this.consumed,
        impact: this.impact,
        ready: this.ready,
      },
    };
  }
  async step(driver: Driver): Promise<Outcome | undefined> {
    const now = performance.now();
    const s = driver.state();
    if (s.dialog || s.inventoryOpen || s.consoleOpen || s.hero.hp <= 0)
      return { status: 'blocked', reason: 'Hero unavailable' };
    if (!this.initial) {
      const n = (await driver.request('sense inspect ' + this.id)) as Fighter;
      if (!n.visible || n.dead || n.hp <= 0)
        return { status: 'blocked', reason: 'Expected a living visible target' };
      if (
        (await driver.request('face ' + Math.round(n.pos[0]) + ' ' + Math.round(n.pos[2]))) ===
        false
      ) {
        if (!this.since) this.since = now;
        if (now - this.since > 3000)
          return { status: 'blocked', reason: 'Target alignment failed' };
        return;
      }
      this.since = now;
    }
    const a = (await driver.request('sense ranged ' + this.id)) as Aim;
    if (typeof a.loaded !== 'boolean' || !Number.isSafeInteger(a.ammo) || a.ammo < 0)
      return { status: 'blocked', reason: 'Invalid ammunition sample' };
    const before = (this.initial ??= a);
    if (!a.weapon || a.weapon !== before.weapon || a.ammoId !== before.ammoId)
      return { status: 'blocked', reason: 'Draw and keep a bow or crossbow equipped' };
    if (before.ammo + Number(before.loaded) <= 0 || before.ammoId <= 0)
      return { status: 'blocked', reason: 'No ammunition' };
    if (before.projectile || (a.classic && before.aiming))
      return { status: 'blocked', reason: 'Previous shot still active' };
    const edge = !!this.last && !this.last.didShoot && a.didShoot;
    this.last = a;
    if (this.inputAt) {
      if (!this.released && (a.projectile || edge)) {
        this.released = true;
        this.firedAt = now;
        await driver.hold();
        this.phase = 'recover';
      }
      this.consumed = Math.max(0, before.ammo + Number(before.loaded) - a.ammo - Number(a.loaded));
      if (this.released && a.hp !== null && before.hp !== null && a.hp < before.hp)
        this.impact = 'target-hp-dropped';
      if (this.released) {
        const busy = s.hero.animations.some(
          (x) => !x.isFadingOut && /SHOOT|RELOAD|^T_.*AIM|DRAW/i.test(x.name),
        );
        this.ready =
          !busy &&
          (!a.classic || !a.aiming) &&
          a.loaded &&
          !a.projectile &&
          now - this.firedAt >= 400;
        if (now - this.firedAt > 5500)
          return { status: 'failed', reason: 'Reload or ammunition consumption unconfirmed' };
        if (
          this.consumed > 0 &&
          (this.ready || (a.ammo === 0 && !a.loaded && !a.projectile && now - this.firedAt >= 750))
        )
          return { status: 'completed', reason: 'Projectile released and ammunition consumed' };
        return;
      }
      if (now - this.inputAt > 900 && this.phase === 'fire') {
        await driver.hold();
        this.phase = 'verify';
      }
      if (now - this.inputAt > 2200)
        return { status: 'failed', reason: 'Projectile release not observed' };
      return;
    }
    if (a.hp === null || a.hp <= 0 || !a.inRange)
      return { status: 'blocked', reason: 'Target lost or outside native focus range' };
    if (!a.focused) {
      if (now - this.since > 1100 || this.phase === 'aim')
        return { status: 'blocked', reason: 'Target not in focus' };
      return;
    }
    if (this.phase === 'focus') {
      await driver.hold('USE', true);
      if (!a.classic) {
        this.phase = 'fire';
        this.inputAt = now;
        return;
      }
      this.phase = 'aim';
      this.since = now;
      return;
    }
    if (now - this.since >= 100 && (a.aiming || a.loaded)) {
      await driver.hold('SHOOT', true);
      this.phase = 'fire';
      this.inputAt = now;
    } else if (now - this.since > 1800) return { status: 'failed', reason: 'Hero did not aim' };
  }
}
