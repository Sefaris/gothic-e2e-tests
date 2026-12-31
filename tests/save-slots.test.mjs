import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/api/game.ts';
import { LiveControl } from '../src/live/control.ts';

function fixture(count, policy = 'fair') {
  const rows = Array.from({ length: count }, (_, i) => ({
    slot: i + 1,
    occupied: false,
    consistent: true,
    revision: null,
  }));
  const calls = [];
  const state = {
    world: 'WORLD',
    frame: 3,
    stateGeneration: 1,
    hero: { hp: 30, guild: 2, xp: 4, level: 1, x: 0, y: 0, z: 0, animations: [] },
  };
  const options = { stale: false };
  let write = 0;
  const request = async (c) => {
    calls.push(c);
    if (c === 'saveslots') return structuredClone(rows);
    if (c === 'sense journal all') return [];
    if (c === 'releasekeys' || c.startsWith('overlay ')) return true;
    if (c === 'newgame' || c.startsWith('load ')) {
      if (!options.stale) state.stateGeneration++;
      state.hero.hp = 30;
    } else if (c.startsWith('save ') || c.startsWith('sense checkpoint ')) {
      const [, slot, overwrite] = /^(?:save|sense checkpoint) (\d+)( overwrite)?$/.exec(c);
      const row = rows[Number(slot) - 1];
      if (!row) throw Error('Slot unavailable');
      if (row.occupied && !overwrite) throw Error('Choose an empty regular slot');
      row.occupied = true;
      row.revision = String(++write);
      return structuredClone({ ...state, savedSlot: row });
    } else assert.equal(c, 'advance 1');
    return structuredClone(state);
  };
  const game = new Game(request, async (_, run) => run(), { slot: count });
  const info = {
    id: 'same',
    pid: 42,
    policy,
    maneuvers: true,
    saveSlots: true,
    dialogReceipts: true,
    debugOverlay: true,
  };
  const live = new LiveControl(info, request, '.', []);
  return { game, live, send: (c) => live.execute(c), rows, calls, state, options, info };
}

for (const n of [15, 20]) {
  test('classic protects every occupied title, including its own, in slot ' + n, async () => {
    const { game, calls } = fixture(n);
    assert.equal((await game.saveSlots()).length, n);
    await game.newGame();
    assert.equal((await game.saveSlot()).savedSlot.revision, '1');
    await assert.rejects(game.saveSlot(n, { overwrite: false }), /empty/);
    await assert.rejects(game.saveSlot(n), /empty/);
    const count = calls.length;
    for (const bad of [0, null, 'true', 1])
      assert.throws(() => game.saveSlot(n, { overwrite: bad }));
    assert.throws(() => game.saveSlot(undefined, { overwrite: true }));
    assert.equal(calls.length, count);
    assert.equal((await game.saveSlot(n, { overwrite: true })).savedSlot.revision, '2');
    assert.equal((await game.saveSlots()).at(-1).revision, '2');
    assert.equal((await game.load(n)).hero.hp, 30);
  });
  for (const policy of ['fair', 'assisted'])
    test(
      policy + ' Live refuses implicit writes and retires stale receipts in slot ' + n,
      async () => {
        const { live, send, rows, calls, info } = fixture(n, policy);
        await live.frame('newgame');
        assert.equal((await send('checkpoint slots')).length, n);
        const first = await send('checkpoint save ' + n);
        for (const arg of ['', ' overwrite=false', ' overwrite=yes', ' overwrite=true extra'])
          await assert.rejects(send('checkpoint save ' + n + arg));
        for (const bad of [0, -1, n + 1, '1.2', '2x'])
          await assert.rejects(send('checkpoint save ' + bad + ' overwrite=true'));
        const next = await send('checkpoint save ' + n + ' overwrite=true');
        assert.notEqual(first.checkpointId, next.checkpointId);
        const load = 'checkpoint load ' + n + ' receipt=';
        await assert.rejects(send(load + first.checkpointId), /stale/);
        assert.equal((await send(load + next.checkpointId)).restored, true);
        rows.at(-1).revision = 'external';
        await assert.rejects(send(load + next.checkpointId), /changed on disk/);
        assert.equal(calls.filter((c) => c.startsWith('load ')).length, 1);
        info.saveSlots = false;
        await assert.rejects(send('checkpoint save 1 overwrite=true'), /Update/);
        assert(!calls.includes('sense checkpoint 1 overwrite'));
      },
    );
}
test('newgame releases input and confirms a live generation after death, fails closed on stale state', async () => {
  const { live, send, state, calls, options } = fixture(20);
  state.hero.hp = 0;
  await live.frame('advance 1');
  for (let i = 0; i < 2; ++i) {
    const result = await send('newgame');
    assert.equal(result.sessionId, 'same');
    assert.equal(result.hp, 30);
    assert.notEqual(result.stateGeneration, result.previousGeneration);
    assert.match(result.stateHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(calls.slice(-2), ['releasekeys', 'newgame']);
    assert.deepEqual(await send('newgame status'), result);
  }
  options.stale = true;
  await assert.rejects(send('newgame'), /not confirmed/);
  assert.equal((await send('newgame status')).status, 'failed');
  state.menuOpen = true;
  await live.frame('advance 1');
  await assert.rejects(send('newgame'), /Resume/);
  await assert.rejects(send('newgame 4'));
  assert.equal(calls.filter((c) => c === 'newgame').length, 3);
  assert(!calls.some((c) => c.includes('save') || c.includes('checkpoint')));
});
test('overlay accepts literal UTF-8 only, never dispatches text as input or code', async () => {
  const { game, live, send, calls } = fixture(20);
  await live.frame('newgame');
  await game.overlay.set('name', 'Zażółć | quit', { ttl: 0, color: '#00ffaa', x: 100 });
  await game.overlay.remove('name');
  await game.overlay.clear();
  await send('overlay set choice y=50 x=25 ttl=2000 color=FF00AA Nie  idę');
  await send('overlay set choice -- x=1');
  await send('overlay remove choice');
  await send('overlay clear');
  assert.deepEqual(calls.slice(1), [
    'overlay set name 100 0 0 00ffaa Zażółć | quit',
    'overlay remove name',
    'overlay clear',
    'overlay set choice 25 50 2000 FF00AA Nie  idę',
    'overlay set choice 0 0 3000 FFFFFF x=1',
    'overlay remove choice',
    'overlay clear',
  ]);
  const before = calls.length;
  for (const text of ['a\nquit', '\0', '\u007f', 'ę'.repeat(33), ' ', '\ud800'])
    await assert.rejects(game.overlay.set('a', text));
  for (const payload of [
    'set x x=101 a',
    'set a ttl=600001 b',
    'set a color=no x',
    'remove a b',
    'clear a',
    'set a a\nquit',
    'set a x=1 x=1 text',
  ])
    await assert.rejects(send('overlay ' + payload));
  assert.equal(calls.length, before);
});
