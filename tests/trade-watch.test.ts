import { describe, expect, it } from 'vitest';
import type { Mt4Quote } from '../src/core/options/providers/mt4';
import { firstHitInBars, firstNumber, parseTradeOption, pickOptionQuote, tradeHitMessage, tradeStatus, type TradeWatch } from '../src/core/trade-watch';

const q = (symbol: string, description: string, bid: number): Mt4Quote => ({ symbol, description, bid, ask: bid, time: 1, digits: 2 });
const quotes = [
  q('NF_P_25900', 'NIFTY 25900 PE Opt | Exp 29-Dec-2026', 339.9),
  q('NFW_P_25900', 'NIFTY 25900 PE Wkly Opt | Exp 01-Dec-2026', 54.75),
  q('NFW_C_25900', 'NIFTY 25900 CE Wkly Opt | Exp 01-Dec-2026', 68.05),
  q('BNW_P_25900', 'BANKNIFTY 25900 PE Wkly Opt | Exp 01-Dec-2026', 1),
];
// The trade from the screenshot: 25900 PE @ 58.95, SL 56.50, T 75.
const trade: TradeWatch = { symbol: 'NIFTY#', underlying: 'NIFTY', option: '25900 PE', entry: '58.95', stopLoss: '56.50', target: '75.00', since: 0 };

describe('open trade watch', () => {
  it('reads numbers and option text', () => {
    expect(firstNumber('140-145')).toBe(140);
    expect(firstNumber('spot 25,880')).toBe(25880);
    expect(firstNumber('')).toBeUndefined();
    expect(parseTradeOption('NIFTY 25900 PE 01-Dec')).toEqual({ strike: 25900, type: 'PE', day: 1, month: 'DEC' });
    expect(parseTradeOption('25900 PE')).toMatchObject({ strike: 25900, type: 'PE', day: undefined });
  });

  it('follows the nearest expiry unless one is named', () => {
    expect(pickOptionQuote(quotes, 'NIFTY', '25900 PE')?.symbol).toBe('NFW_P_25900');
    expect(pickOptionQuote(quotes, 'NIFTY', 'NIFTY 25900 PE 29-Dec')?.symbol).toBe('NF_P_25900');
    expect(pickOptionQuote(quotes, 'NIFTY', '25900 CE')?.symbol).toBe('NFW_C_25900');
    expect(pickOptionQuote(quotes, 'NIFTY', '26000 PE')).toBeUndefined();
  });

  it('flags the stop-loss hit from the screenshot (premium 54.75 < SL 56.50)', () => {
    const st = tradeStatus(trade, pickOptionQuote(quotes, 'NIFTY', trade.option), 25912);
    expect(st).toMatchObject({ basis: 'premium', price: 54.75, hit: 'sl', optionSymbol: 'NFW_P_25900' });
    const m = tradeHitMessage(trade, st);
    expect(m.title).toBe('NIFTY 25900 PE — STOP-LOSS HIT, exit now');
    expect(m.body).toContain('54.75 crossed your stop-loss 56.5');
  });

  it('flags the target and stays quiet in between', () => {
    expect(tradeStatus(trade, q('x', 'NIFTY 25900 PE Wkly Opt', 75.5), 25900).hit).toBe('target');
    expect(tradeStatus(trade, q('x', 'NIFTY 25900 PE Wkly Opt', 60), 25900).hit).toBeUndefined();
    const none = tradeStatus(trade, undefined, 25900);
    expect(none.price).toBeUndefined();
    expect(none.hit).toBeUndefined();
  });

  it('handles spot levels: a PE stop is above the price, a CE stop below', () => {
    const pe: TradeWatch = { ...trade, entry: 'spot 25890', stopLoss: '25930', target: '25820' };
    expect(tradeStatus(pe, undefined, 25935)).toMatchObject({ basis: 'spot', hit: 'sl' });
    expect(tradeStatus(pe, undefined, 25815).hit).toBe('target');
    const ce: TradeWatch = { ...trade, option: '25900 CE', entry: '25910', stopLoss: '25870', target: '25980' };
    expect(tradeStatus(ce, undefined, 25865).hit).toBe('sl');
    expect(tradeStatus(ce, undefined, 25900).hit).toBeUndefined();
  });
});

describe('stop-loss / target found in the bars since entry', () => {
  // NFW_P_25900 5-minute bars (broker time) around the screenshot's trade: entry 58.95 at ~10:21.
  const t = (hm: string) => Date.UTC(2026, 11, 1, Number(hm.slice(0, 2)), Number(hm.slice(3))) / 1000;
  const bars = [
    { time: t('10:20'), high: 61.85, low: 53.25 },
    { time: t('10:25'), high: 61.6, low: 52.2 },
    { time: t('10:30'), high: 68.8, low: 55 },
    { time: t('10:50'), high: 70.65, low: 52.3 },
  ];
  const entry = t('10:21');

  it('skips the entry bar and finds the stop-loss at 10:25', () => {
    expect(firstHitInBars(bars, entry, { stopLoss: 56.5, target: 75 })).toEqual({ hit: 'sl', time: t('10:25'), price: 52.2 });
  });

  it('never reports a target the premium did not reach', () => {
    expect(firstHitInBars(bars, entry, { target: 75 })).toBeUndefined();
    expect(firstHitInBars(bars, entry, { target: 68 })).toEqual({ hit: 'target', time: t('10:30'), price: 68.8 });
  });

  it('uses highs for a PE stop on spot levels', () => {
    expect(firstHitInBars([{ time: 10, high: 25935, low: 25890 }], 5, { stopLoss: 25930 }, true)).toEqual({ hit: 'sl', time: 10, price: 25935 });
  });

  it('says when the bar-found stop-loss happened', () => {
    const st = { basis: 'premium' as const, price: 62.85, entry: 58.95, stopLoss: 56.5, target: 75, hit: 'sl' as const, hitAt: { time: t('10:25'), price: 52.2 } };
    expect(tradeHitMessage(trade, st).body).toBe('Stop-loss 56.5 was hit at 10:25 broker time (low 52.2). Now 62.85 (entry 58.95). P/L +3.9 per unit.');
  });
});
