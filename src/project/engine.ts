import { existsSync } from 'node:fs';
import { join } from 'node:path';

const engines = { g1: 'Gothic.exe', g2: 'Gothic2.exe' } as const;
export type Engine = keyof typeof engines;
export type EngineSetting = Engine | 'auto';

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
