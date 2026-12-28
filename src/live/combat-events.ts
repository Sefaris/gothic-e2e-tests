import type { CharacterAnimation, GameState } from '../api/types.ts';
import type { Observation } from './perception.ts';

export type Phase = 'wind-up' | 'active' | 'recovery';
export interface Motion {
  hp: number;
  dead?: boolean;
  knockout?: boolean;
  animations: readonly CharacterAnimation[];
  animation: string | null;
  frame: number | null;
  frameCount: number | null;
  phase: Phase | null;
  attackId?: number | null;
  hitFrame?: number | null;
  comboIndex?: number | null;
  phaseSource: 'combo' | 'estimated' | null;
  staggered: boolean;
  target?: string | null;
  targetDistance?: number | null;
}
export interface CombatEvent {
  id: number | string;
  comboIndex?: number | null;
  dead?: boolean;
  knockout?: boolean;
  attackId?: number | null;
  tick: number;
  timestamp: number;
  type: 'hit' | 'contact' | 'parry' | 'stagger' | 'miss' | 'dodge';
  evidence: 'engine' | 'animation' | 'inferred';
  source: string | null;
  target: string;
  hpBefore: number;
  hpAfter: number;
}

function playing(actor: Partial<Motion>, name: RegExp) {
  return actor.animations?.some((a) => !a.isFadingOut && name.test(a.name));
}
function stagger(actor: Partial<Motion>) {
  return actor.staggered || playing(actor, /STUMBLE|STAGGER|GOTHIT/);
}
type Swing = {
  attackId: number | null;
  start: number;
  target: string;
  hp: number;
  evading: boolean;
  active: boolean;
  name: string | null | undefined;
};

// Damage is authoritative only when the bridge witnessed it. A missed swing
// is an inference and requires continuous visibility of both participants.
export class CombatEvents {
  private swings = new Map<string, Swing>();
  private previous = new Map<string, Partial<Motion>>();
  private tick = -1;
  private derived: CombatEvent[] = [];
  reset() {
    this.swings.clear();
    this.previous.clear();
    this.tick = -1;
    this.derived = [];
  }
  record(view: Observation) {
    if (!view.events || !view.hero) return [];
    const events = view.events;
    const now = Date.now();
    const actors = new Map<string, Partial<Motion>>([['hero', view.hero]]);
    for (const n of view.nearby) if (n.type === 'npc' && n.visible) actors.set(n.id, n);
    if (view.tick < this.tick) this.reset();
    if (this.tick < 0 || view.tick - this.tick > 8) {
      this.swings.clear();
      this.previous.clear();
    }
    const emit = (
      type: CombatEvent['type'],
      source: string | null,
      target: string,
      hpBefore: number,
      hpAfter: number,
      attackId: number | null = null,
    ) => {
      this.derived.push({
        id: 'observed:' + view.tick + ':' + type + ':' + source + ':' + target,
        timestamp: now,
        attackId,
        tick: view.tick,
        type,
        source,
        target,
        hpBefore,
        hpAfter,
        evidence: type === 'stagger' ? 'animation' : 'inferred',
      });
    };
    for (const [id, m] of actors) {
      const prev = this.previous.get(id);
      if (stagger(m) && prev && !stagger(prev) && m.hp !== undefined && view.tick > this.tick) {
        const hits = events.filter((e) => e.target === id && view.tick - e.tick <= 4);
        const hit = hits.filter((e) => e.type === 'hit');
        if (!hits.some((e) => e.type === 'stagger'))
          emit(
            'stagger',
            hit.length === 1 ? hit[0]!.source : null,
            id,
            hit.at(-1)?.hpBefore ?? prev.hp ?? m.hp,
            m.hp,
            hit.length === 1 ? hit[0]!.attackId : null,
          );
      }
      const target = id === 'hero' ? view.focus : m.target;
      const victim = target ? actors.get(target) : undefined;
      const ongoing = this.swings.get(id);
      if (ongoing) {
        const defender = actors.get(ongoing.target);
        if (
          ongoing.attackId !== (m.attackId ?? null) ||
          !defender ||
          !m.hp ||
          !defender.hp ||
          defender.hp !== ongoing.hp ||
          events.some(
            (e) => e.tick >= ongoing.start && (e.source === id || e.target === ongoing.target),
          )
        ) {
          this.swings.delete(id);
        } else if (m.phase === 'recovery' && ongoing.name === m.animation) {
          if (ongoing.active)
            emit(
              ongoing.evading ? 'dodge' : 'miss',
              id,
              ongoing.target,
              ongoing.hp,
              defender.hp,
              ongoing.attackId,
            );
          this.swings.delete(id);
        } else if (!m.phase || m.animation !== ongoing.name || target !== ongoing.target)
          this.swings.delete(id);
        else if (m.phase === 'active') {
          ongoing.active = true;
          ongoing.evading ||= !!playing(defender, /DODGE|JUMPB|JUMPL|JUMPR|EVADE/);
        }
      }
      if (
        m.phase === 'wind-up' &&
        (prev?.phase !== 'wind-up' ||
          prev.animation !== m.animation ||
          prev.attackId !== m.attackId) &&
        !events.some(
          (e) =>
            e.source === id &&
            (e.tick === view.tick || (m.attackId != null && e.attackId === m.attackId)),
        ) &&
        target &&
        victim?.hp &&
        !this.swings.has(id) &&
        !/BOW|SHOOT|MAGIC/i.test(m.animation ?? '')
      )
        this.swings.set(id, {
          start: view.tick,
          attackId: m.attackId ?? null,
          target,
          hp: victim.hp,
          evading: false,
          active: false,
          name: m.animation,
        });
    }
    for (const id of this.swings.keys()) if (!actors.has(id)) this.swings.delete(id);
    this.previous = actors;
    this.tick = view.tick;
    this.derived = this.derived.filter((e) => view.tick - e.tick <= 240).slice(-32);
    return [...events, ...this.derived].sort((a, b) => a.tick - b.tick);
  }
}

// Match a new channel or a restarted frame counter, never a fading predecessor.
export class ActionMotion {
  private readonly before: GameState;
  private readonly match: RegExp;
  private name: string | null = null;
  private tick: number | null = null;
  private position: number[];
  constructor(command: string, s: GameState) {
    this.before = s;
    this.position = [s.hero.x, s.hero.y, s.hero.z];
    this.match = /^attack/i.test(command)
      ? /ATTACK|SHOOT|BITE/
      : /^block/i.test(command)
        ? /PARADE|BLOCK|DEFEND/
        : /^(move back|backstep)/i.test(command)
          ? /JUMPB|BACK|RUNB|WALKB|DODGE/
          : /^turn/i.test(command)
            ? /TURN/
            : /RUN|WALK|JUMP|STRAFE/;
  }
  observe(s: GameState) {
    this.position = [s.hero.x, s.hero.y, s.hero.z];
    if (this.name) return;
    const match = s.hero.animations.find(
      (a) =>
        !a.isFadingOut &&
        this.match.test(a.name) &&
        !this.before.hero.animations.some(
          (b) =>
            !b.isFadingOut && b.name === a.name && b.layer === a.layer && a.frame + 0.01 >= b.frame,
        ),
    );
    if (match) {
      this.name = match.name;
      this.tick = s.frame;
    }
  }
  get details() {
    const { x, y, z } = this.before.hero;
    return {
      animationTriggered: !!this.name,
      animation: this.name,
      animationTick: this.tick,
      positionBefore: [x, y, z],
      positionAfter: this.position,
    };
  }
}
