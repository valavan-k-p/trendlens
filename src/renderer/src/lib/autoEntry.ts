/**
 * Background AI scanner: every few minutes, for each chosen MT4 instrument whose market is open, runs
 * the same analysis and AI review as the Analyzer card (with live option prices and the rupee-sized
 * target / stop-loss) and records any BUY CE / BUY PE as an entry. The main process shows the
 * notification with sound. A NO ENTRY arms a breakout alert, and a fired breakout triggers a rescan.
 */
import { useEffect, useRef } from 'react';
import { MIN_BARS } from '@core/analysis/engine';
import { dailyFromIntraday, dayLine, sessionText, signalContext } from '@core/ai/trading';
import { enforceOvernight, nextOpen, overnightLine } from '@core/ai/overnight';
import { DEFAULT_AUTO_ENTRY, lastExitKey, recentExit, type ScanTrigger } from '@core/ai-entries';
import { alertLevels, breakBuffer, breakKey, recentBreak } from '@core/alerts';
import { applySizing, DEFAULT_SIZING, sizeFor } from '@core/entry-size';
import { atr, lastFinite } from '@core/indicators';
import { brokerClock } from '@core/data/mt4live';
import { sessionInfo } from '@core/options/option-contracts';
import type { SymbolInfo } from '@core/types';
import type { Settings } from '../../../shared/api';
import { marketOf, optionsContext, optionUnderlying, tradeKey } from '../components/AiSignalCard';
import { runAnalysis } from './runAnalysis';

export interface ScanState {
  /** Unix ms of the last scan attempt. */
  at: number;
  /** What started it (candle close, fast move, breakout…). */
  trigger?: ScanTrigger;
  /** A next-day (overnight) review. */
  overnight?: boolean;
  /** What happened: the AI's action, or why the AI was not asked. */
  result: string;
  note?: string;
  error?: boolean;
}

const STATE_KEY = 'trendlens.autoEntry.state';
const SCANNING_KEY = 'trendlens.autoEntry.scanning';
/** IST calendar day, so the daily call cap resets at Indian midnight. */
const istDay = () => new Date(Date.now() + 19800_000).toISOString().slice(0, 10);
const callsKey = () => `trendlens.autoEntry.calls.${istDay()}`;

export function scanStates(): Record<string, ScanState> {
  try {
    return JSON.parse(localStorage.getItem(STATE_KEY) ?? '{}') as Record<string, ScanState>;
  } catch {
    return {};
  }
}
function setState(symbol: string, s: ScanState): ScanState {
  localStorage.setItem(STATE_KEY, JSON.stringify({ ...scanStates(), [symbol.toUpperCase()]: s }));
  return s;
}
export const callsToday = () => Number(localStorage.getItem(callsKey()) ?? 0) || 0;
export const scanningNow = () => localStorage.getItem(SCANNING_KEY) ?? '';
/** Set once the next-day review of a symbol ran today (value: unix ms). */
const overnightKey = (symbol: string) => `trendlens.overnight.${symbol.toUpperCase()}.${istDay()}`;
const clock = (ms: number) => new Date(ms + 19800_000).toISOString().slice(11, 16);
const cleanErr = (e: unknown) =>
  String((e as Error)?.message ?? e)
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    .slice(0, 160);

/**
 * Next-day review (buy today, sell at the next open): the AI estimates the next open from the trend into
 * the close and the news, and gives a CE / PE of an expiry after today with no stop-loss or target, or
 * "no next-day entry" when the open is likely flat. Recorded on the Entries page (and notified).
 */
export async function overnightReview(symbol: string, settings: Settings, mt4Symbols: SymbolInfo[], trigger: ScanTrigger = 'manual'): Promise<ScanState> {
  const ae = { ...DEFAULT_AUTO_ENTRY, ...settings.autoEntry };
  const at = Date.now();
  const put = (st: ScanState) => setState(symbol, { ...st, trigger, overnight: true });
  const ex = marketOf(symbol);
  if (!ex) return put({ at, result: 'Not an Indian index or MCX instrument' });
  if (!settings.hasApiKey) return put({ at, result: 'No AI key: add one in Settings' });
  localStorage.setItem(SCANNING_KEY, symbol);
  try {
    const series = await window.trendlens.getSeries({ provider: 'mt4', symbol, timeframe: ae.timeframe });
    if (series.candles.length < MIN_BARS) return put({ at, result: `Only ${series.candles.length} bars in MT4` });
    if (series.meta.frozenSince) return put({ at, result: `MT4 candles stopped at ${brokerClock(series.meta.frozenSince)} (broker time)`, note: 'Update the MT4 feed: Settings → Install MT4 live feed, then in MT4 drag TrendLensFeed onto any chart again (or restart MT4).', error: true });
    const info: SymbolInfo = mt4Symbols.find((m) => m.symbol.toUpperCase() === symbol.toUpperCase()) ?? { symbol, name: series.meta.name ?? symbol, exchange: 'MT4', assetClass: 'other', provider: 'mt4' };
    const report = await runAnalysis(series, info);
    const options = await optionsContext(symbol, settings, { afterToday: true });
    if (!options) return put({ at, result: 'No live option prices with an expiry after today' });
    const u = optionUnderlying(symbol);
    const z = sizeFor(u, settings.entrySizing ?? DEFAULT_SIZING, options.lotSize);
    const d = report.lastPrice >= 1000 ? 1 : 2;
    const context = [
      signalContext({ report, candles: series.candles, options, session: sessionText(ex, at / 1000).text, brokerTime: true, lastExit: recentExit(localStorage.getItem(lastExitKey(symbol))) }),
      dayLine(dailyFromIntraday(series.candles), d),
      overnightLine({ exchange: ex, nowSec: at / 1000, underlying: u, lots: z?.lots, lotSize: z?.lotSize }),
    ]
      .filter(Boolean)
      .join('\n');
    localStorage.setItem(callsKey(), String(callsToday() + 1));
    // News always: the next open depends on what happens overnight.
    const raw = await window.trendlens.aiSignal({ context, news: true, symbol, kind: 'overnight' });
    if (!raw.signal) return put({ at, result: 'AI reply not readable', note: raw.raw.slice(0, 120), error: true });
    const { signal: s, view } = enforceOvernight(raw.signal, raw.overnight ?? {}, u, report.lastPrice);
    localStorage.setItem(overnightKey(symbol), String(at));
    const buy = s.action === 'BUY_CE' || s.action === 'BUY_PE';
    await window.trendlens.addEntry({
      at: Date.now(),
      symbol,
      underlying: u,
      name: series.meta.name,
      kind: 'overnight',
      action: buy ? (s.action as 'BUY_CE' | 'BUY_PE') : 'NO_TRADE',
      option: buy ? (s.option ?? s.action) : 'No next-day entry',
      entry: buy ? (s.entry ?? '') : '',
      note: s.note,
      news: s.news,
      expectedOpen: view.expectedOpen,
      gapPct: view.gapPct,
      conf: view.conf,
      exitAt: nextOpen(ex, at / 1000) * 1000,
      units: z?.units,
      lotSize: z?.lotSize,
      lots: z?.lots,
      spot: report.lastPrice,
      source: trigger === 'manual' ? 'manual' : 'auto',
      model: raw.model,
    });
    return put({ at, result: buy ? `NEXT-DAY ${s.action === 'BUY_CE' ? 'BUY CE' : 'BUY PE'} ${s.option ?? ''} @ ${s.entry ?? ''}` : 'No next-day entry', note: s.note });
  } catch (e) {
    return put({ at, result: 'Next-day review failed', note: cleanErr(e), error: true });
  } finally {
    localStorage.setItem(SCANNING_KEY, '');
  }
}

/** One scan of one instrument. Never throws: the outcome is kept in the scan state. */
export async function scanSymbol(symbol: string, settings: Settings, mt4Symbols: SymbolInfo[], force = false, trigger: ScanTrigger = 'manual'): Promise<ScanState> {
  const ae = { ...DEFAULT_AUTO_ENTRY, ...settings.autoEntry };
  const at = Date.now();
  const put = (st: ScanState) => setState(symbol, { ...st, trigger });
  const skip = (result: string) => put({ at, result });
  if (localStorage.getItem(tradeKey(symbol))) return skip('Open trade: watching its SL / target instead');
  const ex = marketOf(symbol);
  if (!ex) return skip('Not an Indian index or MCX instrument');
  const sess = sessionInfo(ex, at / 1000);
  if (!sess.open) return skip(`${ex} closed`);
  // Last 20 minutes: no new intraday entries; one next-day review per instrument instead.
  if ((sess.minutesToClose ?? 0) <= 20 && !force) {
    if (!ae.overnight) return skip('Last 20 min of the session: no new entries');
    const done = Number(localStorage.getItem(overnightKey(symbol)) ?? 0);
    if (done) return scanStates()[symbol.toUpperCase()] ?? skip(`Next-day review done at ${clock(done)}`);
    if ((sess.minutesToClose ?? 0) < 3) return skip('Too close to the close for a next-day entry');
    if (callsToday() >= ae.maxCallsPerDay) return skip(`Daily cap of ${ae.maxCallsPerDay} AI calls reached`);
    return overnightReview(symbol, settings, mt4Symbols, trigger);
  }
  if (!settings.hasApiKey) return skip('No AI key: add one in Settings');
  if (callsToday() >= ae.maxCallsPerDay && !force) return skip(`Daily cap of ${ae.maxCallsPerDay} AI calls reached`);

  localStorage.setItem(SCANNING_KEY, symbol);
  try {
    const series = await window.trendlens.getSeries({ provider: 'mt4', symbol, timeframe: ae.timeframe });
    if (series.candles.length < MIN_BARS) return skip(`Only ${series.candles.length} bars in MT4`);
    if (series.meta.updatedAt && at - series.meta.updatedAt > 10 * 60_000) return skip('No live MT4 data (is MT4 running?)');
    // Old candles would give the AI a wrong picture: do not spend a call.
    if (series.meta.frozenSince) return put({ at, result: `MT4 candles stopped at ${brokerClock(series.meta.frozenSince)} (broker time)`, note: 'Update the MT4 feed: Settings → Install MT4 live feed, then in MT4 drag TrendLensFeed onto any chart again (or restart MT4).', error: true });
    const info: SymbolInfo = mt4Symbols.find((m) => m.symbol.toUpperCase() === symbol.toUpperCase()) ?? { symbol, name: series.meta.name ?? symbol, exchange: 'MT4', assetClass: 'other', provider: 'mt4' };
    const report = await runAnalysis(series, info);
    const options = await optionsContext(symbol, settings);
    // Without live option prices the AI can only say NO ENTRY: do not spend a call.
    if (!options) return skip('No live option prices in MT4');
    if (options.missingNearSpot) return skip(`No option prices near the spot: ${options.missingNearSpot}`);
    const z = sizeFor(optionUnderlying(symbol), settings.entrySizing ?? DEFAULT_SIZING, options.lotSize);
    const breakout = recentBreak(localStorage.getItem(breakKey(symbol)));
    const context = signalContext({ report, candles: series.candles, options, session: sessionText(ex, at / 1000).text, brokerTime: true, breakout, sizing: z, lastExit: recentExit(localStorage.getItem(lastExitKey(symbol))) });
    localStorage.setItem(callsKey(), String(callsToday() + 1));
    const raw = await window.trendlens.aiSignal({ context, news: ae.news, symbol });
    if (!raw.signal) return put({ at, result: 'AI reply not readable', note: raw.raw.slice(0, 120), error: true });
    const sz = applySizing(raw.signal, z);
    const s = sz.signal;
    if (s.action === 'BUY_CE' || s.action === 'BUY_PE') {
      await window.trendlens.addEntry({
        at: Date.now(),
        symbol,
        underlying: optionUnderlying(symbol),
        name: series.meta.name,
        action: s.action,
        option: s.option ?? s.action,
        entry: s.entry ?? '',
        target: s.target,
        stopLoss: s.stopLoss,
        note: s.note,
        news: s.news,
        reward: sz.reward,
        risk: sz.risk,
        units: z?.units,
        lotSize: z?.lotSize,
        lots: z?.lots,
        spot: report.lastPrice,
        source: 'auto',
        model: raw.model,
      });
      return put({ at, result: `${s.action === 'BUY_CE' ? 'BUY CE' : 'BUY PE'} ${s.option ?? ''} @ ${s.entry ?? ''}`, note: s.note });
    }
    if (s.action === 'NO_TRADE') {
      // Watch the break the AI waits for; when it fires, this symbol is scanned again at once.
      const armed = (await window.trendlens.listAlerts()).some((a) => a.symbol.toUpperCase() === symbol.toUpperCase());
      const lv = alertLevels(s, report.lastPrice, report.keyLevels);
      if (!armed && (lv.above !== undefined || lv.below !== undefined)) {
        const a14 = series.candles.length >= 15 ? lastFinite(atr(series.candles, 14)) : undefined;
        await window.trendlens
          .setAlert({ symbol, label: optionUnderlying(symbol), name: series.meta.name, ...lv, buffer: breakBuffer(report.lastPrice, a14), note: s.note })
          .catch(() => undefined);
      }
    }
    return put({ at, result: s.action === 'NO_TRADE' ? 'NO ENTRY' : s.action, note: s.note });
  } catch (e) {
    return put({ at, result: 'Scan failed', note: cleanErr(e), error: true });
  } finally {
    localStorage.setItem(SCANNING_KEY, '');
  }
}

/**
 * Runs the scanner while the app is open (also minimised). The main process says when: right after
 * each candle closes, and at once on a sudden move; a breakout or a closed trade also starts a review.
 * A catch-up round runs at start-up and if a review is overdue. Returns `scanNow(symbol?, force?, trigger?)`.
 */
export type ScanNow = (symbol?: string, force?: boolean, trigger?: ScanTrigger, overnight?: boolean) => Promise<void>;

export function useAutoEntry(settings: Settings | null, mt4Symbols: SymbolInfo[]): ScanNow {
  const ref = useRef({ settings, mt4Symbols });
  ref.current = { settings, mt4Symbols };
  const busy = useRef(false);
  const queue = useRef<{ symbol: string; force: boolean; trigger: ScanTrigger; overnight?: boolean }[]>([]);

  const runQueue = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      while (queue.current.length) {
        const job = queue.current.shift()!;
        const s = ref.current.settings;
        if (!s) break;
        if (job.overnight) await overnightReview(job.symbol, s, ref.current.mt4Symbols, job.trigger);
        else await scanSymbol(job.symbol, s, ref.current.mt4Symbols, job.force, job.trigger);
      }
    } finally {
      busy.current = false;
    }
  };

  /** Queues a review; a symbol already waiting is not queued twice. */
  const enqueue = (symbol: string, force: boolean, trigger: ScanTrigger, overnight = false) => {
    if (queue.current.some((j) => j.symbol.toUpperCase() === symbol.toUpperCase() && !!j.overnight === overnight)) return;
    queue.current.push({ symbol, force, trigger, overnight });
  };

  const scanNow = async (symbol?: string, force = true, trigger: ScanTrigger = 'manual', overnight = false) => {
    const s = ref.current.settings;
    const syms = symbol ? [symbol] : { ...DEFAULT_AUTO_ENTRY, ...s?.autoEntry }.symbols;
    for (const sym of syms) enqueue(sym, force, trigger, overnight);
    await runQueue();
  };

  useEffect(() => {
    localStorage.setItem(SCANNING_KEY, '');
    const enabled = () => {
      const s = ref.current.settings;
      return s ? { ...DEFAULT_AUTO_ENTRY, ...s.autoEntry } : undefined;
    };
    // Candle close / sudden move, timed by the main process.
    const off = window.trendlens.onAutoEntryTrigger(({ symbol, reason }) => {
      const ae = enabled();
      if (!ae?.enabled || !ae.symbols.some((x) => x.toUpperCase() === symbol.toUpperCase())) return;
      enqueue(symbol, false, reason);
      void runQueue();
    });
    // Catch-up: the first round after start-up, and any instrument whose review is overdue.
    const catchUp = () => {
      const ae = enabled();
      if (!ae?.enabled || busy.current) return;
      const states = scanStates();
      const now = Date.now();
      // A candle closes within 90 s: its review comes then, so do not spend a call now.
      const period = Math.max(1, ae.minutes) * 60_000;
      if (period - (now % period) < 90_000) return;
      for (const sym of ae.symbols) {
        const last = states[sym.toUpperCase()]?.at ?? 0;
        if (now - last >= ae.minutes * 60_000 + 90_000) enqueue(sym, false, 'timer');
      }
      void runQueue();
    };
    const first = setTimeout(catchUp, 15_000);
    const t = setInterval(catchUp, 60_000);
    return () => {
      off();
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);

  return scanNow;
}
