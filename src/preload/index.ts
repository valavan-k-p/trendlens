import { contextBridge, ipcRenderer } from 'electron';
import type { TrendLensApi } from '../shared/api';

const api: TrendLensApi = {
  getSeries: (req) => ipcRenderer.invoke('data:series', req),
  search: (q) => ipcRenderer.invoke('data:search', q),
  getQuotes: (items) => ipcRenderer.invoke('data:quotes', items),
  mt4Status: () => ipcRenderer.invoke('mt4:status'),
  mt4Instruments: () => ipcRenderer.invoke('mt4:instruments'),
  mt4LiveTick: (symbol, tf) => ipcRenderer.invoke('mt4:liveTick', symbol, tf),
  pickMt4Folder: () => ipcRenderer.invoke('mt4:pickFolder'),
  installMt4Feed: () => ipcRenderer.invoke('mt4:installFeed'),
  openMt4Experts: (dataDir) => ipcRenderer.invoke('mt4:openExperts', dataDir),
  importCsv: () => ipcRenderer.invoke('data:importCsv'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  setApiKey: (provider, key) => ipcRenderer.invoke('settings:apiKey', provider, key),
  testAi: (req) => ipcRenderer.invoke('ai:test', req),
  listHistory: () => ipcRenderer.invoke('history:list'),
  saveHistory: (entry) => ipcRenderer.invoke('history:save', entry),
  deleteHistory: (id) => ipcRenderer.invoke('history:delete', id),
  reviewChart: (req) => ipcRenderer.invoke('ai:review', req),
  aiSignal: (req) => ipcRenderer.invoke('ai:signal', req),
  aiChat: (req) => ipcRenderer.invoke('ai:chat', req),
  aiUsage: () => ipcRenderer.invoke('ai:usage'),
  optionCatalog: (exchange, refresh) => ipcRenderer.invoke('options:catalog', exchange, refresh),
  optionChain: (req) => ipcRenderer.invoke('options:chain', req),
  mt4OptionCatalog: () => ipcRenderer.invoke('options:mt4Catalog'),
  mt4OptionChain: (req) => ipcRenderer.invoke('options:mt4Chain', req),
  onMt4OptionsChanged: (handler) => {
    const fn = () => handler();
    ipcRenderer.on('options:mt4Changed', fn);
    return () => ipcRenderer.removeListener('options:mt4Changed', fn);
  },
  setOptionCredentials: (c) => ipcRenderer.invoke('options:credentials', c),
  testOptionProvider: (provider) => ipcRenderer.invoke('options:test', provider),
  importOptionCsv: () => ipcRenderer.invoke('options:importCsv'),
  optionSnapshots: (exchange, symbol, expiry) => ipcRenderer.invoke('options:snapshots', exchange, symbol, expiry),
  loadOptionSnapshot: (exchange, symbol, expiry, t) => ipcRenderer.invoke('options:loadSnapshot', exchange, symbol, expiry, t),
  saveOptionSnapshot: (s) => ipcRenderer.invoke('options:saveSnapshot', s),
  saveText: (name, content) => ipcRenderer.invoke('file:saveText', name, content),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
  listAlerts: () => ipcRenderer.invoke('alerts:list'),
  setAlert: (a) => ipcRenderer.invoke('alerts:set', a),
  cancelAlert: (idOrSymbol) => ipcRenderer.invoke('alerts:cancel', idOrSymbol),
  onAlert: (handler) => {
    const fn = (_e: unknown, hit: Parameters<typeof handler>[0]) => handler(hit);
    ipcRenderer.on('alert:fired', fn);
    return () => ipcRenderer.removeListener('alert:fired', fn);
  },
  watchTrade: (t) => ipcRenderer.invoke('trades:watch', t),
  listEntries: () => ipcRenderer.invoke('entries:list'),
  addEntry: (e) => ipcRenderer.invoke('entries:add', e),
  setEntryStatus: (id, status) => ipcRenderer.invoke('entries:status', id, status),
  deleteEntry: (id) => ipcRenderer.invoke('entries:delete', id),
  onEntry: (handler) => {
    const fn = (_e: unknown, x: Parameters<typeof handler>[0]) => handler(x);
    ipcRenderer.on('entry:new', fn);
    return () => ipcRenderer.removeListener('entry:new', fn);
  },
  onEntriesChanged: (handler) => {
    const fn = () => handler();
    ipcRenderer.on('entry:changed', fn);
    return () => ipcRenderer.removeListener('entry:changed', fn);
  },
  onAutoEntryTrigger: (handler) => {
    const fn = (_e: unknown, x: Parameters<typeof handler>[0]) => handler(x);
    ipcRenderer.on('autoEntry:trigger', fn);
    return () => ipcRenderer.removeListener('autoEntry:trigger', fn);
  },
  onEntryOpen: (handler) => {
    const fn = (_e: unknown, symbol: string) => handler(symbol);
    ipcRenderer.on('entry:open', fn);
    return () => ipcRenderer.removeListener('entry:open', fn);
  },
  listJournal: () => ipcRenderer.invoke('journal:list'),
  updateJournal: (id, patch) => ipcRenderer.invoke('journal:update', id, patch),
  deleteJournal: (id) => ipcRenderer.invoke('journal:delete', id),
  unwatchTrade: (symbol) => ipcRenderer.invoke('trades:unwatch', symbol),
  tradeStatus: (symbol) => ipcRenderer.invoke('trades:status', symbol),
  onTradeHit: (handler) => {
    const fn = (_e: unknown, hit: Parameters<typeof handler>[0]) => handler(hit);
    ipcRenderer.on('trade:hit', fn);
    return () => ipcRenderer.removeListener('trade:hit', fn);
  },
  onAlertOpen: (handler) => {
    const fn = (_e: unknown, symbol: string) => handler(symbol);
    ipcRenderer.on('alert:open', fn);
    return () => ipcRenderer.removeListener('alert:open', fn);
  },
  onMenu: (handler) => {
    const fn = (_e: unknown, action: string) => handler(action);
    ipcRenderer.on('menu', fn);
    return () => ipcRenderer.removeListener('menu', fn);
  },
};

contextBridge.exposeInMainWorld('trendlens', api);
