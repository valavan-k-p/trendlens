/**
 * Trade journal storage (userData/journal.json). Written by the trade watcher in alerts.ts: a trade
 * is recorded when it starts being watched, its stop-loss/target changes and hits are added, and it
 * is closed (with exit price and the best/worst price since entry) when the user presses Closed/Exited.
 */
import { app } from 'electron';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JournalTrade } from '@core/journal';
import type { TradeWatch } from '@core/trade-watch';

let trades: JournalTrade[] = [];
let loaded = false;
const file = () => join(app.getPath('userData'), 'journal.json');
const up = (s: string) => s.toUpperCase();

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    if (existsSync(file())) trades = JSON.parse(readFileSync(file(), 'utf8')) as JournalTrade[];
  } catch {
    // Keep the unreadable file aside instead of overwriting it.
    try {
      renameSync(file(), `${file()}.broken-${Date.now()}`);
    } catch {
      /* ignore */
    }
    trades = [];
  }
}

function save(): void {
  try {
    writeFileSync(`${file()}.tmp`, JSON.stringify(trades, null, 1));
    renameSync(`${file()}.tmp`, file());
  } catch {
    /* next change saves again */
  }
}

export function list(): JournalTrade[] {
  load();
  return [...trades].sort((a, b) => b.takenAt - a.takenAt);
}

function openFor(symbol: string): JournalTrade | undefined {
  load();
  return trades.find((t) => t.status === 'open' && up(t.symbol) === up(symbol));
}

/** A trade being watched: adds it (once), or records a stop-loss / target change. */
export function recordWatch(t: TradeWatch & { aiNote?: string }, option?: { symbol?: string; description?: string; basis?: 'premium' | 'spot' }): void {
  load();
  const takenAt = Math.round(t.since * 1000);
  const cur = openFor(t.symbol);
  if (cur && cur.option === t.option && cur.entry === t.entry && Math.abs(cur.takenAt - takenAt) < 60_000) {
    if ((cur.stopLoss ?? '') !== (t.stopLoss ?? '') || (cur.target ?? '') !== (t.target ?? '')) {
      cur.changes = [...(cur.changes ?? []), { at: Date.now(), stopLoss: t.stopLoss, target: t.target }];
      cur.stopLoss = t.stopLoss;
      cur.target = t.target;
    }
    if (option?.basis && !cur.basis) cur.basis = option.basis;
    if (t.qty && !cur.qty) cur.qty = t.qty;
    if (option?.symbol && !cur.optionSymbol) {
      cur.optionSymbol = option.symbol;
      cur.optionDescription = option.description;
    }
    save();
    return;
  }
  // A different trade replaced an open one without Closed being pressed: close the old one first.
  if (cur) Object.assign(cur, { status: 'closed', exitAt: Date.now(), result: cur.hit?.kind ?? 'manual' });
  trades.push({
    id: `${takenAt.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    symbol: t.symbol,
    underlying: t.underlying,
    option: t.option,
    optionSymbol: option?.symbol,
    optionDescription: option?.description,
    entry: t.entry,
    stopLoss: t.stopLoss,
    target: t.target,
    takenAt,
    aiNote: t.aiNote,
    basis: option?.basis,
    qty: t.qty && t.qty > 0 ? t.qty : undefined,
    overnight: t.overnight || undefined,
    status: 'open',
  });
  save();
}

/** When the open trade's stop-loss / target hit was recorded (unix ms), if it was. */
export function hitTime(symbol: string): number | undefined {
  return openFor(symbol)?.hit?.at;
}

export function recordHit(symbol: string, kind: 'sl' | 'target', at: number, price: number): void {
  const cur = openFor(symbol);
  if (!cur || cur.hit) return;
  cur.hit = { kind, at, price };
  save();
}

export function recordClose(symbol: string, exitPrice: number | undefined, range?: { max?: number; min?: number }, exitAt = Date.now()): void {
  const cur = openFor(symbol);
  if (!cur) return;
  Object.assign(cur, { status: 'closed', exitAt, exitPrice, result: cur.hit?.kind ?? 'manual', maxPrice: range?.max, minPrice: range?.min });
  save();
}

/** True when this exact trade (symbol, option, entry, entry time) is already closed in the journal. */
export function wasClosed(t: Pick<TradeWatch, 'symbol' | 'option' | 'entry' | 'since'>): boolean {
  load();
  const takenAt = Math.round(t.since * 1000);
  return trades.some((x) => x.status === 'closed' && up(x.symbol) === up(t.symbol) && x.option === t.option && x.entry === t.entry && Math.abs(x.takenAt - takenAt) < 60_000);
}

/** Edits by the user: the real exit price, quantity and a note. */
export function update(id: string, patch: { exitPrice?: number | null; qty?: number | null; note?: string }): JournalTrade[] {
  load();
  const t = trades.find((x) => x.id === id);
  if (t) {
    if (patch.exitPrice !== undefined) t.exitPrice = patch.exitPrice ?? undefined;
    if (patch.qty !== undefined) t.qty = patch.qty ?? undefined;
    if (patch.note !== undefined) t.note = patch.note.slice(0, 1000);
    save();
  }
  return list();
}

export function remove(id: string): JournalTrade[] {
  load();
  trades = trades.filter((x) => x.id !== id);
  save();
  return list();
}
