/**
 * Rupee-sized entries: the target and stop-loss of an option entry are set so one entry makes or
 * loses a fixed amount (default ₹1000–1500), from the lot size and the number of lots traded.
 * Pure functions.
 */
import type { SignalAction, TradeSignal } from './ai/trading';
import { firstNumber } from './trade-watch';

export interface EntrySizing {
  /** Smallest profit / loss per entry, rupees. */
  minRupees: number;
  /** Largest profit / loss per entry, rupees. */
  maxRupees: number;
  /** Lots per entry. */
  lots: number;
  /** Units per lot by underlying, when the exchange list is missing or the user trades another contract. */
  lotOverrides?: Record<string, number>;
}

export const DEFAULT_SIZING: EntrySizing = { minRupees: 1000, maxRupees: 1500, lots: 1 };

/** Exchange lot sizes (NSE/BSE/MCX contract lists, Dec 2026); the live option chain's lot size wins. */
export const DEFAULT_LOTS: Record<string, number> = {
  NIFTY: 65,
  BANKNIFTY: 30,
  FINNIFTY: 60,
  SENSEX: 20,
  CRUDEOIL: 100,
  CRUDEOILM: 10,
  NATURALGAS: 1250,
};

export interface SizeInfo {
  lotSize: number;
  lots: number;
  /** Units per entry (lots × lot size): rupees per premium point. */
  units: number;
  minRupees: number;
  maxRupees: number;
  /** Premium points for the smallest and largest rupee amount. */
  minPts: number;
  maxPts: number;
}

/** Units and premium-point band for an underlying, or undefined when its lot size is unknown. */
export function sizeFor(underlying: string, sizing: EntrySizing, chainLot?: number): SizeInfo | undefined {
  const u = underlying.toUpperCase();
  const lotSize = sizing.lotOverrides?.[u] || chainLot || DEFAULT_LOTS[u];
  if (!lotSize || !(lotSize > 0)) return undefined;
  const lots = Math.max(1, Math.round(sizing.lots || 1));
  const units = lotSize * lots;
  const minR = Math.max(1, Math.min(sizing.minRupees, sizing.maxRupees));
  const maxR = Math.max(sizing.minRupees, sizing.maxRupees);
  return { lotSize, lots, units, minRupees: minR, maxRupees: maxR, minPts: minR / units, maxPts: maxR / units };
}

const pts = (n: number) => Number(n.toFixed(n >= 10 ? 1 : 2)).toString();
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** The prompt line that tells the AI how far the target and stop-loss must be from the entry. */
export function sizingLine(z: SizeInfo): string {
  return `SIZE: ${z.lots} lot × ${z.lotSize} = ${inr(z.units)} per premium point. Target = entry +${pts(z.minPts)} to +${pts(z.maxPts)} (${inr(z.minRupees)}-${inr(z.maxRupees)} profit); SL = entry -${pts(z.minPts)} to -${pts(z.maxPts)} (${inr(z.minRupees)}-${inr(z.maxRupees)} loss). Aim target +${pts(z.maxPts)}, SL -${pts(z.minPts)}. Pick a strike whose premium can make that move soon; else NO_TRADE.`;
}

/** Rounds a premium to the exchange tick (0.05), staying inside lo..hi when a tick fits there. */
const tick = (n: number, lo: number, hi: number) => {
  let t = Math.round(n * 20) / 20;
  if (t > hi + 1e-9 && t - 0.05 >= lo - 1e-9) t -= 0.05;
  if (t < lo - 1e-9 && t + 0.05 <= hi + 1e-9) t += 0.05;
  return Math.round(t * 20) / 20;
};
const fmt = (n: number) => Number(n.toFixed(2)).toString();

export interface SizedSignal {
  signal: TradeSignal;
  /** Rupees made at the target and lost at the stop-loss, for the whole entry. */
  reward?: number;
  risk?: number;
  /** True when the AI's target or stop-loss was moved into the rupee band. */
  adjusted: boolean;
  /** Set when the premium is too small to lose the minimum amount (the stop is left as the AI gave it). */
  warning?: string;
}

const isEntry = (a: SignalAction) => a === 'BUY_CE' || a === 'BUY_PE';

/**
 * Puts an entry's target and stop-loss inside the rupee band: a target outside entry + min..max points
 * is moved to the nearest edge (missing → the top), the same for the stop below the entry
 * (missing → the smallest loss). Other actions are returned unchanged.
 */
export function applySizing(sig: TradeSignal, z: SizeInfo | undefined): SizedSignal {
  const e = firstNumber(sig.entry);
  if (!z || !isEntry(sig.action) || e === undefined) return { signal: sig, adjusted: false };
  const t0 = firstNumber(sig.target);
  const s0 = firstNumber(sig.stopLoss);
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const target = tick(t0 !== undefined && t0 > e ? clamp(t0, e + z.minPts, e + z.maxPts) : e + z.maxPts, e + z.minPts, e + z.maxPts);
  let stop: number | undefined;
  let warning: string | undefined;
  if (e - z.minPts <= 0.05) {
    // The whole premium is worth less than the smallest loss: keep the AI's stop.
    stop = s0 !== undefined && s0 < e ? s0 : undefined;
    warning = `Premium ${fmt(e)} × ${z.units} = ${inr(e * z.units)}: less than the ${inr(z.minRupees)} loss band, so the stop is the AI's.`;
  } else {
    const lo = Math.max(0.05, e - z.maxPts);
    stop = tick(s0 !== undefined && s0 < e ? clamp(s0, lo, e - z.minPts) : e - z.minPts, lo, e - z.minPts);
  }
  const signal: TradeSignal = { ...sig, target: fmt(target), stopLoss: stop !== undefined ? fmt(stop) : sig.stopLoss };
  const adjusted = signal.target !== sig.target || signal.stopLoss !== sig.stopLoss;
  return { signal, reward: (target - e) * z.units, risk: stop !== undefined ? (e - stop) * z.units : undefined, adjusted, warning };
}
