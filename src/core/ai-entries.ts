/**
 * AI entries: every BUY CE / BUY PE the AI gives, from the background scanner or an AI review, kept
 * for the Entries page. Pure helpers; storage and notifications live in the main process.
 */
import type { Timeframe } from './types';

export interface AiEntry {
  id: string;
  /** Unix ms. */
  at: number;
  /** Chart symbol, e.g. "NIFTY#". */
  symbol: string;
  underlying: string;
  name?: string;
  /** NO_TRADE only for a next-day review ("no next-day entry"). */
  action: 'BUY_CE' | 'BUY_PE' | 'NO_TRADE';
  /** "overnight": hold to the next open, no stop-loss or target. */
  kind?: 'intraday' | 'overnight';
  /** Next-day review: expected next open, gap % and confidence, and when the next session opens (unix ms). */
  expectedOpen?: number;
  gapPct?: number;
  conf?: 'low' | 'medium' | 'high';
  exitAt?: number;
  option: string;
  entry: string;
  target?: string;
  stopLoss?: string;
  note?: string;
  news?: string;
  /** Rupees at the target / stop-loss for the whole entry. */
  reward?: number;
  risk?: number;
  units?: number;
  lotSize?: number;
  lots?: number;
  /** Price of the underlying when the AI answered. */
  spot?: number;
  source: 'auto' | 'manual';
  status: 'new' | 'taken' | 'skipped';
  model?: string;
}

/** Background AI scanner settings. */
export interface AutoEntrySettings {
  enabled: boolean;
  /** MT4 chart symbols scanned, e.g. ["NIFTY#", "BANKNIFTY", "SENSEX", "MCRO"]. */
  symbols: string[];
  /** Minutes between scans of one symbol. */
  minutes: number;
  /** Chart timeframe the AI reads. */
  timeframe: Timeframe;
  /** Stop scanning for the day after this many AI calls (cost cap). */
  maxCallsPerDay: number;
  /** Add the free news headlines to each scan. */
  news: boolean;
  /** In the last 20 minutes, one next-day (overnight) review per instrument per day. */
  overnight: boolean;
}

export const DEFAULT_AUTO_ENTRY: AutoEntrySettings = { enabled: true, symbols: ['NIFTY#', 'BANKNIFTY', 'SENSEX', 'MCRO'], minutes: 5, timeframe: '5m', maxCallsPerDay: 200, news: true, overnight: true };

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

const gapText = (g?: number) => (g === undefined ? '' : `${g >= 0 ? '+' : ''}${g.toFixed(2)}%`);
const openClock = (ms?: number) => (ms ? new Date(ms + 19800_000).toISOString().slice(11, 16) : '');

/** Notification text for a new entry. */
export function entryMessage(e: Pick<AiEntry, 'underlying' | 'action' | 'option' | 'entry' | 'target' | 'stopLoss' | 'reward' | 'risk' | 'note' | 'units' | 'lots' | 'lotSize' | 'kind' | 'expectedOpen' | 'gapPct' | 'conf' | 'exitAt'>): { title: string; body: string } {
  if (e.kind === 'overnight') {
    const exp = e.expectedOpen !== undefined || e.gapPct !== undefined ? `Expected open ${e.expectedOpen ?? ''}${e.gapPct !== undefined ? ` (${gapText(e.gapPct)})` : ''}${e.conf ? `, ${e.conf} confidence` : ''}.` : '';
    if (e.action === 'NO_TRADE') return { title: `${e.underlying} — no next-day entry`, body: `${exp} ${e.note ?? 'Open expected flat.'}`.trim() };
    const cost = e.units && Number.isFinite(Number(e.entry)) ? ` Cost ${inr(Number(e.entry) * e.units)} (${e.lots} lot × ${e.lotSize}).` : '';
    return {
      title: `${e.underlying} NEXT-DAY ${e.action === 'BUY_CE' ? 'BUY CE ↑' : 'BUY PE ↓'} — ${e.option} @ ${e.entry}`,
      body: `Buy before the close, sell at the next open${e.exitAt ? ` (${openClock(e.exitAt)})` : ''}. No stop-loss or target. ${exp}${cost}${e.note ? ` ${e.note}` : ''}`,
    };
  }
  const side = e.action === 'BUY_CE' ? 'BUY CE ↑' : 'BUY PE ↓';
  const t = e.target ? `Target ${e.target}${e.reward !== undefined ? ` (+${inr(e.reward)})` : ''}` : '';
  const s = e.stopLoss ? `SL ${e.stopLoss}${e.risk !== undefined ? ` (−${inr(e.risk)})` : ''}` : '';
  const size = e.lots && e.lotSize ? ` · ${e.lots} lot × ${e.lotSize}` : '';
  return {
    title: `${e.underlying} ${side} — ${e.option} @ ${e.entry}`,
    body: `${[t, s].filter(Boolean).join(' · ')}${size}.${e.note ? ` ${e.note}.` : ''} AI entry: check the chart before you trade.`,
  };
}

/** Same trade as a recent entry (same symbol and option within `withinMs`): update it, do not notify again. */
export function isRepeat(list: AiEntry[], e: Pick<AiEntry, 'symbol' | 'option' | 'action' | 'at'>, withinMs = 20 * 60_000): AiEntry | undefined {
  const norm = (s: string) => s.toUpperCase().replace(/\s+/g, ' ').replace(/\s*\d{1,2}-[A-Z]{3}(-\d{2,4})?$/, '').trim();
  return list.find((x) => x.symbol.toUpperCase() === e.symbol.toUpperCase() && x.action === e.action && norm(x.option) === norm(e.option) && e.at - x.at >= 0 && e.at - x.at < withinMs);
}

/** The trade just closed by its stop-loss / target on a symbol, so the next review knows about it. */
export interface LastExit {
  option: string;
  entry: string;
  exit?: number;
  kind: 'sl' | 'target';
  /** Unix ms. */
  at: number;
}

export const lastExitKey = (symbol: string): string => `trendlens.lastExit.${symbol.toUpperCase()}`;

/** The stored exit if it happened within `maxAgeMs` (default 60 min), else undefined. */
export function recentExit(json: string | null, now = Date.now(), maxAgeMs = 60 * 60_000): LastExit | undefined {
  try {
    const x = JSON.parse(json ?? 'null') as LastExit | null;
    if (!x || (x.kind !== 'sl' && x.kind !== 'target') || !x.option || !Number.isFinite(x.at)) return undefined;
    return now - x.at <= maxAgeMs && x.at <= now + 60_000 ? x : undefined;
  } catch {
    return undefined;
  }
}

/** What started an AI review, shown on the Entries page. */
export type ScanTrigger = 'candle' | 'move' | 'breakout' | 'closed' | 'manual' | 'timer';

export const TRIGGER_LABEL: Record<ScanTrigger, string> = {
  candle: 'candle close',
  move: 'fast move',
  breakout: 'breakout',
  closed: 'trade closed',
  manual: 'you asked',
  timer: 'catch-up',
};

/**
 * Candle-close timing: the latest clock boundary of `minutes` (10:25:00, 10:30:00…, the same in IST
 * and broker time) once `graceMs` has passed for MT4 to start the new bar, if it is later than the
 * last one already handled.
 */
export function candleCloseDue(nowMs: number, lastBoundaryMs: number, minutes: number, graceMs = 5000): number | undefined {
  const p = Math.max(1, minutes) * 60_000;
  const b = Math.floor((nowMs - graceMs) / p) * p;
  return b > lastBoundaryMs ? b : undefined;
}

/**
 * A sudden move: the live price has travelled at least `factor` × ATR (of the chart timeframe) from
 * the lowest or highest price of the last `windowMs`. Returns the direction, or undefined.
 */
export function fastMove(history: { t: number; p: number }[], nowMs: number, price: number, atr: number | undefined, windowMs = 60_000, factor = 0.5): 'up' | 'down' | undefined {
  if (!atr || !(atr > 0) || !Number.isFinite(price)) return undefined;
  const recent = history.filter((x) => nowMs - x.t <= windowMs);
  if (!recent.length) return undefined;
  const lo = Math.min(...recent.map((x) => x.p));
  const hi = Math.max(...recent.map((x) => x.p));
  if (price - lo >= factor * atr) return 'up';
  if (hi - price >= factor * atr) return 'down';
  return undefined;
}
