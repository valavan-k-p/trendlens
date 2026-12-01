/**
 * History → Trades: every trade taken from the Analyzer, with entry, stop-loss/target changes, the
 * watcher's SL/target hit, exit and P/L. Open trades show their live price.
 */
import { useEffect, useMemo, useState } from 'react';
import { journalCsv, summarize, tradePnl, type JournalTrade } from '@core/journal';
import type { TradeStatus } from '@core/trade-watch';

const fmt = (n: number | undefined, d = 2) => (n === undefined || !Number.isFinite(n) ? '–' : n.toLocaleString('en-IN', { maximumFractionDigits: d }));
const when = (ms?: number) => (ms ? new Date(ms).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–');
const signed = (n: number, d = 2) => `${n > 0 ? '+' : ''}${fmt(n, d)}`;

type Filter = 'all' | 'open' | 'win' | 'loss';

function resultLabel(t: JournalTrade): { text: string; tone: string } {
  if (t.overnight) return t.status === 'open' ? { text: 'Open · sell at next open', tone: 'warn' } : { text: 'Next-day exit', tone: 'neutral' };
  if (t.status === 'open') return t.hit ? { text: t.hit.kind === 'sl' ? 'Open · SL hit' : 'Open · target hit', tone: t.hit.kind === 'sl' ? 'bear' : 'bull' } : { text: 'Open', tone: 'warn' };
  if (t.result === 'sl') return { text: 'SL hit', tone: 'bear' };
  if (t.result === 'target') return { text: 'Target', tone: 'bull' };
  return { text: 'Closed', tone: 'neutral' };
}

export function TradeJournal({ notify, onOpenSymbol }: { notify: (msg: string, error?: boolean) => void; onOpenSymbol: (symbol: string) => void }) {
  const [trades, setTrades] = useState<JournalTrade[]>([]);
  const [live, setLive] = useState<Record<string, TradeStatus | null>>({});
  const [sel, setSel] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [text, setText] = useState('');

  const load = () =>
    void window.trendlens
      .listJournal()
      .then(setTrades)
      .catch(() => undefined);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  // Live price for open trades.
  const openSyms = useMemo(() => [...new Set(trades.filter((t) => t.status === 'open').map((t) => t.symbol))], [trades]);
  useEffect(() => {
    if (!openSyms.length) return;
    const poll = () => void Promise.all(openSyms.map((s) => window.trendlens.tradeStatus(s).then((st) => [s, st] as const))).then((r) => setLive(Object.fromEntries(r)));
    poll();
    const t = setInterval(poll, 2000);
    return () => clearInterval(t);
  }, [openSyms.join()]);

  const priceOf = (t: JournalTrade) => (t.status === 'open' ? (live[t.symbol]?.price ?? undefined) : t.exitPrice);
  const shown = trades.filter((t) => {
    if (text.trim() && !`${t.symbol} ${t.underlying} ${t.option}`.toLowerCase().includes(text.toLowerCase())) return false;
    if (filter === 'open') return t.status === 'open';
    const p = t.status === 'closed' ? tradePnl(t) : undefined;
    if (filter === 'win') return !!p && p.points > 0;
    if (filter === 'loss') return !!p && p.points < 0;
    return true;
  });
  const sum = summarize(shown);
  const cur = trades.find((t) => t.id === sel);

  const exportCsv = async () => {
    const p = await window.trendlens.saveText(`trendlens-trades-${new Date().toISOString().slice(0, 10)}.csv`, journalCsv(shown));
    if (p) notify(`Saved to ${p}`);
  };

  return (
    <div className="journal">
      <div className="journal-summary">
        <span>
          Trades <b>{sum.total}</b>
        </span>
        <span>
          Open <b>{sum.open}</b>
        </span>
        <span>
          Win rate <b>{sum.winRate === undefined ? '–' : `${fmt(sum.winRate, 0)}%`}</b> ({sum.wins}W / {sum.losses}L)
        </span>
        <span>
          P/L <b className={sum.points >= 0 ? 'tone-bull' : 'tone-bear'}>{signed(sum.points)} pts</b>
          {sum.money !== undefined && <b className={sum.money >= 0 ? 'tone-bull' : 'tone-bear'}> · ₹{signed(sum.money, 0)}</b>}
        </span>
        <span>
          SL hits <b className="tone-bear">{sum.slHits}</b> · Targets <b className="tone-bull">{sum.targetHits}</b>
        </span>
      </div>

      <div className="journal-tools">
        <input className="input" placeholder="Filter: NIFTY, 25900 PE…" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="tf-group">
          {(['all', 'open', 'win', 'loss'] as Filter[]).map((f) => (
            <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All' : f === 'open' ? 'Open' : f === 'win' ? 'Wins' : 'Losses'}
            </button>
          ))}
        </div>
        <button className="btn btn-sm" onClick={() => void exportCsv()} disabled={!shown.length}>
          Export CSV
        </button>
      </div>

      {trades.length === 0 ? (
        <div className="empty">
          <h3>No trades yet</h3>
          In the Analyzer, run <b>AI review</b> and press <b>I took this trade</b>. Every trade is recorded here with its stop-loss, target, exit and P/L.
        </div>
      ) : (
        <div className="journal-table-wrap">
          <table className="journal-table">
            <thead>
              <tr>
                <th>Taken</th>
                <th>Instrument</th>
                <th>Option</th>
                <th>Entry</th>
                <th>SL</th>
                <th>Target</th>
                <th>Exit / live</th>
                <th>Result</th>
                <th>P/L</th>
                <th title="Highest and lowest price after the entry">Best / worst</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((t) => {
                const price = priceOf(t);
                const p = tradePnl(t, price);
                const r = resultLabel(t);
                return (
                  <tr key={t.id} className={t.id === sel ? 'sel' : ''} onClick={() => setSel(t.id === sel ? null : t.id)}>
                    <td>{when(t.takenAt)}</td>
                    <td>{t.underlying}</td>
                    <td>
                      <b>{t.option}</b>
                      {t.overnight && <span className="journal-live"> next-day</span>}
                    </td>
                    <td>{t.entry}</td>
                    <td className="tone-bear">{t.stopLoss ?? '–'}</td>
                    <td className="tone-bull">{t.target ?? '–'}</td>
                    <td>
                      {fmt(price)}
                      {t.status === 'open' && price !== undefined && <span className="journal-live"> live</span>}
                    </td>
                    <td>
                      <span className={`chip tone-${r.tone}`}>{r.text}</span>
                    </td>
                    <td className={p ? (p.points >= 0 ? 'tone-bull' : 'tone-bear') : ''} title={t.basis === 'spot' ? 'Index points: this trade used index levels, not option prices, so it is left out of the P/L total' : undefined}>
                      {p ? `${signed(p.points)}${t.basis === 'spot' ? ' idx' : ''} (${signed(p.pct, 1)}%)` : '–'}
                      {p?.money !== undefined && <div>₹{signed(p.money, 0)}</div>}
                    </td>
                    <td>
                      {t.maxPrice !== undefined ? (
                        <>
                          <span className="tone-bull">{fmt(t.maxPrice)}</span> / <span className="tone-bear">{fmt(t.minPrice)}</span>
                        </>
                      ) : (
                        '–'
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {cur && <TradeDetail key={cur.id} t={cur} price={priceOf(cur)} onChange={setTrades} onOpenSymbol={onOpenSymbol} onDeleted={() => setSel(null)} />}
    </div>
  );
}

function TradeDetail({ t, price, onChange, onOpenSymbol, onDeleted }: { t: JournalTrade; price?: number; onChange: (l: JournalTrade[]) => void; onOpenSymbol: (s: string) => void; onDeleted: () => void }) {
  const [exit, setExit] = useState(t.exitPrice?.toString() ?? '');
  const [qty, setQty] = useState(t.qty?.toString() ?? '');
  const [note, setNote] = useState(t.note ?? '');
  const num = (s: string) => (s.trim() === '' ? null : Number(s));
  const save = async () => {
    const e = num(exit);
    const q = num(qty);
    if ((e !== null && !(e > 0)) || (q !== null && !(q > 0))) return;
    onChange(await window.trendlens.updateJournal(t.id, { exitPrice: t.status === 'closed' ? e : undefined, qty: q, note }));
  };
  const remove = async () => {
    if (!window.confirm(`Delete the ${t.underlying} ${t.option} trade from ${when(t.takenAt)}? This cannot be undone.`)) return;
    onChange(await window.trendlens.deleteJournal(t.id));
    onDeleted();
  };
  return (
    <div className="card journal-detail">
      <div className="journal-detail-head">
        <b>
          {t.underlying} {t.option}
        </b>
        <span className="ai-live-muted">{t.optionDescription ?? t.optionSymbol ?? ''}</span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          <button className="btn btn-sm" onClick={() => onOpenSymbol(t.symbol)}>
            Open chart
          </button>
          <button className="btn btn-sm btn-danger" onClick={() => void remove()}>
            Delete
          </button>
        </span>
      </div>
      <ul className="journal-timeline">
        <li>
          <span>{when(t.takenAt)}</span> Entered at <b>{t.entry}</b>
          {t.aiNote && <div className="ai-live-muted">AI: {t.aiNote}</div>}
        </li>
        {t.changes?.map((c, i) => (
          <li key={i}>
            <span>{when(c.at)}</span> Levels changed: SL <b className="tone-bear">{c.stopLoss ?? '–'}</b> · target <b className="tone-bull">{c.target ?? '–'}</b>
          </li>
        ))}
        {t.hit && (
          <li>
            <span>{when(t.hit.at)}</span> {t.hit.kind === 'sl' ? 'Stop-loss hit' : 'Target hit'} at <b className={t.hit.kind === 'sl' ? 'tone-bear' : 'tone-bull'}>{fmt(t.hit.price)}</b>
          </li>
        )}
        {t.status === 'closed' ? (
          <li>
            <span>{when(t.exitAt)}</span> Closed at <b>{fmt(t.exitPrice)}</b>
          </li>
        ) : (
          <li>
            <span>now</span> Still open{price !== undefined ? ` · live ${fmt(price)}` : ''}. Press <b>Closed</b> or <b>Exited</b> on the AI card when you exit.
          </li>
        )}
      </ul>
      <div className="journal-edit">
        {t.status === 'closed' && (
          <label>
            Real exit price
            <input className="input" inputMode="decimal" value={exit} onChange={(e) => setExit(e.target.value)} onBlur={() => void save()} />
          </label>
        )}
        <label title="Units traded (lots × lot size), for P/L in rupees">
          Quantity (units)
          <input className="input" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} onBlur={() => void save()} />
        </label>
        <label className="journal-note">
          Note
          <input className="input" value={note} placeholder="What went right or wrong?" onChange={(e) => setNote(e.target.value)} onBlur={() => void save()} />
        </label>
      </div>
    </div>
  );
}
