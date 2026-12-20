import type { Game } from './game.ts';
import { Locator } from './locator.ts';
import { bounded, identifier } from './arguments.ts';
import type { GameState, Request, TradeItem, TradeState } from './types.ts';

function isStack(item: unknown): item is TradeItem {
  return (
    !!item &&
    typeof item === 'object' &&
    'instance' in item &&
    typeof item.instance === 'string' &&
    'amount' in item &&
    typeof item.amount === 'number' &&
    Number.isInteger(item.amount) &&
    item.amount > 0 &&
    'value' in item &&
    typeof item.value === 'number' &&
    Number.isFinite(item.value)
  );
}

function isStock(value: unknown): value is readonly TradeItem[] {
  return Array.isArray(value) && value.every(isStack);
}

function isTrade(value: unknown): value is TradeState {
  if (
    !value ||
    typeof value !== 'object' ||
    !('stock' in value) ||
    !isStock(value.stock) ||
    !('mode' in value)
  )
    return false;
  if (value.mode === 'gold') return true;
  return (
    value.mode === 'barter' &&
    'offered' in value &&
    isStock(value.offered) &&
    'requested' in value &&
    isStock(value.requested) &&
    'offeredValue' in value &&
    Number.isFinite(value.offeredValue) &&
    'requestedValue' in value &&
    Number.isFinite(value.requestedValue)
  );
}

/**
 * Controls a real merchant window. Gothic II charges gold immediately, while
 * Gothic I holds the two sides of an offer until acceptance or cancellation.
 * Counts default to one unit and must fit one stack (1–10000). A merchant can refuse a transfer. Assert the resulting inventories.
 */
export class Trade {
  private readonly game: Game;
  private readonly read: Request;
  private readonly act: (command: string) => Promise<GameState>;

  /** Bind trade commands to an existing session. In scenarios use game.trade directly. */
  constructor(game: Game, read: Request, act: (command: string) => Promise<GameState>) {
    this.game = game;
    this.read = read;
    this.act = act;
  }

  /** Select the merchant's dialogue option and wait for the trade window. */
  async open(option: string): Promise<GameState> {
    const state = await this.game.dialog.choose(option);
    if (!state.trade) throw Error('Trade window did not open for ' + option);
    return state;
  }

  private async snapshot(): Promise<TradeState> {
    const value = await this.read('stock');
    if (!isTrade(value)) throw Error('Invalid trade response');
    return value;
  }

  /** Read the merchant's stock and, in Gothic I, the two trays and their values. */
  inspect(): Promise<TradeState> {
    return this.game.step('stock', () => this.snapshot());
  }

  /** Locate the total units of an item across all stacks in the merchant's stock. */
  item(instance: string): Locator<number> {
    const id = identifier(instance);
    return new Locator(this.game, 'stock ' + id, async () => {
      const { stock } = await this.snapshot();
      return stock.reduce((sum, item) => (item.instance === id ? sum + item.amount : sum), 0);
    });
  }

  private transfer(op: 'buy' | 'sell' | 'offer' | 'request', instance: string, count: number) {
    return this.act(op + ' ' + identifier(instance) + ' ' + bounded(count, 10000));
  }

  /**
   * Gothic II. Attempt an immediate purchase with gold.
   * @param instance Script identifier in the merchant's stock.
   * @param count Units to buy from one stack. Defaults to one.
   * @returns Game state after the attempt. Check inventory and gold to confirm success.
   * @example
   * await game.trade.buy('ITFO_WINE', 2);
   */
  buy(instance: string, count = 1): Promise<GameState> {
    return this.transfer('buy', instance, count);
  }
  /** Gothic II. Attempt an immediate sale at the merchant's buying rate. */
  sell(instance: string, count = 1): Promise<GameState> {
    return this.transfer('sell', instance, count);
  }
  /** Gothic I. Move goods from the merchant to the requested tray. */
  request(instance: string, count = 1): Promise<GameState> {
    return this.transfer('request', instance, count);
  }
  /** Gothic I. Move the hero's goods to the offered tray. */
  offer(instance: string, count = 1): Promise<GameState> {
    return this.transfer('offer', instance, count);
  }
  /** Gothic I. Ask the merchant to settle the exchange. A rejected offer leaves the window open. */
  accept(): Promise<GameState> {
    return this.act('accepttrade');
  }
  /** Gothic I. Return both pending trays to their owners. */
  reset(): Promise<GameState> {
    return this.act('resettrade');
  }
  /** Close the window and discard pending barter offers. Completed transactions stand. */
  close(): Promise<GameState> {
    return this.act('closetrade');
  }
}
