import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inflateSync } from 'node:zlib';
import { Connection } from '../src/transport/connection.ts';
import { shutdown, ShutdownError } from '../src/transport/shutdown.ts';
import { launch, waitForGame } from '../src/transport/launcher.ts';
import {
  expect,
  Game,
  keyboardKeys,
  hooks,
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
} from '../src/index.ts';
import { Debugger } from '../src/execution/debugger.ts';
import { execute, runSuite } from '../src/execution/suite.ts';
import { saveReport, serve } from '../src/studio/server.ts';
import { png } from '../src/transport/png.ts';
import { Studio } from '../src/studio/controller.ts';
import { discover } from '../src/execution/discovery.ts';
import { initProject } from '../src/project/init.ts';
import { executable, resolveEngine } from '../src/project/engine.ts';
import { gameOptions, validate, standard } from '../src/project/settings.ts';
import { unlockBackground } from '../src/transport/renderer.ts';

const shot = png({ width: 1, height: 1 }, Buffer.from([1, 2, 3, 0]));
const logger = { log() {}, warn() {}, error() {} };

function mock() {
  let frame = 0;
  const calls = [];
  return {
    calls,
    close: async () => calls.push('close'),
    async request(cmd) {
      calls.push(cmd);
      if (cmd === 'shot') return shot;
      if (cmd === 'npc HERO') return [{ hp: 100 }];
      if (cmd === 'global CHAPTER') return 2;
      if (cmd === 'item GOLD') return 11;
      if (cmd === 'advance 1') ++frame;
      return { world: 'EXAMPLE', frame, hero: { hp: frame }, hud: ['OK'] };
    },
  };
}

test('engine discovery prefers the mod executable for Classic and respects an explicit edition', async (t) => {
  const system = await mkdtemp(join(tmpdir(), 'gothic-system-'));
  t.after(() => rm(system, { recursive: true, force: true }));
  await writeFile(join(system, 'GothicMod.exe'), '');
  assert.equal(resolveEngine(system), 'g1');
  assert.equal(executable(system, 'g1'), 'GothicMod.exe');
  await writeFile(join(system, 'Gothic.exe'), '');
  assert.equal(executable(system, 'g1'), 'GothicMod.exe');
  await writeFile(join(system, 'Gothic2.exe'), '');
  assert.equal(resolveEngine(system), 'g2');
  assert.equal(executable(system, 'g2'), 'Gothic2.exe');
  assert.equal(resolveEngine(system, 'g1'), 'g1');
  await rm(join(system, 'GothicMod.exe'));
  assert.equal(executable(system, 'g1'), 'Gothic.exe');
  assert.throws(() => validate({ engine: 'g3' }));
});

test('keyboard combinations share one command, one hold and one release', async () => {
  const session = mock();
  const game = new Game(session.request, (_, perform) => perform());
  await game.load(1);
  const state = await game.keyboard.press(['Ctrl', 'Up'], { frames: 6 });
  assert.equal(game.current, state);
  await game.press(['SHIFT', 'W', 'LEFT']);
  await game.press(['Tab']);
  await game.keyboard.press('Up', { frames: 300 });
  for (const invalid of [
    [],
    ['Ctrl', 'CTRL'],
    ['Up', 'A+B'],
    ['NotAKey'],
    ['Ctrl', null],
    Array(2),
    'Ctrl+Up',
  ])
    assert.throws(() => game.press(invalid));
  assert.throws(() => game.press(['Ctrl', 'Up'], { frames: 0 }), RangeError);
  assert.deepEqual(session.calls, [
    'load 1',
    'key CTRL+UP 6',
    'key SHIFT+W+LEFT 1',
    'key TAB 1',
    'key UP 300',
  ]);
});

test('all physical keys support taps, holds, chords and aliases', async () => {
  const session = mock();
  const game = new Game(session.request, (_, perform) => perform());
  for (const key of keyboardKeys) {
    await game.keyboard.down(key);
    await game.keyboard.up(key);
    await game.keyboard.press(key);
  }
  const taps = session.calls.filter((cmd) => cmd.startsWith('key '));
  assert.equal(new Set(taps).size, 144);
  session.calls.length = 0;
  await game.keyboard.press(['RightCtrl', 'End', 'F']);
  await game.keyboard.down('Numpad0');
  await game.keyboard.up('Numpad0');
  await game.keyboard.type('bMaRvInB');
  assert.deepEqual(session.calls, [
    'key SC_157+SC_207+SC_33 1',
    'keydown SC_82',
    'keyup SC_82',
    ...'BMARVINB'.split('').map((k) => 'key ' + k + ' 1'),
  ]);
  assert.throws(() => game.keyboard.press(['Enter', 'Return']));
  await assert.rejects(game.keyboard.type('bad\nline'));
  await assert.rejects(game.keyboard.type('bad\ud800'));
});

test('editor typing preserves the entire line without pressing gameplay keys', async () => {
  const session = mock();
  const game = new Game(session.request, (_, perform) => perform());
  const line = 'Pokaż zęby. ' + 'ę🙂'.repeat(16);
  await game.keyboard.type(line);
  await game.keyboard.type('ABC', { mode: 'text' });
  await assert.rejects(game.keyboard.type('x', { mode: 'bad' }));
  assert.ok(session.calls.every((cmd) => /^text [a-f0-9]+$/.test(cmd) && cmd.length <= 128));
  assert.equal(
    session.calls.map((cmd) => Buffer.from(cmd.slice(5), 'hex').toString()).join(''),
    line + 'ABC',
  );
});

test('typing in the F2 console appends Unicode text without submitting it', async () => {
  const calls = [];
  let input = '';
  const game = new Game(
    async (command) => {
      calls.push(command);
      if (command.startsWith('type ')) input += Buffer.from(command.slice(5), 'hex').toString();
      return { consoleOpen: true, consoleInput: input };
    },
    (_, perform) => perform(),
  );
  await game.state();
  const text = 'sotf debug Zażółć 42! /?';
  assert.equal((await game.keyboard.type(text)).consoleInput, text);
  assert.ok(
    calls.slice(1).every((command) => /^type [a-f0-9]+$/.test(command) && command.length <= 128),
  );
  await assert.rejects(game.keyboard.type('x'.repeat(256)));
});

test('title equipment uses configured slot names and NEW_GAME switches to gameplay', async () => {
  const scene = {
    world: 'TITLE',
    actor: 'NPC',
    armor: null,
    x: 1,
    y: 2,
    z: 3,
    melee: 'AXE',
    slots: { OTHER: 'SWORD', ZS_SHIELD: 'BUCKLER' },
  };
  const world = { world: 'GAME', hero: { hitChance: [34, 28, 12, 10, 10] } };
  const game = new Game(
    async (command) =>
      command === 'menu open'
        ? { name: 'MAIN', item: 'NEW_GAME', label: 'New game', scene }
        : { name: '', item: null, label: null, started: world },
    (_, perform) => perform(),
  );
  game.menu.mapSlots({ secondSword: 'OTHER' });
  const menu = await game.menu.open();
  assert.deepEqual(menu.scene, { ...scene, secondSword: 'SWORD', shield: 'BUCKLER' });
  const result = await game.menu.press('ENTER');
  assert.equal(game.current, result.started);
  assert.equal(game.current.hero.hitChance[0], 34);
  assert.equal(game.menuState, undefined);
});

test('world readiness requires consecutive rendered frames independently from dxFrame', async () => {
  const ready = [true, false, true, true, true];
  const calls = [];
  const game = new Game(
    async (command) => {
      calls.push(command);
      if (command === 'worldready') return ready.shift() ?? false;
      return { world: 'TEST', dxFrame: true, frame: 5 - ready.length };
    },
    (_, perform) => perform(),
  );
  await assert.rejects(game.waitForWorldReady());
  await game.newGame();
  const state = await game.waitForWorldReady();
  assert.equal(state, game.current);
  assert.equal(calls.filter((c) => c === 'advance 1').length, 4);
  await assert.rejects(game.waitForWorldReady({ timeout: 0 }), /waitForWorldReady/);
});

test('title camera keeps the menu selected and does not create a gameplay state', async () => {
  const calls = [];
  const selection = { name: 'MENU_MAIN', item: 'NEW', label: 'Start' };
  const game = new Game(
    async (command) => {
      calls.push(command);
      return selection;
    },
    (_, run) => run(),
  );
  const position = { x: -100, y: 25, z: 300 },
    target = { x: 100, y: 0, z: 100 };
  await assert.rejects(game.menu.camera.reset(), /open/);
  await game.menu.open();
  assert.throws(() => game.menu.camera.set({ position, target: position }));
  assert.deepEqual(await game.menu.camera.set({ position, target }), selection);
  await game.menu.camera.reset();
  assert.equal(game.current, undefined);
  assert.deepEqual(game.menuState, selection);
  assert.deepEqual(calls, [
    'menu open',
    'menu camera -100 25 300 100 0 100 65',
    'menu camera reset',
  ]);
});

test('photo camera and HUD controls use validated world coordinates', async () => {
  const session = mock();
  const game = new Game(session.request, (_, perform) => perform());
  const position = { x: 1200, y: 180, z: 350 };
  const target = { x: 1500, y: 160, z: 500 };
  assert.throws(() => game.camera.set({ position, target: position }));
  assert.throws(() => game.camera.set({ position, target, fov: Infinity }));
  assert.throws(() => game.camera.set({ position, target: { ...target, z: NaN } }));
  await game.camera.set({ position, target });
  await game.hud.hide();
  await game.camera.reset();
  await game.hud.show();
  assert.deepEqual(session.calls, [
    'camera 1200 180 350 1500 160 500 65',
    'hud hide',
    'camera reset',
    'hud show',
  ]);
});

test('status and console keys are individual events and mode is independent of visibility', async () => {
  const calls = [];
  let state = { game_testmode: 0, consoleOpen: false };
  const game = new Game(
    async (cmd) => {
      calls.push(cmd);
      return state;
    },
    (_, perform) => perform(),
  );
  const initial = await game.newGame();
  state = { ...state, characterScreenOpen: true };
  for (const key of ['b', 'M', 'A', 'R', 'V', 'I', 'N']) await game.keyboard.press(key);
  assert.equal(game.current.characterScreenOpen, true);
  state = { game_testmode: 1, consoleOpen: false, characterScreenOpen: false };
  const enabled = await game.keyboard.press('B');
  state = { game_testmode: 1, consoleOpen: true };
  const visible = await game.keyboard.press('F2');
  assert.equal(initial.testMode, false);
  assert.equal(enabled.testMode, true);
  assert.equal(enabled.consoleOpen, false);
  assert.equal(enabled.characterScreenOpen, false);
  assert.equal(visible.consoleOpen, true);
  assert.equal(visible.game_testmode, 1);
  assert.equal(await game.locator('game_testmode').value(), 1);
  assert.equal(await game.locator('testMode').value(), true);
  assert.equal(await game.locator('consoleOpen').value(), true);
  state = { game_testmode: 0, consoleOpen: false };
  for (const key of ['Escape', 'C', '4', '2', 'C']) await game.keyboard.press(key);
  assert.deepEqual(calls, [
    'newgame',
    ...'BMARVINB'.split('').map((k) => 'key ' + k + ' 1'),
    'key F2 1',
    'state',
    'state',
    'state',
    'key ESCAPE 1',
    'key C 1',
    'key 4 1',
    'key 2 1',
    'key C 1',
  ]);
  assert.equal(game.current.testMode, false);
  assert.equal(game.current.consoleOpen, false);
  state = {};
  const legacy = await game.state();
  assert.equal(legacy.game_testmode, null);
  assert.equal(legacy.characterScreenOpen, null);
  state = { characterScreenOpen: 1 };
  await assert.rejects(game.state(), /Invalid character screen state/);
  assert.equal(legacy.testMode, null);
  assert.equal(legacy.consoleOpen, null);
  state = { game_testmode: '0' };
  await assert.rejects(game.state(), /Invalid game_testmode/);
  state = { consoleOpen: 0 };
  await assert.rejects(game.state(), /Invalid console visibility/);
});

test('held keys and mouse buttons span gameplay commands and use distinct input codes', async () => {
  const session = mock();
  const game = new Game(session.request, (_, perform) => perform());
  await game.newGame();
  await game.keyboard.press('X');
  await game.keyboard.down('Ctrl');
  await game.mouse.down();
  await game.mouse.move(-11, 42);
  await game.keyboard.press('Up', { frames: 3 });
  await game.mouse.up('left');
  await game.mouse.click('middle', { frames: 4 });
  await game.mouse.click('right');
  const released = await game.keyboard.up('CTRL');
  assert.equal(game.current, released);
  assert.throws(() => game.keyboard.down('Shift+W'));
  assert.throws(() => game.keyboard.up('MOUSE_LEFT'));
  assert.throws(() => game.mouse.click('back'));
  assert.throws(() => game.mouse.down('left\nquit'));
  assert.throws(() => game.mouse.click('left', { frames: 301 }), RangeError);
  for (const bad of [Infinity, NaN, 0.1, 32768, -32769]) {
    assert.throws(() => game.mouse.move(0, bad), RangeError);
    assert.throws(() => game.mouse.move(bad, 0), RangeError);
  }
  assert.deepEqual(session.calls, [
    'newgame',
    'key X 1',
    'keydown CTRL',
    'keydown MOUSE_LEFT',
    'mousemove -11 42',
    'key UP 3',
    'keyup MOUSE_LEFT',
    'key MOUSE_MIDDLE 4',
    'key MOUSE_RIGHT 1',
    'keyup CTRL',
  ]);
});

test('gameplay wheel sends one notch at the current pointer without opening a native menu', async () => {
  const session = mock();
  const game = new Game(session.request, (_, perform) => perform());
  await game.newGame();
  await game.mouse.move(90, -45);
  await game.mouse.click();
  const state = await game.mouse.wheel('down');
  assert.equal(state, game.current);
  await game.mouse.wheel('up');
  await game.mouse.click('right');
  for (const invalid of [undefined, 0, 'left', 'WHEELUP', 'up 2', 'down\nquit'])
    assert.throws(() => game.mouse.wheel(invalid), /Expected up or down/);
  assert.deepEqual(session.calls, [
    'newgame',
    'mousemove 90 -45',
    'key MOUSE_LEFT 1',
    'mousewheel DOWN',
    'mousewheel UP',
    'key MOUSE_RIGHT 1',
  ]);
});

test('selecting an inventory instance uses the native cursor and querying it keeps the frame', async () => {
  const calls = [];
  let selected = null;
  const game = new Game(
    async (cmd) => {
      calls.push(cmd);
      if (cmd === 'inventory') return selected;
      if (cmd === 'inventory ITFO_APPLE') selected = 'ITFO_APPLE';
      return { frame: calls.length };
    },
    (_, perform) => perform(),
  );
  await game.newGame();
  assert.equal(await game.inventory.selected(), null);
  const frame = await game.inventory.select('itfo_apple');
  assert.equal(await game.inventory.selected(), 'ITFO_APPLE');
  assert.equal(game.current, frame);
  assert.throws(() => game.inventory.select('SWORD 2'));
  assert.deepEqual(calls, ['newgame', 'inventory', 'inventory ITFO_APPLE', 'inventory']);
  selected = 123;
  await assert.rejects(game.inventory.selected(), /Invalid inventory/);
});

test('hero and NPC snapshots expose native slots, model channels and facing independently of the camera', async () => {
  const actor = {
    head: 'HUM_HEAD_FIGHTER',
    faceTex: 8,
    bodyTex: 4,
    hitChance: [13, 30, 32, 84, 10],
    dexterity: 25,
    twoHanded: 32,
    bow: 84,
    crossbow: 10,
    direction: { x: 0, y: 0, z: 1 },
    slots: { ZS_LEFTHAND: 'BOW', EXTRA_MOUNT: null },
    animations: [
      { name: 'S_RUN', layer: 1, frame: 3.5, frameCount: 20, isFadingOut: true },
      { name: 'T_DRAW', layer: 3, frame: 0, frameCount: 12, isFadingOut: false },
    ],
  };
  const hero = { ...actor, ranged: 'BOW', leftHand: 'BOW', rightHand: 'ARROW', weaponMode: 5 };
  const game = new Game(
    async (cmd) =>
      cmd === 'npc GUARD' ? [actor] : { hero, cameraDirection: { x: 1, y: 0, z: 0 } },
    (_, perform) => perform(),
  );
  assert.deepEqual((await game.newGame()).hero, hero);
  assert.equal(await game.locator('hero.animations.0.frame').value(), 3.5);
  assert.equal(await game.locator('hero.slots.ZS_LEFTHAND').value(), 'BOW');
  assert.equal(await game.locator('cameraDirection.x').value(), 1);
  const [npc] = await game.npc('Guard').value();
  assert.deepEqual(npc, actor);
  assert.equal(npc.slots.EXTRA_MOUNT, null);
  assert.equal(npc.slots.UNKNOWN, undefined);
  assert.equal(await game.npc('Guard').field('0.animations.1.name').value(), 'T_DRAW');
});

test('live hero and NPC dexterity stay separate from a training value in aivar[82]', async () => {
  const aivar = Array(83).fill(0);
  aivar[82] = 29;
  const game = new Game(
    async (cmd) => {
      if (cmd === 'npc GUARD') return [{ dexterity: 41, aivar }];
      return { hero: { dexterity: cmd === 'newgame' ? 29 : 32, aivar } };
    },
    (_, perform) => perform(),
  );
  const before = await game.newGame();
  const after = await game.useItem('ITPO_PERM_DEX');
  assert.equal(before.hero.dexterity, 29);
  assert.equal(after.hero.dexterity, 32);
  assert.equal(await game.locator('hero.dexterity').value(), 32);
  assert.equal(await game.locator('hero.aivar.82').value(), 29);
  assert.equal(await game.npc('Guard').field('0.dexterity').value(), 41);
  assert.equal(await game.npc('Guard').field('0.aivar.82').value(), 29);
});

test('older bridges leave character diagnostics unavailable and malformed channels are rejected', async () => {
  const game = new Game(mock().request, (_, perform) => perform());
  const state = await game.newGame();
  const [npc] = await game.npc('Hero').value();
  for (const actor of [state.hero, npc]) {
    assert.deepEqual(actor.animations, []);
    assert.deepEqual(actor.slots, {});
    assert.equal(actor.direction, null);
    assert.equal(actor.dexterity, null);
  }
  assert.equal(state.hero.weaponMode, null);
  assert.equal(state.cameraDirection, null);
  for (const invalid of [
    { animations: [{ name: 'T_RUN' }] },
    { direction: { x: 1 } },
    { slots: { EXTRA: 2 } },
    { bow: NaN },
    { dexterity: '32' },
  ]) {
    const broken = new Game(
      async (cmd) => (cmd.startsWith('npc ') ? [invalid] : { hero: invalid }),
      (_, perform) => perform(),
    );
    await assert.rejects(broken.newGame(), /Invalid/);
    await assert.rejects(broken.npc('Guard').value(), /Invalid/);
  }
});

test('newGame uses the profile instead of a slot and publishes the initial state', async () => {
  const session = mock();
  const game = new Game(session.request, (_, perform) => perform(), { slot: 7 });
  const first = await game.newGame();
  assert.equal(first.world, 'EXAMPLE');
  assert.equal(game.current, first);
  assert.throws(() => game.load(0));
  await game.load();
  assert.deepEqual(session.calls, ['newgame', 'load 7']);
});

test('saveSlot uses the configured or explicit slot and keeps the current world', async () => {
  const session = mock();
  const game = new Game(session.request, (_, perform) => perform(), { slot: 7 });
  await game.newGame();
  await game.advance();
  const saved = await game.saveSlot();
  assert.equal(saved, game.current);
  assert.equal(saved.frame, 1);
  for (const slot of [0, -1, 21, 1.5, NaN, '2'])
    assert.throws(() => game.saveSlot(slot), RangeError);
  await game.saveSlot(20);
  await game.load(20);
  assert.deepEqual(session.calls, ['newgame', 'advance 1', 'save 7', 'save 20', 'load 20']);
});

test('saveSlot preserves the last snapshot on a rejected write', async () => {
  const session = mock();
  const game = new Game(
    async (command) => {
      if (command === 'save 1') throw Error('Slot contains a non-test save');
      return session.request(command);
    },
    (_, perform) => perform(),
  );
  const first = await game.newGame();
  await assert.rejects(game.saveSlot(), /non-test save/);
  assert.equal(game.current, first);
});

test('a pooled shutdown failure belongs to the old world, not the next title menu', async (t) => {
  const report = { tests: [] };
  const old = mock();
  old.close = async () => {
    throw Error('Abnormal game exit: 255');
  };
  const menu = mock();
  menu.request = async () => ({ name: 'MENU_MAIN', item: null, label: null });
  const sessions = [old, menu];
  await runSuite(
    [
      { name: 'world', id: 1, fn: async ({ game }) => game.newGame() },
      { name: 'title', id: 2, fn: async ({ game }) => game.menu.open() },
    ],
    report,
    { ...(await setup(t)), reuseGame: true, screenshots: 'off', logger },
    async () => sessions.shift(),
  );
  assert.deepEqual(
    report.tests.map((t) => t.status),
    ['shutdownFailed', 'passed'],
  );
  assert.equal(report.tests[0].steps[0].status, 'passed');
  assert.match(report.tests[0].shutdown.error, /255/);
});

test('menu captures and input use a fresh process even after a pooled world', async (t) => {
  const options = await setup(t);
  const sessions = [];
  const report = { tests: [] };
  const specs = [
    async ({ game }) => game.newGame(),
    async ({ game }) => {
      assert.equal((await game.menu.open()).name, 'MENU_MAIN');
      assert.equal((await game.menu.press('down')).item, 'OPTIONS');
      assert.equal((await game.menu.advance(3)).label, 'Opcje');
      await game.screenshot('Title');
      assert.equal(game.current, undefined);
    },
  ];
  await runSuite(
    specs.map((fn, id) => ({ fn, id, name: String(id) })),
    report,
    { ...options, reuseGame: true, screenshots: 'manual', logger },
    async () => {
      const session = mock();
      const original = session.request;
      session.request = async (cmd) => {
        if (!cmd.startsWith('menu ')) return original(cmd);
        session.calls.push(cmd);
        return { name: 'MENU_MAIN', item: 'OPTIONS', label: 'Opcje' };
      };
      sessions.push(session);
      return session;
    },
  );
  assert.deepEqual(
    report.tests.map((t) => t.status),
    ['passed', 'passed'],
  );
  assert.deepEqual(
    sessions.map((s) => s.calls),
    [
      ['newgame', 'close'],
      ['menu open', 'menu DOWN', 'menu advance 3', 'shot', 'close'],
    ],
  );
  assert.ok(report.tests[1].steps.at(-1).image);
  assert.equal(report.tests[1].steps.at(-1).menu.item, 'OPTIONS');
});

test('menu screenshots work without a world on automatic capture and failure', async (t) => {
  for (const screenshots of ['all', 'failure']) {
    const options = await setup(t);
    const session = mock();
    const request = session.request;
    session.request = async (command) =>
      command === 'menu open' ? { name: 'MENU_MAIN', item: null, label: null } : request(command);
    const result = await execute(
      {
        id: 1,
        name: 'title screen',
        async fn({ game }) {
          await game.menu.open();
          if (screenshots === 'failure') throw Error('missing menu item');
        },
      },
      { tests: [] },
      { ...options, screenshots },
      async () => session,
    );
    assert.equal(result.status, screenshots === 'all' ? 'passed' : 'failed');
    assert.equal(result.steps[0].value.name, 'MENU_MAIN');
    assert.equal(result.steps[0].state, undefined);
    assert.equal(result.steps.at(-1).menu.name, 'MENU_MAIN');
    assert.deepEqual(await readFile(join(options.folder, result.steps.at(-1).image)), shot);
  }
});

test('unsupported menu, save and VOB commands explain how to update the bridge', async (t) => {
  const options = await setup(t);
  for (const [command, run, hint] of [
    ['menu open', (game) => game.menu.open(), /menu support/],
    ['menu pause', (game) => game.menu.pause(), /menu support/],
    ['menu escape', (game) => game.menu.escape(), /native Esc menu support/],
    ['menu journal', (game) => game.menu.journal(), /journal navigation/],
    ['mousewheel DOWN', (game) => game.mouse.wheel('down'), /Update GothicTest.dll to 0\.1\.9/],
    [
      'menu WHEELDOWN',
      async (game) => {
        await game.menu.pause();
        await game.menu.press('WHEELDOWN');
      },
      /Update GothicTest.dll for mouse wheel/,
    ],
    [
      'menu RIGHT',
      async (game) => {
        await game.menu.pause();
        await game.menu.press('RIGHT');
      },
      /LEFT\/RIGHT menu support/,
    ],
    ['save 7', (game) => game.saveSlot(7), /saveSlot support/],
    ['vob FLAG', (game) => game.vob('FLAG').value(), /VOB support/],
  ]) {
    const session = mock();
    const request = session.request;
    session.request = async (cmd) => {
      if (cmd === command)
        throw Error(
          command === 'menu RIGHT' || command === 'menu WHEELDOWN'
            ? 'Expected menu open|pause|UP|DOWN|ENTER|ESC|advance FRAMES'
            : 'Unexpected argument',
        );
      if (cmd === 'menu pause') return { name: 'MENU_MAIN', item: null, label: null };
      return request(cmd);
    };
    const result = await execute(
      {
        id: 1,
        name: command,
        async fn({ game }) {
          if (command !== 'menu open') await game.newGame();
          await run(game);
        },
      },
      { tests: [] },
      { ...options, screenshots: 'off' },
      async () => session,
    );
    assert.equal(result.status, 'failed');
    assert.match(result.error, hint);
  }
});

test('pause requires a game and root ESC resumes the existing session', async () => {
  const scene = { world: 'TEST', actor: 'PC_HERO', armor: null, x: 1, y: 2, z: 3 };
  const title = { name: 'MENU_MAIN', item: 'RESUME', label: 'Resume', scene };
  const game = new Game(
    async (cmd) => {
      if (cmd === 'newgame') return { world: 'TEST', frame: 17 };
      if (cmd === 'menu pause') return title;
      if (cmd === 'menu ESC') return { name: '', item: null, label: null };
      throw Error(cmd);
    },
    (_, run) => run(),
  );
  await assert.rejects(game.menu.pause(), /Load/);
  const world = await game.newGame();
  assert.deepEqual(await game.menu.pause(), {
    ...title,
    scene: { ...scene, melee: null, shield: null, secondSword: null, slots: {} },
  });
  await assert.rejects(game.menu.pause(), /already/);
  assert.equal((await game.menu.press('esc')).name, '');
  assert.equal(game.menuState, undefined);
  assert.equal(game.current, world);
  await assert.rejects(game.menu.press('esc'), /open/);
});

test('gameplay Esc preserves the engine decision and captures its selection on a dead hero', async (t) => {
  const options = await setup(t);
  const session = mock();
  const original = session.request;
  const death = {
    name: 'MENU_MAIN',
    item: 'MENUITEM_MAIN_NEWGAME',
    label: 'Nowa gra',
    inGame: false,
  };
  session.request = async (cmd) => {
    if (cmd === 'menu escape') {
      session.calls.push(cmd);
      return death;
    }
    return original(cmd);
  };
  const result = await execute(
    {
      id: 1,
      name: 'native escape',
      async fn({ game }) {
        await assert.rejects(game.menu.escape(), /Load/);
        const state = await game.newGame();
        assert.equal(state.hero.hp, 0);
        assert.deepEqual(await game.menu.escape(), death);
        await assert.rejects(game.menu.escape(), /already/);
        await game.screenshot('After death');
        assert.equal(game.current, state);
      },
    },
    { tests: [] },
    { ...options, screenshots: 'manual' },
    async () => session,
  );
  assert.equal(result.status, 'passed', result.error);
  assert.deepEqual(result.steps.find((step) => step.image)?.menu, death);
  assert.deepEqual(session.calls, ['newgame', 'menu escape', 'shot', 'close']);
});

test('Esc respects a mod-specific mode and rejects missing or invalid mode data', async () => {
  const base = { name: 'MENU_MAIN', item: 'MOD_DEFAULT', label: 'Mod' };
  const responses = [base, { ...base, inGame: 0 }, { ...base, inGame: true }];
  const game = new Game(
    async (cmd) => (cmd === 'newgame' ? { hero: { hp: 0 } } : responses.shift()),
    (_, run) => run(),
  );
  await game.newGame();
  await assert.rejects(game.menu.escape(), /Invalid menu mode/);
  await assert.rejects(game.menu.escape(), /Invalid menu mode/);
  assert.equal(game.menuState, undefined);
  assert.deepEqual(await game.menu.escape(), { ...base, inGame: true });
});

test('menu sends real mouse buttons, motion and wheel events without substituting keyboard shortcuts', async () => {
  const commands = [];
  const title = { name: 'MENU_MAIN', item: 'MAIN_OPTIONS', label: 'Opcje' };
  const options = { name: 'MENU_OPTIONS', item: 'OPT_GAME', label: 'Gra' };
  const game = new Game(
    async (command) => {
      commands.push(command);
      return command === 'menu MOUSE_LEFT' ? options : title;
    },
    (_, perform) => perform(),
  );
  await game.menu.open();
  assert.deepEqual(await game.menu.press('RMB'), title);
  assert.deepEqual(await game.menu.press('LMB'), options);
  assert.deepEqual(await game.menu.press('rmb'), title);
  await game.menu.press('MMB');
  await game.menu.moveMouse(-8, 12);
  await game.menu.press('WHEELDOWN');
  assert.throws(() => game.menu.moveMouse(0, 32768), RangeError);
  assert.throws(() => game.menu.press('RMB 2'));
  assert.deepEqual(commands, [
    'menu open',
    'menu MOUSE_RIGHT',
    'menu MOUSE_LEFT',
    'menu MOUSE_RIGHT',
    'menu MOUSE_MIDDLE',
    'menu mousemove -8 12',
    'menu WHEELDOWN',
  ]);
});

test('every gameplay keyboard name also has a menu event', async () => {
  const calls = new Set();
  const game = new Game(
    async (command) => {
      calls.add(command);
      return { name: 'MENU_MAIN', item: 'MOD_ITEM', label: null };
    },
    (_, perform) => perform(),
  );
  await game.menu.open();
  calls.clear();
  for (const key of keyboardKeys) await game.menu.press(key);
  assert.equal(calls.size, 144);
  for (const command of calls)
    assert.match(command, /^menu (?:SC_\d+|UP|DOWN|LEFT|RIGHT|ENTER|ESC)$/);
});

test('menu routes aliases and physical shortcuts and respects a native close signal', async () => {
  const calls = [];
  const open = { name: 'MENU_MAIN', item: 'MOD_ITEM', label: 'Wybór' };
  const game = new Game(
    async (command) => {
      calls.push(command);
      if (command === 'newgame') return { world: 'WORLD', frame: 1 };
      if (command === 'menu SC_36') return { name: '', item: null, label: null, resumed: true };
      return open;
    },
    (_, perform) => perform(),
  );
  await game.newGame();
  await game.menu.pause();
  for (const key of ['F', 'End', 'PgDn', 'ArrowUp', 'Return', 'J']) await game.menu.press(key);
  assert.equal(game.menuState, undefined);
  assert.deepEqual(calls, [
    'newgame',
    'menu pause',
    'menu SC_33',
    'menu SC_207',
    'menu SC_209',
    'menu UP',
    'menu ENTER',
    'menu SC_36',
  ]);
});

test('one wheel notch sends one menu event and keeps the native selection', async () => {
  const commands = [];
  const replies = ['TOPIC_7', 'TOPIC_8', 'TOPIC_7', 'TOPIC_7'];
  const game = new Game(
    async (cmd) => {
      commands.push(cmd);
      return { name: 'MENU_TOPICS', item: replies.shift(), label: null };
    },
    (_, perform) => perform(),
  );
  assert.throws(() => game.menu.press('MOUSE_WHEELDOWN'), /Unsupported menu key/);
  assert.throws(() => game.menu.press('WHEELDOWN 2'));
  await assert.rejects(game.menu.press('WHEELUP'), /open/);
  assert.equal((await game.menu.open()).item, 'TOPIC_7');
  assert.equal((await game.menu.press('WHEELDOWN')).item, 'TOPIC_8');
  assert.equal((await game.menu.press('wheelup')).item, 'TOPIC_7');
  // An ignored wheel event must never be retried as an arrow.
  assert.equal((await game.menu.press('WHEELUP')).item, 'TOPIC_7');
  assert.equal(game.menuState.item, 'TOPIC_7');
  assert.deepEqual(commands, ['menu open', 'menu WHEELDOWN', 'menu WHEELUP', 'menu WHEELUP']);
});

test('journal selections survive screenshot steps and clear on resume', async (t) => {
  const options = await setup(t);
  const session = mock();
  const request = session.request;
  const tabs = { tab: 'active', focus: 'tabs', count: 0, index: null, title: null, content: null };
  const selected = {
    tab: 'notes',
    focus: 'list',
    count: 2,
    index: 1,
    title: 'Wieża',
    content: 'Wpis\nDrugi',
  };
  session.request = async (command) => {
    if (!command.startsWith('menu ')) return request(command);
    session.calls.push(command);
    if (command === 'menu ESC') return { name: '', item: null, label: null };
    const journal = command === 'menu journal' ? tabs : selected;
    return { name: 'MENU_LOG', item: 'TOPICS', label: 'Dziennik', journal };
  };
  const result = await execute(
    {
      id: 1,
      name: 'journal',
      async fn({ game }) {
        await assert.rejects(game.menu.journal(), /Load/);
        const world = await game.newGame();
        assert.deepEqual((await game.menu.journal()).journal, tabs);
        await assert.rejects(game.menu.pause(), /already/);
        await assert.rejects(game.menu.journal(), /already/);
        assert.deepEqual((await game.menu.press('right')).journal, selected);
        assert.deepEqual((await game.menu.press('wheeldown')).journal, selected);
        assert.deepEqual((await game.menu.press('WHEELUP')).journal, selected);
        await game.screenshot('Topic');
        assert.equal((await game.menu.press('LEFT')).journal.content, selected.content);
        await game.menu.press('ESC');
        assert.equal(game.menuState, undefined);
        assert.equal(game.current, world);
      },
    },
    { tests: [] },
    { ...options, screenshots: 'manual' },
    async () => session,
  );
  assert.equal(result.status, 'passed', result.error);
  assert.deepEqual(result.steps.find((step) => step.image)?.menu?.journal, selected);
  assert.deepEqual(
    session.calls.filter((c) => c.startsWith('menu ')),
    ['menu journal', 'menu RIGHT', 'menu WHEELDOWN', 'menu WHEELUP', 'menu LEFT', 'menu ESC'],
  );
});

test('a custom journal action may stay open or resume gameplay on Enter', async () => {
  const tabs = { tab: 'active', focus: 'tabs', count: 0, index: null, title: null, content: null };
  const active = { name: 'MENU_LOG', item: 'MISSIONS', label: 'Quests', journal: tabs };
  const custom = {
    ...active,
    item: 'MY_MOD_TAB',
    label: 'Zapiski',
    journal: { ...tabs, tab: 'custom' },
  };
  const closed = { name: '', item: null, label: null };
  let reply = active;
  const game = new Game(
    async (cmd) => (cmd === 'newgame' ? { world: 'TEST' } : reply),
    (_, run) => run(),
  );
  const world = await game.newGame();
  await game.menu.journal();
  reply = closed;
  await assert.rejects(game.menu.press('ENTER'), /Invalid menu/);
  reply = custom;
  await game.menu.press('DOWN');
  assert.deepEqual(game.menuState, custom);
  assert.deepEqual(await game.menu.press('ENTER'), custom);
  reply = closed;
  await assert.rejects(game.menu.press('DOWN'), /Invalid menu/);
  assert.deepEqual(await game.menu.press('ENTER'), closed);
  assert.equal(game.menuState, undefined);
  assert.equal(game.current, world);
});

test('menu validates journal bounds and option values before replacing its snapshot', async () => {
  const item = { name: 'MENU_OPTIONS', item: 'OPTION', label: 'Brightness' };
  const journal = {
    tab: 'active',
    focus: 'list',
    count: 1,
    index: 0,
    title: 'Test',
    content: 'One',
  };
  let reply = item;
  const game = new Game(
    async (cmd) => (cmd === 'newgame' ? { world: 'TEST' } : reply),
    (_, run) => run(),
  );
  await game.newGame();
  await assert.rejects(game.menu.journal(), /Missing journal/);
  for (const bad of [
    null,
    { ...journal, index: 1 },
    { ...journal, count: -1 },
    { ...journal, focus: 'other' },
    { ...journal, tab: 'other' },
    { ...journal, tab: 'custom' },
    { tab: 'custom', focus: 'list', count: 0, index: null, title: null, content: null },
    { ...journal, content: 3 },
    { ...journal, count: 0 },
  ]) {
    reply = { ...item, journal: bad };
    await assert.rejects(game.menu.journal(), /Invalid journal/);
    assert.equal(game.menuState, undefined);
  }
  reply = { ...item, value: 0 };
  assert.equal((await game.menu.pause()).value, 0);
  reply = { ...item, value: 'On' };
  assert.equal((await game.menu.press('RIGHT')).value, 'On');
  reply = { ...item, value: Infinity };
  await assert.rejects(game.menu.press('LEFT'), /Invalid menu option/);
  assert.equal(game.menuState.value, 'On');
});

test('menu validates keys, bounds, replies and the transition to gameplay', async () => {
  const game = new Game(
    async (cmd) =>
      cmd === 'menu open' ? { name: 'MENU_MAIN', item: null, label: null } : { world: 'TEST' },
    (_, run) => run(),
  );
  assert.throws(() => game.menu.advance(301));
  assert.throws(() => game.menu.press('QUIT'));
  await assert.rejects(game.menu.press('esc'), /open/);
  await game.menu.open();
  await assert.rejects(game.menu.open(), /already/);
  await assert.rejects(game.menu.press('UP'), /Invalid menu state/);
  await game.newGame();
  assert.equal(game.menuState, undefined);
  await assert.rejects(game.menu.open(), /fresh session/);
});

async function setup(t) {
  const folder = await mkdtemp(join(tmpdir(), 'GothicTest-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return { folder, url: import.meta.url };
}

test('BGRX to PNG including filter byte', () => {
  assert.equal(shot.subarray(1, 4).toString(), 'PNG');
  assert.deepEqual(inflateSync(shot.subarray(41, -16)), Buffer.from([0, 3, 2, 1]));
  assert.throws(() => png({ width: 20, height: 5 }, Buffer.alloc(20)));
});

test('GD3D11 temporary background setting preserves bytes, other sections and concurrent edits', async (t) => {
  const { folder } = await setup(t);
  unlockBackground(folder)();
  await mkdir(join(folder, 'GD3D11'));
  const file = join(folder, 'GD3D11', 'UserSettings.ini');
  const prefix = '[Display]\r\nEnableInactiveFpsLock=1\r\n[GENERAL]\r\n  EnableInactiveFpsLock = ';
  const suffix = ' ; \xff\x99\r\nFpsLimit=120\r\n';
  await writeFile(file, prefix + '1' + suffix, 'latin1');
  const restore = unlockBackground(folder);
  try {
    assert.equal(await readFile(file, 'latin1'), prefix + '0' + suffix);
    await writeFile(file, prefix + '0' + suffix + 'New=1', 'latin1');
    unlockBackground(folder)();
  } finally {
    restore();
  }
  assert.equal(await readFile(file, 'latin1'), prefix + '1' + suffix + 'New=1');
});

test('settings find game profiles and populated save slots relative to the project', async (t) => {
  const { folder } = await setup(t);
  await Promise.all(
    ['System/Autorun', 'saves_test/savegame3'].map((d) =>
      mkdir(join(folder, d), { recursive: true }),
    ),
  );
  await Promise.all(
    [
      'System/Test.ini',
      'System/SystemPack.ini',
      'System/Gothic2.exe',
      'System/Autorun/GothicTest.dll',
      'saves_test/savegame3/SAVEINFO.SAV',
    ].map((file, i) => writeFile(join(folder, file), i ? '' : '[FILES]\r\n[SETTINGS]')),
  );
  const input = { game: '.', profile: 'Test.ini' };
  const options = await gameOptions(join(folder, 'config.json'), input);
  assert.deepEqual(options.profiles, ['Test.ini']);
  assert.deepEqual(options.slots, [3]);
  assert.ok(options.missing.includes('System/Autorun/GothicTest.dll'));
  assert.ok(options.missing.includes('System/Shw32.dll'));
  assert.ok(!options.missing.includes('System/Test.ini'));
  assert.equal(validate(input).timeMultiplier, 5);
  assert.equal(validate({ speed: 2 }).timeMultiplier, 2);
  assert.equal(Object.hasOwn(validate({ speed: 4 }), 'speed'), false);
  assert.equal(validate({ speed: 2, timeMultiplier: 5 }).timeMultiplier, 5);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8])
    assert.equal(validate({ timeMultiplier: n }).timeMultiplier, n);
  for (const n of [0, 9, 2.5, '5', null]) assert.throws(() => validate({ timeMultiplier: n }));
  assert.throws(() => validate({ reuseGame: 'true' }));
  assert.equal(validate(input).reuseGame, true);
  assert.equal(validate(input).renderer, 'auto');
  assert.equal(validate(input).multiProcess, false);
  assert.throws(() => validate({ renderer: 'other' }));
  assert.throws(() => validate({ multiProcess: 'false' }));
  assert.throws(() => validate({ headlessAudio: 'false' }));
  assert.equal(validate(input).headlessAudio, false);
  assert.equal(validate(input).gameEncoding, 'auto');
  assert.throws(() => validate({ gameEncoding: 'unknown' }));
});

test('process reuse requires a load and discards a failed or still interacting session', async (t) => {
  const opts = await setup(t);
  const sessions = [];
  const report = { tests: [] };
  const load = async ({ game }) => {
    await game.load();
  };
  const tests = [
    load,
    load,
    async ({ game }) => game.global('CHAPTER').value(),
    async ({ game }) => {
      await load({ game });
      game.current.dialog = true;
    },
    load,
  ];
  await runSuite(
    tests.map((fn, id) => ({ fn, id, name: String(id) })),
    report,
    { ...opts, reuseGame: true, logger },
    async () => {
      const s = mock();
      sessions.push(s);
      return s;
    },
  );
  assert.deepEqual(
    report.tests.map((t) => t.starts),
    [1, 0, 0, 1, 1],
  );
  assert.match(report.tests[2].error, /game.load/);
  assert.deepEqual(
    sessions.map((s) => s.calls),
    [
      ['load 1', 'load 1', 'close'],
      ['load 1', 'close'],
      ['load 1', 'close'],
    ],
  );
});

test('play runs only the chosen spec and hands off after successful hooks, including setVar', async (t) => {
  const { folder } = await setup(t);
  let bad = false;
  const calls = [];
  const group = {
    file: 'one.spec.ts',
    fileIndex: 0,
    source: [],
    hooks: {
      beforeEach: [
        async ({ game }) => {
          await game.load();
        },
      ],
      afterEach: [() => calls.push('afterEach')],
      beforeAll: [],
      afterAll: [
        () => {
          calls.push('afterAll');
          if (bad) throw Error('cleanup');
        },
      ],
    },
    specs: [
      { id: 1, name: 'other', fileIndex: 0, fn: () => calls.push('wrong test') },
      {
        id: 2,
        name: 'chosen',
        fileIndex: 0,
        fn: async ({ game }) => {
          await game.setVar('kapitel', 2);
        },
      },
    ],
  };
  const studio = new Studio(
    { ...standard, out: folder, headed: false },
    [group],
    (specs, report, options) => {
      assert.equal(options.headed, true);
      assert.equal(options.timeMultiplier, 5);
      assert.equal(options.screenshots, report.screenshots);
      return runSuite(specs, report, { ...options, logger }, async () => ({
        request: async (cmd) => {
          calls.push(cmd);
          return cmd.startsWith('setglobal ') ? Number(cmd.split(' ')[2]) : {};
        },
        close: async () => calls.push('close'),
        play: async () => calls.push('play'),
      }));
    },
  );
  assert.equal(studio.start([], 'play', 'off'), false);
  assert.equal(studio.start([1, 2], 'play', 'off'), false);
  assert.equal(studio.start([], 'variables', 'off'), false);
  assert.ok(studio.start([2], 'play', 'off'));
  await studio.pending;
  assert.equal(studio.report.handedOff, true);
  assert.equal(studio.report.tests[0].forced, true);
  assert.equal(studio.report.tests[0].status, 'passed');
  assert.equal(studio.report.tests[0].steps[1].name, "game.setVar('KAPITEL', 2)");
  assert.deepEqual(calls.splice(0), [
    'load 1',
    'setglobal KAPITEL 2',
    'afterEach',
    'afterAll',
    'play',
  ]);
  bad = true;
  assert.ok(studio.start([2], 'play', 'manual'));
  await studio.pending;
  assert.equal(studio.report.handedOff, false);
  assert.deepEqual(calls, ['load 1', 'setglobal KAPITEL 2', 'afterEach', 'afterAll', 'close']);
});

test('Run, Debug and Play share the saved multiplier, dialogue and capture policy', async (t) => {
  const { folder } = await setup(t);
  const config = join(folder, 'settings.json');
  const options = { ...standard, config, settings: standard, out: folder, headed: true };
  const group = {
    file: 'one.spec.ts',
    fileIndex: 0,
    source: [],
    specs: [{ id: 1, name: 'one', fileIndex: 0 }],
  };
  const seen = [];
  const studio = new Studio(options, [group], async (specs, report, run) => {
    seen.push([
      run.timeMultiplier,
      report.timeMultiplier,
      run.screenshots,
      run.skipDialogs,
      run.headed,
      run.renderer,
      report.renderer,
      run.multiProcess,
      report.multiProcess,
      run.headlessAudio,
      report.headlessAudio,
      run.gameLanguage,
      run.gameEncoding,
      report.gameEncoding,
    ]);
  });
  for (const multiplier of [5, 3]) {
    const renderer = multiplier === 3 ? 'no-dx11' : 'dx9';
    const multiProcess = multiplier !== 3;
    const headlessAudio = multiplier === 3;
    const gameEncoding = headlessAudio ? 'windows-1250' : 'auto';
    await studio.configure({
      ...standard,
      out: folder,
      timeMultiplier: multiplier,
      renderer,
      multiProcess,
      headlessAudio,
      gameLanguage: 'en',
      gameEncoding,
    });
    const saved = JSON.parse(await readFile(config, 'utf8'));
    assert.equal(saved.timeMultiplier, multiplier);
    assert.equal(saved.renderer, renderer);
    assert.equal(saved.multiProcess, multiProcess);
    assert.equal(saved.gameEncoding, gameEncoding);
    assert.equal(saved.headlessAudio, headlessAudio);
    for (const mode of ['run', 'debug', 'play']) {
      assert.equal(studio.start([1], mode, 'manual', true, false), true);
      await studio.pending;
    }
    assert.deepEqual(
      seen.splice(0),
      Array(3).fill([
        multiplier,
        multiplier,
        'manual',
        false,
        true,
        renderer,
        renderer,
        multiProcess,
        multiProcess,
        headlessAudio,
        headlessAudio,
        'en',
        headlessAudio ? 'windows-1250' : 'windows-1252',
        headlessAudio ? 'windows-1250' : 'windows-1252',
      ]),
    );
  }
});

test('indexed globals verify int32 values, reject invalid inputs and flag forced state', async (t) => {
  const options = await setup(t);
  const session = mock();
  const request = session.request;
  session.request = async (cmd) => {
    if (!/^(set)?globalat /.test(cmd)) return request(cmd);
    session.calls.push(cmd);
    return -2147483648;
  };
  const result = await execute(
    {
      id: 1,
      name: 'array',
      async fn({ game }) {
        await game.newGame();
        for (const index of [-1, 0.5, NaN, 4095]) {
          assert.throws(() => game.globalAt('flags', index));
          assert.throws(() => game.setVarAt('flags', index, 1));
        }
        assert.throws(() => game.globalAt('flags x', 1));
        assert.throws(() => game.setVarAt('flags', 1, 2147483648));
        assert.equal(await game.setVarAt('flags', 0, -2147483648), -2147483648);
        assert.equal(await game.globalAt('flags', 0).value(), -2147483648);
      },
    },
    { tests: [] },
    options,
    async () => session,
  );
  assert.equal(result.status, 'passed', result.error);
  assert.equal(result.forced, true);
  assert.deepEqual(
    session.calls.filter((c) => c.includes('globalat')),
    ['setglobalat FLAGS 0 -2147483648', 'globalat FLAGS 0'],
  );
  const game = new Game(
    async () => false,
    (_, run) => run(),
  );
  await assert.rejects(game.setVarAt('X', 1, 1), /Could not set/);
  await assert.rejects(game.globalAt('X', 1).value(), /Invalid response/);
});

test('incoming damage validates the attacker, channel and amount and counts simulated hits', async (t) => {
  const session = mock();
  const result = await execute(
    {
      id: 1,
      name: 'hits',
      async fn({ game }) {
        await game.newGame();
        const hit = { attacker: 'wolf', damage: 10, type: 'edge' };
        for (const damage of [0, -1, 1.5, 1000001, Infinity])
          assert.throws(() => game.hitHero({ ...hit, damage }));
        assert.throws(() => game.hitHero({ ...hit, attacker: 'A B' }));
        assert.throws(() => game.hitHero({ ...hit, type: 'poison' }));
        await game.hitHero(hit);
        await game.hitHero({ damage: 1, type: 'fire' });
      },
    },
    { tests: [] },
    await setup(t),
    async () => session,
  );
  assert.equal(result.status, 'passed', result.error);
  assert.equal(result.simulatedHits, 2);
  assert.deepEqual(
    session.calls.filter((c) => c.startsWith('hithero ')),
    ['hithero WOLF 10 EDGE', 'hithero - 1 FIRE'],
  );
});

test('setVar checks names, int32 bounds and engine readback, setGlobal stays compatible', async () => {
  const calls = [];
  const game = new Game(
    async (cmd) => {
      calls.push(cmd);
      return -2147483648;
    },
    (_, run) => run(),
  );
  for (const bad of [2.5, '2', NaN, 2147483648, -2147483649])
    assert.throws(() => game.setVar('X', bad));
  assert.throws(() => game.setVar('HERO.X', 2));
  assert.deepEqual(calls, []);
  assert.equal(await game.setVar('foo', -2147483648), -2147483648);
  assert.equal(await game.setGlobal('foo', -2147483648), -2147483648);
  await assert.rejects(game.setVar('foo', 2), /Could not set/);
  assert.deepEqual(calls, [
    'setglobal FOO -2147483648',
    'setglobal FOO -2147483648',
    'setglobal FOO 2',
  ]);
});

test('takeover can only release a loaded window and leaves the current test incomplete', async (t) => {
  const opts = await setup(t);
  const report = { tests: [], source: [], headed: true };
  const debug = new Debugger(report);
  const session = mock();
  session.play = async () => session.calls.push('play');
  const pending = runSuite(
    [
      {
        name: 'pause',
        fn: async ({ game }) => {
          await game.load();
          await game.advance(3);
        },
      },
    ],
    report,
    { ...opts, logger, debug, headed: true, screenshots: 'off' },
    async () => session,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(debug.control('takeover'), false);
  debug.control('next');
  await new Promise((resolve) => setImmediate(resolve));
  report.headed = false;
  assert.equal(debug.control('takeover'), false);
  report.headed = true;
  assert.equal(debug.control('takeover'), true);
  await pending;
  assert.equal(report.handedOff, true);
  assert.equal(report.tests[0].status, 'stopped');
  assert.deepEqual(session.calls, ['load 1', 'play']);
});

test('Studio receives intact UTF-8 and legacy Polish fields even across pipe fragments', async () => {
  const pipe = new Connection('windows-1250');
  const socket = Object.assign(new EventEmitter(), { write() {}, destroy() {} });
  pipe.attach(socket);
  const reply = async (body) => {
    const sizes = Buffer.alloc(8);
    sizes.writeUInt32LE(body.length);
    const result = pipe.request('state');
    for (const byte of Buffer.concat([sizes, body])) socket.emit('data', Buffer.from([byte]));
    return result;
  };
  const state = { choices: ['Zażółć gęślą jaźń', 'Помощь — Łódź'], hud: ['Öl, Straße'] };
  assert.deepEqual(await reply(Buffer.from(JSON.stringify(state))), state);
  const legacy = Buffer.from('5a61bff3b3e62067ea9c6cb9206a619ff1', 'hex');
  assert.deepEqual(
    await reply(
      Buffer.concat([
        Buffer.from('{"choices":["'),
        legacy,
        Buffer.from('","Помощь — Łódź"],"hud":["Öl, Straße"]}'),
      ]),
    ),
    state,
  );
  assert.equal(pipe.lastResponse.json, JSON.stringify(state));
});

test('framing, fragmented replies, errors and disconnect', async () => {
  const pipe = new Connection();
  const socket = Object.assign(new EventEmitter(), { write() {}, destroy() {} });
  pipe.attach(socket);
  function reply(value, pixels = Buffer.alloc(0)) {
    const body = Buffer.from(JSON.stringify(value));
    const sizes = Buffer.alloc(8);
    sizes.writeUInt32LE(body.length);
    sizes.writeUInt32LE(pixels.length, 4);
    for (const byte of Buffer.concat([sizes, body, pixels]))
      socket.emit('data', Buffer.from([byte]));
  }
  const image = pipe.request('shot');
  await assert.rejects(pipe.request('state'), /previous/);
  reply({ width: 1, height: 1 }, Buffer.from([1, 2, 3, 4]));
  assert.deepEqual(await image, shot);
  const bad = pipe.request('load 19');
  reply({ error: 'Empty save slot' });
  await assert.rejects(bad, /Empty/);
  const waiting = pipe.request('state');
  socket.emit('close');
  await assert.rejects(waiting, /disconnected/);
  await assert.rejects(pipe.request('state'), /disconnected/);
});

test('a failed pipe write releases its timer and rejects future requests', async () => {
  const pipe = new Connection();
  await assert.rejects(pipe.request('state'), /not connected/);
  let closed = false;
  const socket = Object.assign(new EventEmitter(), {
    write() {
      throw Error('pipe closed');
    },
    destroy() {
      closed = true;
    },
  });
  pipe.attach(socket);
  await assert.rejects(pipe.request('state'), /pipe closed/);
  assert.ok(closed);
  await assert.rejects(pipe.request('state'), /pipe closed/);
  assert.equal(pipe.lastCommand, undefined);
});

test('shutdown preserves the last screenshot and separates an acknowledged quit from a later crash', async (t) => {
  const { folder } = await setup(t);
  const pipe = new Connection();
  const socket = Object.assign(new EventEmitter(), {
    destroy() {},
    write(line) {
      const shot = line === 'shot\n';
      const json = Buffer.from(shot ? '{"width":1,"height":1}' : 'true');
      const header = Buffer.alloc(8);
      header.writeUInt32LE(json.length);
      header.writeUInt32LE(shot ? 4 : 0, 4);
      queueMicrotask(() =>
        socket.emit('data', Buffer.concat([header, json, Buffer.alloc(shot ? 4 : 0)])),
      );
    },
  });
  pipe.attach(socket);
  await pipe.request('shot');
  const fault = join(folder, 'game.fault');
  const dump = join(folder, 'game.dmp');
  const bytes = Buffer.alloc(4764);
  bytes.writeUInt32LE(0x007acab3, 12);
  bytes.writeUInt32LE(0x400000, 16);
  bytes.writeUInt32LE(17, 8);
  bytes.write('Gothic2.exe', 20, 'utf16le');
  bytes.writeUInt32LE(0x424000, 540);
  bytes.writeUInt32LE(0x420000, 544);
  bytes.write('hud.dll', 548, 'utf16le');
  await writeFile(fault, bytes);
  await writeFile(dump, 'MDMP');
  let cleaned = false;
  await assert.rejects(
    shutdown(
      pipe,
      Promise.resolve(0xc0000005),
      assert.fail,
      async () => {
        cleaned = true;
      },
      { fault, dump },
    ),
    (e) => {
      assert.ok(e instanceof ShutdownError);
      assert.match(e.message, /0xc0000005/);
      assert.equal(e.shutdown.lastCommand, 'shot');
      assert.deepEqual(e.shutdown.lastResponse, {
        command: 'shot',
        json: '{"width":1,"height":1}',
        imageBytes: 4,
      });
      assert.equal(e.shutdown.exitPhase, 'after-ack');
      assert.equal(e.shutdown.quit, 'acknowledged');
      assert.deepEqual(e.shutdown.fault, {
        module: 'Gothic2.exe',
        address: '0x007acab3',
        offset: '0x003acab3',
        operation: 'read',
        target: '0x00000000',
        thread: 17,
        minidump: 'game.dmp',
        stackCandidates: [{ module: 'hud.dll', address: '0x00424000', offset: '0x00004000' }],
      });
      return true;
    },
  );
  assert.ok(cleaned);
});

test('shutdown deadline is configurable and reports a timeout separately from an access violation', async () => {
  assert.equal(validate({}).shutdownTimeout, 8000);
  assert.equal(validate({ shutdownTimeout: 30000 }).shutdownTimeout, 30000);
  for (const shutdownTimeout of [0, 500, Infinity, 3000.5, '10000'])
    assert.throws(() => validate({ shutdownTimeout }));
  const { promise, resolve } = Promise.withResolvers();
  let cleaned = false;
  const connection = { request: async () => true, fail() {} };
  await assert.rejects(
    shutdown(
      connection,
      promise,
      () => {
        resolve(null);
        return true;
      },
      async () => {
        cleaned = true;
      },
      { shutdownTimeout: 10 },
    ),
    (error) => {
      assert.equal(error.shutdown.timedOut, true);
      assert.equal(error.shutdown.shutdownTimeout, 10);
      assert.equal(error.shutdown.forced, true);
      assert.equal(error.shutdown.quit, 'acknowledged');
      assert.match(error.message, /timed out after 10 ms/);
      assert.doesNotMatch(error.message, /Abnormal game exit/);
      return true;
    },
  );
  assert.ok(cleaned);
});

test('font overrides map individual bytes and preserve all other characters', () => {
  assert.deepEqual(validate({ textMap: { 154: 'Р', 205: 'у' } }).textMap, { 154: 'Р', 205: 'у' });
  for (const textMap of [null, [], { 256: 'A' }, { 1: 'ab' }, { '-1': 'x' }, { 2: '\n' }, { 3: 2 }])
    assert.throws(() => validate({ textMap }));
});

test('shutdown distinguishes an observed exit, a broken pipe and a sent but unconfirmed quit', async () => {
  for (const phase of ['before-quit', 'without-quit', 'after-send']) {
    const connection = new Connection();
    const socket = Object.assign(new EventEmitter(), {
      destroy() {},
      write() {
        assert.equal(phase, 'after-send');
        queueMicrotask(() => socket.emit('close'));
      },
    });
    connection.attach(socket);
    if (phase === 'without-quit') socket.emit('close');
    await assert.rejects(
      shutdown(connection, Promise.resolve(255), assert.fail, async () => {}, {
        exited: phase === 'before-quit',
      }),
      (e) => {
        assert.equal(e.shutdown.exitPhase, phase);
        assert.equal(e.shutdown.quit, phase === 'after-send' ? 'sent' : 'not-sent');
        if (phase !== 'before-quit') assert.match(e.shutdown.quitError, /disconnected/);
        return true;
      },
    );
  }
});

test('shutdown alone fails the run without changing successful steps or masking assertions', async (t) => {
  const opts = await setup(t);
  for (const assertion of [false, true]) {
    const result = await execute(
      {
        name: 'shutdown',
        fn: async ({ game }) => {
          await game.load();
          if (assertion) throw Error('missing item');
        },
      },
      { tests: [] },
      { ...opts, screenshots: 'off' },
      async () => ({
        ...mock(),
        async close() {
          throw Error('Abnormal game exit: 255');
        },
      }),
    );
    assert.equal(result.status, assertion ? 'failed' : 'shutdownFailed');
    assert.equal(result.steps[0].status, 'passed');
    assert.equal(result.shutdown.status, 'failed');
    assert.match(result.shutdown.error, /Abnormal game exit/);
    if (assertion) assert.match(result.error, /missing item/);
    else {
      assert.equal(result.error, undefined);
      assert.equal(result.steps.length, 1);
    }
  }
});

test('Stop interrupts a polling assertion before it advances another frame', async () => {
  const session = mock();
  const game = new Game(session.request, (_, run) => run(), { stopped: () => true });
  await assert.rejects(
    game.waitFor(() => false),
    /Stopped by user/,
  );
  assert.deepEqual(session.calls, []);
});

test('VOB locator resolves a fresh snapshot and rejects inconsistent channels', async () => {
  const prop = { visual: 'FLAG', showVisual: true, animation: null, frame: null };
  const flying = { ...prop, animation: 'S_WINDY', frame: 2.5 };
  const replies = [null, prop, flying, { ...prop, frame: 1 }, { ...flying, frame: NaN }, {}];
  const game = new Game(
    async (command) => {
      assert.equal(command, 'vob FLAG_01');
      return replies.shift();
    },
    (_, run) => run(),
  );
  assert.throws(() => game.vob('bad name'), /Invalid identifier/);
  const flag = game.vob('flag_01');
  assert.equal(await flag.value(), null);
  assert.deepEqual(await flag.value(), prop);
  assert.deepEqual(await flag.value(), flying);
  for (let i = 0; i < 3; i++) await assert.rejects(flag.value(), /Invalid response to vob FLAG_01/);
});

test('malformed DLL replies fail in the operation that received them', async () => {
  const game = new Game(
    async () => '0',
    (_, run) => run(),
  );
  await assert.rejects(game.item('Gold').value(), /Invalid response to item GOLD/);
  await assert.rejects(game.dialog.offers('DIA_A').value(), /Invalid response to offers DIA_A/);
  await assert.rejects(game.npc('Guard').value(), /Invalid response to npc GUARD/);
  await assert.rejects(game.journal.topics().value(), /Invalid journal/);
  await assert.rejects(game.load(), /Invalid game state after load 1/);
  assert.equal(game.current, undefined);
});

test('timeout stops the connection', async () => {
  const pipe = new Connection();
  await assert.rejects(pipe.request(null, 5), /Timeout/);
});

test('a concurrent game delays startup and Stop cancels the wait', async () => {
  const status = [];
  const options = { logger, onBusy: (busy) => status.push(busy), debug: {} };
  await waitForGame({ ...options, multiProcess: true }, () =>
    assert.fail('Unexpected global wait'),
  );
  let busy = true;
  await waitForGame(
    options,
    () => busy,
    () => {
      busy = false;
    },
  );
  assert.deepEqual(status, [true, false]);
  options.debug.stopped = true;
  await assert.rejects(
    waitForGame(options, () => true),
    /Stopped/,
  );
});

test('only an early exit before connection may retry, with a fixed limit', async () => {
  let attempts = 0;
  const attempt = async () => {
    attempts++;
    throw Object.assign(Error('start'), { startupExit: true });
  };
  const waits = [];
  await assert.rejects(
    launch({ logger }, attempt, (ms) => waits.push(ms)),
    /start/,
  );
  assert.deepEqual(waits, [1000, 2000, 3000, 4000]);
  assert.equal(attempts, 5);
  await assert.rejects(
    launch({}, async () => {
      attempts++;
      throw Error('crash');
    }),
    /crash/,
  );
  assert.equal(attempts, 6);
});

test('time, equipment and simulated kills stay separate from variable and inventory injection', async () => {
  const session = mock();
  const game = new Game(session.request, (_, fn) => fn());
  await game.waitUntil(0, 30);
  await game.waitUntil(9);
  await game.gotoWaypoint('camp');
  await game.gotoWaypoint('camp', { settleFrames: 5 });
  await game.simulateKill('wolf');
  await game.equip('itmw_schwert1');
  assert.throws(() => game.waitUntil(24));
  assert.throws(() => game.waitUntil(8, 60));
  assert.throws(() => game.waitUntil(-1));
  assert.throws(() => game.waitUntil(1.5));
  assert.throws(() => game.gotoWaypoint('camp', { settleFrames: 0 }));
  assert.throws(() => game.simulateKill('wolf 10'));
  assert.throws(() => game.equip(''));
  assert.deepEqual(session.calls, [
    'waituntil 0 30',
    'waituntil 9 0',
    'goto CAMP',
    'goto CAMP 5',
    'simulatekill WOLF',
    'equip ITMW_SCHWERT1',
  ]);
});

test('report counts successful simulated hits separately from forced globals', async (t) => {
  const opts = await setup(t);
  const result = await execute(
    {
      name: 'hunt',
      fn: async ({ game }) => {
        await game.load();
        await game.simulateKill('wolf');
        await game.simulateKill('wolf');
        await game.simulateHit('bandit');
      },
    },
    { tests: [] },
    { ...opts, screenshots: 'off' },
    async () => mock(),
  );
  assert.equal(result.status, 'passed');
  assert.equal(result.simulatedKills, 2);
  assert.equal(result.simulatedHits, 1);
  assert.equal(result.forced, undefined);
});

test('alpha readings belong to each state, including frames without screenshots', async () => {
  const game = new Game(
    async (cmd) =>
      cmd === 'newgame'
        ? { frame: 1, numAlphaPolys: 0, alphaLimitReached: false, dxFrame: false }
        : { frame: 2, numAlphaPolys: 271, alphaLimitReached: true, dxFrame: false },
    (_, perform) => perform(),
  );
  const first = await game.newGame();
  assert.equal(first.numAlphaPolys, 0);
  assert.equal(first.alphaLimitReached, false);
  const next = await game.advance(1);
  assert.equal(next.numAlphaPolys, 271);
  assert.equal(game.current.alphaLimitReached, true);
  assert.equal((await game.state()).dxFrame, false);
  assert.equal(await game.locator('numAlphaPolys').value(), 271);
  assert.equal(await game.locator('alphaLimitReached').value(), true);
  assert.equal(first.alphaLimitReached, false);
});

test('absent alpha data stays unknown on older bridges and Gothic I has no limit flag', async () => {
  const game = new Game(
    async (cmd) =>
      cmd === 'newgame' ? { numAlphaPolys: 13, alphaLimitReached: null } : { frame: 2 },
    (_, perform) => perform(),
  );
  const classic = await game.newGame();
  assert.equal(classic.numAlphaPolys, 13);
  assert.equal(classic.alphaLimitReached, null);
  assert.equal(await game.locator('numAlphaPolys').value(), null);
  assert.equal(await game.locator('alphaLimitReached').value(), null);
  assert.equal(game.current.numAlphaPolys, null);
});

test('malformed renderer counters are rejected before replacing the last state', async () => {
  for (const invalid of [
    { numAlphaPolys: -1 },
    { numAlphaPolys: 1.5 },
    { numAlphaPolys: '0' },
    { alphaLimitReached: 1 },
    { alphaLimitReached: 'false' },
  ]) {
    const game = new Game(
      async (cmd) => (cmd === 'state' ? invalid : { frame: 1 }),
      (_, fn) => fn(),
    );
    const first = await game.newGame();
    await assert.rejects(game.state(), /Invalid alpha statistics/);
    assert.equal(game.current, first);
  }
});

test('locators poll by advancing the game and validate input', async () => {
  const session = mock();
  const game = new Game(session.request, (_, fn) => fn());
  await expect(game.locator('hero.hp')).toBeGreaterThan(1);
  assert.equal(game.current.frame, 2);
  await expect(game.locator('hud')).toContain('OK');
  await expect(game.npc('Hero')).toHaveCount(1);
  await expect(game.npc('Hero').field('0.hp')).toBe(100);
  await expect(game.item('Gold')).toBe(11);
  await expect(game.global('chapter')).toBe(2);
  await assert.rejects(
    game.waitFor(() => false, { maxFrames: 2 }),
    /after 2 frames/,
  );
  await assert.rejects(expect(game.locator('hero.hp')).toBe(0, { timeout: 0 }), /Received 4/);
  assert.throws(() => game.keyboard.press('W\nquit'));
  assert.throws(() => game.load(-1));
  assert.throws(() => game.advance(301));
});

test('headless skips breakpoints, saves named and failure screenshots and still closes', async (t) => {
  const opts = await setup(t);
  const session = mock();
  const report = { tests: [] };
  const result = await execute(
    {
      name: 'failure',
      async fn({ game }) {
        await game.load(1);
        await game.pause();
        await game.screenshot('../../shot');
        await expect(game.locator('hero.hp')).toBe(8, { timeout: 0 });
      },
    },
    report,
    opts,
    async () => session,
  );
  assert.equal(result.status, 'failed');
  assert.equal(session.calls.at(-1), 'close');
  const last = result.steps.at(-1);
  assert.ok(last.line);
  assert.equal(last.state.hero.hp, 0);
  assert.match(last.error, /Received 0/);
  for (const step of result.steps.slice(-2)) {
    assert.doesNotMatch(step.image, /\.\.|[/\\]/);
    assert.deepEqual(await readFile(join(opts.folder, step.image)), shot);
  }
  report.source = ['</script><script>unsafe()'];
  await saveReport(opts.folder, report);
  const html = await readFile(join(opts.folder, 'report.html'), 'utf8');
  assert.ok(!html.includes('</script><script>unsafe()'));
});

test('a JS assertion failure has its own source line and preserves the last good step', async (t) => {
  const opts = await setup(t);
  const result = await execute(
    {
      name: 'custom',
      async fn({ game }) {
        const state = await game.load(1);
        assert.equal(state.world, 'OTHER');
      },
    },
    { tests: [] },
    opts,
    async () => mock(),
  );
  const [load, failure] = result.steps;
  assert.equal(load.status, 'passed');
  assert.equal(failure.status, 'failed');
  assert.equal(failure.line, load.line + 1);
  assert.ok(failure.image);
});

test('hooks run in order, even after failure, and method mocks stay local to one test', async (t) => {
  const options = await setup(t);
  t.after(() => {
    for (const list of Object.values(hooks)) list.length = 0;
  });
  const report = { tests: [], profile: 'Example.ini' };
  const calls = [];
  const prices = { fee: () => 100 };
  beforeAll(({ total }) => calls.push('start ' + total));
  beforeEach(async ({ name, game }) => {
    calls.push('before ' + name);
    await game.load(1);
  });
  afterEach(({ name }) => calls.push('after ' + name));
  afterAll(() => calls.push('finish'));
  const specs = [
    {
      name: 'first',
      fn({ mock }) {
        mock.method(prices, 'fee', () => 90);
        assert.equal(prices.fee(), 90);
        throw Error('intentional');
      },
    },
    {
      name: 'second',
      fn() {
        assert.equal(prices.fee(), 100);
      },
    },
  ];
  await runSuite(specs, report, { ...options, logger }, async () => mock());
  assert.deepEqual(calls, [
    'start 2',
    'before first',
    'after first',
    'before second',
    'after second',
    'finish',
  ]);
  assert.deepEqual(
    report.tests.map((t) => t.status),
    ['failed', 'passed'],
  );
  assert.match(report.tests[0].error, /intentional/);
});

test('dialogue waits for the real choice window and resolves after exit', async () => {
  const events = [];
  const game = new Game(
    async (command) => {
      events.push(command);
      if (command === 'talk GUARD') return { dialog: true, selecting: false };
      if (command === 'skip') return { dialog: true, selecting: true };
      if (command === 'choose EXIT') return { dialog: false, selecting: false };
      throw Error('Unexpected request');
    },
    (_, run) => run(),
  );
  await game.dialog.talk('Guard');
  await game.dialog.choose('Exit');
  assert.deepEqual(events, ['talk GUARD', 'skip', 'choose EXIT']);
  assert.throws(() => game.gotoPosition({ x: Infinity, y: 0, z: 0 }));
  assert.throws(() => game.walkTo('WP', -1));
  assert.throws(() => game.giveItem('GOLD', 0));
});

test('a late NPC can start once ready without a second greeting after exit', async () => {
  let greetings = 0;
  const game = new Game(
    async (command) => {
      if (command === 'talk GUARD') return { dialog: ++greetings === 2, selecting: false };
      assert.equal(command, 'skip');
      return { dialog: false, selecting: false };
    },
    (_, run) => run(),
  );
  await game.dialog.talk('Guard');
  assert.equal(greetings, 2);
});

test('windowed dialogue renders instead of skipping and inspects real menu options', async () => {
  const calls = [],
    progress = [];
  const game = new Game(
    async (command) => {
      calls.push(command);
      if (command === 'talk GUARD') return { dialog: true, selecting: false };
      if (command === 'offers PERMIT') return false;
      if (command === 'choose EXIT') return { dialog: false, selecting: false };
      return { dialog: true, selecting: true };
    },
    (_, fn) => fn(),
    { headed: true, onState: (state) => progress.push(state.selecting) },
  );
  await game.dialog.talk('guard');
  await expect(game.dialog.offers('permit')).toBe(false, { timeout: 0 });
  await game.dialog.choose('exit');
  assert.deepEqual(calls, [
    'talk GUARD',
    'advance 8',
    'offers PERMIT',
    'advance 24',
    'choose EXIT',
  ]);
  assert.deepEqual(progress, [false, true, true, false]);
});

test('studio forwards the requested game window mode for each run', async (t) => {
  const { folder } = await setup(t);
  const modes = [];
  const studio = new Studio(
    { out: folder, headed: true },
    [
      {
        file: 'one.spec.ts',
        fileIndex: 0,
        source: [],
        specs: [{ id: 1, name: 'one', fileIndex: 0 }],
      },
    ],
    async (_, report, options) => {
      modes.push(options.headed);
      report.tests.push({ status: 'passed', steps: [] });
    },
  );
  assert.equal(studio.start([1], 'run', 'manual', 'yes'), false);
  for (const headed of [true, false]) {
    assert.ok(studio.start([1], 'run', 'manual', headed));
    await studio.pending;
    assert.equal(studio.report.headed, headed);
  }
  assert.deepEqual(modes, [true, false]);
});

test('init adds npm commands once and leaves existing tests and scripts alone', async (t) => {
  const { folder } = await setup(t);
  const file = join(folder, 'package.json');
  await writeFile(file, JSON.stringify({ scripts: { test: 'other' } }));
  await initProject(folder);
  const example = join(folder, 'tests/hero.spec.ts');
  assert.match(await readFile(example, 'utf8'), /@sefaris\/gothic-e2e-tests/);
  await writeFile(example, 'custom');
  await initProject(folder);
  const { scripts } = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(scripts.test, 'other');
  assert.equal(scripts['tests:studio'], 'gothic-test studio');
  assert.equal(scripts['tests:bridge'], 'gothic-test install-bridge');
  assert.equal(await readFile(example, 'utf8'), 'custom');
  await writeFile(file, JSON.stringify({ scripts: { 'tests:studio': 'custom' } }));
  await assert.rejects(initProject(folder), /already exists/);
});

test('breakpoint, Next, Run, Pause and Stop through the local inspector', async (t) => {
  const { folder } = await setup(t);
  const report = { tests: [], source: ['a', 'b', 'c'] };
  const debug = new Debugger(report);
  const panel = await serve({ folder, report, control: debug.control.bind(debug) });
  t.after(panel.close);
  const origin = new URL(panel.url).origin;
  const post = (name, from = origin) =>
    fetch(panel.url + name, { method: 'POST', headers: { Origin: from } });
  assert.equal((await post('run', 'https://other.invalid')).status, 404);
  assert.equal((await fetch(origin + '/report')).status, 404);
  assert.equal((await post('toggle/3')).status, 200);
  assert.deepEqual((await (await fetch(panel.url + 'report')).json()).breakpoints, [3]);
  async function paused(line, action) {
    const step = { line };
    const pending = debug.before(step);
    assert.equal(step.status, 'paused');
    assert.equal((await post(action)).status, 200);
    await pending;
  }
  await paused(1, 'next');
  await paused(2, 'run');
  await debug.before({ line: 2 });
  await paused(3, 'run');
  await post('pause');
  await paused(2, 'run');
  await post('stop');
  await assert.rejects(debug.before({ line: 1 }), /Stopped/);
});

test('capture policy covers explicit, step and failure shots independently', async (t) => {
  const options = await setup(t);
  for (const [screenshots, expected] of [
    ['all', 3],
    ['manual', 2],
    ['failure', 1],
    ['off', 0],
  ]) {
    const session = mock();
    const result = await execute(
      {
        name: screenshots,
        async fn({ game }) {
          await game.load(1);
          const path = await game.screenshot('example');
          assert.equal(!!path, screenshots === 'all' || screenshots === 'manual');
          throw Error('intentional');
        },
      },
      { tests: [] },
      { ...options, screenshots },
      async () => session,
    );
    assert.match(result.error, /intentional/);
    assert.equal(session.calls.filter((c) => c === 'shot').length, expected);
    assert.equal(result.steps.filter((s) => s.image).length, expected);
  }
});

test('studio discovers files, isolates hooks, reloads, queues a selection and preserves old reports', async (t) => {
  const { folder } = await setup(t);
  const api = new URL('../src/index.ts', import.meta.url).href;
  const source = (slot) => `import {test, beforeEach} from '${api}';
beforeEach(async ({game}) => { await game.load(${slot}); });
test("first", async ({game}) => { await game.screenshot('example'); });
test("second", async ({game}) => { await game.state(); });`;
  await Promise.all(
    ['a.spec.ts', 'b.spec.mjs', 'ignored.test.ts'].map((file, i) =>
      writeFile(join(folder, file), source(i + 1)),
    ),
  );
  const sessions = [];
  const runner = (specs, report, options) =>
    runSuite(specs, report, { ...options, logger }, async () => {
      const session = mock();
      sessions.push(session);
      return session;
    });
  const studio = new Studio(
    { input: folder, out: folder, screenshots: 'all' },
    await discover(folder),
    runner,
  );
  const panel = await serve(studio);
  t.after(panel.close);
  const post = (route, data) =>
    fetch(panel.url + route, {
      method: 'POST',
      headers: { Origin: new URL(panel.url).origin },
      body: JSON.stringify(data),
    });
  assert.equal(studio.report.catalog.length, 4);
  assert.deepEqual(
    studio.report.catalog.map((s) => s.line),
    [3, 4, 3, 4],
  );
  assert.equal(sessions.length, 0);
  assert.equal((await post('start', { ids: [1, 1], mode: 'run', screenshots: 'all' })).status, 409);
  assert.equal((await post('toggle/3/1')).status, 200);
  assert.equal((await post('start', { ids: [3, 2], mode: 'run', screenshots: 'all' })).status, 200);
  await studio.pending;
  assert.equal(studio.report.passed, true);
  assert.deepEqual(
    studio.report.tests.map((t) => t.id),
    [2, 3],
  );
  assert.deepEqual(
    sessions.map((s) => s.calls[0]),
    ['load 1', 'load 2'],
  );
  const image = studio.report.tests[0].steps[0].image;
  assert.ok(studio.start([1], 'run', 'off'));
  assert.equal(studio.start([2], 'run', 'all'), false);
  await studio.pending;
  assert.equal(
    (await readdir(studio.folder)).some((f) => f.endsWith('.png')),
    false,
  );
  assert.equal((await fetch(panel.url + 'runs/1/' + image)).status, 200);
  assert.equal((await fetch(panel.url + 'runs/2/' + image)).status, 404);
  assert.equal((await fetch(panel.url + 'runs/1/report.html')).status, 200);
  assert.equal((await fetch(panel.url + 'runs/1/report.json')).status, 404);
  await writeFile(join(folder, 'a.spec.ts'), source(3).replace('"first"', '"changed"'));
  assert.equal((await post('reload')).status, 200);
  assert.equal(studio.report.catalog[0].name, 'changed');
  assert.equal(studio.report.mode, 'idle');
});

test('debug stops at a step and cancelling prevents the next launch', async (t) => {
  const opts = await setup(t);
  const report = { tests: [], source: [] };
  const debug = new Debugger(report);
  let count = 0;
  const pending = runSuite(
    ['one', 'two'].map((name) => ({ name, fn: ({ game }) => game.load(1) })),
    report,
    { ...opts, debug, logger },
    async () => {
      count++;
      return mock();
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(report.tests[0].steps[0].status, 'paused');
  debug.control('stop');
  await pending;
  assert.equal(report.tests[0].status, 'stopped');
  assert.equal(count, 1);
});

test('unverified headless DirectDraw screenshots keep diagnostic bytes, never report a visual proof', async (t) => {
  for (const assessment of ['problematic-ddraw-world', 'unknown-ddraw']) {
    const options = await setup(t);
    const buffer = png(
      { width: 1, height: 1, captureAssessment: assessment },
      Buffer.from([1, 2, 3, 0]),
    );
    const session = mock();
    const request = session.request;
    session.request = async (command) => (command === 'shot' ? buffer : request(command));
    const result = await execute(
      {
        id: 1,
        name: assessment,
        async fn({ game }) {
          await game.newGame();
          assert.equal(await game.screenshot('World visual observation'), undefined);
        },
      },
      { tests: [] },
      { ...options, screenshots: 'manual' },
      async () => session,
    );
    const step = result.steps.at(-1);
    assert.equal(result.status, 'passed'); // gameplay is separate from visual evidence
    assert.equal(step.image, undefined);
    assert.equal(step.captureAssessment, assessment);
    assert.match(step.diagnosticImage, /-diagnostic-/);
    assert.match(step.screenshotError, /Not verified as screenshot evidence/);
    assert.deepEqual(await readFile(join(options.folder, step.diagnosticImage)), buffer);
  }
});
