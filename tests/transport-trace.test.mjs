import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { Connection } from '../src/transport/connection.ts';
import { TransportTrace } from '../src/transport/trace.ts';

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'e2e-transport-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'transport.jsonl');
  const trace = new TransportTrace({
    file,
    alias: 'bot-a',
    session: 'session-a',
    mode: 'raw',
    ...options,
  });
  const read = async () => (await readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);
  return { trace, file, dir, read };
}

function mock(connection, response) {
  const commands = [];
  const socket = new Duplex({
    read() {},
    write(buffer, encoding, done) {
      const command = buffer.toString().trim();
      commands.push(command);
      done();
      const value = response(command);
      if (value === undefined) return;
      const body = Buffer.from(JSON.stringify(value));
      const frame = Buffer.alloc(body.length + 8);
      frame.writeUInt32LE(body.length);
      body.copy(frame, 8);
      setImmediate(() => socket.push(frame));
    },
  });
  connection.attach(socket);
  return { commands, socket };
}

test('actual Connection records read, actions, engine error and timeout without altering responses', async (t) => {
  const { trace, read } = await fixture(t);
  const c = new Connection('auto', trace);
  const { commands } = mock(c, (command) => {
    if (command === 'sense dialog')
      return { options: [{ id: 2, text: 'Ask Xardas' }], token: 'SECRET-MARKER' };
    if (command === 'key ACTION_USE 1') return { receiptId: 'r1', accepted: true };
    if (command === 'sense choose 99') return { error: 'Invalid dialogue choice' };
    return undefined;
  });
  assert.equal((await c.request('sense dialog')).options[0].id, 2);
  assert.deepEqual(await c.request('key ACTION_USE 1'), { receiptId: 'r1', accepted: true });
  await assert.rejects(c.request('sense choose 99'), /Invalid dialogue choice/);
  await assert.rejects(c.request('advance 1', 10), /Timeout/);
  await trace.close();
  assert.deepEqual(commands, ['sense dialog', 'key ACTION_USE 1', 'sense choose 99', 'advance 1']);
  const rows = await read();
  assert.equal(rows.length, 8);
  assert.equal(
    rows.some((row) => JSON.stringify(row).includes('SECRET-MARKER')),
    false,
  );
  for (let i = 0; i < rows.length; i += 2) {
    assert.equal(rows[i].event, 'request');
    assert.equal(rows[i + 1].event, 'response');
    assert.equal(rows[i].requestId, rows[i + 1].requestId);
    assert.equal(rows[i].sequence, i / 2 + 1);
    assert.ok(rows[i + 1].latencyMs >= 0);
  }
  assert.equal(rows[1].summary.options[0].text, 'Ask Xardas');
  assert.equal(rows[3].summary.receiptId, 'r1');
  assert.equal(rows[5].transport, 'error');
  assert.equal(rows[5].summary.error, 'Invalid dialogue choice');
  assert.equal(rows[5].sent, true);
  assert.equal(rows[5].received, true);
  assert.equal(rows[7].sent, true);
  assert.equal(rows[7].received, false);
  assert.match(rows[7].error, /Timeout/);
});

test('same correlation schema segments client/sample and independent session files', async (t) => {
  const a = await fixture(t, { mode: 'summary' });
  const b = await fixture(t, { alias: 'bot-b', session: 'session-b' });
  await Promise.all([
    a.trace.run('client', 'observe', async () => ({
      hero: { hp: 40, xp: 20 },
      unrelated: 'private',
    })),
    b.trace.run('bridge', 'menu ENTER', async () => ({ status: 'ok' })),
    a.trace.run('observation-sample', 'observe', async () => ({ tick: 2 })),
  ]);
  await Promise.all([a.trace.close(), b.trace.close()]);
  const rows = await a.read();
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => r.session === 'session-a'));
  assert.ok(rows.every((r) => !JSON.stringify(r).includes('private')));
  const client = rows.find((row) => row.source === 'client' && row.event === 'response');
  assert.equal(client.raw, null);
  assert.equal(client.summary.hero.hp, 40);
  assert.ok(rows.some((r) => r.source === 'observation-sample'));
  assert.ok((await b.read()).every((r) => r.session === 'session-b'));
});

test('redacts command text, credentials, paths and binary, bounds raw payload', async (t) => {
  const { trace, read } = await fixture(t);
  const value = {
    binary: Buffer.from('pixel-secret'),
    nested: { password: 'MY-PASSWORD', headers: { authorization: 'AUTH' } },
    path: 'C:\\Users\\Somebody\\Documents',
    description: 'test person@example.com',
    huge: Array.from({ length: 100 }, () => 'x'.repeat(2048)),
  };
  assert.equal(await trace.run('client', 'console MY-CREDENTIAL', async () => value), value);
  await trace.close();
  const rows = await read();
  assert.equal(rows[0].command, 'console [redacted-text]');
  const serialized = JSON.stringify(rows);
  for (const needle of [
    'pixel-secret',
    'MY-PASSWORD',
    'AUTH',
    'Somebody',
    'person@example.com',
    'MY-CREDENTIAL',
  ])
    assert.equal(serialized.includes(needle), false);
  assert.equal(rows[1].truncated, true);
});

test('rotates bounded files and explicitly reports overflow without blocking request', async (t) => {
  const { trace, dir } = await fixture(t, { maxBytes: 1200, rotations: 2, maxPending: 2 });
  await Promise.all(
    Array.from({ length: 30 }, () => trace.run('bridge', 'advance 1', async () => true)),
  );
  await trace.close();
  const names = await readdir(dir);
  assert.ok(names.length <= 3);
  const all = (
    await Promise.all(
      names.map(async (n) => {
        const file = join(dir, n);
        assert.ok((await stat(file)).size <= 1200);
        return readFile(file, 'utf8');
      }),
    )
  ).join('');
  assert.match(all, /"event":"gap"/);
  for (const line of all.trim().split('\n')) JSON.parse(line);
});

test('writer failure and disabled Connection do not change game result', async (t) => {
  const f = await fixture(t);
  const warnings = [];
  const trace = new TransportTrace({
    file: join(f.dir, 'missing-directory', 'trace.jsonl'),
    alias: 'a',
    session: 'b',
    mode: 'summary',
    warn: (line) => warnings.push(line),
  });
  const c = new Connection('auto', trace);
  mock(c, () => true);
  assert.equal(await c.request('advance 1'), true);
  await trace.close();
  assert.equal(warnings.length, 1);
  assert.equal(await c.request('key ACTION_USE 1'), true);
  const normal = new Connection();
  mock(normal, () => ({ hero: { hp: 20 } }));
  assert.deepEqual(await normal.request('get_state'), { hero: { hp: 20 } });
});

test('actual live owner publishes traceFile and logs authenticated cached client request', async (t) => {
  const { dir } = await fixture(t);
  const old = process.env.GOTHIC_TEST_LIVE_DIR;
  process.env.GOTHIC_TEST_LIVE_DIR = join(dir, 'ipc');
  t.after(() => {
    if (old === undefined) delete process.env.GOTHIC_TEST_LIVE_DIR;
    else process.env.GOTHIC_TEST_LIVE_DIR = old;
  });
  const { runLive } = await import('../src/live/owner.ts');
  const { connectLive } = await import('../src/live/ipc.ts');
  const { mkdir } = await import('node:fs/promises');
  const game = join(dir, 'fake-game');
  await mkdir(game);
  const finished = new AbortController();
  const ready = Promise.withResolvers();
  let tick = 0;
  let attachedTrace;
  const launch = async (options) => {
    attachedTrace = options.transportTrace;
    return {
      live: { pid: 123, window: 1, gameActions: true, perception: true },
      request: (command) =>
        attachedTrace.run('bridge', command, async () => ({
          world: 'WORLD',
          frame: ++tick,
          hero: { hp: 40, x: 0, y: 0, z: 0 },
          nearby: [],
        })),
      close: async () => {},
    };
  };
  const result = runLive(
    'test-trace',
    {
      out: dir,
      game,
      profile: 'Test.ini',
      gameLanguage: 'en',
      slot: 1,
      newGame: false,
      sync: '',
      headed: false,
      policy: 'assisted',
      traceMode: 'summary',
    },
    finished.signal,
    ready.resolve,
    launch,
  );
  const info = await Promise.race([ready.promise, result]);
  assert.ok(info.traceFile);
  assert.ok(attachedTrace);
  const send = await connectLive('test-trace');
  try {
    assert.equal((await send('info')).id, info.id);
    assert.equal((await send('get_state')).hero.hp, 40);
  } finally {
    send.close();
    finished.abort();
    await result;
  }
  const rows = (await readFile(info.traceFile, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.every((row) => row.alias === 'test-trace' && row.session === info.id));
  assert.ok(rows.some((row) => row.source === 'bridge' && row.command === 'load 1'));
  assert.ok(
    rows.some(
      (row) => row.source === 'client' && row.command === 'info' && row.event === 'response',
    ),
  );
  assert.ok(
    rows.some(
      (row) => row.source === 'client' && row.command === 'get_state' && row.event === 'response',
    ),
  );
});
