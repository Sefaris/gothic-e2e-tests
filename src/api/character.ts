import type { Character, CharacterAnimation, Direction, GameState } from './types.ts';

function direction(value: Direction | null = null) {
  if (value !== null && ![value.x, value.y, value.z].every(Number.isFinite))
    throw Error('Invalid direction in game state');
  return value;
}

function validAnimation(value: CharacterAnimation) {
  return (
    value &&
    typeof value.name === 'string' &&
    Number.isSafeInteger(value.layer) &&
    Number.isFinite(value.frame) &&
    (value.isFadingOut === undefined || typeof value.isFadingOut === 'boolean') &&
    Number.isSafeInteger(value.frameCount) &&
    value.frameCount >= 0
  );
}

function integer(value: number | null = null) {
  if (value !== null && !Number.isSafeInteger(value)) throw Error('Invalid character statistic');
  return value;
}

function item(value: string | null = null) {
  if (value !== null && typeof value !== 'string') throw Error('Invalid equipped item');
  return value;
}

export function itemSlots(slots: unknown = {}) {
  if (
    !slots ||
    typeof slots !== 'object' ||
    Array.isArray(slots) ||
    Object.values(slots).some((value) => value !== null && typeof value !== 'string')
  )
    throw Error('Invalid character slots');
  return slots as Readonly<Record<string, string | null>>;
}

// Protocol 1 bridges predating these fields omit them entirely.
export function character<
  T extends Character & Partial<Pick<GameState['hero'], 'weaponState' | 'belt'>>,
>(actor: T): T {
  if (!actor || typeof actor !== 'object' || Array.isArray(actor)) throw Error('Invalid character');
  const { animations = [], hitChance = [] } = actor;
  if (!Array.isArray(hitChance) || !hitChance.every(Number.isSafeInteger))
    throw Error('Invalid character hitChance');
  if (!Array.isArray(animations) || !animations.every(validAnimation))
    throw Error('Invalid character animations');
  return {
    ...actor,
    ...('weaponState' in actor &&
      actor.weaponState !== undefined && {
        weaponState: weapons(actor.weaponState),
      }),
    ...('belt' in actor && { belt: item(actor.belt) }),
    animations: animations.map((value) => ({ ...value, isFadingOut: value.isFadingOut ?? null })),
    hitChance,
    head: item(actor.head),
    faceTex: integer(actor.faceTex),
    bodyTex: integer(actor.bodyTex),
    slots: itemSlots(actor.slots),
    direction: direction(actor.direction),
    dexterity: integer(actor.dexterity),
    twoHanded: integer(actor.twoHanded),
    bow: integer(actor.bow),
    crossbow: integer(actor.crossbow),
  };
}

function weapons(value: GameState['hero']['weaponState']) {
  if (!value || !['sheathed', 'fist', 'melee', 'ranged', 'spell', 'unknown'].includes(value.mode))
    throw Error('Invalid weapon state');
  return {
    mode: value.mode,
    equippedMelee: item(value.equippedMelee),
    equippedRanged: item(value.equippedRanged),
    drawn: item(value.drawn),
  };
}

export function gameplay(state: GameState): GameState {
  const { hero } = state;
  const characterScreenOpen = state.characterScreenOpen ?? null;
  if (characterScreenOpen !== null && typeof characterScreenOpen !== 'boolean')
    throw Error('Invalid character screen state');
  return {
    ...state,
    characterScreenOpen,
    cameraDirection: direction(state.cameraDirection),
    hero: hero && {
      ...character(hero),
      ranged: item(hero.ranged),
      leftHand: item(hero.leftHand),
      rightHand: item(hero.rightHand),
      weaponMode: integer(hero.weaponMode),
    },
  };
}
