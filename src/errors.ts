export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function describe(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

export function hasFlag(error: unknown, key: 'busy' | 'startupExit'): boolean {
  return error instanceof Error && Reflect.get(error, key) === true;
}
