/**
 * Analyzer → AI review: one compact AI trade decision from the analysis, the chart screenshot and
 * live option prices. Shows only the option, entry, target and stop-loss, a no-entry alert, or
 * HOLD / EXIT for a trade the user took.
 */
import { useEffect, useState } from 'react';
import type { AnalysisReport } from '@core/analysis/types';
import { sessionText, signalContext, strikeCoverage, type OpenTrade, type OptionsContext, type TradeSignal } from '@core/ai/trading';
import { analyzeGreeks, legPrice } from '@core/options/iv-analysis';
import { summarizeChain } from '@core/options/option-analytics';
import { daysToExpiry } from '@core/options/option-contracts';
import { exchangeOf } from '@core/options/providers/mt4';
import { alertLevels, breakBuffer, breakKey, recentBreak, type PriceAlert } from '@core/alerts';
import { lastExitKey, recentExit } from '@core/ai-entries';
import { atr, lastFinite } from '@core/indicators';
import { brokerClock } from '@core/data/mt4live';
import { applySizing, DEFAULT_SIZING, sizeFor, type SizedSignal, type SizeInfo } from '@core/entry-size';
import type { TradeStatus } from '@core/trade-watch';
import type { OptionChain, OptionExchange } from '@core/options/types';
import type { Candle } from '@core/types';
import type { AiSignalResult, Settings } from '../../../shared/api';
import { callUsageText, UsageSummaryBar, useUsage } from './AiUsage';

const IMG_PREF = 'trendlens.ai.chartImage';
const NEWS_PREF = 'trendlens.ai.news';
const NSE_INDEX = new Set(['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50']);

/** The Indian exchange whose session applies to a symbol, or undefined (forex, crypto, US…). */
export function marketOf(symbol: string): OptionExchange | undefined {
  const u = optionUnderlying(symbol);
  const ex = exchangeOf(u);
  if (ex !== 'NSE') return ex;
  if (NSE_INDEX.has(u) || /\.NS$/i.test(symbol) || /#$/.test(symbol)) return 'NSE';
  if (/\.BO$/i.test(symbol)) return 'BSE';
  return undefined;
}
export const tradeKey = (symbol: string) => `trendlens.openTrade.${symbol}`;
/** Fired on window when a trade is saved from outside the card (Entries page → I took this). */
export const OPEN_TRADE_EVENT = 'trendlens:openTrade';
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const cleanError = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** MT4 / exchange symbol → the option underlying name ("NIFTY#" → NIFTY, "MCRO" → CRUDEOIL). */
export function optionUnderlying(symbol: string): string {
  const s = symbol.toUpperCase().replace(/#$/, '').replace(/[-_ ]?FUT$/, '');
  const alias: Record<string, string> = {
    NIFTY50: 'NIFTY',
    '^NSEI': 'NIFTY',
    '^NSEBANK': 'BANKNIFTY',
    BSE_SENSEX: 'SENSEX',
    '^BSESN': 'SENSEX',
    MCRO: 'CRUDEOIL',
    MCRUDEOIL: 'CRUDEOIL',
    CRUDEOILM: 'CRUDEOIL',
    MNAG: 'NATURALGAS',
    BANKNIFTYN: 'BANKNIFTY',
    MGLD: 'GOLD',
    GLMM: 'GOLDM',
    MSLV: 'SILVER',
    MCOP: 'COPPER',
  };
  return alias[s] ?? s;
}

/** Live option prices near ATM for the symbol: MT4 first, then the broker API if it is set up. */
export async function optionsContext(symbol: string, settings: Settings, o: { afterToday?: boolean } = {}): Promise<(OptionsContext & { addSymbols?: string[]; missingStrikes?: number[] }) | undefined> {
  const u = optionUnderlying(symbol);
  let chain: OptionChain | undefined;
  let source = '';
  // Next-day trades must not use an option that expires today.
  const usable = (c: OptionChain) => !o.afterToday || daysToExpiry(c.expiryTime, Date.now() / 1000) > 0.5;
  try {
    const cat = await window.trendlens.mt4OptionCatalog();
    const list = cat.series.filter((s) => s.underlying === u && s.defaultExpiry).sort((a, b) => Number(b.weekly) - Number(a.weekly));
    for (const series of cat.missing ? [] : list) {
      const c = (await window.trendlens.mt4OptionChain({ key: series.key, expiry: series.defaultExpiry! })).chain;
      if (c && usable(c)) {
        chain = c;
        source = 'MT4';
        break;
      }
    }
  } catch {
    // No MT4 options for this symbol.
  }
  if (!chain) {
    try {
      const ex = exchangeOf(u);
      const cat = await window.trendlens.optionCatalog(ex);
      const und = cat.configured ? cat.underlyings.find((x) => x.symbol === u) : undefined;
      if (und) {
        const today = new Date(Date.now() + 19800_000).toISOString().slice(0, 10);
        const expiry = o.afterToday ? (und.expiries.find((e) => e > today) ?? und.expiries[0]) : und.expiries[0];
        const c = (await window.trendlens.optionChain({ exchange: ex, underlyingId: und.id, expiry })).chain;
        if (c && usable(c)) {
          chain = c;
          source = cat.chainProvider === 'upstox' ? 'Upstox' : 'Dhan';
        }
      }
    } catch {
      // No broker option data either.
    }
  }
  if (!chain) return undefined;
  const g = analyzeGreeks(chain, { r: settings.optionRiskFreeRate / 100, qFallback: settings.optionDividendYield / 100, now: chain.fetchedAt });
  const spot = chain.underlyingPrice ?? g.underlying;
  const s = summarizeChain(chain, spot);
  // Centre on the priced strike nearest the spot (MT4 only has the strikes in Market Watch).
  const priced = chain.rows.filter((r) => (r.call && (r.call.ltp ?? legPrice(r.call)?.price)) || (r.put && (r.put.ltp ?? legPrice(r.put)?.price)));
  const cov = spot !== undefined ? strikeCoverage(priced.map((r) => r.strike), spot) : undefined;
  const centre = cov?.nearest ?? s.atm;
  const i = chain.rows.findIndex((r) => r.strike === centre);
  if (i < 0) return undefined;
  const byStrike = new Map(g.rows.map((r) => [r.strike, r]));
  const rows = chain.rows.slice(Math.max(0, i - 3), i + 4).map((r) => {
    const gr = byStrike.get(r.strike);
    const leg = (side: 'call' | 'put') => {
      const q = r[side];
      const gl = gr?.[side];
      return q ? { ltp: q.ltp ?? legPrice(q)?.price, iv: gl?.iv?.value, delta: gl?.delta?.value } : undefined;
    };
    return { strike: r.strike, ce: leg('call'), pe: leg('put') };
  });
  const ks = priced.map((r) => r.strike);
  const missingNearSpot = cov?.missing ? `no prices for strikes near spot ${Math.round(spot!)} (ATM ${cov.atm}); priced only ${Math.min(...ks)}-${Math.max(...ks)}` : undefined;
  // The MT4 names of the missing strikes, from one priced option's name ("SC_83700" → "SC_84600").
  const sample = priced[0];
  const names = (key: string | undefined, strike: number) => (key && key.includes(String(strike)) ? (k: number) => key.replace(String(strike), String(k)) : undefined);
  const ceName = names(sample?.call?.instrumentKey, sample?.strike ?? 0);
  const peName = names(sample?.put?.instrumentKey, sample?.strike ?? 0);
  const addSymbols = cov?.missing && source === 'MT4' ? cov.missing.flatMap((k) => [ceName?.(k), peName?.(k)]).filter((x): x is string => !!x) : undefined;
  return {
    underlying: u,
    expiry: chain.expiry,
    daysToExpiry: daysToExpiry(chain.expiryTime, Date.now() / 1000),
    lotSize: chain.lotSize,
    spot,
    rows,
    source,
    missingNearSpot,
    addSymbols,
    missingStrikes: cov?.missing,
  };
}

/** Chart screenshot scaled to ≤ 1280 px wide, as JPEG base64 (keeps image tokens down). */
function chartImage(capture: (() => HTMLCanvasElement | null) | null): string | undefined {
  const src = capture?.();
  if (!src || !src.width) return undefined;
  const scale = Math.min(1, 1280 / src.width);
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * scale);
  c.height = Math.round(src.height * scale);
  c.getContext('2d')?.drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82).split(',')[1];
}

const ACTION: Record<TradeSignal['action'], { title: string; tone: string }> = {
  BUY_CE: { title: 'BUY CALL (CE)', tone: 'bull' },
  BUY_PE: { title: 'BUY PUT (PE)', tone: 'bear' },
  NO_TRADE: { title: 'NO ENTRY — wait', tone: 'warn' },
  HOLD: { title: 'HOLD — let the profit run', tone: 'bull' },
  EXIT: { title: 'EXIT NOW', tone: 'bear' },
};

export function AiSignalCard({
  report,
  candles,
  brokerTime,
  name,
  frozenSince,
  settings,
  capture,
  onOpenSettings,
}: {
  report: AnalysisReport;
  candles: Candle[];
  /** Bar times are the broker's server clock (MT4), not UTC. */
  brokerTime?: boolean;
  /** Instrument name for alerts, e.g. "NIFTY 50 spot index". */
  name?: string;
  /** MT4 candles stopped at this bar time while prices are live: the AI must not read them. */
  frozenSince?: number;
  settings: Settings;
  capture: { current: (() => HTMLCanvasElement | null) | null };
  onOpenSettings: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<AiSignalResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [withImage, setWithImage] = useState(() => localStorage.getItem(IMG_PREF) !== '0');
  const [withNews, setWithNews] = useState(() => localStorage.getItem(NEWS_PREF) !== '0');
  const [open, setOpen] = useState<OpenTrade | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(tradeKey(report.symbol)) ?? 'null');
    } catch {
      return null;
    }
  });
  const [closedInfo, setClosedInfo] = useState<string | null>(null);
  const [sized, setSized] = useState<(SizedSignal & { z?: SizeInfo }) | null>(null);
  const [calls, setCalls] = useState(0);
  const usage = useUsage(calls);
  const market = marketOf(report.symbol);
  const [alert, setAlert] = useState<PriceAlert | null>(null);
  /** Option prices missing near the spot (MT4 has only the strikes in Market Watch). */
  const [coverage, setCoverage] = useState<{ underlying: string; spot?: number; strikes?: number[]; symbols?: string[]; have?: string } | null>(null);
  // Alerts watch the live MT4 price, so they are offered only for MT4 charts.
  const canAlert = !!brokerTime;
  const refreshAlert = () =>
    void window.trendlens
      .listAlerts()
      .then((l) => setAlert(l.find((a) => a.symbol.toUpperCase() === report.symbol.toUpperCase()) ?? null))
      .catch(() => setAlert(null));
  useEffect(() => {
    refreshAlert();
    const t = setInterval(refreshAlert, 5000);
    return () => clearInterval(t);
  }, [report.symbol]);

  const armAlert = async (sig: TradeSignal) => {
    const lv = alertLevels(sig, report.lastPrice, report.keyLevels);
    if (lv.above === undefined && lv.below === undefined) return;
    // A break must clear the level by a margin (0.3 × ATR), so a tick through it does not fire.
    const a14 = candles.length >= 15 ? lastFinite(atr(candles, 14)) : undefined;
    const buffer = breakBuffer(report.lastPrice, a14);
    try {
      setAlert(await window.trendlens.setAlert({ symbol: report.symbol, label: optionUnderlying(report.symbol), name, ...lv, buffer, note: sig.note }));
    } catch {
      /* no level to watch */
    }
  };
  const cancelAlert = async () => {
    await window.trendlens.cancelAlert(report.symbol).catch(() => undefined);
    setAlert(null);
  };

  useEffect(() => localStorage.setItem(IMG_PREF, withImage ? '1' : '0'), [withImage]);
  useEffect(() => localStorage.setItem(NEWS_PREF, withNews ? '1' : '0'), [withNews]);
  useEffect(() => {
    try {
      setOpen(JSON.parse(localStorage.getItem(tradeKey(report.symbol)) ?? 'null'));
    } catch {
      setOpen(null);
    }
    setRes(null);
    setSized(null);
    setErr(null);
    setClosedInfo(null);
  }, [report.symbol]);
  // A trade taken from the Entries page shows here at once.
  useEffect(() => {
    const reload = () => {
      try {
        setOpen(JSON.parse(localStorage.getItem(tradeKey(report.symbol)) ?? 'null'));
      } catch {
        /* keep */
      }
    };
    window.addEventListener(OPEN_TRADE_EVENT, reload);
    return () => window.removeEventListener(OPEN_TRADE_EVENT, reload);
  }, [report.symbol]);

  const saveOpen = (t: OpenTrade | null) => {
    setOpen(t);
    if (t) localStorage.setItem(tradeKey(report.symbol), JSON.stringify(t));
    else {
      localStorage.removeItem(tradeKey(report.symbol));
      // Only an explicit Closed / Exited stops the background watch (never a render without a trade).
      void window.trendlens.unwatchTrade(report.symbol).catch(() => undefined);
    }
  };

  // The open trade is watched in the background (main process): live premium, stop-loss and target.
  const [live, setLive] = useState<TradeStatus | null>(null);
  useEffect(() => {
    setLive(null);
    // Right after a symbol switch, `open` still holds the previous chart's trade for one render: skip it.
    if (open && localStorage.getItem(tradeKey(report.symbol)) !== JSON.stringify(open)) return;
    if (!open) return;
    void window.trendlens
      .watchTrade({ symbol: report.symbol, underlying: optionUnderlying(report.symbol), option: open.option, entry: open.entry, stopLoss: open.stopLoss, target: open.target, since: open.since, aiNote: open.note, qty: open.qty, overnight: open.overnight })
      .then((r) => {
        // Already closed by its stop-loss / target: forget it here too.
        if (r?.closed) {
          localStorage.removeItem(tradeKey(report.symbol));
          setOpen(null);
        }
      })
      .catch(() => undefined);
    const poll = () =>
      void window.trendlens
        .tradeStatus(report.symbol)
        .then(setLive)
        .catch(() => undefined);
    poll();
    const t = setInterval(poll, 1000);
    return () => clearInterval(t);
  }, [open, report.symbol]);

  /** `planForOpen` asks for a conditional plan while the market is closed. */
  const run = async (planForOpen = false) => {
    setErr(null);
    setRes(null);
    setSized(null);
    setClosedInfo(null);
    const session = market ? sessionText(market, Date.now() / 1000) : undefined;
    // Market closed: no live signal (and no tokens spent) unless a plan for the next open is asked for.
    if (session && !session.open && !planForOpen) {
      setClosedInfo(session.text);
      return;
    }
    if (frozenSince) {
      setErr(`MT4's candles for ${report.symbol} stopped at ${brokerClock(frozenSince)} (broker time) while prices are still live, so the AI would read an old chart. Update the MT4 feed: Settings → Install MT4 live feed, then in MT4 drag TrendLensFeed onto any chart again (or restart MT4).`);
      return;
    }
    setBusy(true);
    try {
      const options = await optionsContext(report.symbol, settings);
      setCoverage(options?.missingStrikes ? { underlying: options.underlying, spot: options.spot, strikes: options.missingStrikes, symbols: options.addSymbols, have: options.missingNearSpot } : options ? null : { underlying: optionUnderlying(report.symbol), spot: report.lastPrice });
      // An alert just fired on this symbol: the AI judges that break (entry if it holds, else why not).
      const breakout = open ? undefined : recentBreak(localStorage.getItem(breakKey(report.symbol)));
      // Target and stop-loss sized to the rupees per entry (Entries page → sizing).
      const z = open ? undefined : sizeFor(optionUnderlying(report.symbol), settings.entrySizing ?? DEFAULT_SIZING, options?.lotSize);
      const context = signalContext({ report, candles, options, openTrade: open ?? undefined, session: session?.text, brokerTime, breakout, sizing: z, lastExit: open ? undefined : recentExit(localStorage.getItem(lastExitKey(report.symbol))) });
      const imageBase64 = withImage ? chartImage(capture.current) : undefined;
      const raw = await window.trendlens.aiSignal({ context, imageBase64, mediaType: imageBase64 ? 'image/jpeg' : undefined, news: withNews, symbol: report.symbol });
      const sz = raw.signal ? applySizing(raw.signal, z) : undefined;
      const r = sz ? { ...raw, signal: sz.signal } : raw;
      setRes(r);
      setSized(sz ? { ...sz, z } : null);
      const s = r.signal;
      // Every entry is kept on the Entries page.
      if (s && (s.action === 'BUY_CE' || s.action === 'BUY_PE') && !planForOpen)
        void window.trendlens
          .addEntry({ at: Date.now(), symbol: report.symbol, underlying: optionUnderlying(report.symbol), name, action: s.action, option: s.option ?? s.action, entry: s.entry ?? '', target: s.target, stopLoss: s.stopLoss, note: s.note, news: s.news, reward: sz?.reward, risk: sz?.risk, units: z?.units, lotSize: z?.lotSize, lots: z?.lots, spot: report.lastPrice, source: 'manual', model: r.model })
          .catch(() => undefined);
      // HOLD may trail the stop-loss / move the target: keep the open trade up to date.
      if (s?.action === 'HOLD' && open) saveOpen({ ...open, stopLoss: s.stopLoss || open.stopLoss, target: s.target || open.target });
      // NO ENTRY: watch the break the AI is waiting for and notify (with sound) when it happens.
      if (s?.action === 'NO_TRADE' && canAlert && !open) await armAlert(s);
      else if (s && s.action !== 'NO_TRADE') await cancelAlert();
      if (s && document.hidden && 'Notification' in window)
        new Notification(`TrendLens AI · ${report.symbol}`, { body: `${ACTION[s.action].title}${s.option ? ` ${s.option}` : ''}${s.entry ? ` @ ${s.entry}` : ''}${s.note ? ` — ${s.note}` : ''}` });
    } catch (e) {
      setErr(cleanError(e));
    } finally {
      setBusy(false);
      setCalls((c) => c + 1);
    }
  };

  const s = res?.signal;
  const a = s ? ACTION[s.action] : undefined;
  return (
    <div className="card ai-signal">
      <div className="ai-signal-head">
        <button className="btn btn-primary btn-sm" onClick={() => void run()} disabled={busy || !settings.hasApiKey}>
          {busy ? (
            <>
              <span className="spinner" /> Asking AI…
            </>
          ) : open ? (
            'AI: hold or exit?'
          ) : (
            'AI review…'
          )}
        </button>
        <label title="Send a screenshot of the chart with its indicators (about 560 extra tokens on Gemini)">
          <input type="checkbox" checked={withImage} onChange={(e) => setWithImage(e.target.checked)} /> chart image
        </label>
        <label title="Add the latest free headlines (Google News RSS, Economic Times, Mint, Business Standard, RBI) for this instrument and its global drivers, so the AI weighs current news. Free with any key; adds about 400-600 input tokens.">
          <input type="checkbox" checked={withNews} onChange={(e) => setWithNews(e.target.checked)} /> news
        </label>
        {!settings.hasApiKey && (
          <button className="btn btn-sm" onClick={onOpenSettings}>
            Add AI key
          </button>
        )}
      </div>

      {open && (
        <div className="ai-open">
          <span>
            Open: <b>{open.option}</b> @ {open.entry}
            {open.stopLoss ? ` · SL ${open.stopLoss}` : ''}
            {open.target ? ` · T ${open.target}` : ''}
            {open.overnight ? ' · next-day: sell at the open' : ''}
            {live?.price !== undefined && (
              <>
                <br />
                Live <b>{live.price}</b>
                {live.basis === 'premium' && live.entry !== undefined && (
                  <b className={live.price - live.entry >= 0 ? 'tone-bull' : 'tone-bear'}>
                    {' '}
                    {live.price - live.entry >= 0 ? '+' : ''}
                    {(live.price - live.entry).toFixed(2)} ({(((live.price - live.entry) / live.entry) * 100).toFixed(1)}%)
                  </b>
                )}
                {live.basis === 'spot' && <span className="ai-live-muted"> (spot)</span>}
                {live.description && <span className="ai-live-muted"> · {live.description.replace(/\s*\|.*$/, '')}</span>}
              </>
            )}
          </span>
          <button className="btn btn-sm" onClick={() => saveOpen(null)}>
            Closed
          </button>
        </div>
      )}

      {open && live?.hit && (
        <div className={`ai-result ai-${live.hit === 'sl' ? 'bear' : 'bull'}`}>
          <div className="ai-title">{live.hit === 'sl' ? 'EXIT NOW — stop-loss hit' : 'TARGET HIT — book profit'}</div>
          <div className="ai-opt">{open.option}</div>
          <div className="ai-grid">
            <span>Live</span>
            <b>{live.price ?? '-'}</b>
            <span>Entry</span>
            <b>{open.entry}</b>
            {live.hit === 'sl' ? (
              <>
                <span>Stop-loss</span>
                <b className="tone-bear">{open.stopLoss}</b>
              </>
            ) : (
              <>
                <span>Target</span>
                <b className="tone-bull">{open.target}</b>
              </>
            )}
          </div>
          <div className="ai-note">
            {live.hit === 'sl' ? 'The live price crossed your stop-loss. The earlier AI answer is out of date.' : 'Your target was reached. Book it, or ask the AI whether to trail the stop.'}
          </div>
          <button className="btn btn-sm" onClick={() => saveOpen(null)}>
            Exited
          </button>
        </div>
      )}

      {closedInfo && (
        <div className="ai-result ai-warn">
          <div className="ai-title">MARKET CLOSED</div>
          <div className="ai-note">{closedInfo}. No live signal, and no tokens used.</div>
          <button className="btn btn-sm" onClick={() => void run(true)} disabled={busy}>
            Plan for next open
          </button>
        </div>
      )}

      {alert && (
        <div className="ai-alert">
          <span>
            🔔 Alert on <b>{alert.label}</b>
            {alert.below !== undefined && (
              <>
                {' '}
                · below <b className="tone-bear">{alert.below}</b>
              </>
            )}
            {alert.above !== undefined && (
              <>
                {' '}
                · above <b className="tone-bull">{alert.above}</b>
              </>
            )}
            {!!alert.buffer && <span className="ai-live-muted" title="The price must trade this far past the level for about 3 seconds before the alert fires"> · ±{alert.buffer} to confirm</span>}
          </span>
          <button className="btn btn-sm" onClick={() => void cancelAlert()}>
            Cancel
          </button>
        </div>
      )}

      {coverage && (
        <div className="ai-coverage">
          {coverage.strikes ? (
            <>
              <b>No option prices near {coverage.underlying} {coverage.spot !== undefined ? Math.round(coverage.spot) : ''}.</b> MT4 Market Watch has {coverage.have?.replace(/^.*priced only /, 'only strikes ')}. Add{' '}
              {coverage.symbols?.length ? <code>{coverage.symbols.join(', ')}</code> : <>the {coverage.strikes.join(', ')} CE and PE</>} in MT4 (Market Watch → right-click → Symbols), then ask again.
            </>
          ) : (
            <>
              <b>No live option prices for {coverage.underlying}.</b> Add its options to MT4 Market Watch (or set up Option chain data in Settings) to get a premium entry.
            </>
          )}
        </div>
      )}

      {err && <div className="tone-bear ai-err">{err}</div>}

      {res && !s && (
        <div className="ai-raw">
          <b className="tone-warn">Could not read a signal.</b> {res.raw}
        </div>
      )}

      {s && a && !(open && live?.hit) && (
        <div className={`ai-result ai-${a.tone}`}>
          <div className="ai-title">{a.title}</div>
          {s.option && <div className="ai-opt">{s.option}</div>}
          <div className="ai-grid">
            {s.entry && (
              <>
                <span>Entry</span>
                <b>{s.entry}</b>
              </>
            )}
            {s.target && (
              <>
                <span>{s.action === 'HOLD' ? 'Next target' : 'Target / exit'}</span>
                <b className="tone-bull">{s.target}</b>
              </>
            )}
            {s.stopLoss && (
              <>
                <span>{s.action === 'HOLD' ? 'Trail SL' : 'Stop-loss'}</span>
                <b className="tone-bear">{s.stopLoss}</b>
              </>
            )}
          </div>
          {sized?.z && (s.action === 'BUY_CE' || s.action === 'BUY_PE') && (
            <div className="ai-size">
              {sized.reward !== undefined && <b className="tone-bull">Target +{inr(sized.reward)}</b>}
              {sized.risk !== undefined && <b className="tone-bear"> · SL −{inr(sized.risk)}</b>}
              <span className="ai-live-muted">
                {' '}
                · {sized.z.lots} lot × {sized.z.lotSize}
                {sized.adjusted ? ` · set to your ${inr(sized.z.minRupees)}–${inr(sized.z.maxRupees)} per entry` : ''}
              </span>
              {sized.warning && <div className="tone-warn">{sized.warning}</div>}
            </div>
          )}
          {s.note && <div className="ai-note">{s.note}</div>}
          {s.news && <div className="ai-news">News: {s.news}</div>}
          {s.action === 'NO_TRADE' && canAlert && !alert && !open && (
            <button className="btn btn-sm" onClick={() => void armAlert(s)} title="Notify me with sound when the price breaks the level the AI is waiting for">
              🔔 Alert me on the break
            </button>
          )}
          {(s.action === 'BUY_CE' || s.action === 'BUY_PE') && !open && (
            <button className="btn btn-sm" onClick={() => saveOpen({ option: s.option ?? s.action, entry: s.entry ?? '', target: s.target, stopLoss: s.stopLoss, since: Date.now() / 1000, note: s.note, qty: sized?.z?.units })}>
              I took this trade
            </button>
          )}
          {s.action === 'EXIT' && open && (
            <button className="btn btn-sm" onClick={() => saveOpen(null)}>
              Exited
            </button>
          )}
        </div>
      )}
      {res && (
        <div className="ai-meta">
          {res.provider} · {res.model} · {callUsageText(res.usage, res.tokens)}
          {res.note ? ` · ${res.note}` : ''} · your decision, not financial advice
        </div>
      )}
      <div className="ai-meta">
        <UsageSummaryBar summary={usage} compact />
      </div>
    </div>
  );
}
