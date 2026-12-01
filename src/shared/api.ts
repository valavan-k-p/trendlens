/** IPC contract between the renderer and the Electron main process. */
import type { AiProviderId } from '@core/ai/providers';
import type { ChatTurn, TradeSignal } from '@core/ai/trading';
import type { OvernightView } from '@core/ai/overnight';
import type { CallUsage, UsageSummary } from '@core/ai/usage';
import type { OptionSnapshot } from '@core/options/option-snapshots';
import type { ParsedOptionCsv } from '@core/options/providers/csv';
import type { OptionChain, OptionExchange, OptionUnderlying } from '@core/options/types';
import type { AnalysisReport } from '@core/analysis/types';
import type { SeriesRequest } from '@core/data';
import type { LiveTick } from '@core/data/mt4live';
import type { AlertHit, PriceAlert } from '@core/alerts';
import type { TradeStatus, TradeWatch } from '@core/trade-watch';
import type { JournalTrade } from '@core/journal';
import type { AiEntry, AutoEntrySettings, ScanTrigger } from '@core/ai-entries';
import type { EntrySizing } from '@core/entry-size';
import type { ProviderId, Quote, Series, SymbolInfo, Timeframe } from '@core/types';

export interface WatchItem {
  symbol: string;
  provider: 'mt4' | 'yahoo' | 'binance';
  label?: string;
}

export interface Mt4Status {
  available: boolean;
  terminals: { dataDir: string; installDir?: string; servers: string[]; feedInstalled?: boolean }[];
  symbols: number;
  newestUpdate: number;
  /** True while a live EA heartbeat (TrendLensFeed or MarketDataExporter) is current. */
  liveFeed: boolean;
  liveFeeds: string[];
  liveSymbols: string[];
}

export interface Settings {
  theme: 'dark' | 'light';
  defaultSymbol: SymbolInfo;
  defaultTimeframe: Timeframe;
  /** Seconds between quote refreshes; 0 disables auto refresh. */
  refreshSeconds: number;
  tickerTape: WatchItem[];
  usWatchlist: WatchItem[];
  indiaWatchlist: WatchItem[];
  favorites: SymbolInfo[];
  indicators: { ema20: boolean; ema50: boolean; ema200: boolean; vwap: boolean; bollinger: boolean; supertrend: boolean; levels: boolean; zones: boolean; markers: boolean; volume: boolean };
  lowerPane: 'rsi' | 'macd' | 'stochastic' | 'adx' | 'none';
  /** AI service used for chart-image review. */
  aiProvider: AiProviderId;
  /** Model per provider; empty or missing means the provider's default. */
  aiModels: Partial<Record<AiProviderId, string>>;
  /** Base URL for the 'custom' OpenAI-compatible provider. */
  aiBaseUrl?: string;
  /** Providers tried in this order when the main one fails (quota, busy, key rejected, unreachable). */
  aiFallback: AiProviderId[];
  /** 'mt4': MetaTrader 4 history is the primary chart source; online providers fill gaps. */
  dataSource: 'mt4' | 'online';
  /** Optional extra MT4 data folder (the one containing "history"). */
  mt4Folder?: string;
  /** True when the active AI provider is ready (its key is stored; keys never reach the renderer). */
  hasApiKey: boolean;
  /** Providers that have an encrypted key stored. */
  savedKeys: AiProviderId[];
  /** Option-chain provider for NSE and BSE (MCX always uses Dhan). */
  optionProvider: OptionDataProvider;
  /** Risk-free rate assumption for calculated Greeks, percent per year. */
  optionRiskFreeRate: number;
  /** Dividend-yield assumption (percent) used only when put-call parity cannot be measured. */
  optionDividendYield: number;
  /** Seconds between saved option-chain snapshots per underlying/expiry; 0 = do not save. */
  optionSnapshotSeconds: number;
  /** Which option providers have credentials stored (values never reach the renderer). */
  optionKeys: Record<OptionDataProvider, boolean>;
  /** Rupees made / lost per entry, used to set every AI target and stop-loss. */
  entrySizing: EntrySizing;
  /** Background AI scanner that notifies entries without pressing AI review. */
  autoEntry: AutoEntrySettings;
}

export type OptionDataProvider = 'upstox' | 'dhan';

export interface OptionCatalog {
  exchange: OptionExchange;
  /** Whose instrument list this is. */
  source: OptionDataProvider;
  underlyings: OptionUnderlying[];
  updatedAt?: number;
  /** Provider that will serve chains for this exchange, and whether it is set up. */
  chainProvider: OptionDataProvider;
  configured: boolean;
  /** What is missing when chains cannot be fetched (shown to the user). */
  missing?: string;
  error?: string;
}

export interface OptionChainRequest {
  exchange: OptionExchange;
  underlyingId: string;
  expiry: string;
}

export interface OptionChainResult {
  chain: OptionChain;
  /** True when this fetch was also saved as a local snapshot. */
  saved: boolean;
  /** True when a cached chain was returned because the provider's rate limit would be exceeded. */
  cached: boolean;
}

export interface OptionSnapshotMeta {
  t: number;
  expiry: string;
  provider: string;
  summary: OptionSnapshot['summary'];
}

/** One option series found in MetaTrader 4 (prices only). */
export interface Mt4OptionSeries {
  /** e.g. "NIFTY:W" (weekly) or "NIFTY:M". */
  key: string;
  underlying: string;
  exchange: OptionExchange;
  weekly: boolean;
  strikes: number;
  /** Listed expiries from the exchange contract list (public), and the one the series most likely is. */
  expiries: string[];
  defaultExpiry?: string;
  lotSize?: number;
  underlyingSymbol?: string;
  underlyingPrice?: number;
}

export interface Mt4OptionCatalog {
  series: Mt4OptionSeries[];
  exportFound: boolean;
  version?: string;
  /** Seconds since the EA last wrote options.json. */
  ageSec?: number;
  connected?: boolean;
  /** What to do when MT4 option prices are unavailable. */
  missing?: string;
  error?: string;
}

export interface OptionCredentials {
  provider: OptionDataProvider;
  /** Upstox Analytics/access token or Dhan access token; null removes it, undefined keeps it. */
  token?: string | null;
  /** Dhan client id. */
  clientId?: string | null;
}

export interface HistoryEntry {
  id: string;
  savedAt: number;
  report: AnalysisReport;
  /** Data source the report came from, so the chart can be reopened. */
  provider?: ProviderId;
  note?: string;
}

export interface ChartReviewRequest {
  imageBase64: string;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  /** Optional user question / instrument description. */
  prompt?: string;
  /** Optional summary of the app's own analysis for the same instrument. */
  context?: string;
}

export interface ChartReviewResult {
  text: string;
  model: string;
  /** Provider label, e.g. "Google Gemini". */
  provider: string;
  refused: boolean;
  /** Set when the chosen model was busy and another model answered, or retries were needed. */
  note?: string;
}

export interface AiSignalRequest {
  /** Compact market context built by signalContext(). */
  context: string;
  /** Optional chart screenshot (JPEG/PNG base64). */
  imageBase64?: string;
  mediaType?: 'image/png' | 'image/jpeg';
  /** Add free RSS headlines for the instrument so the AI weighs current news. */
  news?: boolean;
  /** Instrument on screen, for picking the news topic. */
  symbol?: string;
  /** "overnight": next-day entry (expected open, no stop-loss / target) instead of an intraday signal. */
  kind?: 'intraday' | 'overnight';
}

/** One call's usage and its estimated cost at paid-tier prices (undefined when the price is unknown). */
export type AiCallUsage = CallUsage & { cost?: number };

export interface AiSignalResult {
  /** Undefined when the reply could not be read as a signal (see raw). */
  signal?: TradeSignal;
  /** Next-day review: expected open, gap and confidence. */
  overnight?: OvernightView;
  raw: string;
  model: string;
  provider: string;
  tokens?: number;
  usage?: AiCallUsage;
  note?: string;
  /** Free headlines sent with the request. */
  headlines?: number;
}

export type NewsMode = 'rss' | 'search' | 'off';

export interface AiChatRequest {
  turns: ChatTurn[];
  /** 'rss' = free headlines (any provider, free tier OK); 'search' = also the provider's web search (paid Gemini key or Claude); 'off'. */
  newsMode: NewsMode;
  /** Instrument on screen, used when the question names none. */
  symbol?: string;
}

export interface AiChatResult {
  text: string;
  sources: { title: string; url: string }[];
  model: string;
  provider: string;
  searched: boolean;
  tokens?: number;
  usage?: AiCallUsage;
  note?: string;
}

export interface AiTestRequest {
  provider: AiProviderId;
  /** A key typed but not saved yet; falls back to the stored key. */
  key?: string;
  baseUrl?: string;
}

export interface AiTestResult {
  ok: boolean;
  models: string[];
  error?: string;
}

export interface TrendLensApi {
  getSeries(req: SeriesRequest): Promise<Series>;
  search(query: string): Promise<SymbolInfo[]>;
  getQuotes(items: WatchItem[]): Promise<Quote[]>;
  mt4Status(): Promise<Mt4Status>;
  mt4Instruments(): Promise<SymbolInfo[]>;
  /** Latest live price for the chart's last bar (MT4 heartbeat only; cheap enough to call every half second). */
  mt4LiveTick(symbol: string, tf: Timeframe): Promise<LiveTick | null>;
  pickMt4Folder(): Promise<Settings>;
  installMt4Feed(): Promise<{ dataDir: string; experts: string; ok: boolean; error?: string }[]>;
  openMt4Experts(dataDir: string): Promise<void>;
  importCsv(): Promise<Series | null>;
  getSettings(): Promise<Settings>;
  saveSettings(patch: Partial<Settings>): Promise<Settings>;
  setApiKey(provider: AiProviderId, key: string | null): Promise<Settings>;
  testAi(req: AiTestRequest): Promise<AiTestResult>;
  listHistory(): Promise<HistoryEntry[]>;
  saveHistory(entry: HistoryEntry): Promise<HistoryEntry[]>;
  deleteHistory(id: string): Promise<HistoryEntry[]>;
  reviewChart(req: ChartReviewRequest): Promise<ChartReviewResult>;
  aiSignal(req: AiSignalRequest): Promise<AiSignalResult>;
  aiChat(req: AiChatRequest): Promise<AiChatResult>;
  aiUsage(): Promise<UsageSummary>;
  optionCatalog(exchange: OptionExchange, refresh?: boolean): Promise<OptionCatalog>;
  optionChain(req: OptionChainRequest): Promise<OptionChainResult>;
  mt4OptionCatalog(): Promise<Mt4OptionCatalog>;
  mt4OptionChain(req: { key: string; expiry: string }): Promise<OptionChainResult>;
  /** Fires whenever TrendLensFeed writes new option prices; returns an unsubscribe function. */
  onMt4OptionsChanged(handler: () => void): () => void;
  setOptionCredentials(c: OptionCredentials): Promise<Settings>;
  testOptionProvider(provider: OptionDataProvider): Promise<{ ok: boolean; message: string }>;
  importOptionCsv(): Promise<{ fileName: string; parsed: ParsedOptionCsv } | null>;
  optionSnapshots(exchange: OptionExchange, symbol: string, expiry?: string): Promise<OptionSnapshotMeta[]>;
  loadOptionSnapshot(exchange: OptionExchange, symbol: string, expiry: string, t: number): Promise<OptionSnapshot | null>;
  saveOptionSnapshot(s: OptionSnapshot): Promise<void>;
  saveText(defaultName: string, content: string): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  /** Breakout alerts on live MT4 prices (one per symbol). */
  listAlerts(): Promise<PriceAlert[]>;
  setAlert(a: { symbol: string; label: string; name?: string; above?: number; below?: number; note?: string; buffer?: number; source?: PriceAlert['source']; hours?: number }): Promise<PriceAlert>;
  cancelAlert(idOrSymbol: string): Promise<void>;
  onAlert(handler: (hit: AlertHit & { title: string; body: string }) => void): () => void;
  /** Watches a taken trade's live premium for its stop-loss and target (one per chart symbol). */
  watchTrade(t: TradeWatch & { aiNote?: string }): Promise<{ closed?: boolean }>;
  /** AI entries (BUY CE / PE) from the scanner and AI reviews, newest first. */
  listEntries(): Promise<AiEntry[]>;
  addEntry(e: Omit<AiEntry, 'id' | 'status'>): Promise<AiEntry>;
  setEntryStatus(id: string, status: AiEntry['status']): Promise<AiEntry[]>;
  deleteEntry(id: string): Promise<AiEntry[]>;
  onEntry(handler: (x: { entry: AiEntry; title: string; body: string }) => void): () => void;
  onEntriesChanged(handler: () => void): () => void;
  /** Main process timing for the scanner: a candle just closed, or the price moved fast. */
  onAutoEntryTrigger(handler: (x: { symbol: string; reason: ScanTrigger; detail?: string }) => void): () => void;
  /** The user clicked an entry notification. */
  onEntryOpen(handler: (symbol: string) => void): () => void;
  /** Trade journal: every trade taken, newest first. */
  listJournal(): Promise<JournalTrade[]>;
  updateJournal(id: string, patch: { exitPrice?: number | null; qty?: number | null; note?: string }): Promise<JournalTrade[]>;
  deleteJournal(id: string): Promise<JournalTrade[]>;
  unwatchTrade(symbol: string): Promise<void>;
  tradeStatus(symbol: string): Promise<TradeStatus | null>;
  /** Stop-loss / target hit; `closed`: the trade was closed at `exitPrice` (`silent`: closed at start-up, no new notification). */
  onTradeHit(handler: (hit: { symbol: string; status: TradeStatus; title: string; body: string; closed?: boolean; exitPrice?: number; silent?: boolean }) => void): () => void;
  /** The user clicked an alert notification for this symbol. */
  onAlertOpen(handler: (symbol: string) => void): () => void;
  onMenu(handler: (action: string) => void): () => void;
}

declare global {
  interface Window {
    trendlens: TrendLensApi;
  }
}
