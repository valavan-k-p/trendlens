/**
 * AI entries storage (userData/entries.json): each BUY CE / BUY PE from the background scanner or an
 * AI review. A new auto entry shows a Windows notification with sound and tells the window.
 */
import { app, BrowserWindow } from 'electron';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { entryMessage, isRepeat, type AiEntry } from '@core/ai-entries';
import { notify } from './alerts';

let entries: AiEntry[] = [];
let loaded = false;
const MAX = 1000;
const file = () => join(app.getPath('userData'), 'entries.json');

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    if (existsSync(file())) entries = JSON.parse(readFileSync(file(), 'utf8')) as AiEntry[];
  } catch {
    try {
      renameSync(file(), `${file()}.broken-${Date.now()}`);
    } catch {
      /* ignore */
    }
    entries = [];
  }
}

function save(): void {
  try {
    writeFileSync(`${file()}.tmp`, JSON.stringify(entries.slice(-MAX), null, 1));
    renameSync(`${file()}.tmp`, file());
  } catch {
    /* next change saves again */
  }
}

export function list(): AiEntry[] {
  load();
  return [...entries].sort((a, b) => b.at - a.at);
}

/** Adds an entry (or refreshes a repeat of a recent one). Auto entries notify unless they repeat. */
export function add(e: Omit<AiEntry, 'id' | 'status'>, win: () => BrowserWindow | null): AiEntry {
  load();
  const rep = isRepeat(entries, e);
  if (rep) {
    if (rep.status === 'new') Object.assign(rep, { entry: e.entry, target: e.target, stopLoss: e.stopLoss, reward: e.reward, risk: e.risk, note: e.note ?? rep.note, spot: e.spot ?? rep.spot });
    save();
    win()?.webContents.send('entry:changed');
    return rep;
  }
  const item: AiEntry = { ...e, id: `${e.at.toString(36)}${Math.random().toString(36).slice(2, 6)}`, status: 'new' };
  entries.push(item);
  save();
  if (item.source === 'auto') {
    const { title, body } = entryMessage(item);
    notify(title, body, item.symbol, win, 'entries');
    win()?.webContents.send('entry:new', { entry: item, title, body });
  } else win()?.webContents.send('entry:changed');
  return item;
}

export function setStatus(id: string, status: AiEntry['status']): AiEntry[] {
  load();
  const t = entries.find((x) => x.id === id);
  if (t && (status === 'new' || status === 'taken' || status === 'skipped')) {
    t.status = status;
    save();
  }
  return list();
}

export function remove(id: string): AiEntry[] {
  load();
  entries = entries.filter((x) => x.id !== id);
  save();
  return list();
}
