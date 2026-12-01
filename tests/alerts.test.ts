import { describe, expect, it } from 'vitest';
import { alertLevels, alertMessage, breakBuffer, brokenSide, recentBreak } from '../src/core/alerts';
import { SIGNAL_SYSTEM, breakoutLine, parseSignal } from '../src/core/ai/trading';

describe('breakout alerts', () => {
  it('reads the AI trigger levels from the signal JSON', () => {
    const s = parseSignal('{"a":"NO_TRADE","note":"Compressed above support","up":"7760","dn":"7,698.5"}');
    expect(s).toMatchObject({ action: 'NO_TRADE', triggerAbove: 7760, triggerBelow: 7698.5 });
    expect(parseSignal('{"a":"NO_TRADE","up":"","dn":""}')).toMatchObject({ triggerAbove: undefined, triggerBelow: undefined });
    expect(SIGNAL_SYSTEM).toContain('"up"');
    expect(SIGNAL_SYSTEM.length).toBeLessThan(1600);
  });

  it('uses the AI levels, dropping one already on the wrong side', () => {
    expect(alertLevels({ triggerAbove: 7760, triggerBelow: 7698.5 }, 7705, {})).toEqual({ above: 7760, below: 7698.5, source: 'ai' });
    expect(alertLevels({ triggerAbove: 7700, triggerBelow: 7698.5 }, 7705, {})).toEqual({ above: undefined, below: 7698.5, source: 'ai' });
  });

  it('falls back to the level named in the note (the screenshot case)', () => {
    const note = 'Price compressed right above key support 7698.5; awaiting breakdown.';
    expect(alertLevels({ note }, 7704.2, { support: 7650, resistance: 7800 })).toEqual({ above: undefined, below: 7698.5, source: 'note' });
    expect(alertLevels({ note: 'Wait for breakout above 26,080 with volume' }, 26034, {})).toEqual({ above: 26080, below: undefined, source: 'note' });
  });

  it('falls back to key support and resistance when nothing else is given', () => {
    expect(alertLevels({ note: 'Choppy, no edge' }, 100, { support: 95, resistance: 104 })).toEqual({ above: 104, below: 95, source: 'levels' });
  });

  it('detects the break on either side', () => {
    expect(brokenSide({ below: 7698.5 }, 7698)).toBe('below');
    expect(brokenSide({ below: 7698.5 }, 7698.5)).toBeUndefined();
    expect(brokenSide({ above: 7760 }, 7760.5)).toBe('above');
    expect(brokenSide({ above: 7760, below: 7698.5 }, 7720)).toBeUndefined();
  });

  it('ignores a poke through the level (the SENSEX case: 84,464.1 vs 84,462.12)', () => {
    const buffer = breakBuffer(84400, 50);
    expect(buffer).toBe(16.88); // 0.02 % of the price beats 0.3 × ATR 50 = 15
    expect(breakBuffer(26000, 40)).toBe(12);
    const a = { above: 84462.12, below: 84299.88, buffer };
    expect(brokenSide(a, 84464.1)).toBeUndefined();
    expect(brokenSide(a, 84480)).toBe('above');
    expect(brokenSide(a, 84290)).toBeUndefined();
    expect(brokenSide(a, 84280)).toBe('below');
  });

  it('names the instrument and the break in the notification', () => {
    const m = alertMessage({ alert: { id: 'x', symbol: 'MCRO', label: 'CRUDEOIL', name: 'MCX Crude Oil futures', below: 7698.5, createdAt: 0, expiresAt: 1 }, side: 'below', level: 7698.5, price: 7695 });
    expect(m.title).toBe('CRUDEOIL broke below 7,698.5 ↓ — breakout');
    expect(m.body).toContain('MCX Crude Oil futures (MCRO) at 7,695');
    expect(m.body).toContain('PE (put) entry if the break holds');
    const r = alertMessage({ alert: { id: 'y', symbol: 'SENSEX', label: 'SENSEX', above: 84462.12, source: 'levels', createdAt: 0, expiresAt: 1 }, side: 'above', level: 84462.12, price: 84480 });
    expect(r.title).toBe('SENSEX broke above resistance 84,462.12 ↑ — breakout');
  });

  it('tells the next AI review about the break', () => {
    const at = Date.UTC(2026, 11, 1, 8, 45);
    const b = { side: 'above' as const, level: 84462.12, price: 84480, at, source: 'levels' as const };
    expect(recentBreak(JSON.stringify(b), at + 10 * 60_000)).toEqual(b);
    expect(recentBreak(JSON.stringify(b), at + 60 * 60_000)).toBeUndefined();
    expect(recentBreak('nonsense', at)).toBeUndefined();
    expect(recentBreak(null, at)).toBeUndefined();
    const holding = breakoutLine(b, 84495, 1);
    expect(holding).toContain('broke above resistance 84462.1 at 14:15 IST');
    expect(holding).toContain('still beyond it');
    expect(holding).toContain('give the CE entry');
    expect(breakoutLine(b, 84440, 1)).toContain('back inside');
  });
});
