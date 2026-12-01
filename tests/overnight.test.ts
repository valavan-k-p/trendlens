import { describe, expect, it } from 'vitest';
import { enforceOvernight, istDayTime, nextOpen, OVERNIGHT_SYSTEM, overnightLine, parseOvernight } from '../src/core/ai/overnight';
import { entryMessage } from '../src/core/ai-entries';
import { overnightExitMessage } from '../src/core/trade-watch';

// Tue 01 Dec 2026 15:12 IST
const now = Date.UTC(2026, 11, 1, 9, 42) / 1000;

describe('next-day entry', () => {
  it('reads the expected open, gap and confidence', () => {
    expect(parseOvernight('{"a":"BUY_CE","opt":"NIFTY 26100 CE 29-Dec","entry":"212","open":"26,180","gap":"+0.4%","conf":"High"}')).toEqual({ expectedOpen: 26180, gapPct: 0.4, conf: 'high' });
    expect(parseOvernight('{"a":"NO_TRADE","gap":"−0.1","conf":"low"}')).toEqual({ expectedOpen: undefined, gapPct: -0.1, conf: 'low' });
    expect(parseOvernight('nonsense')).toEqual({});
  });

  it('keeps a clear gap trade, without stop-loss or target', () => {
    const r = enforceOvernight({ action: 'BUY_CE', option: 'NIFTY 26100 CE', entry: '212', target: '250', stopLoss: '190' }, { gapPct: 0.45, conf: 'medium' }, 'NIFTY', 26082.6);
    expect(r.signal).toMatchObject({ action: 'BUY_CE', target: undefined, stopLoss: undefined });
    expect(r.view.expectedOpen).toBeCloseTo(26199.97, 1);
  });

  it('says no next-day entry when the open is expected flat, the side is wrong, or confidence is low', () => {
    const flat = enforceOvernight({ action: 'BUY_CE', entry: '212' }, { gapPct: 0.1, conf: 'high' }, 'NIFTY', 26082.6);
    expect(flat.signal.action).toBe('NO_TRADE');
    expect(flat.signal.note).toBe("No next-day entry: open expected near today's close (+0.10%, needs ±0.3%).");
    expect(enforceOvernight({ action: 'BUY_PE', entry: '90' }, { gapPct: 0.6, conf: 'high' }, 'NIFTY', 26000).signal.note).toContain('does not match the expected gap up');
    expect(enforceOvernight({ action: 'BUY_PE', entry: '90' }, { gapPct: -0.8, conf: 'low' }, 'NIFTY', 26000).signal.note).toContain('low confidence');
    // Crude needs a bigger gap than the indices.
    expect(enforceOvernight({ action: 'BUY_CE', entry: '270' }, { expectedOpen: 7940, conf: 'high' }, 'CRUDEOIL', 7900).signal.action).toBe('NO_TRADE');
    expect(enforceOvernight({ action: 'NO_TRADE', note: 'No next-day entry: open expected flat' }, { gapPct: 0 }, 'NIFTY', 26000).signal.action).toBe('NO_TRADE');
  });

  it('sells at the next open: Wednesday 09:15 for NSE, 09:00 for MCX', () => {
    expect(istDayTime(nextOpen('NSE', now))).toBe('Wed 02 Dec 09:15 IST');
    expect(istDayTime(nextOpen('MCX', now))).toBe('Wed 02 Dec 09:00 IST');
    expect(overnightLine({ exchange: 'NSE', nowSec: now, underlying: 'NIFTY', lots: 1, lotSize: 65 })).toBe('NEXT-DAY PLAN: buy before today\'s close, sell at the next open (Wed 02 Dec 09:15 IST). MIN GAP ±0.3%. Size 1 lot × 65.');
    expect(OVERNIGHT_SYSTEM).toContain('"open"');
  });

  it('notifies the entry and the exit', () => {
    const exitAt = nextOpen('NSE', now) * 1000;
    const m = entryMessage({ underlying: 'NIFTY', kind: 'overnight', action: 'BUY_CE', option: 'NIFTY 26100 CE 29-Dec', entry: '212', expectedOpen: 26200, gapPct: 0.45, conf: 'medium', exitAt, units: 65, lots: 1, lotSize: 65, note: 'Strong close at day high; US futures up' });
    expect(m.title).toBe('NIFTY NEXT-DAY BUY CE ↑ — NIFTY 26100 CE 29-Dec @ 212');
    expect(m.body).toContain('sell at the next open (09:15). No stop-loss or target.');
    expect(m.body).toContain('Expected open 26200 (+0.45%), medium confidence.');
    expect(m.body).toContain('Cost ₹13,780');
    const none = entryMessage({ underlying: 'SENSEX', kind: 'overnight', action: 'NO_TRADE', option: 'No next-day entry', entry: '', gapPct: 0.05, expectedOpen: 84520, note: 'No next-day entry: open expected flat.' });
    expect(none.title).toBe('SENSEX — no next-day entry');
    const x = overnightExitMessage({ symbol: 'NIFTY#', underlying: 'NIFTY', option: 'NIFTY 26100 CE', entry: '212', since: now, qty: 65, overnight: true }, 241.5, 212);
    expect(x.title).toBe('NIFTY 26100 CE — NEXT-DAY EXIT: market open, sell now');
    expect(x.body).toContain('+29.5 per unit (+₹1,918)');
  });
});
