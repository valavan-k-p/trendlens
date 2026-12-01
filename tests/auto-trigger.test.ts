import { describe, expect, it } from 'vitest';
import { candleCloseDue, fastMove } from '../src/core/ai-entries';

// 10:25:00 IST on 1 Dec 2026 = 04:55:00 UTC.
const close = Date.UTC(2026, 11, 1, 4, 55, 0);

describe('review right after each candle closes', () => {
  it('fires 5 s after the 5-minute boundary, once', () => {
    expect(candleCloseDue(close + 3_000, close - 300_000, 5)).toBeUndefined(); // MT4 still rolling the bar
    expect(candleCloseDue(close + 5_000, close - 300_000, 5)).toBe(close);
    expect(candleCloseDue(close + 40_000, close, 5)).toBeUndefined(); // already handled
    expect(candleCloseDue(close + 300_000 + 5_000, close, 5)).toBe(close + 300_000);
  });
  it('lines up with IST candles for 10 and 15 minutes too', () => {
    const ten = Date.UTC(2026, 11, 1, 4, 50, 0); // 10:20 IST
    expect(candleCloseDue(ten + 6_000, 0, 10)).toBe(ten);
    const fifteen = Date.UTC(2026, 11, 1, 4, 45, 0); // 10:15 IST
    expect(candleCloseDue(fifteen + 6_000, 0, 15)).toBe(fifteen);
  });
});

describe('sudden move between candles', () => {
  const t0 = 1_000_000;
  const hist = [0, 10, 20, 30, 40, 50].map((s, i) => ({ t: t0 + s * 1000, p: 26000 + i }));
  it('fires when the price runs half an ATR within a minute', () => {
    // ATR 40 → 20 points needed.
    expect(fastMove(hist, t0 + 55_000, 26010, 40)).toBeUndefined();
    expect(fastMove(hist, t0 + 55_000, 26020, 40)).toBe('up');
    expect(fastMove(hist, t0 + 55_000, 25980, 40)).toBe('down');
  });
  it('ignores moves spread over more than a minute, and unknown ATR', () => {
    expect(fastMove(hist, t0 + 115_000, 26020, 40)).toBeUndefined(); // only the 50 s point is inside the window
    expect(fastMove(hist, t0 + 55_000, 26050, undefined)).toBeUndefined();
    expect(fastMove([], t0, 26050, 40)).toBeUndefined();
  });
});
