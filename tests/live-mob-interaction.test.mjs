import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readHeroMob,
  assertMobSave,
  releaseHeroMob,
  mobBodyBlocked,
} from '../src/live/mob-interaction.ts';
import { Decisions } from '../src/live/decisions.ts';
import { fairCommand } from '../src/live/fair.ts';
const active = {
  stateGeneration: 7,
  tick: 10,
  world: 'NEWWORLD',
  bodyState: 16,
  standing: false,
  status: 'active',
  pointerPresent: true,
  owner: 'hero',
  mobId: 'mob:2',
  occupied: true,
  state: 1,
  targetState: 1,
  releaseRequested: false,
  releaseSupported: true,
  baseDownAnimationAvailable: true,
  mobReleaseTraceSupported: true,
  logicalDownReads: 10,
  logicalDownFrames: 5,
  logicalDownSeconds: 0.1,
};
const transition = { ...active, status: 'transition', targetState: 0, releaseRequested: true };
const idle = {
  ...active,
  bodyState: 0,
  status: 'idle',
  pointerPresent: false,
  owner: null,
  mobId: null,
  occupied: null,
  state: null,
  targetState: null,
  releaseRequested: false,
  standing: true,
};
function driver(samples, safe = true) {
  const calls = [];
  let i = 0,
    time = 0;
  return {
    calls,
    driver: {
      sample: async () => samples[Math.min(i++, samples.length - 1)],
      safe: async () => safe,
      now: () => time,
      wait: async (ms) => {
        time += ms;
      },
      press: async () => {
        calls.push('bound-back-down');
      },
      advance: async () => {
        calls.push('frame');
      },
      release: async () => {
        calls.push('release-receipt');
      },
    },
  };
}
test('native owned MOB sampling is scoped; fair and unavailable old bridge remain denied', async () => {
  const raw = { frame: 10, stateGeneration: 7, world: 'NEWWORLD' };
  assert.equal(
    (
      await readHeroMob(async (cmd) => {
        assert.equal(cmd, 'sense mobstate');
        return active;
      }, raw)
    ).mobId,
    'mob:2',
  );
  await assert.rejects(
    readHeroMob(async () => ({ ...active, stateGeneration: 8 }), raw),
    /stale/,
  );
  await assert.rejects(
    readHeroMob(async () => ({ ...active, owner: null }), raw),
    /Invalid/,
  );
  await assert.rejects(
    readHeroMob(async () => {
      throw Error('Unknown live query');
    }, raw),
  );
  assert.throws(() => fairCommand(['mob', 'state']), /assisted/);
  assert.throws(() => fairCommand(['mob', 'release', 'mob:2', 'generation=7']), /assisted/);
});
test('ordinary scoped bound back stops at witnessed transition; proof requires pointer-null standing', async () => {
  const a = driver([active, transition, idle]);
  const r = await releaseHeroMob(a.driver, 'mob:2', 7);
  assert.equal(r.proof, true);
  assert.equal(r.status, 'released');
  assert.deepEqual(a.calls, ['bound-back-down', 'release-receipt']);
  const b = driver([active, transition, transition]);
  const q = await releaseHeroMob(b.driver, 'mob:2', 7);
  assert.equal(q.proof, false);
  assert.equal(q.status, 'pending');
  assert.deepEqual(b.calls, ['bound-back-down', 'release-receipt']);
  const c = driver([transition]);
  const z = await releaseHeroMob(c.driver, 'mob:2', 7);
  assert.equal(z.inputReleased, null);
  assert.deepEqual(c.calls, []);
});
test('bounded timeout, wrong owner, stale sample, G1 and unsafe state do not force release', async () => {
  const a = driver([active]);
  const r = await releaseHeroMob(a.driver, 'mob:2', 7);
  assert.equal(r.status, 'timeout');
  assert.equal(r.proof, false);
  assert.equal(a.calls.filter((c) => c === 'frame').length, 19);
  assert.equal(r.diagnostics.elapsedMs, 500);
  assert.equal(r.diagnostics.logicalCheckObserved, false);
  assert.equal(a.calls.at(-1), 'release-receipt');
  for (const row of [
    { ...active, mobId: 'mob:3' },
    { ...active, stateGeneration: 8 },
    { ...active, occupied: false },
    { ...active, releaseSupported: false },
    { ...active, logicalDownReads: undefined },
    { ...active, baseDownAnimationAvailable: false },
    { ...active, mobReleaseTraceSupported: false },
    { ...active, mobReleaseTraceSupported: undefined },
  ]) {
    const x = driver([row]);
    await assert.rejects(releaseHeroMob(x.driver, 'mob:2', 7));
    assert.deepEqual(x.calls, []);
  }
  const u = driver([active], false);
  await assert.rejects(releaseHeroMob(u.driver, 'mob:2', 7), /safe/);
  assert.deepEqual(u.calls, []);
  const s = driver([active, { ...active, stateGeneration: 8 }]);
  await assert.rejects(releaseHeroMob(s.driver, 'mob:2', 7), /identity/);
  assert.equal(s.calls.at(-1), 'release-receipt');
});
test('MOB active/pending denies actual checkpoint entry before mutation; true idle can proceed', async () => {
  for (const bodyState of [11, 12, 15, 16, 16 | 32]) {
    assert.equal(mobBodyBlocked(bodyState), true);
    const d = new Decisions();
    let calls = 0;
    await assert.rejects(
      d.checkpoint(
        'save',
        1,
        () => ({ hero: { hp: 40, bodyState } }),
        async () => {
          calls++;
        },
        async () => {
          calls++;
        },
      ),
      /MOB/,
    );
    assert.equal(calls, 0);
  }
  for (const s of [
    active,
    transition,
    { ...idle, status: 'transition', bodyState: 16, standing: false },
    { ...idle, status: 'unknown', pointerPresent: true },
  ])
    assert.throws(() => assertMobSave(s), /MOB/);
  assert.doesNotThrow(() => assertMobSave(idle));
  for (const modal of ['inventoryOpen', 'dialog', 'menuOpen']) {
    const d = new Decisions();
    let calls = 0;
    await assert.rejects(
      d.checkpoint(
        'save',
        1,
        () => ({ [modal]: true, hero: { hp: 40, bodyState: 0 } }),
        async () => {
          calls++;
        },
        async () => {
          calls++;
        },
      ),
      /outside menus/,
    );
    assert.equal(calls, 0);
  }
});

import { LiveControl } from '../src/live/control.ts';
test('actual assisted dispatch rejects save before ordinary release and confirms save after standing', async () => {
  const commands = [];
  let mob = active;
  let held = false;
  const state = {
    frame: 1,
    stateGeneration: 7,
    world: 'NEWWORLD',
    hero: {
      hp: 40,
      x: 0,
      y: 0,
      z: 0,
      guild: 0,
      xp: 25,
      level: 0,
      animations: [],
      weaponMode: 0,
      bodyState: 16,
    },
  };
  const request = async (c) => {
    commands.push(c);
    if (c === 'sense mobstate') return { ...mob, tick: state.frame };
    if (c === 'sense journal all') return [];
    if (c === 'releasekeys') {
      if (held) {
        held = false;
        mob = idle;
        state.hero.bodyState = 0;
      }
      return true;
    }
    if (c === 'keydown ACTION_BACK') {
      held = true;
      mob = transition;
    }
    if (c === 'sense checkpoint 1')
      state.savedSlot = { slot: 1, occupied: true, consistent: true, revision: 'mock-revision' };
    return { ...state, hero: { ...state.hero }, frame: ++state.frame };
  };
  const control = new LiveControl(
    {
      policy: 'assisted',
      maneuvers: true,
      mobInteraction: true,
      saveSlots: true,
      gameActions: true,
    },
    request,
    '.',
    [],
  );
  control.watch = async () => ({ safe: true }); // synthetic safe encounter, exercise actual dispatch and native command ordering
  await control.frame('state');
  await assert.rejects(control.execute('checkpoint save 1'), /MOB/);
  assert.equal(commands.filter((c) => c.startsWith('sense checkpoint')).length, 0);
  const result = await control.execute('mob release mob:2 generation=7');
  assert.equal(result.proof, true);
  assert.equal(result.inputReleased, true);
  assert.equal(commands.filter((c) => c === 'keydown ACTION_BACK').length, 1);
  assert.equal(commands.filter((c) => c === 'advance 1').length, 0);
  // The next real observation proves that the ordinary release animation ended.
  await control.frame('state');
  const saved = await control.execute('checkpoint save 1');
  assert.equal(commands.filter((c) => c === 'sense checkpoint 1').length, 1);
  assert.ok(saved);
});

test('paced hold preserves the normal input and reports actual observed down reads', async () => {
  const observed = {
    ...active,
    logicalDownReads: 11,
    logicalDownFrames: 6,
    logicalDownSeconds: 0.125,
  };
  const ended = { ...idle, logicalDownReads: 11, logicalDownFrames: 6, logicalDownSeconds: 0.125 };
  const a = driver([
    active,
    active,
    active,
    observed,
    { ...observed, status: 'transition', releaseRequested: true },
    ended,
  ]);
  const r = await releaseHeroMob(a.driver, 'mob:2', 7);
  assert.equal(r.status, 'released');
  assert.equal(r.diagnostics.reads, 1);
  assert.equal(r.diagnostics.frames, 1);
  assert.equal(r.diagnostics.logicalCheckObserved, true);
  assert.equal(a.calls.filter((c) => c === 'bound-back-down').length, 1);
  assert.equal(a.calls.at(-1), 'release-receipt');
  assert.ok(r.diagnostics.elapsedMs >= 25);
});

test('new danger during the paced wait releases before another render; no retry', async () => {
  const a = driver([active]);
  let safetyChecks = 0;
  a.driver.safe = async () => ++safetyChecks < 3;
  const result = await releaseHeroMob(a.driver, 'mob:2', 7);
  assert.equal(result.status, 'blocked');
  assert.equal(result.proof, false);
  assert.deepEqual(a.calls, ['bound-back-down', 'release-receipt']);
  assert.equal(result.diagnostics.advances, 0);
  const b = driver([active]);
  b.driver.press = async () => {
    throw Error('mock transport failure');
  };
  await assert.rejects(releaseHeroMob(b.driver, 'mob:2', 7), /transport/);
  assert.deepEqual(b.calls, ['release-receipt']);
});
