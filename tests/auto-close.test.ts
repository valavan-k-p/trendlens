import { describe, expect, it } from 'vitest';
import { tradeHitMessage, type TradeStatus } from '../src/core/trade-watch';
import { recentExit } from '../src/core/ai-entries';
import { lastExitLine } from '../src/core/ai/trading';

const t = { symbol: 'MCRO', underlying: 'CRUDEOIL', option: '7900 PE', entry: '273.5', stopLoss: '263.5', target: '288.5', since: 1, qty: 100 };
const st: TradeStatus = { basis: 'premium', price: 262.9, entry: 273.5, stopLoss: 263.5, target: 288.5, hit: 'sl' };

describe('stop-loss closes the trade', () => {
  it('says the trade was closed, with the rupees, and that a new entry is being looked for', () => {
    const m = tradeHitMessage(t, st, 263.5);
    expect(m.title).toBe('CRUDEOIL 7900 PE — STOP-LOSS HIT — trade closed');
    expect(m.body).toContain('Closed at 263.5 (−₹1,000) in History.');
    expect(m.body).toContain('Looking for a new entry.');
    const tg = tradeHitMessage(t, { ...st, price: 289, hit: 'target' }, 288.5);
    expect(tg.title).toBe('CRUDEOIL 7900 PE — TARGET HIT — trade closed');
    expect(tg.body).toContain('(+₹1,500)');
    expect(tg.body).not.toContain('Book it');
  });

  it('keeps the old message without an exit price', () => {
    expect(tradeHitMessage(t, st).title).toBe('CRUDEOIL 7900 PE — STOP-LOSS HIT, exit now');
  });

  it('tells the next review about the stopped-out trade for an hour', () => {
    const at = Date.UTC(2026, 11, 1, 17, 19);
    const x = { option: '7900 PE', entry: '273.5', exit: 263.5, kind: 'sl' as const, at };
    expect(recentExit(JSON.stringify(x), at + 30 * 60_000)).toEqual(x);
    expect(recentExit(JSON.stringify(x), at + 61 * 60_000)).toBeUndefined();
    expect(recentExit('{}', at)).toBeUndefined();
    expect(lastExitLine(x)).toBe('LAST TRADE: 7900 PE entry 273.5 stopped out at 263.5 (22:49 IST). Re-enter that side only on a fresh setup; take the other side if the move has reversed; else NO_TRADE.');
  });
});
