import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Resolved game edition. g1 selects Gothic I Classic and g2 selects Gothic II Night of the Raven. */
export type Engine = 'g1' | 'g2';
/** Choose an edition or detect it from System. Auto prefers Gothic II when both executables exist. */
export type EngineSetting = Engine | 'auto';

const engines = { g1: 'Gothic.exe', g2: 'Gothic2.exe' } as const satisfies Record<Engine, string>;

export function executable(system: string, engine: Engine) {
  if (engine === 'g1' && existsSync(join(system, 'GothicMod.exe'))) return 'GothicMod.exe';
  return engines[engine];
}

export function resolveEngine(system: string, setting: EngineSetting = 'auto'): Engine {
  if (setting !== 'auto') return setting;
  return existsSync(join(system, executable(system, 'g1'))) && !existsSync(join(system, engines.g2))
    ? 'g1'
    : 'g2';
}
