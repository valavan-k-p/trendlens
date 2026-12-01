import { describe, expect, it } from 'vitest';
import { applySizing, DEFAULT_SIZING, sizeFor, sizingLine } from '../src/core/entry-size';
import { entryMessage, isRepeat, type AiEntry } from '../src/core/ai-entries';
import type { TradeSignal } from '../src/core/ai/trading';

describe('rupee-sized entries', () => {
  it('turns ₹1000-1500 into premium points from the lot size', () => {
    const n = sizeFor('NIFTY', DEFAULT_SIZING)!;
    expect(n).toMatchObject({ lotSize: 65, units: 65 });
    expect(n.minPts).toBeCloseTo(15.38, 2);
    expect(n.maxPts).toBeCloseTo(23.08, 2);
    expect(sizeFor('SENSEX', DEFAULT_SIZING)!.units).toBe(20);
    expect(sizeFor('BANKNIFTY', { ...DEFAULT_SIZING, lots: 2 })!.units).toBe(60);
    // The live chain's lot size wins over the table; a user override wins over both.
    expect(sizeFor('NIFTY', DEFAULT_SIZING, 75)!.lotSize).toBe(75);
    expect(sizeFor('CRUDEOIL', { ...DEFAULT_SIZING, lotOverrides: { CRUDEOIL: 10 } }, 100)!.lotSize).toBe(10);
    expect(sizeFor('XYZ', DEFAULT_SIZING)).toBeUndefined();
    expect(sizingLine(n)).toContain('Target = entry +15.4 to +23.1');
  });

  it('moves the target and stop into the band', () => {
    const z = sizeFor('NIFTY', DEFAULT_SIZING)!;
    const sig: TradeSignal = { action: 'BUY_CE', option: 'NIFTY 26000 CE', entry: '84', target: '125', stopLoss: '60' };
    const r = applySizing(sig, z);
    // 125 is +41 pts (₹2665): down to +23.1; 60 is −24 pts (₹1560): up to −23.1.
    expect(r.signal.target).toBe('107.05');
    expect(r.signal.stopLoss).toBe('60.95');
    expect(r.adjusted).toBe(true);
    expect(r.reward).toBeCloseTo(1498.25, 1);
    expect(r.risk).toBeCloseTo(1498.25, 1);
  });

  it('keeps levels already inside the band and fills missing ones', () => {
    const z = sizeFor('BANKNIFTY', DEFAULT_SIZING)!; // 30 units: 33.3-50 pts
    const inside = applySizing({ action: 'BUY_PE', entry: '1495', target: '1540', stopLoss: '1455' }, z);
    expect(inside.signal).toMatchObject({ target: '1540', stopLoss: '1455' });
    expect(inside.adjusted).toBe(false);
    const missing = applySizing({ action: 'BUY_CE', entry: '140-145' }, z);
    expect(missing.signal.target).toBe('190');
    expect(missing.signal.stopLoss).toBe('106.65');
    expect(missing.risk! >= 1000 && missing.reward! <= 1500).toBe(true);
  });

  it('leaves NO_TRADE / HOLD alone and warns on a premium too small for the band', () => {
    const z = sizeFor('NIFTY', DEFAULT_SIZING)!;
    const hold: TradeSignal = { action: 'HOLD', entry: '84', target: '200', stopLoss: '80' };
    expect(applySizing(hold, z).signal).toBe(hold);
    const cheap = applySizing({ action: 'BUY_CE', entry: '12', stopLoss: '8' }, z);
    expect(cheap.signal.stopLoss).toBe('8');
    expect(cheap.warning).toContain('less than the ₹1,000 loss band');
  });
});

describe('AI entry notifications', () => {
  const e: AiEntry = { id: '1', at: 1_000_000, symbol: 'NIFTY#', underlying: 'NIFTY', action: 'BUY_CE', option: 'NIFTY 26000 CE 02-Dec', entry: '84', target: '107.1', stopLoss: '68.6', reward: 1501.5, risk: 1001, lots: 1, lotSize: 65, units: 65, note: 'Breakout above 25980 with volume', source: 'auto', status: 'new' };
  it('names the instrument, option, entry and the rupees', () => {
    const m = entryMessage(e);
    expect(m.title).toBe('NIFTY BUY CE ↑ — NIFTY 26000 CE 02-Dec @ 84');
    expect(m.body).toContain('Target 107.1 (+₹1,502)');
    expect(m.body).toContain('SL 68.6 (−₹1,001)');
    expect(m.body).toContain('1 lot × 65');
  });
  it('does not notify the same trade twice within 20 minutes', () => {
    expect(isRepeat([e], { symbol: 'nifty#', action: 'BUY_CE', option: 'NIFTY 26000 CE', at: e.at + 5 * 60_000 })).toBe(e);
    expect(isRepeat([e], { symbol: 'NIFTY#', action: 'BUY_CE', option: 'NIFTY 26050 CE', at: e.at + 60_000 })).toBeUndefined();
    expect(isRepeat([e], { symbol: 'NIFTY#', action: 'BUY_CE', option: 'NIFTY 26000 CE', at: e.at + 30 * 60_000 })).toBeUndefined();
  });
});
