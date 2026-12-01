/** Settings and analysis history, persisted as JSON under the user's app-data folder. */
import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AI_PROVIDER_IDS, type AiProviderId } from '@core/ai/providers';
import { DEFAULT_AUTO_ENTRY } from '@core/ai-entries';
import { DEFAULT_SIZING } from '@core/entry-size';
import type { HistoryEntry, OptionDataProvider, Settings } from '../shared/api';

const dir = () => app.getPath('userData');
const file = (name: string) => join(dir(), name);

function readJson<T>(name: string, fallback: T): T {
  try {
    const p = file(name);
    if (!existsSync(p)) return fallback;
    return JSON.parse(readFileSync(p, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/** Atomic write: temp file then rename, so a crash never leaves half a file. */
function writeJson(name: string, value: unknown): void {
  mkdirSync(dir(), { recursive: true });
  const p = file(name);
  writeFileSync(`${p}.tmp`, JSON.stringify(value, null, 2), 'utf8');
  renameSync(`${p}.tmp`, p);
}

export const DEFAULT_SETTINGS: Omit<Settings, 'hasApiKey' | 'savedKeys' | 'optionKeys'> = {
  theme: 'dark',
  defaultSymbol: { symbol: 'NIFTY', name: 'NIFTY futures', exchange: 'MT4', assetClass: 'index', provider: 'mt4' },
  defaultTimeframe: '15m',
  refreshSeconds: 30,
  dataSource: 'mt4',
  tickerTape: [
    // MetaTrader 4 instruments first (dropped automatically if MT4 has no history for them).
    { symbol: 'NIFTY', provider: 'mt4' },
    { symbol: 'BANKNIFTY', provider: 'mt4' },
    { symbol: 'SENSEX', provider: 'mt4' },
    { symbol: 'SENSEX-FUT', provider: 'mt4' },
    { symbol: 'MCRUDEOIL', provider: 'mt4', label: 'MCX CRUDE' },
    { symbol: 'MNAG', provider: 'mt4', label: 'MCX NATGAS' },
    { symbol: 'XAUUSD', provider: 'mt4', label: 'GOLD' },
    { symbol: 'XAGUSD', provider: 'mt4', label: 'SILVER' },
    { symbol: 'USOil', provider: 'mt4', label: 'USOIL' },
    { symbol: 'EURUSD', provider: 'mt4' },
    { symbol: 'GBPUSD=X', provider: 'yahoo', label: 'GBPUSD' },
    { symbol: 'JPY=X', provider: 'yahoo', label: 'USDJPY' },
    { symbol: 'AUDUSD=X', provider: 'yahoo', label: 'AUDUSD' },
    { symbol: 'CAD=X', provider: 'yahoo', label: 'USDCAD' },
    { symbol: 'GBPJPY=X', provider: 'yahoo', label: 'GBPJPY' },
    { symbol: '^NDX', provider: 'yahoo', label: 'NAS100' },
    { symbol: '^DJI', provider: 'yahoo', label: 'US30' },
    { symbol: '^GSPC', provider: 'yahoo', label: 'SPX500' },
    { symbol: '^GDAXI', provider: 'yahoo', label: 'GER40' },
    { symbol: 'BTCUSDT', provider: 'binance', label: 'BTCUSD' },
    { symbol: 'ETHUSDT', provider: 'binance', label: 'ETHUSD' },
    { symbol: 'SOLUSDT', provider: 'binance', label: 'SOLUSD' },
    { symbol: 'XRPUSDT', provider: 'binance', label: 'XRPUSD' },
    { symbol: 'AAPL', provider: 'yahoo' },
    { symbol: 'TSLA', provider: 'yahoo' },
    { symbol: 'NVDA', provider: 'yahoo' },
    { symbol: 'MSFT', provider: 'yahoo' },
    { symbol: 'AMZN', provider: 'yahoo' },
  ],
  usWatchlist: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO', 'NFLX', 'AMD', '^IXIC', '^NDX'].map((s) => ({ symbol: s, provider: 'yahoo' as const })),
  indiaWatchlist: [
    ...['NIFTY', 'NIFTY#', 'BANKNIFTY', 'SENSEX', 'SENSEX-FUT', 'MCRUDEOIL', 'MNAG'].map((s) => ({ symbol: s, provider: 'mt4' as const })),
    ...['RELIANCE.NS', 'TCS.NS', 'HDFCBANK.NS', 'INFY.NS', 'ICICIBANK.NS', 'SBIN.NS', 'BHARTIARTL.NS', 'ITC.NS', 'LT.NS'].map((s) => ({ symbol: s, provider: 'yahoo' as const })),
  ],
  favorites: [],
  indicators: { ema20: true, ema50: true, ema200: false, vwap: false, bollinger: false, supertrend: false, levels: true, zones: true, markers: true, volume: true },
  lowerPane: 'rsi',
  aiProvider: 'anthropic',
  aiModels: {},
  aiFallback: [],
  optionProvider: 'upstox',
  optionRiskFreeRate: 6.5,
  optionDividendYield: 0,
  optionSnapshotSeconds: 60,
  entrySizing: DEFAULT_SIZING,
  autoEntry: DEFAULT_AUTO_ENTRY,
};

interface StoredSettings extends Partial<Omit<Settings, 'hasApiKey' | 'savedKeys' | 'optionKeys'>> {
  /** Encrypted keys per AI provider. */
  encryptedApiKeys?: Partial<Record<AiProviderId, string>>;
  /** Other encrypted credentials by name (e.g. "upstox.token", "dhan.token", "dhan.clientId"). */
  encryptedSecrets?: Record<string, string>;
  /** Legacy (v1.0): a single Anthropic key and model. */
  encryptedApiKey?: string;
  aiModel?: string;
}

/** The last settings read from disk successfully. */
let lastGood: StoredSettings | undefined;

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Reads settings.json. A file that is briefly locked (antivirus scan, backup tool) or caught mid-write
 * is retried, then the last good copy or settings.bak.json is used, so the saved keys never look
 * missing. Throws only when there is no readable copy at all, so nothing overwrites the file blind.
 */
function readSettingsFile(): StoredSettings {
  const p = file('settings.json');
  let lastError = '';
  for (let i = 0; i < 6; i++) {
    try {
      const v = JSON.parse(readFileSync(p, 'utf8')) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if (!lastGood || i > 0) settingsLog(`read ok${i ? ` after ${i} retries (${lastError})` : ''}: ${Object.keys((v as StoredSettings).encryptedApiKeys ?? {}).length} AI keys · ${p}`);
        lastGood = v as StoredSettings;
        return structuredClone(lastGood);
      }
      lastError = 'not a settings object';
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        settingsLog(`no settings file yet (first run) · ${p}`);
        return lastGood ? structuredClone(lastGood) : {};
      }
      lastError = code ?? (e as Error).message;
      pause(i < 2 ? 50 : 250);
    }
  }
  settingsLog(`read FAILED (${lastError}) · ${p}${lastGood ? ' · using the last good copy' : ''}`);
  if (lastGood) return structuredClone(lastGood);
  const bak = readJson<StoredSettings | null>('settings.bak.json', null);
  if (bak && typeof bak === 'object' && !Array.isArray(bak)) {
    settingsLog('using settings.bak.json');
    return bak;
  }
  throw new Error(`TrendLens could not read its settings file (${lastError}). Nothing was saved, so your API keys are untouched. Close and reopen TrendLens.`);
}

/** A short diagnostic log (settings.log in the app-data folder, last 200 lines). Never contains keys. */
function settingsLog(line: string): void {
  try {
    const f = file('settings.log');
    const old = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).slice(-199) : [];
    mkdirSync(dir(), { recursive: true });
    writeFileSync(f, [...old, `${new Date().toISOString()} pid ${process.pid} ${line}`].join('\n') + '\n', 'utf8');
  } catch {
    /* logging must never break settings */
  }
}

/** Writes settings.json and a copy in settings.bak.json. */
function writeSettings(value: StoredSettings): void {
  writeJson('settings.bak.json', value);
  writeJson('settings.json', value);
  lastGood = structuredClone(value);
}

/** Reads settings.json, moving the v1.0 single Anthropic key/model into the per-provider fields. */
function readStored(): StoredSettings {
  const s = readSettingsFile();
  if (s.encryptedApiKey) {
    s.encryptedApiKeys = { anthropic: s.encryptedApiKey, ...(s.encryptedApiKeys ?? {}) };
    delete s.encryptedApiKey;
  }
  if (s.aiModel !== undefined) {
    if (s.aiModel && s.aiModel !== 'claude-opus-5-5') s.aiModels = { anthropic: s.aiModel, ...(s.aiModels ?? {}) };
    delete s.aiModel;
  }
  return s;
}

export function getSettings(): Settings {
  let stored: StoredSettings;
  try {
    stored = readStored();
  } catch (e) {
    settingsLog(`showing defaults: ${(e as Error).message}`);
    stored = {}; // shows defaults; saving stays blocked until the file can be read
  }
  const { encryptedApiKeys = {}, encryptedSecrets = {}, ...rest } = stored;
  const s = {
    ...DEFAULT_SETTINGS,
    ...rest,
    indicators: { ...DEFAULT_SETTINGS.indicators, ...(rest.indicators ?? {}) },
    aiModels: { ...(rest.aiModels ?? {}) },
    entrySizing: { ...DEFAULT_SETTINGS.entrySizing, ...(rest.entrySizing ?? {}) },
    autoEntry: { ...DEFAULT_SETTINGS.autoEntry, ...(rest.autoEntry ?? {}) },
  };
  if (!AI_PROVIDER_IDS.includes(s.aiProvider)) s.aiProvider = 'anthropic';
  const savedKeys = AI_PROVIDER_IDS.filter((p) => !!encryptedApiKeys[p]);
  const ready = s.aiProvider === 'custom' ? !!s.aiBaseUrl : savedKeys.includes(s.aiProvider);
  const optionKeys: Record<OptionDataProvider, boolean> = {
    upstox: !!encryptedSecrets['upstox.token'],
    dhan: !!encryptedSecrets['dhan.token'] && !!encryptedSecrets['dhan.clientId'],
  };
  return { ...s, hasApiKey: ready, savedKeys, optionKeys };
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const stored = readStored();
  const { hasApiKey: _a, savedKeys: _b, optionKeys: _c, ...clean } = patch;
  writeSettings({ ...stored, ...clean });
  return getSettings();
}

/** Stores a provider's API key encrypted with the OS keychain (DPAPI on Windows); null removes it. */
export function setApiKey(provider: AiProviderId, key: string | null): Settings {
  if (!AI_PROVIDER_IDS.includes(provider)) throw new Error('Unknown AI provider.');
  const stored = readStored();
  const keys = { ...(stored.encryptedApiKeys ?? {}) };
  if (key && key.trim()) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption is unavailable; the key was not saved.');
    keys[provider] = safeStorage.encryptString(key.trim()).toString('base64');
  } else {
    delete keys[provider];
  }
  stored.encryptedApiKeys = keys;
  writeSettings(stored);
  return getSettings();
}

export function getApiKey(provider: AiProviderId): string | undefined {
  const enc = readStored().encryptedApiKeys?.[provider];
  if (!enc) return undefined;
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'));
  } catch {
    return undefined;
  }
}

/** Stores a named credential encrypted with DPAPI; null or empty removes it. */
export function setSecret(name: string, value: string | null): void {
  const stored = readStored();
  const secrets = { ...(stored.encryptedSecrets ?? {}) };
  if (value && value.trim()) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption is unavailable; the credential was not saved.');
    secrets[name] = safeStorage.encryptString(value.trim()).toString('base64');
  } else delete secrets[name];
  stored.encryptedSecrets = secrets;
  writeSettings(stored);
}

export function getSecret(name: string): string | undefined {
  const enc = readStored().encryptedSecrets?.[name];
  if (!enc) return undefined;
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'));
  } catch {
    return undefined;
  }
}

const HISTORY_LIMIT = 200;

export function listHistory(): HistoryEntry[] {
  return readJson<HistoryEntry[]>('history.json', []);
}

export function saveHistory(entry: HistoryEntry): HistoryEntry[] {
  const list = [entry, ...listHistory().filter((e) => e.id !== entry.id)].slice(0, HISTORY_LIMIT);
  writeJson('history.json', list);
  return list;
}

export function deleteHistory(id: string): HistoryEntry[] {
  const list = listHistory().filter((e) => e.id !== id);
  writeJson('history.json', list);
  return list;
}

/** Logs how many saved keys this Windows account can decrypt (counts only, never the keys). */
export function logKeyCheck(): void {
  try {
    const stored = readStored();
    const names = [...Object.keys(stored.encryptedApiKeys ?? {}), ...Object.keys(stored.encryptedSecrets ?? {})];
    let ok = 0;
    for (const enc of [...Object.values(stored.encryptedApiKeys ?? {}), ...Object.values(stored.encryptedSecrets ?? {})]) {
      try {
        if (enc && safeStorage.decryptString(Buffer.from(enc, 'base64'))) ok++;
      } catch {
        /* counted as failed */
      }
    }
    settingsLog(`saved keys: ${names.length}, decrypt OK: ${ok}${names.length && ok < names.length ? ' (re-enter the keys that fail in Settings)' : ''}`);
  } catch (e) {
    settingsLog(`key check skipped: ${(e as Error).message}`);
  }
}
