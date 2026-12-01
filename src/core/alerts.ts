/**
 * Breakout alerts from an AI "NO ENTRY — wait" signal: the price levels whose break would make an
 * entry valid, and the check that fires once the live price has moved through one. Pure functions.
 */
import type { TradeSignal } from './ai/trading';

export interface PriceAlert {
  id: string;
  /** MT4 symbol watched, e.g. "NIFTY#". */
  symbol: string;
  /** Short instrument name for the notification, e.g. "NIFTY", "SENSEX", "CRUDEOIL". */
  label: string;
  /** Longer name, e.g. "NIFTY 50 spot index". */
  name?: string;
  /** Fire when the price trades above this (breakout → CE side). */
  above?: number;
  /** Fire when the price trades below this (breakdown → PE side). */
  below?: number;
  /** The AI's wait note, e.g. "Price compressed right above key support 7698.5; awaiting breakdown." */
  note?: string;
  /** How far past the level the price must trade to count as a break (filters a 2-point poke). */
  buffer?: number;
  /** Where the levels came from: the AI's own triggers, a level in its note, or the engine's support/resistance. */
  source?: AlertSource;
  createdAt: number;
  expiresAt: number;
}

export type AlertSource = 'ai' | 'note' | 'levels';

export interface AlertHit {
  alert: PriceAlert;
  side: 'above' | 'below';
  level: number;
  price: number;
}

/** Which side the price has broken (by more than the buffer), if any. */
export function brokenSide(a: Pick<PriceAlert, 'above' | 'below' | 'buffer'>, price: number): 'above' | 'below' | undefined {
  if (!Number.isFinite(price)) return undefined;
  const b = a.buffer ?? 0;
  if (a.above !== undefined && price > a.above + b) return 'above';
  if (a.below !== undefined && price < a.below - b) return 'below';
  return undefined;
}

/**
 * Margin a break must clear: 0.3 × ATR of the chart timeframe, at least 0.02 % of the price
 * (SENSEX ~17 pts, NIFTY ~5 pts, crude ~1.5), so a tick through the level is not a breakout.
 */
export function breakBuffer(price: number, atr?: number): number {
  const b = Math.max(atr && Number.isFinite(atr) ? atr * 0.3 : 0, price * 0.0002);
  return Math.round(b * 100) / 100;
}

/** Numbers in a note that look like prices near the current price (within 5 %). */
function pricesIn(text: string, near: number): number[] {
  return (text.replace(/(\d),(\d)/g, '$1$2').match(/\d+(?:\.\d+)?/g) ?? []).map(Number).filter((n) => Number.isFinite(n) && n > 0 && Math.abs(n - near) / near <= 0.05);
}

/**
 * The levels to watch after a NO_TRADE signal: the AI's own triggers ("up" / "dn"), else a level named
 * in its note ("awaiting breakdown below 7698.5"), else the engine's key support and resistance.
 * A level already on the wrong side of the price is dropped.
 */
export function alertLevels(s: Pick<TradeSignal, 'triggerAbove' | 'triggerBelow' | 'note'>, price: number, keyLevels: { support?: number | null; resistance?: number | null }): { above?: number; below?: number; source?: AlertSource } {
  let above = s.triggerAbove;
  let below = s.triggerBelow;
  let source: AlertSource | undefined = above !== undefined || below !== undefined ? 'ai' : undefined;
  if (above === undefined && below === undefined && s.note) {
    source = 'note';
    const nums = pricesIn(s.note, price);
    const down = /break\s*down|breaks?\s*below|below|lose|loses|losing|support/i.test(s.note);
    const up = /break\s*out|breaks?\s*above|above|reclaim|clears?|resistance/i.test(s.note);
    for (const n of nums) {
      if (n < price && down && below === undefined) below = n;
      else if (n > price && up && above === undefined) above = n;
    }
  }
  if (above === undefined && below === undefined) {
    source = 'levels';
    if (keyLevels.resistance) above = keyLevels.resistance;
    if (keyLevels.support) below = keyLevels.support;
  }
  const out = {
    above: above !== undefined && above > price ? above : undefined,
    below: below !== undefined && below < price ? below : undefined,
  };
  return out.above === undefined && out.below === undefined ? out : { ...out, source };
}

/**
 * Notification text: the title names the instrument and the break; the body says it is a break to
 * check, not an entry. The AI review that follows is told about the break and decides.
 */
export function alertMessage(h: AlertHit, digits = 2): { title: string; body: string } {
  const f = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  const a = h.alert;
  const what = a.source === 'levels' ? (h.side === 'above' ? 'resistance ' : 'support ') : '';
  const dir = h.side === 'above' ? `broke above ${what}${f(h.level)} ↑` : `broke below ${what}${f(h.level)} ↓`;
  const side = h.side === 'above' ? 'CE (call)' : 'PE (put)';
  return {
    title: `${a.label} ${dir} — breakout`,
    body: `${a.name ? `${a.name} (${a.symbol})` : a.symbol} at ${f(h.price)}. Run AI review now: it is told about this break and gives a ${side} entry if the break holds, or says it failed.`,
  };
}

/** A fired break, kept by the window so the next AI review knows about it. */
export interface RecentBreak {
  side: 'above' | 'below';
  level: number;
  price: number;
  /** Unix ms. */
  at: number;
  source?: AlertSource;
}

/** localStorage key for the last fired break on a symbol. */
export const breakKey = (symbol: string): string => `trendlens.lastBreak.${symbol.toUpperCase()}`;

/** The stored break if it fired within `maxAgeMs` (default 45 min), else undefined. */
export function recentBreak(json: string | null, now = Date.now(), maxAgeMs = 45 * 60_000): RecentBreak | undefined {
  try {
    const b = JSON.parse(json ?? 'null') as RecentBreak | null;
    if (!b || (b.side !== 'above' && b.side !== 'below') || !Number.isFinite(b.level) || !Number.isFinite(b.at)) return undefined;
    return now - b.at <= maxAgeMs && b.at <= now + 60_000 ? b : undefined;
  } catch {
    return undefined;
  }
}
