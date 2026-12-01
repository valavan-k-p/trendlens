/**
 * Token-lean prompts and parsers for the AI trade signal (Analyzer → AI signal) and the news
 * assistant. Pure functions: no network, no UI.
 */
import type { LastExit } from '../ai-entries';
import type { RecentBreak } from '../alerts';
import { sizingLine, type SizeInfo } from '../entry-size';
import type { AnalysisReport } from '../analysis/types';
import { atr, ema, rsi, vwap } from '../indicators';
import type { Candle } from '../types';
import { sessionInfo } from '../options/option-contracts';
import type { OptionExchange } from '../options/types';

export type SignalAction = 'BUY_CE' | 'BUY_PE' | 'NO_TRADE' | 'HOLD' | 'EXIT';
export const SIGNAL_ACTIONS: SignalAction[] = ['BUY_CE', 'BUY_PE', 'NO_TRADE', 'HOLD', 'EXIT'];

export interface TradeSignal {
  action: SignalAction;
  /** e.g. "NIFTY 25700 PE 01-Dec". */
  option?: string;
  entry?: string;
  target?: string;
  stopLoss?: string;
  /** ≤ 12 words: the no-entry alert, or why to hold / exit. */
  note?: string;
  /** ≤ 12 words: the news that matters now and its direction. */
  news?: string;
  /** NO_TRADE: chart price whose break upward would make a CE entry valid. */
  triggerAbove?: number;
  /** NO_TRADE: chart price whose break downward would make a PE entry valid. */
  triggerBelow?: number;
}

/** A trade the user said they took, sent back so the AI can say HOLD or EXIT. */
export interface OpenTrade {
  option: string;
  entry: string;
  target?: string;
  stopLoss?: string;
  /** Unix seconds when it was taken. */
  since: number;
  /** The AI's reason for the entry, kept for the trade journal. */
  note?: string;
  /** Units traded (lots × lot size). */
  qty?: number;
  /** Next-day trade: held to the next open, no stop-loss or target. */
  overnight?: boolean;
}

/** Compact option quotes near ATM for the prompt. */
export interface OptionLine {
  strike: number;
  ce?: { ltp?: number; iv?: number; delta?: number };
  pe?: { ltp?: number; iv?: number; delta?: number };
}

export interface OptionsContext {
  underlying: string;
  expiry: string;
  daysToExpiry: number;
  lotSize?: number;
  spot?: number;
  rows: OptionLine[];
  source: string;
  /** Set when no priced strike is near the spot, e.g. "no prices for strikes near 84626 (priced 83100-84000)". */
  missingNearSpot?: string;
}

/**
 * Where the spot sits among the priced strikes: the nearest priced strike, the strike step, and the
 * ATM strikes that have no price when the nearest priced one is more than 1.5 steps away.
 */
export function strikeCoverage(strikes: number[], spot: number): { nearest: number; step?: number; atm?: number; missing?: number[] } | undefined {
  const k = [...new Set(strikes.filter((x) => Number.isFinite(x)))].sort((a, b) => a - b);
  if (!k.length || !Number.isFinite(spot)) return undefined;
  const nearest = k.reduce((b, x) => (Math.abs(x - spot) < Math.abs(b - spot) ? x : b), k[0]);
  let step: number | undefined;
  for (let i = 1; i < k.length; i++) {
    const d = k[i] - k[i - 1];
    if (d > 0 && (step === undefined || d < step)) step = d;
  }
  if (!step || Math.abs(nearest - spot) <= step * 1.5) return { nearest, step };
  const atm = Math.round(spot / step) * step;
  return { nearest, step, atm, missing: [atm - 2 * step, atm - step, atm, atm + step, atm + 2 * step] };
}

export const SIGNAL_SYSTEM = `You are a disciplined professional options trader. Capital protection first; take only high-probability setups.
Use only the data and chart given. Trade only when structure, trend and momentum agree, the stop is clear and reward:risk >= 1.5. Otherwise NO_TRADE.
Buy options only (CE for up, PE for down). Prefer ATM or 1 strike ITM of the nearest expiry; avoid entries in the last 30 min of the session and in chop.
If OPEN trade is given: reply HOLD (move is intact, more profit likely: give trailed SL and next target) or EXIT (target hit, SL hit or reversal).
If Session is CLOSED: never signal an immediate entry. Give a plan for the next open (entry starting "If ...", e.g. "If opens below 25680: PE above 150") or NO_TRADE.
Weigh the news (HEADLINES given and/or a search tool): a high-impact event soon, or credible news against the setup, means NO_TRADE. Ignore stale or unverified items.
entry/target/sl: premiums of a priced strike only, never spot levels; none suitable: NO_TRADE.
Reply ONLY this JSON, no other text:
{"a":"BUY_CE|BUY_PE|NO_TRADE|HOLD|EXIT","opt":"","entry":"","target":"","sl":"","note":"","news":"","up":"","dn":""}
note: max 12 words (why no entry / why hold or exit). news: max 12 words, the news that matters with ↑/↓, or "" if none checked. up/dn (NO_TRADE): chart price whose break up/down makes entry valid, or "". Empty strings for fields that do not apply.`;

const r = (v: number | undefined, d = 2) => (v === undefined || !Number.isFinite(v) ? '-' : Number(v.toFixed(d)).toString());
const last = (a: number[]) => {
  for (let i = a.length - 1; i >= 0; i--) if (Number.isFinite(a[i])) return a[i];
  return undefined;
};

/** IST clock text for a unix time. */
function ist(t: number): string {
  return new Date((t + 19800) * 1000).toISOString().slice(0, 16).replace('T', ' ');
}

/**
 * The market context for one signal request, kept to a few hundred tokens: the engine's verdict,
 * levels, module summaries, key indicator values, the last bars and option prices near ATM.
 */
export function signalContext(o: { report: AnalysisReport; candles: Candle[]; options?: OptionsContext; openTrade?: OpenTrade; bars?: number; session?: string; noOptions?: boolean; brokerTime?: boolean; brief?: boolean; breakout?: RecentBreak; sizing?: SizeInfo; lastExit?: LastExit }): string {
  const { report: rep, candles } = o;
  const closes = candles.map((c) => c.close);
  const d = rep.lastPrice >= 1000 ? 1 : 2;
  const lines: string[] = [];
  // MT4 bar times are the broker's server clock, not UTC.
  const when = o.brokerTime ? `${new Date(rep.lastTime * 1000).toISOString().slice(0, 16).replace('T', ' ')} broker time` : `${ist(rep.lastTime)} IST`;
  lines.push(`${rep.symbol} ${rep.timeframe} last ${r(rep.lastPrice, d)} at ${when}`);
  if (o.session) lines.push(`Session: ${o.session}`);
  lines.push(`Engine: ${rep.condition} bias ${rep.biasScore} conf ${rep.confidence}% strength ${rep.strengthIndex} phase ${rep.phase} risk ${rep.risk.level}`);
  if (rep.risk.flags.length) lines.push(`Risk flags: ${rep.risk.flags.slice(0, o.brief ? 2 : 4).join('; ')}`);
  const lv = rep.levels
    .slice(0, 8)
    .map((l) => `${l.kind === 'support' ? 'S' : l.kind === 'resistance' ? 'R' : 'L'}${r(l.price, d)}`)
    .join(' ');
  lines.push(`Levels: S ${r(rep.keyLevels.support, d)} R ${r(rep.keyLevels.resistance, d)}${lv ? ` | ${lv}` : ''}`);
  if (!o.brief) for (const m of rep.modules) lines.push(`${m.title}${m.score !== null ? ` ${m.score}` : ''}: ${m.summary.slice(0, 110)}`);
  if (rep.mtf.length) lines.push(`MTF: ${rep.mtf.map((t) => `${t.timeframe} ${t.bias}`).join(', ')}`);
  if (candles.length >= 30) {
    const at = atr(candles, 14);
    const vw = candles.some((c) => c.volume > 0) ? last(vwap(candles)) : undefined;
    lines.push(`EMA20 ${r(last(ema(closes, 20)), d)} EMA50 ${r(last(ema(closes, 50)), d)} RSI14 ${r(last(rsi(closes, 14)), 1)} ATR14 ${r(last(at), d)}${vw !== undefined ? ` VWAP ${r(vw, d)}` : ''}`);
  }
  const n = o.bars ?? 12;
  const recent = candles.slice(-n).map((c) => `${r(c.open, d)},${r(c.high, d)},${r(c.low, d)},${r(c.close, d)}`);
  if (recent.length) lines.push(`Last ${recent.length} bars o,h,l,c: ${recent.join(' ')}`);
  const op = o.options;
  if (op && op.rows.length) {
    lines.push(`Options ${op.underlying} exp ${op.expiry} (${op.daysToExpiry.toFixed(1)}d)${op.lotSize ? ` lot ${op.lotSize}` : ''}${op.spot ? ` spot ${r(op.spot, d)}` : ''} [${op.source}]:`);
    for (const x of op.rows)
      lines.push(
        `${x.strike} CE ${r(x.ce?.ltp)} iv${r(x.ce?.iv, 1)} d${r(x.ce?.delta, 2)} | PE ${r(x.pe?.ltp)} iv${r(x.pe?.iv, 1)} d${r(x.pe?.delta, 2)}`,
      );
    if (op.missingNearSpot) lines.push(`Options note: ${op.missingNearSpot}; use only the priced strikes above, else NO_TRADE.`);
  } else if (!o.noOptions) lines.push('Options: no live option prices, so no premium entry is possible: reply NO_TRADE with note "No live option prices".');
  if (o.lastExit && !o.openTrade) lines.push(lastExitLine(o.lastExit));
  if (o.breakout && !o.openTrade) lines.push(breakoutLine(o.breakout, rep.lastPrice, d));
  if (o.sizing && !o.openTrade) lines.push(sizingLine(o.sizing));
  if (o.openTrade) {
    const t = o.openTrade;
    lines.push(`OPEN trade: ${t.option} entry ${t.entry}${t.stopLoss ? ` SL ${t.stopLoss}` : ''}${t.target ? ` target ${t.target}` : ''} since ${ist(t.since)} IST`);
  }
  return lines.join('\n');
}

/**
 * The break an alert just fired on, so the review judges that break instead of re-reading the range
 * from scratch: give the entry on that side if it holds, or NO_TRADE saying it failed.
 */
export function breakoutLine(b: RecentBreak, last: number, d = 2): string {
  const up = b.side === 'above';
  const holding = up ? last > b.level : last < b.level;
  const what = b.source === 'levels' ? (up ? 'resistance' : 'support') : 'your trigger';
  const side = up ? 'CE' : 'PE';
  return `BREAKOUT ALERT: price broke ${b.side} ${what} ${r(b.level, d)} at ${ist(b.at / 1000).slice(11)} IST (hit ${r(b.price, d)}); now ${r(last, d)}, ${holding ? 'still beyond it' : 'back inside'}. Judge this break: if it holds with follow-through, give the ${side} entry from the priced strikes; if it failed or is only a poke, NO_TRADE and say so.`;
}

/** The trade just closed on this symbol, so a new entry is judged fresh (no revenge re-entry). */
export function lastExitLine(x: LastExit): string {
  const how = x.kind === 'sl' ? 'stopped out' : 'hit its target';
  const advice = x.kind === 'sl' ? 'Re-enter that side only on a fresh setup; take the other side if the move has reversed; else NO_TRADE.' : 'Look for a fresh setup; do not chase an extended move.';
  return `LAST TRADE: ${x.option} entry ${x.entry} ${how}${x.exit !== undefined ? ` at ${x.exit}` : ''} (${ist(x.at / 1000).slice(11)} IST). ${advice}`;
}

/** A price from the reply ("7698.5", "25,960", "spot 7698"), or undefined. */
const num = (v: unknown): number | undefined => {
  const n = Number(String(v ?? '').replace(/[^0-9.]/g, ''));
  return String(v ?? '').trim() && Number.isFinite(n) && n > 0 ? n : undefined;
};

/** Reads the model's JSON reply (tolerating code fences or stray text around it). */
export function parseSignal(text: string): TradeSignal | undefined {
  const m = /\{[\s\S]*\}/.exec(text.replace(/```(?:json)?/gi, ''));
  if (!m) return undefined;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(m[0]) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const a = String(j.a ?? j.action ?? '')
    .toUpperCase()
    .replace(/[\s-]+/g, '_') as SignalAction;
  if (!SIGNAL_ACTIONS.includes(a)) return undefined;
  const s = (k: string, ...alt: string[]) => {
    for (const key of [k, ...alt]) {
      const v = j[key];
      if (v !== undefined && v !== null && String(v).trim()) return String(v).trim().slice(0, 160);
    }
    return undefined;
  };
  return { action: a, option: s('opt', 'option'), entry: s('entry'), target: s('target', 'exit'), stopLoss: s('sl', 'stoploss', 'stop_loss'), note: s('note'), news: s('news'), triggerAbove: num(j.up), triggerBelow: num(j.dn) };
}

export const NEWS_SYSTEM = `You are a sharp markets assistant for Indian index, stock and commodity futures and options (NSE, BSE, MCX) and their global drivers.
Answer the user's exact question in the first line, in one or two sentences. If they ask for a price, level, direction or guess, give a specific number or range with a one-line reason; never dodge, call it an estimate.
Then at most 3 short bullets with the strongest evidence:
- the CHART block (live MT4 data: trend, levels, RSI, ATR, today's range, session), and
- the newest HEADLINES (newest first; prefer the last 24 h; ignore stale, irrelevant or unverified items; name the source and time).
Natural gas: US storage (EIA), weather, LNG exports, Henry Hub. Crude: OPEC+, US inventories, geopolitics, USD. Indices: FII/DII flows, RBI, Fed, US yields, crude. Gold: Fed, USD, yields.
Quote prices in the CHART instrument's own units (MCX in rupees); use US prices (USD) only to explain the move. For a next-open estimate use the last price, ATR and the overnight news.
End with one line "Watch:" naming up to 2 levels or upcoming events.
Under 90 words. No intro, no headline lists, no disclaimers. If chart and news disagree, say which matters more now. If there is no data for the question, say so in one line.`;

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  imageBase64?: string;
  mediaType?: string;
}

/** Keeps only the last `max` turns (and drops images from all but the latest turn) to save tokens. */
export function trimHistory(turns: ChatTurn[], max = 6): ChatTurn[] {
  const kept = turns.slice(-max);
  while (kept.length && kept[0].role !== 'user') kept.shift();
  return kept.map((t, i) => (i === kept.length - 1 ? t : { role: t.role, text: t.text }));
}

/** "NSE OPEN, 75 min to close (09:15–15:30 IST)" or "NSE CLOSED (09:15–15:30 IST); next open Mon 01 Dec 09:15 IST". */
export function sessionText(exchange: OptionExchange, now: number): { open: boolean; text: string; nextOpen: number } {
  const s = sessionInfo(exchange, now);
  if (s.open) return { open: true, text: `${exchange} OPEN, ${s.minutesToClose} min to close (${s.hours})`, nextOpen: s.nextOpen };
  const d = new Date((s.nextOpen + 19800) * 1000);
  // Built by hand so the text is identical in Node and Electron (no locale differences).
  const day = `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].at(d.getUTCDay())} ${String(d.getUTCDate()).padStart(2, '0')} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].at(d.getUTCMonth())}`;
  const hm = d.toISOString().slice(11, 16);
  return { open: false, text: `${exchange} CLOSED (${s.hours}); next open ${day} ${hm} IST`, nextOpen: s.nextOpen };
}

/** Today's range and the previous close from daily bars, e.g. "Day: open 326.1 high 331 low 324.5 last 326.8 · prev close 334.9 (-2.4%)". */
export function dayLine(daily: Candle[], d = 2): string {
  if (daily.length < 2) return '';
  const t = daily[daily.length - 1];
  const prev = daily[daily.length - 2].close;
  const pct = prev ? ((t.close - prev) / prev) * 100 : 0;
  const f = (v: number) => v.toFixed(d);
  return `Day: open ${f(t.open)} high ${f(t.high)} low ${f(t.low)} last ${f(t.close)} · prev close ${f(prev)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
}

/** Daily bars built from intraday ones (grouped by the bars' own calendar day), for a live "today" range. */
export function dailyFromIntraday(candles: Candle[]): Candle[] {
  const out: Candle[] = [];
  let day = -1;
  for (const c of candles) {
    const dd = Math.floor(c.time / 86400);
    const cur = out[out.length - 1];
    if (dd !== day || !cur) {
      out.push({ ...c, time: dd * 86400 });
      day = dd;
    } else {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.volume += c.volume;
    }
  }
  return out;
}
