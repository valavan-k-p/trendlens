/**
 * Next-day entry (buy today, sell tomorrow): in the last 20 minutes of the session the AI estimates
 * the next open from today's trend into the close and the news, and gives a CE / PE to hold overnight
 * with no stop-loss or target (exit at the next open), or "no next-day entry" when the open is likely
 * flat. Pure functions.
 */
import type { TradeSignal } from './trading';
import type { OptionExchange } from '../options/types';
import { sessionInfo } from '../options/option-contracts';

export const OVERNIGHT_SYSTEM = `You are a disciplined options trader planning a next-day (BTST) trade: buy an option before today's close, sell it at the next session's open. No stop-loss or target: the result is whatever the next open gives.
Estimate the next open versus the last price from: today's trend and how price is closing (strength into the close, close near day high/low), the higher-timeframe trend, and the news HEADLINES (US markets and futures, Asian markets, GIFT Nifty, crude, USD, FII flows, events due before the open).
Trade only when you expect a clear gap in one direction of at least the MIN GAP given, with medium or high confidence. If the open is likely near the last price, signals conflict, or an overnight event makes it a coin toss: NO_TRADE, note "No next-day entry: open expected flat" (or the reason).
Gap up: BUY_CE; gap down: BUY_PE. Use a priced ATM or 1-strike ITM option of the listed expiry (it is after today). entry = its premium now.
Reply ONLY this JSON, no other text:
{"a":"BUY_CE|BUY_PE|NO_TRADE","opt":"","entry":"","open":"","gap":"","conf":"","note":"","news":""}
open: expected next open of the chart instrument. gap: expected % from the last price, e.g. "+0.6" or "-0.4". conf: low|medium|high. note: max 15 words, the main reason. news: max 12 words with ↑/↓, or "".`;

export type Confidence = 'low' | 'medium' | 'high';

export interface OvernightView {
  expectedOpen?: number;
  /** Expected % from the last price (+ up, − down). */
  gapPct?: number;
  conf?: Confidence;
}

/** Smallest expected gap (percent) worth an overnight option trade. */
export function minGapPct(underlying: string): number {
  const u = underlying.toUpperCase();
  if (u === 'NIFTY' || u === 'SENSEX') return 0.3;
  if (u === 'BANKNIFTY' || u === 'FINNIFTY' || u === 'MIDCPNIFTY') return 0.35;
  if (u === 'CRUDEOIL' || u === 'CRUDEOILM') return 0.6;
  if (u === 'NATURALGAS' || u === 'NATGASMINI') return 1;
  return 0.4;
}

/** Reads "open", "gap" and "conf" from the reply JSON. */
export function parseOvernight(text: string): OvernightView {
  const m = /\{[\s\S]*\}/.exec(text.replace(/```(?:json)?/gi, ''));
  if (!m) return {};
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(m[0]) as Record<string, unknown>;
  } catch {
    return {};
  }
  const open = Number(String(j.open ?? '').replace(/[^0-9.]/g, ''));
  const g = /([+-]?)\s*(\d+(?:\.\d+)?)/.exec(String(j.gap ?? '').replace('−', '-'));
  const gapPct = g ? Number(g[2]) * (g[1] === '-' ? -1 : 1) : undefined;
  const c = String(j.conf ?? '').toLowerCase();
  return {
    expectedOpen: Number.isFinite(open) && open > 0 ? open : undefined,
    gapPct: gapPct !== undefined && Number.isFinite(gapPct) ? gapPct : undefined,
    conf: c === 'low' || c === 'medium' || c === 'high' ? c : undefined,
  };
}

const pct = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;

/**
 * Keeps the AI to its own rule: a next-day entry needs a gap of at least the minimum, in the option's
 * direction, with medium or high confidence. Anything else becomes "no next-day entry".
 */
export function enforceOvernight(sig: TradeSignal, view: OvernightView, underlying: string, last: number): { signal: TradeSignal; view: OvernightView } {
  const v = { ...view };
  if (v.gapPct === undefined && v.expectedOpen !== undefined && last > 0) v.gapPct = ((v.expectedOpen - last) / last) * 100;
  if (v.expectedOpen === undefined && v.gapPct !== undefined && last > 0) v.expectedOpen = Math.round(last * (1 + v.gapPct / 100) * 100) / 100;
  if (sig.action !== 'BUY_CE' && sig.action !== 'BUY_PE') return { signal: { ...sig, action: 'NO_TRADE' }, view: v };
  const min = minGapPct(underlying);
  const g = v.gapPct;
  const why =
    g === undefined
      ? 'no gap estimate given'
      : Math.abs(g) < min
        ? `open expected near today's close (${pct(g)}, needs ±${min}%)`
        : (sig.action === 'BUY_CE') !== g > 0
          ? `option side does not match the expected ${g > 0 ? 'gap up' : 'gap down'}`
          : v.conf === 'low'
            ? 'low confidence'
            : undefined;
  if (!why) return { signal: { ...sig, target: undefined, stopLoss: undefined }, view: v };
  return { signal: { action: 'NO_TRADE', note: `No next-day entry: ${why}.`, news: sig.news }, view: v };
}

/** "Wed 02 Dec 09:15 IST" for a unix time. */
export function istDayTime(sec: number): string {
  const d = new Date((sec + 19800) * 1000);
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  return `${day} ${String(d.getUTCDate()).padStart(2, '0')} ${mon} ${d.toISOString().slice(11, 16)} IST`;
}

/** The next session open after `nowSec` (unix seconds), as used for the exit. */
export function nextOpen(exchange: OptionExchange, nowSec: number): number {
  return sessionInfo(exchange, nowSec).nextOpen;
}

/** The prompt line for a next-day review. */
export function overnightLine(o: { exchange: OptionExchange; nowSec: number; underlying: string; lots?: number; lotSize?: number }): string {
  const size = o.lots && o.lotSize ? ` Size ${o.lots} lot × ${o.lotSize}.` : '';
  return `NEXT-DAY PLAN: buy before today's close, sell at the next open (${istDayTime(nextOpen(o.exchange, o.nowSec))}). MIN GAP ±${minGapPct(o.underlying)}%.${size}`;
}
