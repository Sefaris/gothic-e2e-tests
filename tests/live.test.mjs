import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { runLive } from '../src/live/owner.ts';
import { Studio } from '../src/studio/controller.ts';
import { serve } from '../src/studio/server.ts';
import { runtime, standard } from '../src/project/settings.ts';
import { connectLive, listSessions } from '../src/live/ipc.ts';
import { updateAgent } from '../src/project/skill.ts';

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'gt-'));
  const dir = process.env.GOTHIC_TEST_LIVE_DIR;
  process.env.GOTHIC_TEST_LIVE_DIR = join(root, 'ipc');
  t.after(async () => {
    if (dir) process.env.GOTHIC_TEST_LIVE_DIR = dir;
    else delete process.env.GOTHIC_TEST_LIVE_DIR;
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function instance(root, name, x = 0, gameActions = true) {
  const game = join(root, name);
  const commands = [];
  let frame = 0,
    inflight = false,
    weaponMode = 0;
  const options = {
    game,
    profile: 'Test.ini',
    out: root,
    gameLanguage: 'en',
    slot: 1,
    newGame: false,
    policy: 'assisted',
    sync: 'SYNC_TICK',
    headed: false,
  };
  const launch = async (opts) => {
    assert.equal(opts.live, true);
    assert.equal(opts.timeMultiplier, 1);
    return {
      live: { pid: x + 1, window: 1, gameActions, perception: gameActions },
      request: async (command) => {
        assert.equal(inflight, false);
        inflight = true;
        commands.push(command);
        await delay(1);
        inflight = false;
        if (command === 'global SYNC_TICK') return x;
        if (command.startsWith('sense scan '))
          return { tick: frame, hero: { hp: 30, x: frame }, nearby: [] };
        if (command === 'releasekeys' || command.startsWith('face ')) return true;
        if (command === 'shot') return Buffer.from('png');
        if (command === 'key ACTION_WEAPON 1') weaponMode = weaponMode ? 0 : 3;
        return { world: 'WORLD', frame: ++frame, hero: { hp: 30, x, y: 5, z: 0, weaponMode } };
      },
      close: async () => {
        commands.push('quit');
      },
    };
  };
  return {
    options,
    launch,
    commands,
    async start() {
      await mkdir(game, { recursive: true });
      const ready = Promise.withResolvers();
      const controller = new AbortController();
      const done = runLive(name, options, controller.signal, ready.resolve, launch);
      await Promise.race([ready.promise, done]);
      const send = await connectLive(name);
      return {
        send,
        done,
        stop: async () => {
          controller.abort();
          await done;
        },
      };
    },
  };
}

test('live owns one copy, ticks between inputs and releases keys on shutdown', async (t) => {
  const root = await sandbox(t);
  const bot = instance(root, 'bot');
  const live = await bot.start();
  try {
    const { send } = live;
    assert.equal((await listSessions())[0].name, 'bot');
    const before = await send('get_state');
    assert.deepEqual(before.sync, { SYNC_TICK: 0 });
    assert.equal((await send('move forward 70')).moving, 'FORWARD');
    await delay(180);
    const after = await send('get_state');
    assert.ok(after.frame > before.frame);
    assert.equal(after.moving, null);
    assert.ok(bot.commands.includes('keyup ACTION_FORWARD'));
    await Promise.all(
      [
        'mouse move -2 0',
        'mouse click right',
        'mouse wheel up',
        'press Ctrl+Up',
        'interact',
        'down F',
      ].map((cmd) => send(cmd)),
    );
    await send('stop');
    for (const cmd of [
      'mousemove -2 0',
      'key MOUSE_RIGHT 1',
      'mousewheel UP',
      'key CTRL+UP 1',
      'key ACTION_USE 1',
      'releasekeys',
    ])
      assert.ok(bot.commands.includes(cmd), cmd);
    const { file } = await send('shot');
    assert.equal(await readFile(file, 'utf8'), 'png');
    for (const cmd of [
      'load 8',
      'move forward 0',
      'move forward 60001',
      'follow bot',
      'press nope',
      'press W+W',
      'shot ../file',
      'interact\nquit',
    ])
      await assert.rejects(send(cmd));
    const other = instance(root, 'other');
    await mkdir(other.options.game);
    await assert.rejects(
      runLive('bot', other.options, new AbortController().signal, () => {}, other.launch),
      /already in use/,
    );
    await assert.rejects(
      runLive('other', bot.options, new AbortController().signal, () => {}, bot.launch),
      /already in use/,
    );
    assert.equal((await send('info')).id, before.session.id);
    await send('quit');
    await live.done;
  } finally {
    await live.stop();
  }
  assert.deepEqual(bot.commands.slice(-2), ['releasekeys', 'quit']);
  assert.deepEqual(await listSessions(), []);
});

test('streaming observations share the bridge and disconnection stops only the attached owner', async (t) => {
  const bot = instance(await sandbox(t), 'bot');
  const { send, stop } = await bot.start();
  const first = await connectLive('bot', true);
  const second = await connectLive('bot', true);
  const stream = new AbortController();
  const samples = [];
  try {
    const reading = send.subscribe(
      'observe subscribe rate=10 radius=800',
      stream.signal,
      (value) => {
        samples.push(value);
        if (samples.length === 2) stream.abort();
      },
    );
    const move = await first('move forward 5000');
    const turn = await second('turn left 5000');
    first.close();
    await reading;
    assert.ok(bot.commands.includes('sense scan all 800 120 20 0'));
    assert.equal(samples.length, 2);
    assert.ok(samples[1].tick > samples[0].tick);
    assert.equal((await send('action status ' + move.actionId)).status, 'cancelled');
    assert.equal((await second('observe')).actionId, turn.actionId);
    second.close();
    await delay(120);
    assert.equal((await send('action status ' + turn.actionId)).status, 'cancelled');
    assert.equal((await send('get_state')).moving, null);
    const keyboard = await connectLive('bot', true);
    const key = await keyboard('down W');
    keyboard.close();
    await delay(120);
    assert.equal((await send('action status ' + key.actionId)).status, 'cancelled');
    assert.equal(bot.commands.filter((cmd) => cmd === 'releasekeys').length, 2);
  } finally {
    stream.abort();
    first.close();
    second.close();
    await stop();
  }
});

test('compare and follow use separate snapshots and stop on peer loss without switching to a replacement', async (t) => {
  const root = await sandbox(t);
  const bot = instance(root, 'bot');
  const human = instance(root, 'player', 1000);
  const a = await bot.start();
  let b;
  try {
    b = await human.start();
    const diff = await a.send('compare player');
    assert.equal(diff.distance, 1000);
    assert.deepEqual(diff.syncDifferences, ['SYNC_TICK']);
    assert.equal((await a.send('follow player')).following, 'player');
    assert.ok(bot.commands.includes('face 1000 0'));
    const old = b.send;
    await b.stop();
    b = await human.start();
    await assert.rejects(old('stop'));
    await delay(400);
    const last = await a.send('get_state');
    assert.equal(last.moving, null);
    assert.equal(last.following, null);
    assert.ok(last.controlError);
  } finally {
    await b?.stop();
    await a.stop();
  }
});

test('live game actions release chords, retrigger attacks and respect weapon mode', async (t) => {
  const bot = instance(await sandbox(t), 'bot');
  const { send, stop } = await bot.start();
  try {
    assert.equal((await send('draw')).hero.weaponMode, 3);
    assert.equal((await send('draw')).hero.weaponMode, 3);
    assert.equal((await send('turn right 5000')).moving, 'TURN_RIGHT');
    const attack = await send('attack left 5000');
    assert.equal(attack.action, 'ATTACK_LEFT');
    assert.equal(attack.moving, null);
    for (const bad of [
      'attack left 0',
      'attack 60001',
      'attack back',
      'attack left right',
      'attack 100 200',
      'block forward',
      'turn back 30',
      'draw 1',
      'inventory now',
    ])
      await assert.rejects(send(bad));
    assert.equal((await send('get_state')).action, 'ATTACK_LEFT');
    assert.equal((await send('attack left')).action, 'ATTACK_LEFT');
    assert.equal((await send('block 60')).action, 'BLOCK');
    await delay(180);
    assert.equal((await send('get_state')).action, null);
    assert.equal((await send('sheath')).hero.weaponMode, 0);
    assert.equal((await send('sheath')).hero.weaponMode, 0);
    for (const cmd of ['jump', 'sneak', 'inventory']) await send(cmd);
    assert.deepEqual(
      bot.commands.filter((cmd) => cmd.startsWith('key')),
      [
        'key ACTION_WEAPON 1',
        'keydown ACTION_TURN_RIGHT',
        'keyup ACTION_TURN_RIGHT',
        'keydown ACTION_ATTACK_LEFT',
        'keyup ACTION_ATTACK_LEFT',
        'keydown ACTION_ATTACK_LEFT',
        'keyup ACTION_ATTACK_LEFT',
        'keydown ACTION_BLOCK',
        'keyup ACTION_BLOCK',
        'key ACTION_WEAPON 1',
        'key ACTION_JUMP 1',
        'key ACTION_SNEAK 1',
        'key ACTION_INVENTORY 1',
      ],
    );
    assert.equal((await send('attack')).action, 'ATTACK');
    assert.equal((await send('attack forward 60000')).action, 'ATTACK');
    assert.equal((await send('attack right 5000')).action, 'ATTACK_RIGHT');
    assert.equal((await send('stop')).action, null);
    assert.ok(bot.commands.includes('releasekeys'));
  } finally {
    await stop();
  }
});

test('older live bridges can still move and get a clear update message for combat', async (t) => {
  const bot = instance(await sandbox(t), 'bot', 0, false);
  const { send, stop } = await bot.start();
  try {
    await send('move forward 5000');
    await assert.rejects(send('attack'), /Update GothicTest.dll/);
    await assert.rejects(send('observe'), /Update GothicTest.dll/);
    assert.equal((await send('get_state')).moving, 'FORWARD');
    assert.ok(!bot.commands.includes('keydown ACTION_ATTACK'));
  } finally {
    await stop();
  }
});

test('attach reads multiple JSON commands and detach leaves the game running', async (t) => {
  const root = await sandbox(t);
  const owner = await instance(root, 'test').start();
  try {
    const cli = join(import.meta.dirname, '../src/run.ts');
    const child = spawn(process.execPath, [cli, 'attach', 'test'], { windowsHide: true });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stdin.end('get_state\nmove left 500\nattack left 500\nstop\ndetach\nquit\n');
    assert.equal((await once(child, 'close'))[0], 0);
    const replies = out
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(replies.length, 5);
    assert.equal(replies[2].moving, 'LEFT');
    assert.equal(replies[3].action, 'ATTACK_LEFT');
    assert.equal(replies[4].action, null);
    assert.equal((await owner.send('get_state')).moving, null);
  } finally {
    await owner.stop();
  }
});

test('startup failure clears locks and older DLLs never receive live commands', async (t) => {
  const root = await sandbox(t);
  const bot = instance(root, 'bot');
  await mkdir(bot.options.game);
  let closed = false;
  await assert.rejects(
    runLive(
      'bot',
      bot.options,
      new AbortController().signal,
      () => {},
      async () => ({
        close: async () => {
          closed = true;
        },
        request: assert.fail,
      }),
    ),
    /Update GothicTest.dll/,
  );
  assert.ok(closed);
  const next = await bot.start();
  await next.stop();
});

test('Studio can control external clients without test discovery and rejects stale targets', async (t) => {
  const root = await sandbox(t);
  const config = join(root, 'config.json');
  const studio = new Studio(
    { ...runtime(config, standard), config, settings: standard, input: root, grep: '' },
    [],
  );
  const panel = await serve(studio);
  const bot = await instance(root, 'bot').start();
  const endpoint = panel.url + 'live';
  const post = (id, origin = new URL(panel.url).origin, command = 'attack right') =>
    fetch(endpoint, {
      method: 'POST',
      headers: { origin },
      body: JSON.stringify({ action: 'send', name: 'bot', id, command }),
    });
  try {
    const {
      sessions: [game],
    } = await (await fetch(endpoint)).json();
    assert.equal(game.name, 'bot');
    assert.equal((await post(game.id, 'http://other.example')).status, 404);
    assert.equal((await post('stale')).status, 400);
    const result = await (await post(game.id)).json();
    assert.equal(result.hero.hp, 30);
    assert.equal(result.action, 'ATTACK_RIGHT');
    const view = await (await post(game.id, undefined, 'observe')).json();
    assert.equal(view.actionId, result.actionId);
    assert.deepEqual(view.nearby, []);
    assert.deepEqual(studio.report.catalog, []);
  } finally {
    panel.close();
    await bot.stop();
  }
});

test('agent refresh is read-only in check mode, backs up edits and preserves project guidance', async (t) => {
  const root = await sandbox(t);
  const agent = join(root, 'AGENTS.md');
  const skill = join('.agents', 'skills', 'gothic-e2e', 'SKILL.md');
  await writeFile(agent, 'Project rules\r\n');
  const dry = await updateAgent(root, true);
  assert.equal(dry.current, false);
  assert.equal(await readFile(agent, 'utf8'), 'Project rules\r\n');
  await assert.rejects(readFile(join(root, skill)));
  await updateAgent(root);
  await writeFile(join(root, skill), 'hand edited');
  await writeFile(
    agent,
    (await readFile(agent, 'utf8')).replace('get_state', 'outdated') + '\r\nOther rules',
  );
  const { backup } = await updateAgent(root);
  assert.equal(await readFile(join(backup, skill), 'utf8'), 'hand edited');
  const text = await readFile(agent, 'utf8');
  assert.match(text, /^Project rules\r\n/);
  assert.match(text, /get_state/);
  assert.match(text, /Other rules$/);
  assert.equal((await updateAgent(root, true)).current, true);
  assert.deepEqual((await updateAgent(root)).files, []);
  await writeFile(agent, '<!-- gothic-e2e:begin -->');
  await assert.rejects(updateAgent(root), /markers/);
  const custom = 'Read .agents/skills/gothic-e2e/SKILL.md for details.';
  await writeFile(agent, custom);
  assert.deepEqual((await updateAgent(root)).files, []);
  assert.equal(await readFile(agent, 'utf8'), custom);
});
