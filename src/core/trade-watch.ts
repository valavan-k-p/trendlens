/**
 * Watching a trade the user took (Analyzer → AI → "I took this trade"): finds the option's live MT4
 * quote and says when the stop-loss or target is hit. Pure functions.
 */
import { parseOptionDescription, type Mt4Quote } from './options/providers/mt4';

export interface TradeWatch {
  /** Chart symbol the trade was taken on, e.g. "NIFTY#". */
  symbol: string;
  /** Option underlying, e.g. "NIFTY". */
  underlying: string;
  /** As the AI wrote it, e.g. "NIFTY 25900 PE 01-Dec" or "25900 PE". */
  option: string;
  entry: string;
  stopLoss?: string;
  target?: string;
  since: number;
  /** Units traded (lots × lot size), for the journal's P/L in rupees. */
  qty?: number;
  /** Next-day trade: no stop-loss / target; TrendLens says when to sell at the next open. */
  overnight?: boolean;
}

export type TradeHit = 'sl' | 'target';

export interface TradeStatus {
  /** MT4 option symbol being followed, e.g. "NFW_P_25900". */
  optionSymbol?: string;
  /** Its description, e.g. "NIFTY 25900 PE Wkly Opt | Exp 01-Dec-2026". */
  description?: string;
  /** Live price the levels are compared with (the premium, or the underlying for spot levels). */
  price?: number;
  /** "premium" when entry/SL/target are option prices, "spot" when they are underlying levels. */
  basis: 'premium' | 'spot';
  entry?: number;
  stopLoss?: number;
  target?: number;
  hit?: TradeHit;
  /** Unix seconds of the live quote. */
  time?: number;
  /** When the hit was found in the bars rather than live: broker time of that bar and its extreme. */
  hitAt?: { time: number; price: number };
}

/** First number in "140-145", "₹58.95", "spot 25,880" (commas removed). */
export function firstNumber(s: string | undefined): number | undefined {
  const m = /\d+(?:\.\d+)?/.exec((s ?? '').replace(/(\d),(\d)/g, '$1$2'));
  const n = m ? Number(m[0]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** "Exp 01-Dec-2026" → sortable yyyymmdd, or Infinity when the description has no expiry. */
function expiryKey(desc: string): number {
  const m = /Exp\s+(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(desc);
  if (!m) return Infinity;
  return Number(m[3]) * 10000 + (MONTHS.indexOf(m[2].toUpperCase()) + 1) * 100 + Number(m[1]);
}

/** Strike, CE/PE and an optional "01-Dec" expiry from the trade's option text. */
export function parseTradeOption(option: string): { strike: number; type: 'CE' | 'PE'; day?: number; month?: string } | undefined {
  const m = /(\d+(?:\.\d+)?)\s*(CE|PE|CALL|PUT)\b/i.exec(option.replace(/(\d),(\d)/g, '$1$2'));
  if (!m) return undefined;
  const type = /^(CE|CALL)$/i.test(m[2]) ? 'CE' : 'PE';
  const e = /(\d{1,2})[-\s]?([A-Za-z]{3})/.exec(option.slice(m.index + m[0].length));
  return { strike: Number(m[1]), type, day: e ? Number(e[1]) : undefined, month: e ? e[2].toUpperCase() : undefined };
}

/** The MT4 option quote for the trade: the named expiry if given, else the nearest one (the weekly). */
export function pickOptionQuote(quotes: Mt4Quote[], underlying: string, option: string): Mt4Quote | undefined {
  const o = parseTradeOption(option);
  if (!o) return undefined;
  const cands = quotes.filter((q) => {
    const d = parseOptionDescription(q.description);
    return d && d.underlying === underlying.toUpperCase() && d.strike === o.strike && d.type === o.type;
  });
  if (o.day && o.month) {
    const want = new RegExp(`Exp\\s+0?${o.day}-${o.month}`, 'i');
    const named = cands.find((q) => want.test(q.description));
    if (named) return named;
  }
  return cands.sort((a, b) => expiryKey(a.description) - expiryKey(b.description))[0];
}

/**
 * Compares the trade's levels with live prices. Levels near the premium are premium levels (SL hit
 * when the premium falls to it); levels near the underlying are spot levels (for a PE the stop is
 * above the price, for a CE below).
 */
export function tradeStatus(t: TradeWatch, option: Mt4Quote | undefined, underlyingPrice: number | undefined): TradeStatus {
  const entry = firstNumber(t.entry);
  const stopLoss = firstNumber(t.stopLoss);
  const target = firstNumber(t.target);
  const premium = option && option.bid > 0 ? option.bid : undefined;
  const ref = entry ?? stopLoss ?? target;
  const spotBasis = ref !== undefined && underlyingPrice !== undefined && Math.abs(ref - underlyingPrice) / underlyingPrice < 0.1;
  const base: TradeStatus = { optionSymbol: option?.symbol, description: option?.description, basis: spotBasis ? 'spot' : 'premium', entry, stopLoss, target, time: option?.time };
  if (spotBasis) {
    const price = underlyingPrice;
    const put = parseTradeOption(t.option)?.type === 'PE';
    const slHit = stopLoss !== undefined && (put ? price >= stopLoss : price <= stopLoss);
    const tgHit = target !== undefined && (put ? price <= target : price >= target);
    return { ...base, price, hit: slHit ? 'sl' : tgHit ? 'target' : undefined };
  }
  if (premium === undefined) return base;
  const hit = stopLoss !== undefined && premium <= stopLoss ? 'sl' : target !== undefined && premium >= target ? 'target' : undefined;
  return { ...base, price: premium, hit };
}

/** Notification text for a stop-loss or target hit. */
/**
 * Notification for a stop-loss / target hit. With `closedAt` (the exit price) the trade was closed
 * automatically, and the message says so instead of asking the user to exit.
 */
export function tradeHitMessage(t: TradeWatch, s: TradeStatus, closedAt?: number): { title: string; body: string } {
  if (closedAt !== undefined) {
    const m = tradeHitMessage(t, s);
    const f = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    const pts = s.entry !== undefined ? closedAt - s.entry : undefined;
    const money = pts !== undefined && t.qty && s.basis === 'premium' ? ` (${pts >= 0 ? '+' : '−'}₹${Math.abs(Math.round(pts * t.qty)).toLocaleString('en-IN')})` : '';
    return {
      title: m.title.replace(/, exit now$|, book profit$/, '') + ' — trade closed',
      body: `${m.body.replace(/ Book it or ask AI to trail the stop\.$/, '')} Closed at ${f(closedAt)}${money} in History. Looking for a new entry.`,
    };
  }
  const f = (n: number | undefined) => (n === undefined ? '-' : n.toLocaleString('en-IN', { maximumFractionDigits: 2 }));
  const opt = /^\s*\d/.test(t.option) ? `${t.underlying} ${t.option}` : t.option;
  const pl = s.price !== undefined && s.entry !== undefined && s.basis === 'premium' ? ` P/L ${s.price - s.entry >= 0 ? '+' : ''}${f(s.price - s.entry)} per unit.` : '';
  const at = s.hitAt ? ` at ${new Date(s.hitAt.time * 1000).toISOString().slice(11, 16)} broker time (${s.hit === 'sl' ? 'low' : 'high'} ${f(s.hitAt.price)})` : '';
  if (s.hit === 'sl' && at) return { title: `${opt} — STOP-LOSS HIT, exit now`, body: `Stop-loss ${f(s.stopLoss)} was hit${at}. Now ${f(s.price)} (entry ${f(s.entry)}).${pl}` };
  if (s.hit === 'target' && at) return { title: `${opt} — TARGET HIT, book profit`, body: `Target ${f(s.target)} was reached${at}. Now ${f(s.price)} (entry ${f(s.entry)}).${pl}` };
  if (s.hit === 'sl')
    return { title: `${opt} — STOP-LOSS HIT, exit now`, body: `${s.basis === 'spot' ? `${t.underlying} at` : 'Premium'} ${f(s.price)} crossed your stop-loss ${f(s.stopLoss)} (entry ${f(s.entry)}).${pl}` };
  return { title: `${opt} — TARGET HIT, book profit`, body: `${s.basis === 'spot' ? `${t.underlying} at` : 'Premium'} ${f(s.price)} reached your target ${f(s.target)} (entry ${f(s.entry)}).${pl} Book it or ask AI to trail the stop.` };
}

/**
 * The first stop-loss or target hit in bars after the entry (bar times in the same clock as
 * `entryTime`). The bar holding the entry is skipped, since its range may be from before the trade.
 * When one bar reaches both levels the stop-loss is assumed first. `inverse` is for spot levels on a PE
 * (stop above, target below).
 */
export function firstHitInBars(
  bars: { time: number; high: number; low: number }[],
  entryTime: number,
  levels: { stopLoss?: number; target?: number },
  inverse = false,
): { hit: TradeHit; time: number; price: number } | undefined {
  const { stopLoss: sl, target: tg } = levels;
  for (const b of bars) {
    if (b.time < entryTime) continue;
    const slHit = sl !== undefined && (inverse ? b.high >= sl : b.low <= sl);
    if (slHit) return { hit: 'sl', time: b.time, price: inverse ? b.high : b.low };
    const tgHit = tg !== undefined && (inverse ? b.low <= tg : b.high >= tg);
    if (tgHit) return { hit: 'target', time: b.time, price: inverse ? b.low : b.high };
  }
  return undefined;
}

/** Next-day trade: the market opened, so it is time to sell (closed in the journal at `price`). */
export function overnightExitMessage(t: TradeWatch, price: number, entry?: number): { title: string; body: string } {
  const f = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const opt = /^\s*\d/.test(t.option) ? `${t.underlying} ${t.option}` : t.option;
  const pts = entry !== undefined ? price - entry : undefined;
  const pl = pts !== undefined ? ` ${pts >= 0 ? '+' : '−'}${f(Math.abs(pts))} per unit${t.qty ? ` (${pts >= 0 ? '+' : '−'}₹${Math.abs(Math.round(pts * t.qty)).toLocaleString('en-IN')})` : ''}.` : '';
  return {
    title: `${opt} — NEXT-DAY EXIT: market open, sell now`,
    body: `Premium ${f(price)} at the open (entry ${entry !== undefined ? f(entry) : t.entry}).${pl} Closed in History at ${f(price)}; edit it if your fill differs.`,
  };
}
