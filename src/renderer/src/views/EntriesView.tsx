/**
 * Entries: every BUY CE / BUY PE the AI gave (background scanner and AI reviews), with the rupee
 * target and stop-loss, plus the scanner's switches (instruments, interval, cost cap) and the
 * rupees-per-entry sizing.
 */
import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_AUTO_ENTRY, TRIGGER_LABEL, type AiEntry, type AutoEntrySettings } from '@core/ai-entries';
import { DEFAULT_LOTS, DEFAULT_SIZING, sizeFor, type EntrySizing } from '@core/entry-size';
import type { OpenTrade } from '@core/ai/trading';
import type { SymbolInfo } from '@core/types';
import type { Settings } from '../../../shared/api';
import { OPEN_TRADE_EVENT, optionUnderlying, tradeKey } from '../components/AiSignalCard';
import { callsToday, scanningNow, scanStates, type ScanNow, type ScanState } from '../lib/autoEntry';

const inr = (n?: number) => (n === undefined || !Number.isFinite(n) ? '–' : `₹${Math.round(n).toLocaleString('en-IN')}`);
const when = (ms: number) => new Date(ms).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
const pts = (n: number) => Number(n.toFixed(n >= 10 ? 1 : 2));
const istDay = (ms: number) => new Date(ms + 19800_000).toISOString().slice(0, 10);

export function EntriesView({
  settings,
  onSettings,
  mt4Symbols,
  scanNow,
  onOpenSymbol,
  notify,
}: {
  settings: Settings;
  onSettings: (s: Settings) => void;
  mt4Symbols: SymbolInfo[];
  scanNow: ScanNow;
  onOpenSymbol: (symbol: string) => void;
  notify: (msg: string, error?: boolean) => void;
}) {
  const ae: AutoEntrySettings = { ...DEFAULT_AUTO_ENTRY, ...settings.autoEntry };
  const sz: EntrySizing = { ...DEFAULT_SIZING, ...settings.entrySizing };
  const [entries, setEntries] = useState<AiEntry[]>([]);
  const [states, setStates] = useState<Record<string, ScanState>>(scanStates);
  const [calls, setCalls] = useState(callsToday);
  const [scanning, setScanning] = useState(scanningNow);
  const [range, setRange] = useState<'today' | 'all'>('today');
  const [sizingDraft, setSizingDraft] = useState({ min: String(sz.minRupees), max: String(sz.maxRupees), lots: String(sz.lots) });

  const load = () =>
    void window.trendlens
      .listEntries()
      .then(setEntries)
      .catch(() => undefined);
  useEffect(() => {
    load();
    const offNew = window.trendlens.onEntry(() => load());
    const offChanged = window.trendlens.onEntriesChanged(() => load());
    const t = setInterval(() => {
      setStates(scanStates());
      setCalls(callsToday());
      setScanning(scanningNow());
    }, 2000);
    return () => {
      offNew();
      offChanged();
      clearInterval(t);
    };
  }, []);

  const save = async (patch: Partial<Settings>) => onSettings(await window.trendlens.saveSettings(patch));
  const saveAuto = (p: Partial<AutoEntrySettings>) => void save({ autoEntry: { ...ae, ...p } });
  const saveSizing = (p: Partial<EntrySizing>) => void save({ entrySizing: { ...sz, ...p } });

  const commitSizing = () => {
    const min = Number(sizingDraft.min);
    const max = Number(sizingDraft.max);
    const lots = Math.round(Number(sizingDraft.lots));
    if (!(min > 0) || !(max >= min) || !(lots >= 1)) {
      notify('Rupees per entry: give a minimum above 0, a maximum at least the minimum, and 1 or more lots.', true);
      return;
    }
    saveSizing({ minRupees: min, maxRupees: max, lots });
  };

  // Instruments that can be scanned: MT4 charts whose options TrendLens knows, plus the chosen ones.
  const candidates = useMemo(() => {
    const known = mt4Symbols.map((m) => m.symbol).filter((s) => DEFAULT_LOTS[optionUnderlying(s)] !== undefined);
    return [...new Set([...ae.symbols, ...known])];
  }, [mt4Symbols, ae.symbols.join()]);
  const toggleSymbol = (s: string) => saveAuto({ symbols: ae.symbols.includes(s) ? ae.symbols.filter((x) => x !== s) : [...ae.symbols, s] });
  const setLot = (u: string, v: string) => {
    const n = Number(v);
    const next = { ...(sz.lotOverrides ?? {}) };
    if (v.trim() === '' || !(n > 0)) delete next[u];
    else next[u] = n;
    saveSizing({ lotOverrides: next });
  };

  const take = async (e: AiEntry) => {
    const existing = localStorage.getItem(tradeKey(e.symbol));
    if (existing && !window.confirm(`You already have an open trade on ${e.symbol}. Replace it with ${e.option} @ ${e.entry}?`)) return;
    const night = e.kind === 'overnight';
    const t: OpenTrade = { option: e.option, entry: e.entry, target: night ? undefined : e.target, stopLoss: night ? undefined : e.stopLoss, since: Date.now() / 1000, note: e.note, qty: e.units, overnight: night || undefined };
    localStorage.setItem(tradeKey(e.symbol), JSON.stringify(t));
    window.dispatchEvent(new Event(OPEN_TRADE_EVENT));
    await window.trendlens.watchTrade({ symbol: e.symbol, underlying: e.underlying, option: t.option, entry: t.entry, stopLoss: t.stopLoss, target: t.target, since: t.since, aiNote: t.note, qty: t.qty, overnight: t.overnight }).catch(() => undefined);
    setEntries(await window.trendlens.setEntryStatus(e.id, 'taken'));
    notify(night ? `Holding ${e.option} to the next open: TrendLens tells you to sell when the market opens. It is in History → Trades.` : `Watching ${e.option}: SL ${e.stopLoss ?? '–'} · target ${e.target ?? '–'}. It is in History → Trades.`);
  };
  const setStatus = async (e: AiEntry, status: AiEntry['status']) => setEntries(await window.trendlens.setEntryStatus(e.id, status));
  const remove = async (e: AiEntry) => {
    if (!window.confirm(`Delete the ${e.underlying} ${e.option} entry from ${when(e.at)}? This cannot be undone.`)) return;
    setEntries(await window.trendlens.deleteEntry(e.id));
  };

  const today = istDay(Date.now());
  const shown = entries.filter((e) => range === 'all' || istDay(e.at) === today);

  return (
    <div className="page entries-page">
      <div className="history-head">
        <h2>AI entries</h2>
        <div className="tf-group history-tabs">
          <button className={range === 'today' ? 'active' : ''} onClick={() => setRange('today')}>
            Today
          </button>
          <button className={range === 'all' ? 'active' : ''} onClick={() => setRange('all')}>
            All
          </button>
        </div>
      </div>

      <div className="card entries-scanner">
        <div className="entries-row">
          <label className="entries-switch">
            <input type="checkbox" checked={ae.enabled} onChange={(e) => saveAuto({ enabled: e.target.checked })} /> <b>Auto AI entries</b>
          </label>
          <span className="ai-live-muted">
            {ae.enabled
              ? `The AI reviews each ticked instrument right after every ${ae.minutes}-min candle closes while its market is open, and at once on a breakout, a fast move (half a candle's usual range within a minute) or a closed trade. It notifies a BUY CE / BUY PE with sound.`
              : 'Off: entries come only when you press AI review.'}
          </span>
        </div>
        <div className="entries-row">
          <span className="entries-label">Instruments</span>
          {candidates.map((s) => (
            <label key={s} className="entries-chip">
              <input type="checkbox" checked={ae.symbols.includes(s)} onChange={() => toggleSymbol(s)} /> {s}
            </label>
          ))}
        </div>
        <div className="entries-row">
          <label>
            Every{' '}
            <select className="input" value={ae.minutes} onChange={(e) => saveAuto({ minutes: Number(e.target.value) })}>
              {[3, 5, 10, 15, 30].map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </select>
          </label>
          <label>
            Chart{' '}
            <select className="input" value={ae.timeframe} onChange={(e) => saveAuto({ timeframe: e.target.value as AutoEntrySettings['timeframe'] })}>
              {(['1m', '5m', '15m'] as const).map((t) => (
                <option key={t} value={t}>
                  {t.replace('m', ' min')}
                </option>
              ))}
            </select>
          </label>
          <label title="Stops scanning for the day after this many AI calls, to cap the cost">
            Max AI calls / day <input className="input entries-num" inputMode="numeric" defaultValue={ae.maxCallsPerDay} onBlur={(e) => Number(e.target.value) > 0 && saveAuto({ maxCallsPerDay: Math.round(Number(e.target.value)) })} />
          </label>
          <label>
            <input type="checkbox" checked={ae.news} onChange={(e) => saveAuto({ news: e.target.checked })} /> news
          </label>
          <label title="In the last 20 minutes of each session the AI estimates the next open from the trend and the news, and gives one CE / PE to hold overnight (no stop-loss or target), or says there is no next-day entry">
            <input type="checkbox" checked={ae.overnight} onChange={(e) => saveAuto({ overnight: e.target.checked })} /> next-day entry in the last 20 min
          </label>
          <span className="ai-live-muted">
            {calls} AI calls today{scanning ? ` · reviewing ${scanning}…` : ''}
          </span>
          <button className="btn btn-sm" disabled={!!scanning || !ae.symbols.length} onClick={() => void scanNow(undefined, true)}>
            Scan now
          </button>
        </div>

        <div className="entries-row">
          <span className="entries-label">Per entry</span>
          <label>
            Profit / loss ₹ <input className="input entries-num" inputMode="numeric" value={sizingDraft.min} onChange={(e) => setSizingDraft({ ...sizingDraft, min: e.target.value })} onBlur={commitSizing} />
          </label>
          <label>
            to ₹ <input className="input entries-num" inputMode="numeric" value={sizingDraft.max} onChange={(e) => setSizingDraft({ ...sizingDraft, max: e.target.value })} onBlur={commitSizing} />
          </label>
          <label>
            Lots <input className="input entries-num" inputMode="numeric" value={sizingDraft.lots} onChange={(e) => setSizingDraft({ ...sizingDraft, lots: e.target.value })} onBlur={commitSizing} />
          </label>
          <span className="ai-live-muted">Every AI target is +{inr(sz.minRupees)} to +{inr(sz.maxRupees)} and every stop-loss −{inr(sz.minRupees)} to −{inr(sz.maxRupees)} for the whole entry.</span>
        </div>

        <table className="entries-status">
          <thead>
            <tr>
              <th>Instrument</th>
              <th title="Units per lot. Leave empty to use the exchange lot size.">Lot size</th>
              <th>Premium move for target / SL</th>
              <th>Last review</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {ae.symbols.map((s) => {
              const u = optionUnderlying(s);
              const z = sizeFor(u, sz);
              const st = states[s.toUpperCase()];
              return (
                <tr key={s}>
                  <td>
                    <b>{s}</b> <span className="ai-live-muted">{u}</span>
                  </td>
                  <td>
                    <input className="input entries-num" inputMode="numeric" placeholder={DEFAULT_LOTS[u] ? String(DEFAULT_LOTS[u]) : '?'} defaultValue={sz.lotOverrides?.[u] ?? ''} onBlur={(e) => setLot(u, e.target.value)} />
                  </td>
                  <td>{z ? `${pts(z.minPts)}–${pts(z.maxPts)} pts (${z.lots} × ${z.lotSize})` : 'set the lot size'}</td>
                  <td className={st?.error ? 'tone-bear' : st?.result.startsWith('BUY') ? 'tone-bull' : ''}>
                    {st ? (
                      <>
                        {clock(st.at)}
                        {st.trigger ? <span className="ai-live-muted"> ({TRIGGER_LABEL[st.trigger]})</span> : null} · {st.result}
                        {st.note ? <span className="ai-live-muted"> · {st.note}</span> : null}
                      </>
                    ) : (
                      <span className="ai-live-muted">not yet</span>
                    )}
                  </td>
                  <td>
                    <span className="entries-btns">
                      <button className="btn btn-sm" disabled={!!scanning} onClick={() => void scanNow(s, true)}>
                        Review now
                      </button>
                      <button className="btn btn-sm" disabled={!!scanning} title="Ask the AI now for a next-day (overnight) entry on this instrument" onClick={() => void scanNow(s, true, 'manual', true)}>
                        Next-day entry
                      </button>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {shown.length === 0 ? (
        <div className="empty">
          <h3>No entries {range === 'today' ? 'today' : 'yet'}</h3>
          When the AI finds a BUY CE or BUY PE, from the scanner above or from AI review in the Analyzer, it appears here with its entry, target and stop-loss.
        </div>
      ) : (
        <div className="entries-list">
          {shown.map((e) => {
            const night = e.kind === 'overnight';
            const none = e.action === 'NO_TRADE';
            const tone = none ? 'warn' : e.action === 'BUY_CE' ? 'bull' : 'bear';
            const cost = !none && e.units && Number.isFinite(Number(e.entry)) ? Number(e.entry) * e.units : undefined;
            return (
              <div key={e.id} className={`card entry-card ${none ? 'flat' : e.action === 'BUY_CE' ? 'up' : 'down'} ${e.status}${night ? ' night' : ''}`}>
                <div className="entry-head">
                  {night && <span className="chip entry-night">NEXT DAY</span>}
                  <span className={`chip tone-${tone}`}>{none ? 'NO ENTRY' : e.action === 'BUY_CE' ? 'BUY CE ↑' : 'BUY PE ↓'}</span>
                  <b>{e.underlying}</b>
                  <b className="entry-opt">{e.option}</b>
                  <span className="ai-live-muted">
                    {when(e.at)} · {e.source === 'auto' ? 'auto scan' : 'AI review'}
                    {e.spot ? ` · spot ${e.spot}` : ''}
                  </span>
                  {!none && <span className={`chip entry-status ${e.status}`}>{e.status === 'new' ? 'New' : e.status === 'taken' ? 'Taken' : 'Skipped'}</span>}
                </div>
                {night ? (
                  <div className="entry-grid">
                    {!none && (
                      <>
                        <span>Entry</span>
                        <b>
                          {e.entry} {cost !== undefined && <small>(cost {inr(cost)})</small>}
                        </b>
                        <span>Exit</span>
                        <b>at the next open{e.exitAt ? ` · ${when(e.exitAt)}` : ''}</b>
                      </>
                    )}
                    <span>Expected open</span>
                    <b className={e.gapPct === undefined ? '' : e.gapPct >= 0 ? 'tone-bull' : 'tone-bear'}>
                      {e.expectedOpen ?? '–'}
                      {e.gapPct !== undefined ? ` (${e.gapPct >= 0 ? '+' : ''}${e.gapPct.toFixed(2)}%)` : ''}
                    </b>
                    <span>Confidence</span>
                    <b>{e.conf ?? '–'}</b>
                    {!none && e.lots && e.lotSize ? (
                      <>
                        <span>Size</span>
                        <b>
                          {e.lots} lot × {e.lotSize} · no SL / target
                        </b>
                      </>
                    ) : null}
                  </div>
                ) : (
                  <div className="entry-grid">
                    <span>Entry</span>
                    <b>{e.entry}</b>
                    <span>Target</span>
                    <b className="tone-bull">
                      {e.target ?? '–'} {e.reward !== undefined && <small>(+{inr(e.reward)})</small>}
                    </b>
                    <span>Stop-loss</span>
                    <b className="tone-bear">
                      {e.stopLoss ?? '–'} {e.risk !== undefined && <small>(−{inr(e.risk)})</small>}
                    </b>
                    {e.lots && e.lotSize ? (
                      <>
                        <span>Size</span>
                        <b>
                          {e.lots} lot × {e.lotSize}
                        </b>
                      </>
                    ) : null}
                  </div>
                )}
                {e.note && <div className="ai-note">{e.note}</div>}
                {e.news && <div className="ai-news">News: {e.news}</div>}
                <div className="entry-actions">
                  {!none && e.status !== 'taken' && (
                    <button className="btn btn-primary btn-sm" onClick={() => void take(e)}>
                      I took this
                    </button>
                  )}
                  {!none && e.status === 'new' && (
                    <button className="btn btn-sm" onClick={() => void setStatus(e, 'skipped')}>
                      Skip
                    </button>
                  )}
                  <button className="btn btn-sm" onClick={() => onOpenSymbol(e.symbol)}>
                    Open chart
                  </button>
                  <button className="btn btn-sm btn-danger" onClick={() => void remove(e)}>
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p className="sub">AI entries are suggestions from the chart and option prices, not financial advice. Check the chart before you trade.</p>
    </div>
  );
}
