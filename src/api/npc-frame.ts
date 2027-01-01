import { character } from './character.ts';
import { identifier } from './arguments.ts';
import type { GameState, Request } from './types.ts';

/** Native hello for this transport. Features require an explicit supported schema. */
export interface BridgeInfo {
  /** Protocol negotiated with GothicTest. */
  readonly protocol: 1;
  /** DLL product version reported at runtime, null for older or invalid hellos. */
  readonly bridgeVersion: string | null;
  /** Atomic classic observation schema, null if unavailable. */
  readonly npcFrame: 1 | null;
  /** Visible NPC equipment schema, null if unavailable. */
  readonly appearance: 1 | null;
  /** Explicitly opted-in test fixture ABI, absent on ordinary sessions. */
  readonly testFixture?: 1;
  /** Public runner-generated process identity, independent of the private pipe name. */
  readonly sessionId: string;
}

/** One occupied or transitioning interactive world object confirmed by both actors. */
export interface ObservedMob {
  /** Opaque runtime identity within this session and generation. */
  readonly runtimeId: string;
  /** Native object name, null for an unnamed object. */
  readonly vobName: string | null;
  /** Current engine visual if available. */
  readonly visual: string | null;
  /** Whether the engine counts at least one current user. */
  readonly occupied: boolean;
  /** Raw interaction state. */
  readonly state: number;
  /** Target state. A difference indicates a transition. */
  readonly targetState: number;
}

/** A matching NPC, including duplicate spawns of the same script instance. */
export interface ObservedNpc {
  /** Requested Daedalus symbol. */
  readonly instance: string;
  /** Parser instance index, independent of C_NPC.id. */
  readonly instanceId: number;
  /** Script C_NPC.id, which can be shared by multiple actors. */
  readonly npcId: number;
  /** Opaque actor identity, null for an inactive actor. */
  readonly runtimeId: string | null;
  /** Valid current AI state's engine name, null when unavailable. */
  readonly aiState: string | null;
  /** Unknown for inactive actors and unconfirmed links. */
  readonly mobUse: 'none' | 'unknown' | 'using';
  /** Current reciprocal interaction only. */
  readonly actualMob: ObservedMob | null;
  /** Same-frame test statistics, animation channels and equipment. */
  readonly character: GameState['hero'];
}

/** One synchronous classic test read. Reacquire actors on every generation change. */
export interface NpcFrame {
  /** Native reply schema. */
  readonly schema: 1;
  /** Runner session from the negotiated bridge. */
  readonly sessionId: string;
  /** Native epoch, including same-world reloads. */
  readonly stateGeneration: number;
  /** Current world name. */
  readonly world: string;
  /** Simulation frame shared by all rows. */
  readonly frame: number;
  /** Zero or more matches for each symbol in request order. */
  readonly npcs: readonly ObservedNpc[];
}

function named(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function optional(value: unknown) {
  return value === null || named(value);
}
function validMob(mob: ObservedMob | null) {
  return (
    mob &&
    named(mob.runtimeId) &&
    /^(mob|gate):[1-9]\d*$/.test(mob.runtimeId) &&
    optional(mob.vobName) &&
    optional(mob.visual) &&
    typeof mob.occupied === 'boolean' &&
    Number.isSafeInteger(mob.state) &&
    Number.isSafeInteger(mob.targetState)
  );
}

export async function readNpcFrame(
  request: Request,
  bridge: BridgeInfo | undefined,
  names: readonly string[],
): Promise<NpcFrame> {
  if (bridge?.npcFrame !== 1 || !named(bridge.sessionId))
    throw Error('Classic test requires GothicTest.dll with npcFrame schema 1');
  const keys = names.map(identifier);
  const command = 'npcframe ' + keys.join(' ');
  if (!keys.length || new Set(keys).size !== keys.length || command.length > 128)
    throw Error('Expected distinct NPC instances within one 128-byte command');
  const sample = (await request(command)) as Omit<NpcFrame, 'sessionId'>;
  if (
    sample?.schema !== 1 ||
    !Number.isSafeInteger(sample.stateGeneration) ||
    sample.stateGeneration <= 0 ||
    !Number.isSafeInteger(sample.frame) ||
    sample.frame < 0 ||
    !named(sample.world) ||
    !Array.isArray(sample.npcs)
  )
    throw Error('Invalid NPC frame');
  const seen = new Set<string>();
  const npcs = sample.npcs.map((row: ObservedNpc) => {
    const id = row?.runtimeId;
    const actor = row?.character;
    if (
      !row ||
      !keys.includes(row.instance) ||
      !Number.isSafeInteger(row.instanceId) ||
      row.instanceId < 0 ||
      !Number.isSafeInteger(row.npcId) ||
      !optional(row.aiState) ||
      !['none', 'unknown', 'using'].includes(row.mobUse) ||
      (row.mobUse === 'using' ? !validMob(row.actualMob) : row.actualMob !== null) ||
      typeof actor?.active !== 'boolean' ||
      !Number.isSafeInteger(actor.bodyState) ||
      !Number.isSafeInteger(actor.weaponMode) ||
      !actor.weaponState ||
      !optional(actor.belt) ||
      ![actor.armor, actor.melee, actor.ranged, actor.leftHand, actor.rightHand].every(optional) ||
      (actor.active
        ? !named(id) || !/^(hero|npc:[1-9]\d*)$/.test(id) || seen.has(id)
        : id !== null || row.aiState !== null || row.mobUse !== 'unknown')
    )
      throw Error('Invalid NPC observation');
    if (id) seen.add(id);
    return { ...row, character: character(actor) };
  });
  return { ...sample, sessionId: bridge.sessionId, npcs };
}
