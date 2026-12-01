/**
 * Timing for the background AI scanner (main process, so a minimised window is not throttled):
 * tells the window to review each instrument right after every candle closes, and at once when the
 * live price makes a sudden move (half an ATR within a minute) between candles.
 */
import type { BrowserWindow } from 'electron';
import { candleCloseDue, DEFAULT_AUTO_ENTRY, fastMove, type AutoEntrySettings, type ScanTrigger } from '@core/ai-entries';
import { atr, lastFinite } from '@core/indicators';
import * as mt4 from './mt4';
import * as live from './mt4live';
import * as store from './store';

const MOVE_COOLDOWN_MS = 3 * 60_000;
let timer: NodeJS.Timeout | undefined;
let cfg: { at: number; ae: AutoEntrySettings } = { at: 0, ae: DEFAULT_AUTO_ENTRY };
let lastBoundary = 0;
const prices = new Map<string, { t: number; p: number }[]>();
const atrCache = new Map<string, { at: number; v?: number }>();
const lastMove = new Map<string, number>();
const up = (s: string) => s.toUpperCase();

function settings(): AutoEntrySettings {
  if (Date.now() - cfg.at > 10_000) {
    try {
      cfg = { at: Date.now(), ae: { ...DEFAULT_AUTO_ENTRY, ...store.getSettings().autoEntry } };
    } catch {
      cfg.at = Date.now();
    }
  }
  return cfg.ae;
}

/** ATR14 of the scanner's chart timeframe, refreshed once a minute. */
function atrFor(symbol: string, tf: AutoEntrySettings['timeframe']): number | undefined {
  const c = atrCache.get(up(symbol));
  if (c && Date.now() - c.at < 60_000) return c.v;
  let v: number | undefined;
  try {
    const candles = mt4.getSeries(symbol, tf).candles;
    v = candles.length >= 15 ? lastFinite(atr(candles, 14)) : undefined;
    if (v !== undefined && !Number.isFinite(v)) v = undefined;
  } catch {
    v = undefined;
  }
  atrCache.set(up(symbol), { at: Date.now(), v });
  return v;
}

function send(win: () => BrowserWindow | null, symbol: string, reason: ScanTrigger, detail?: string): void {
  win()?.webContents.send('autoEntry:trigger', { symbol, reason, detail });
}

function tick(win: () => BrowserWindow | null): void {
  const ae = settings();
  if (!ae.enabled || !ae.symbols.length) return;
  const now = Date.now();
  // 1. Right after each candle closes: review every instrument (closed markets are skipped without an AI call).
  const b = candleCloseDue(now, lastBoundary, ae.minutes);
  if (b !== undefined) {
    const first = lastBoundary === 0;
    lastBoundary = b;
    // At start-up the window does its own first round; only later boundaries trigger.
    if (!first) for (const s of ae.symbols) send(win, s, 'candle');
  }
  // 2. Between candles: a sudden move triggers a review of that instrument at once.
  for (const s of ae.symbols) {
    const q = live.liveQuote(s);
    if (!q) continue;
    const hist = (prices.get(up(s)) ?? []).filter((x) => now - x.t <= 70_000);
    const dir = fastMove(hist, now, q.price, atrFor(s, ae.timeframe));
    hist.push({ t: now, p: q.price });
    prices.set(up(s), hist);
    if (dir && now - (lastMove.get(up(s)) ?? 0) > MOVE_COOLDOWN_MS) {
      lastMove.set(up(s), now);
      prices.set(up(s), [{ t: now, p: q.price }]);
      send(win, s, 'move', dir);
    }
  }
}

export function start(win: () => BrowserWindow | null): void {
  if (timer) return;
  live.startPolling();
  timer = setInterval(() => {
    try {
      tick(win);
    } catch {
      /* next second */
    }
  }, 1000);
}
