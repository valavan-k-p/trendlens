/**
 * Live chart context for the AI Assistant: picks the MT4 instrument a question is about, runs the
 * analysis engine on its 15-minute chart (with 1 h and daily alignment) and returns a compact block.
 */
import { analyze, MIN_BARS } from '@core/analysis/engine';
import { dailyFromIntraday, dayLine, sessionText, signalContext } from '@core/ai/trading';
import { HIGHER_TIMEFRAMES } from '@core/data';
import { topicFor } from '@core/news/feeds';
import type { OptionExchange } from '@core/options/types';
import type { Series, Timeframe } from '@core/types';
import * as mt4 from './mt4';

/** MT4 symbols to try for each news topic, best first. */
const TOPIC_SYMBOLS: Record<string, string[]> = {
  NIFTY: ['NIFTY', 'NIFTY#'],
  BANKNIFTY: ['BANKNIFTY', 'BANKNIFTY#'],
  NATURALGAS: ['MNAG', 'NATGASMINI'],
  CRUDEOIL: ['MCRUDEOIL', 'MCRO'],
  GOLD: ['XAUUSD', 'GOLD'],
};

const EXCHANGE: [RegExp, OptionExchange][] = [
  [/^SENSEX/i, 'BSE'],
  [/^(NIFTY|BANKNIFTY|FINNIFTY)/i, 'NSE'],
  [/^(MNAG|NATGAS|MCRO|MCRUDE|CRUDE|MGLD|GOLDM|MSLV)/i, 'MCX'],
];

/** The MT4 symbol a question is about: a symbol named in it, else its topic, else the chart on screen. */
export function pickChartSymbol(question: string, onScreen?: string): string | undefined {
  const words = question.toUpperCase().match(/[A-Z][A-Z0-9#_-]{2,}/g) ?? [];
  for (const w of words) if (mt4.hasSymbol(w)) return w;
  const topic = topicFor(question);
  if (topic) {
    // "sensex" maps to the NIFTY news topic, but its own chart is better.
    if (/sensex/i.test(question) && mt4.hasSymbol('SENSEX')) return 'SENSEX';
    const hit = (TOPIC_SYMBOLS[topic.id] ?? []).find((s) => mt4.hasSymbol(s));
    if (hit) return hit;
  }
  return onScreen && mt4.hasSymbol(onScreen) ? onScreen : undefined;
}

export interface ChartPack {
  block: string;
  label: string;
}

/** "CHART (MT4 live, MNAG MCX Natural Gas futures, 15m): …", or undefined when MT4 has no usable chart. */
export function chartFor(question: string, onScreen?: string): ChartPack | undefined {
  const symbol = pickChartSymbol(question, onScreen);
  if (!symbol) return undefined;
  const tf: Timeframe = '15m';
  let series: Series;
  try {
    series = mt4.getSeries(symbol, tf);
  } catch {
    return undefined;
  }
  if (series.candles.length < MIN_BARS) return undefined;
  const higher: Series[] = [];
  for (const h of HIGHER_TIMEFRAMES[tf]) {
    try {
      const s = mt4.getSeries(symbol, h);
      if (s.candles.length >= 30) higher.push(s);
    } catch {
      /* skip a missing timeframe */
    }
  }
  const report = analyze(series, { higher });
  const exchange = EXCHANGE.find(([re]) => re.test(symbol))?.[1];
  const session = exchange ? sessionText(exchange, Date.now() / 1000).text : undefined;
  const d = report.lastPrice >= 1000 ? 1 : 2;
  const brokerTime = series.meta.provider === 'mt4';
  const lines = [signalContext({ report, candles: series.candles, session, bars: 6, noOptions: true, brokerTime, brief: true })];
  // Today's range from the live 15-minute bars (MT4's daily bar can lag).
  const day = dayLine(dailyFromIntraday(series.candles), d);
  if (day) lines.push(day);
  const name = series.meta.name ?? symbol;
  return { block: `CHART (MT4 live, ${symbol} ${name}, ${tf}):\n${lines.join('\n')}`, label: `${symbol} ${tf}` };
}
