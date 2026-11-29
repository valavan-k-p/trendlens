import { describe, expect, it } from 'vitest';
import { contractInfo, describeMt4Symbol, relatedContracts } from '@core/data/mt4';

// Broker descriptions as TrendLensFeed sends them (Omega-MT4).
const DESC: Record<string, string> = {
  'NIFTY#': 'NIFTY Spot Index',
  NIFTY: 'NIFTY Fut | Exp 29-Dec-2026',
  SENSEX: 'SENSEX Spot Index',
  MCRO: 'CRUDEOIL MCX Fut | Exp 18-Dec-2026',
  BANKNIFTY: 'BANKNIFTY Fut | Exp 29-Dec-2026',
};
const sym = (s: string) => ({ symbol: s, contract: contractInfo(s, DESC[s]) });

describe('MT4 spot and futures contracts', () => {
  it('names symbols from the broker description, else by Omega-MT4 naming', () => {
    expect(describeMt4Symbol('NIFTY', DESC.NIFTY)).toBe('NIFTY Fut · Exp 29-Dec-2026');
    expect(describeMt4Symbol('NIFTY')).toBe('NIFTY futures');
    expect(describeMt4Symbol('NIFTY#')).toBe('NIFTY 50 spot index');
  });

  it('classifies spot indices and futures', () => {
    expect(contractInfo('NIFTY#', DESC['NIFTY#'])).toEqual({ root: 'NIFTY', kind: 'spot' });
    expect(contractInfo('NIFTY', DESC.NIFTY)).toEqual({ root: 'NIFTY', kind: 'futures', expiry: '29-Dec-2026' });
    expect(contractInfo('MCRO', DESC.MCRO)).toMatchObject({ root: 'CRUDEOIL', kind: 'futures', expiry: '18-Dec-2026' });
    expect(contractInfo('MCRUDEOIL')).toMatchObject({ root: 'CRUDEOIL', kind: 'futures', rolling: true });
    expect(contractInfo('SENSEX-FUT')).toMatchObject({ root: 'SENSEX', kind: 'futures' });
    expect(contractInfo('BANKNIFTY#')).toEqual({ root: 'BANKNIFTY', kind: 'spot' });
    expect(contractInfo('NF_C_25700')).toBeUndefined();
    expect(contractInfo('EURUSD')).toBeUndefined();
  });

  it('offers spot first, then futures by expiry', () => {
    const all = ['NIFTY', 'NIFTY#', 'SENSEX', 'SENSEX-FUT', 'MCRUDEOIL', 'MCRO', 'MNAG', 'BANKNIFTY', 'EURUSD'].map(sym);
    expect(relatedContracts(sym('NIFTY'), all)).toEqual([
      { symbol: 'NIFTY#', label: 'Spot', kind: 'spot' },
      { symbol: 'NIFTY', label: 'Fut 29-Dec', kind: 'futures' },
    ]);
    expect(relatedContracts(sym('SENSEX'), all).map((c) => c.label)).toEqual(['Spot', 'Futures']);
    expect(relatedContracts(sym('MCRUDEOIL'), all).map((c) => c.label)).toEqual(['Fut 18-Dec', 'Fut (rolling)']);
    // Nothing to switch to.
    expect(relatedContracts(sym('MNAG'), all)).toEqual([]);
    expect(relatedContracts(sym('BANKNIFTY'), all)).toEqual([]);
    expect(relatedContracts(sym('EURUSD'), all)).toEqual([]);
  });
});
