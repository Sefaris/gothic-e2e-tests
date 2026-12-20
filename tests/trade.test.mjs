import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, expect } from '../src/index.ts';

function session(stock) {
  const calls = [];
  const game = new Game(
    async (command) => {
      calls.push(command);
      if (command === 'stock') return stock;
      return { trade: stock.mode, dialog: true, selecting: false };
    },
    (_, run) => run(),
  );
  return { game, calls };
}

test('dialogue yields to an open trade window and gold commands keep exact quantities', async () => {
  const { game, calls } = session({
    mode: 'gold',
    stock: [
      { instance: 'WINE', amount: 3, value: 20 },
      { instance: 'WINE', amount: 2, value: 20 },
    ],
  });
  await game.trade.open('dia_trade');
  await expect(game.trade.item('wine')).toBe(5, { timeout: 0 });
  await game.trade.buy('wine', 2);
  await game.trade.sell('wine');
  await game.trade.close();
  assert.deepEqual(calls, ['choose DIA_TRADE', 'stock', 'buy WINE 2', 'sell WINE 1', 'closetrade']);
});

test('barter keeps pending stock separate from the merchant and rejects invalid quantities', async () => {
  const stock = {
    mode: 'barter',
    stock: [],
    requested: [],
    offered: [{ instance: 'ORE', amount: 10, value: 1 }],
    offeredValue: 10,
    requestedValue: 0,
  };
  const { game, calls } = session(stock);
  await game.trade.request('PICK', 2);
  await game.trade.offer('ORE', 20);
  assert.deepEqual(await game.trade.inspect(), stock);
  await game.trade.reset();
  await game.trade.accept();
  assert.throws(() => game.trade.offer('ORE', 0));
  assert.throws(() => game.trade.buy('ITEM', 10001));
  assert.deepEqual(calls, ['request PICK 2', 'offer ORE 20', 'stock', 'resettrade', 'accepttrade']);
});

test('invalid merchant replies fail before comparison', async () => {
  for (const entry of [
    { mode: 'barter', stock: [] },
    { mode: 'gold', stock: [{ amount: -1 }] },
    { mode: 'unknown', stock: [] },
  ]) {
    await assert.rejects(session(entry).game.trade.inspect(), /Invalid trade/);
  }
});
