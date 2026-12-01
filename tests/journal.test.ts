import { describe, expect, it } from 'vitest';
import { journalCsv, resultOf, summarize, tradePnl, type JournalTrade } from '../src/core/journal';

const base: JournalTrade = { id: 'a', symbol: 'NIFTY#', underlying: 'NIFTY', option: '25900 PE', entry: '58.95', stopLoss: '56.50', target: '75.00', takenAt: Date.UTC(2026, 11, 1, 4, 51), status: 'open' };

describe('trade journal', () => {
  it('works out P/L per unit, percent and rupees', () => {
    expect(tradePnl({ ...base, exitPrice: 62.85 })).toMatchObject({ points: expect.closeTo(3.9, 5), pct: expect.closeTo(6.616, 2) });
    expect(tradePnl({ ...base, exitPrice: 52.2, qty: 75 })?.money).toBeCloseTo(-506.25, 2);
    expect(tradePnl(base)).toBeUndefined();
    expect(tradePnl({ ...base, entry: '140-145', exitPrice: 150 })?.points).toBe(10);
  });

  it('labels the result from the watcher hit', () => {
    expect(resultOf({ hit: { kind: 'sl', at: 1, price: 52.2 } })).toBe('sl');
    expect(resultOf({})).toBe('manual');
  });

  it('summarises wins, losses, win rate and hits', () => {
    const trades: JournalTrade[] = [
      { ...base, id: '1', status: 'closed', exitPrice: 52.2, hit: { kind: 'sl', at: 1, price: 52.2 }, qty: 75 },
      { ...base, id: '2', status: 'closed', exitPrice: 76, hit: { kind: 'target', at: 1, price: 75.2 }, qty: 75 },
      { ...base, id: '3', status: 'closed', exitPrice: 60 },
      { ...base, id: '4' },
    ];
    const s = summarize(trades);
    expect(s).toMatchObject({ total: 4, open: 1, closed: 3, wins: 2, losses: 1, slHits: 1, targetHits: 1 });
    expect(s.winRate).toBeCloseTo(66.67, 1);
    expect(s.points).toBeCloseTo(-6.75 + 17.05 + 1.05, 5);
    expect(s.money).toBeCloseTo((-6.75 + 17.05) * 75, 2);
  });

  it('exports CSV with quoting', () => {
    const csv = journalCsv([{ ...base, status: 'closed', exitPrice: 60, aiNote: 'Bearish, "clean" break, below VWAP' }]);
    const [head, row] = csv.trim().split('\n');
    expect(head.startsWith('taken_at,symbol,option')).toBe(true);
    expect(row).toContain('NIFTY#,25900 PE');
    expect(row).toContain('"Bearish, ""clean"" break, below VWAP"');
  });
});

describe('index-level trades', () => {
  it('count as a win or loss but stay out of the premium P/L total', () => {
    const s = summarize([
      { ...base, id: '1', status: 'closed', exitPrice: 60 },
      { ...base, id: '2', option: '84000 CE', entry: '84668', stopLoss: '84519', status: 'closed', exitPrice: 84519, basis: 'spot' },
    ]);
    expect(s).toMatchObject({ wins: 1, losses: 1 });
    expect(s.points).toBeCloseTo(1.05, 5);
  });
});
