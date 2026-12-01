import { describe, expect, it } from 'vitest';
import { applyLiveTick } from '../src/core/data/mt4live';
import type { Candle } from '../src/core/types';

const last: Candle = { time: 1_000_200, open: 100, high: 105, low: 98, close: 102, volume: 50 };

describe('applyLiveTick', () => {
  it('moves the close and widens high/low from the latest price', () => {
    expect(applyLiveTick(last, { price: 106, time: last.time + 30 }, 300)).toEqual({ kind: 'same', bar: { ...last, close: 106, high: 106 } });
    expect(applyLiveTick(last, { price: 97, time: last.time + 30 }, 300)).toEqual({ kind: 'same', bar: { ...last, close: 97, low: 97 } });
  });

  it("uses MT4's own forming bar for high, low and volume, then the newer price for the close", () => {
    const r = applyLiveTick(last, { bar: { ...last, high: 107, low: 97, close: 103, volume: 80 }, price: 103.5, time: last.time + 60 }, 300);
    expect(r).toEqual({ kind: 'same', bar: { ...last, high: 107, low: 97, close: 103.5, volume: 80 } });
  });

  it('keeps the open of the bar already on the chart', () => {
    const r = applyLiveTick(last, { bar: { ...last, open: 99, close: 104 } }, 300);
    expect(r?.kind === 'same' && r.bar.open).toBe(100);
  });

  it('reports a new bar when the feed has moved past the last bar', () => {
    expect(applyLiveTick(last, { bar: { ...last, time: last.time + 300 } }, 300)).toEqual({ kind: 'new' });
    expect(applyLiveTick(last, { price: 101, time: last.time + 300 }, 300)).toEqual({ kind: 'new' });
  });

  it('ignores a price older than the last bar and unchanged ticks', () => {
    expect(applyLiveTick(last, { price: 120, time: last.time - 5 }, 300)).toBeUndefined();
    expect(applyLiveTick(last, { price: 102, time: last.time + 10 }, 300)).toBeUndefined();
    expect(applyLiveTick(last, { price: NaN, time: last.time + 10 }, 300)).toBeUndefined();
  });
});
