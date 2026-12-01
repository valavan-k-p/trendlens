/**
 * Trade journal: every trade taken from the Analyzer (entry, stop-loss/target changes, SL or target
 * hit, exit and P/L). Pure helpers; storage lives in the main process.
 */
import { firstNumber } from './trade-watch';

export type JournalResult = 'sl' | 'target' | 'manual';

export interface JournalTrade {
  id: string;
  /** Chart symbol, e.g. "NIFTY#". */
  symbol: string;
  underlying: string;
  /** As written when taken, e.g. "25900 PE". */
  option: string;
  /** MT4 option followed for live prices, e.g. "NFW_P_25900" with its description. */
  optionSymbol?: string;
  optionDescription?: string;
  entry: string;
  stopLoss?: string;
  target?: string;
  /** Unix ms. */
  takenAt: number;
  /** The AI's reason when the trade was suggested. */
  aiNote?: string;
  /** Stop-loss / target changes after entry (e.g. a trailed stop from "AI: hold or exit?"). */
  changes?: { at: number; stopLoss?: string; target?: string }[];
  /** First stop-loss or target hit seen by the watcher. */
  hit?: { kind: 'sl' | 'target'; at: number; price: number };
  status: 'open' | 'closed';
  exitAt?: number;
  /** Premium (or spot level) at exit; editable when the real fill differed. */
  exitPrice?: number;
  result?: JournalResult;
  /** Highest / lowest price after entry (from MT4 bars), to see what the trade offered. */
  maxPrice?: number;
  minPrice?: number;
  /** "spot" when entry/SL/target were index levels, not option premiums (kept out of the P/L total). */
  basis?: 'premium' | 'spot';
  /** Units (lots × lot size), for P/L in rupees. */
  qty?: number;
  /** Next-day trade (bought before the close, sold at the next open). */
  overnight?: boolean;
  note?: string;
}

/** Points and percent per unit, and rupees when the quantity is known. */
export function tradePnl(t: Pick<JournalTrade, 'entry' | 'exitPrice' | 'qty'>, price = t.exitPrice): { points: number; pct: number; money?: number } | undefined {
  const entry = firstNumber(t.entry);
  if (entry === undefined || price === undefined || !Number.isFinite(price)) return undefined;
  const points = price - entry;
  return { points, pct: (points / entry) * 100, money: t.qty ? points * t.qty : undefined };
}

/** Result shown for a closed trade: the watcher's hit, or a manual exit. */
export function resultOf(t: Pick<JournalTrade, 'hit'>): JournalResult {
  return t.hit?.kind ?? 'manual';
}

export interface JournalSummary {
  total: number;
  open: number;
  closed: number;
  wins: number;
  losses: number;
  /** Percent of closed trades with P/L > 0. */
  winRate?: number;
  points: number;
  money?: number;
  slHits: number;
  targetHits: number;
}

export function summarize(trades: JournalTrade[]): JournalSummary {
  const closed = trades.filter((t) => t.status === 'closed');
  let wins = 0;
  let losses = 0;
  let points = 0;
  let money: number | undefined;
  for (const t of closed) {
    const p = tradePnl(t);
    if (!p) continue;
    if (p.points > 0) wins++;
    else if (p.points < 0) losses++;
    // Index-level trades count as a win or loss, but their index points are not premium points.
    if (t.basis === 'spot') continue;
    points += p.points;
    if (p.money !== undefined) money = (money ?? 0) + p.money;
  }
  const decided = wins + losses;
  return {
    total: trades.length,
    open: trades.length - closed.length,
    closed: closed.length,
    wins,
    losses,
    winRate: decided ? (wins / decided) * 100 : undefined,
    points,
    money,
    slHits: trades.filter((t) => t.hit?.kind === 'sl').length,
    targetHits: trades.filter((t) => t.hit?.kind === 'target').length,
  };
}

/** CSV export of the journal (one row per trade). */
export function journalCsv(trades: JournalTrade[]): string {
  const iso = (ms?: number) => (ms ? new Date(ms).toISOString() : '');
  const q = (v: unknown) => {
    const s = v === undefined || v === null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['taken_at', 'symbol', 'option', 'mt4_option', 'entry', 'stop_loss', 'target', 'status', 'result', 'hit', 'hit_at', 'hit_price', 'exit_at', 'exit_price', 'pnl_points', 'pnl_pct', 'qty', 'pnl_rupees', 'max_after_entry', 'min_after_entry', 'ai_note', 'note'];
  const rows = trades.map((t) => {
    const p = tradePnl(t);
    return [iso(t.takenAt), t.symbol, t.option, t.optionSymbol, t.entry, t.stopLoss, t.target, t.status, t.status === 'closed' ? t.result : '', t.hit?.kind, iso(t.hit?.at), t.hit?.price, iso(t.exitAt), t.exitPrice, p?.points.toFixed(2), p?.pct.toFixed(2), t.qty, p?.money?.toFixed(2), t.maxPrice, t.minPrice, t.aiNote, t.note]
      .map(q)
      .join(',');
  });
  return [head.join(','), ...rows].join('\n') + '\n';
}
