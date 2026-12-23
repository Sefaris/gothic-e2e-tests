import { existsSync } from 'node:fs';
import { locate } from './locate.ts';

/** Resolved game edition. g1 selects Gothic I Classic and g2 selects Gothic II Night of the Raven. */
export type Engine = 'g1' | 'g2';
/** Choose an edition or detect it from System. Auto prefers Gothic II when both executables exist. */
export type EngineSetting = Engine | 'auto';

const engines = { g1: 'Gothic.exe', g2: 'Gothic2.exe' } as const satisfies Record<Engine, string>;

export function executable(system: string, engine: Engine) {
  if (engine === 'g1' && existsSync(locate(system, 'GothicMod.exe'))) return 'GothicMod.exe';
  return engines[engine];
}

export function resolveEngine(system: string, setting: EngineSetting = 'auto'): Engine {
  if (setting !== 'auto') return setting;
  return existsSync(locate(system, executable(system, 'g1'))) &&
    !existsSync(locate(system, engines.g2))
    ? 'g1'
    : 'g2';
}
