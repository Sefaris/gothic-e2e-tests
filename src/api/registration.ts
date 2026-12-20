import { isAsyncFunction } from 'node:util/types';
import type { Group, Hook, Hooks, Spec, SuiteContext, TestContext } from './types.ts';

function createHooks(): Hooks {
  return { beforeAll: [], afterAll: [], beforeEach: [], afterEach: [] };
}

/** Active file registrations. Discovery drains these into the suite in declaration order. */
export const cases: Spec[] = [];
/** Root hooks for the current spec file. Nested groups have independent hook lists. */
export const hooks = createHooks();
const path: Group[] = [];
const scope = () => path.at(-1)?.hooks ?? hooks;

/** Run once before the selected tests in this scope. Receives suite metadata without a game session. */
export function beforeAll(fn: Hook<SuiteContext>): void {
  scope().beforeAll.push(fn);
}
/** Release scope resources after the last selected test, including when setup fails. */
export function afterAll(fn: Hook<SuiteContext>): void {
  scope().afterAll.push(fn);
}
/** Prepare each test from outer scope to inner scope. A common use is `await game.load()`. */
export function beforeEach(fn: Hook<TestContext>): void {
  scope().beforeEach.push(fn);
}
/** Clean up each test from inner scope to outer scope while its game is still available. */
export function afterEach(fn: Hook<TestContext>): void {
  scope().afterEach.push(fn);
}

/** Register a group synchronously. Nested titles become part of the full Studio and --grep name. */
export function describe(title: string, define: () => void): void {
  if (!title.trim() || typeof define !== 'function' || isAsyncFunction(define))
    throw TypeError('describe needs a title and a synchronous callback');
  const start = cases.length;
  path.push({ title, hooks: createHooks() });
  try {
    const result: unknown = define();
    if (result && typeof result === 'object' && 'then' in result)
      throw TypeError('describe callbacks must be synchronous');
  } catch (error) {
    cases.length = start;
    throw error;
  } finally {
    path.pop();
  }
}

function register(title: string, fn: Hook<TestContext>): void {
  const name = [...path.map((group) => group.title), title].join(' › ');
  if (!title.trim() || typeof fn !== 'function' || cases.some((t) => t.name === name))
    throw Error('Each test needs a unique title within its group and a function');
  cases.push({ name, title, groups: [...path], fn, location: new Error().stack ?? '' });
}

/** Register one scenario. The callback receives a fresh game wrapper, mocks and suite metadata. */
export const test = Object.assign(register, {
  describe,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
});
/** Alias for {@link test} with the same typed context and lifecycle hooks. */
export const it = test;
