/** Mod-reported fixture preparation, never independent gameplay proof. */
export interface TestFixtureReceipt {
  /** Native ABI revision. */
  readonly schema: 1;
  /** Exact opted-in provider name. */
  readonly fixture: string;
  /** Accepted means provider acknowledged its existing action; verify separately. */
  readonly status: 'accepted' | 'rejected' | 'unsupported' | 'unconfirmed';
  /** Actual world generation after invocation. */
  readonly generation: number;
  /** Actual frame after the single armed render. */
  readonly frame: number;
  /** Provider acknowledgment cannot prove the action's effect. */
  readonly proof: false;
}

export function fixtureName(name: string) {
  if (typeof name !== 'string' || !/^[a-z0-9-]{1,64}$/.test(name))
    throw Error('Invalid fixture name');
  return name;
}

export function fixtureReceipt(
  raw: unknown,
  name: string,
  generation: number,
  frame: number,
): TestFixtureReceipt {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid fixture receipt');
  const r = raw as Partial<TestFixtureReceipt>;
  if (
    r.schema !== 1 ||
    r.fixture !== name ||
    !['accepted', 'rejected', 'unsupported', 'unconfirmed'].includes(r.status ?? '') ||
    r.proof !== false ||
    r.generation !== generation ||
    r.frame !== frame
  )
    throw Error('Mismatched fixture receipt');
  return { schema: 1, fixture: name, status: r.status!, generation, frame, proof: false };
}
