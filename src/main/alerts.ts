/**
 * Breakout alerts (main process): watches the live MT4 price once a second, even while the window is
 * minimised, and when an armed level breaks shows a Windows notification with sound, flashes the
 * taskbar button and tells the window (which plays its own chime). One alert per symbol; saved in
 * userData/alerts.json so a restart keeps them until they expire.
 */
import { app, BrowserWindow, Notification } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { alertMessage, brokenSide, type AlertHit, type PriceAlert } from '@core/alerts';
import { parseMt4OptionsExport, type Mt4OptionsExport } from '@core/options/providers/mt4';
import { firstHitInBars, overnightExitMessage, parseTradeOption, pickOptionQuote, tradeHitMessage, tradeStatus, type TradeStatus, type TradeWatch } from '@core/trade-watch';
import { nextOpen } from '@core/ai/overnight';
import { exchangeOf } from '@core/options/providers/mt4';
import * as mt4 from './mt4';
import * as journal from './journal';
import * as live from './mt4live';

let alerts: PriceAlert[] = [];
let loaded = false;
let timer: NodeJS.Timeout | undefined;
/** Consecutive readings beyond the level (plus its buffer), per alert: three in a row (about 3 s) confirm the break. */
const beyond = new Map<string, number>();
const CONFIRM = 3;

const file = () => join(app.getPath('userData'), 'alerts.json');

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    if (existsSync(file())) alerts = (JSON.parse(readFileSync(file(), 'utf8')) as PriceAlert[]).filter((a) => a.expiresAt > Date.now());
  } catch {
    alerts = [];
  }
}

function save(): void {
  try {
    writeFileSync(file(), JSON.stringify(alerts, null, 1));
  } catch {
    /* alerts still work for this run */
  }
}

export function list(): PriceAlert[] {
  load();
  alerts = alerts.filter((a) => a.expiresAt > Date.now());
  return alerts;
}

/** Arms an alert; it replaces any alert already set for the same symbol. */
export function set(a: Omit<PriceAlert, 'id' | 'createdAt' | 'expiresAt'> & { hours?: number }): PriceAlert {
  load();
  if (a.above === undefined && a.below === undefined) throw new Error('No level to watch.');
  const now = Date.now();
  const { hours, ...rest } = a;
  const alert: PriceAlert = { ...rest, id: `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, createdAt: now, expiresAt: now + (hours ?? 8) * 3600_000 };
  alerts = [...alerts.filter((x) => x.symbol.toUpperCase() !== a.symbol.toUpperCase()), alert];
  save();
  return alert;
}

export function cancel(idOrSymbol: string): void {
  load();
  alerts = alerts.filter((x) => x.id !== idOrSymbol && x.symbol.toUpperCase() !== idOrSymbol.toUpperCase());
  save();
}

function fire(hit: AlertHit, win: () => BrowserWindow | null): void {
  const digits = hit.price >= 1000 ? 2 : 4;
  const { title, body } = alertMessage(hit, digits);
  notify(title, body, hit.alert.symbol, win);
  win()?.webContents.send('alert:fired', { ...hit, title, body });
}

// ------------------------------------------------------------ open trades (stop-loss / target)

interface WatchedTrade extends TradeWatch {
  /** Set once the stop-loss or target fired, so it is notified once. */
  hit?: TradeStatus['hit'];
  hitAt?: TradeStatus['hitAt'];
  /** Unix seconds when the current stop-loss / target were set (a trailed stop must not be applied to earlier bars). */
  levelsSince?: number;
  /** Next-day trade: unix seconds of the session open it is sold at. */
  exitAfter?: number;
}
let trades: WatchedTrade[] = [];
let tradesLoaded = false;
const tradeBeyond = new Map<string, number>();
const tradesFile = () => join(app.getPath('userData'), 'trades.json');
const key = (sym: string) => sym.toUpperCase();

function loadTrades(): void {
  if (tradesLoaded) return;
  tradesLoaded = true;
  try {
    if (existsSync(tradesFile())) trades = JSON.parse(readFileSync(tradesFile(), 'utf8')) as WatchedTrade[];
  } catch {
    trades = [];
  }
}
function saveTrades(): void {
  try {
    writeFileSync(tradesFile(), JSON.stringify(trades, null, 1));
  } catch {
    /* still watched for this run */
  }
}

/**
 * Starts (or updates, e.g. after a trailed stop) watching the open trade on a chart symbol; also
 * journals it. Returns `closed` for a trade already closed by its stop-loss / target, so the window
 * forgets it instead of opening it again.
 */
export function watchTrade(t: TradeWatch & { aiNote?: string }): { closed?: boolean } {
  loadTrades();
  if (!trades.some((x) => key(x.symbol) === key(t.symbol)) && journal.wasClosed(t)) return { closed: true };
  const old = trades.find((x) => key(x.symbol) === key(t.symbol));
  const same = old && old.option === t.option && old.entry === t.entry && old.stopLoss === t.stopLoss && old.target === t.target;
  const sameTrade = old && old.option === t.option && old.entry === t.entry && old.since === t.since;
  const next: WatchedTrade = same ? old : { ...t, levelsSince: sameTrade ? Date.now() / 1000 : t.since, exitAfter: t.overnight ? (old?.exitAfter ?? nextOpen(exchangeOf(t.underlying), t.since)) : undefined };
  trades = [...trades.filter((x) => key(x.symbol) !== key(t.symbol)), next];
  if (!same) {
    tradeBeyond.delete(key(t.symbol));
    historyCheckedAt.delete(key(t.symbol));
  }
  saveTrades();
  const st = tradeStatusFor(t.symbol);
  journal.recordWatch(t, { symbol: st?.optionSymbol, description: st?.description, basis: st?.basis });
  // A hit found before the journal existed (or before a restart) is carried into it.
  const w = trades.find((x) => key(x.symbol) === key(t.symbol));
  if (w?.hit) journal.recordHit(w.symbol, w.hit, w.hitAt ? (w.hitAt.time - brokerOffset()) * 1000 : Date.now(), w.hitAt?.price ?? st?.price ?? NaN);
  return {};
}

/**
 * A stop-loss or target hit ends the trade: it is closed in the journal at that level (the price a
 * stop / limit order fills at; the user can edit the real fill) and no longer watched.
 */
function closeOnHit(t: WatchedTrade, st: TradeStatus, hitMs?: number): number | undefined {
  const level = t.hit === 'sl' ? st.stopLoss : st.target;
  const exit = level ?? st.price;
  journal.recordClose(t.symbol, exit, rangeSince(t, st), hitMs ?? journal.hitTime(t.symbol) ?? Date.now());
  trades = trades.filter((x) => x !== t);
  tradeBeyond.delete(key(t.symbol));
  historyCheckedAt.delete(key(t.symbol));
  return exit;
}

/** Closed / Exited: stops watching and closes the journal entry at the live price. */
export function unwatchTrade(symbol: string): void {
  loadTrades();
  const t = trades.find((x) => key(x.symbol) === key(symbol));
  if (t) {
    const st = tradeStatusFor(symbol);
    journal.recordClose(symbol, st?.price, st ? rangeSince(t, st) : undefined);
  }
  trades = trades.filter((x) => key(x.symbol) !== key(symbol));
  saveTrades();
}

let optCache: { at: number; data?: Mt4OptionsExport } = { at: 0 };
function mt4Options(): Mt4OptionsExport | undefined {
  if (Date.now() - optCache.at < 500) return optCache.data;
  const p = join(app.getPath('appData'), 'MetaQuotes', 'Terminal', 'Common', 'Files', 'TrendLens', 'options.json');
  try {
    optCache = { at: Date.now(), data: existsSync(p) ? parseMt4OptionsExport(readFileSync(p, 'utf8')) : undefined };
  } catch {
    optCache.at = Date.now(); // caught mid-write: keep the last good copy
  }
  return optCache.data;
}

/** Live status of the open trade on a chart symbol (premium, levels, whether SL / target is hit). */
export function tradeStatusFor(symbol: string): TradeStatus | null {
  loadTrades();
  const t = trades.find((x) => key(x.symbol) === key(symbol));
  if (!t) return null;
  const ex = mt4Options();
  const opt = ex ? pickOptionQuote(ex.options, t.underlying, t.option) : undefined;
  const und = live.liveQuote(t.symbol)?.price ?? ex?.underlyings.find((q) => key(q.symbol) === key(t.symbol))?.bid;
  const st = tradeStatus(t, opt, und);
  return { ...st, hit: t.hit ?? st.hit, hitAt: t.hit ? t.hitAt : undefined };
}

/** Broker clock minus UTC, from the option export (rounded to 15 minutes); 0 when unknown. */
function brokerOffset(): number {
  const ex = mt4Options();
  return ex && ex.serverTime && ex.gmtTime ? Math.round((ex.serverTime - ex.gmtTime) / 900) * 900 : 0;
}

/**
 * A stop-loss / target touched between the once-a-second checks (or while TrendLens was closed),
 * found in the MT4 bars since the entry: the option's own bars for premium levels, the chart's for spot.
 */
function barsFor(t: WatchedTrade, st: TradeStatus) {
  const sym = st.basis === 'premium' ? st.optionSymbol : t.symbol;
  if (!sym) return undefined;
  try {
    const s1 = mt4.hasSymbol(sym) ? mt4.getSeries(sym, '1m') : undefined;
    if (s1?.candles.length) return s1.candles;
  } catch {
    /* no 1-minute bars: use 5-minute */
  }
  try {
    return mt4.getSeries(sym, '5m').candles;
  } catch {
    return undefined;
  }
}

/** Highest and lowest price after the entry bar (what the trade offered), for the journal. */
function rangeSince(t: WatchedTrade, st: TradeStatus): { max?: number; min?: number } | undefined {
  const from = t.since + brokerOffset();
  const after = (barsFor(t, st) ?? []).filter((b) => b.time >= from);
  if (!after.length) return undefined;
  return { max: Math.max(...after.map((b) => b.high)), min: Math.min(...after.map((b) => b.low)) };
}

function historyHit(t: WatchedTrade, st: TradeStatus): { hit: 'sl' | 'target'; time: number; price: number } | undefined {
  if (st.stopLoss === undefined && st.target === undefined) return undefined;
  const bars = barsFor(t, st);
  if (!bars) return undefined;
  const inverse = st.basis === 'spot' && parseTradeOption(t.option)?.type === 'PE';
  return firstHitInBars(bars, Math.max(t.since, t.levelsSince ?? t.since) + brokerOffset(), { stopLoss: st.stopLoss, target: st.target }, inverse);
}
const historyCheckedAt = new Map<string, number>();

function checkTrades(win: () => BrowserWindow | null): void {
  loadTrades();
  let changed = false;
  for (const t of [...trades]) {
    const st = tradeStatusFor(t.symbol);
    if (!st) continue;
    // Next-day trade: no stop-loss / target; once the option trades after the next open, say sell and close it.
    if (t.overnight) {
      if (t.exitAfter && st.price !== undefined && st.time !== undefined && st.time - brokerOffset() >= t.exitAfter + 60) {
        journal.recordClose(t.symbol, st.price, rangeSince(t, st), Date.now());
        trades = trades.filter((x) => x !== t);
        changed = true;
        const { title, body } = overnightExitMessage(t, st.price, st.entry);
        notify(title, body, t.symbol, win);
        win()?.webContents.send('trade:hit', { symbol: t.symbol, status: st, title, body, closed: true, exitPrice: st.price });
      }
      continue;
    }
    // Hit before this version (or before a restart): close it now, without a second notification.
    if (t.hit) {
      const exit = closeOnHit(t, st, t.hitAt ? (t.hitAt.time - brokerOffset()) * 1000 : undefined);
      changed = true;
      win()?.webContents.send('trade:hit', { symbol: t.symbol, status: { ...st, hit: t.hit }, title: '', body: '', closed: true, exitPrice: exit, silent: true });
      continue;
    }
    // Bar highs/lows since the entry, every 10 s: catches a touch between checks or while closed.
    if (!st.hit && Date.now() - (historyCheckedAt.get(key(t.symbol)) ?? 0) > 10_000) {
      historyCheckedAt.set(key(t.symbol), Date.now());
      const h = historyHit(t, st);
      if (h) {
        t.hit = h.hit;
        t.hitAt = { time: h.time, price: h.price };
        changed = true;
        const hitMs = (h.time - brokerOffset()) * 1000;
        journal.recordHit(t.symbol, h.hit, hitMs, h.price);
        const full = { ...st, hit: h.hit, hitAt: t.hitAt };
        const exit = closeOnHit(t, full, hitMs);
        const { title, body } = tradeHitMessage(t, full, exit);
        notify(title, body, t.symbol, win);
        win()?.webContents.send('trade:hit', { symbol: t.symbol, status: full, title, body, closed: true, exitPrice: exit });
        continue;
      }
    }
    if (!st.hit) {
      tradeBeyond.delete(key(t.symbol));
      continue;
    }
    const n = (tradeBeyond.get(key(t.symbol)) ?? 0) + 1;
    tradeBeyond.set(key(t.symbol), n);
    if (n < CONFIRM) continue;
    t.hit = st.hit;
    changed = true;
    journal.recordHit(t.symbol, st.hit, Date.now(), st.price ?? NaN);
    const exit = closeOnHit(t, st, Date.now());
    const { title, body } = tradeHitMessage(t, st, exit);
    notify(title, body, t.symbol, win);
    win()?.webContents.send('trade:hit', { symbol: t.symbol, status: { ...st, hit: t.hit }, title, body, closed: true, exitPrice: exit });
  }
  if (changed) saveTrades();
}

/** Windows notification with sound; clicking it opens the symbol's chart (or the Entries page). */
export function notify(title: string, body: string, symbol: string, win: () => BrowserWindow | null, open: 'chart' | 'entries' = 'chart'): void {
  if (Notification.isSupported()) {
    const n = new Notification({ title, body, silent: false, urgency: 'critical', timeoutType: 'never' });
    n.on('click', () => {
      const w = win();
      if (!w) return;
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
      w.webContents.send(open === 'entries' ? 'entry:open' : 'alert:open', symbol);
    });
    n.show();
  }
  win()?.flashFrame(true);
}

function check(win: () => BrowserWindow | null): void {
  const now = Date.now();
  let changed = false;
  for (const a of list()) {
    const q = live.liveQuote(a.symbol);
    // No live MT4 heartbeat (market closed or MT4 off): nothing to check.
    if (!q) continue;
    const side = brokenSide(a, q.price);
    if (!side) {
      beyond.delete(a.id);
      continue;
    }
    const n = (beyond.get(a.id) ?? 0) + 1;
    beyond.set(a.id, n);
    if (n < CONFIRM) continue;
    beyond.delete(a.id);
    alerts = alerts.filter((x) => x.id !== a.id);
    changed = true;
    fire({ alert: a, side, level: side === 'above' ? a.above! : a.below!, price: q.price }, win);
  }
  if (changed || alerts.some((a) => a.expiresAt <= now)) {
    alerts = alerts.filter((a) => a.expiresAt > now);
    save();
  }
}

export function start(win: () => BrowserWindow | null): void {
  if (timer) return;
  load();
  live.startPolling();
  timer = setInterval(() => {
    try {
      check(win);
    } catch {
      /* next second */
    }
    try {
      checkTrades(win);
    } catch {
      /* next second */
    }
  }, 1000);
}
