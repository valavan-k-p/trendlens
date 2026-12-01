import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { brokerClock, candlesFrozen } from '../src/core/data/mt4live';

// Broker clock: the crude candle at 21:30 and live ticks at 23:11 (1 Dec 2026).
const bar = Date.UTC(2026, 11, 1, 21, 30) / 1000;

describe('frozen MT4 candles', () => {
  it('flags live ticks more than two bars past the newest candle', () => {
    expect(candlesFrozen(bar, bar + 101 * 60, 300)).toBe(true); // 23:11 vs 21:30
    expect(candlesFrozen(bar, bar + 4 * 60, 300)).toBe(false); // inside the forming bar
    expect(candlesFrozen(bar, bar + 11 * 60, 300)).toBe(false); // a slow minute or two
    expect(candlesFrozen(bar, undefined, 300)).toBe(false); // no live price (market closed)
    expect(brokerClock(bar)).toBe('21:30');
  });

  it('the bundled feed refreshes its candle data on every timer tick (1.13)', () => {
    const src = readFileSync('resources/mt4/TrendLensFeed.mq4', 'utf8');
    const timer = src.slice(src.indexOf('void OnTimer()'), src.indexOf('void OnTimer()') + 600);
    expect(timer).toContain('RefreshRates();');
    expect(src).toContain('#define FEED_VERSION  "1.13"');
  });
});
