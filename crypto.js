import { detectAllPatterns } from './patterns.js';

// Crypto market — NO API key needed. Binance public market-data API (no auth).
// Primary: data-api.binance.vision (public data host), fallback: api.binance.com
const HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];

async function bget(path) {
  let lastErr;
  for (const h of HOSTS) {
    try {
      const r = await fetch(h + path, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Crypto API unreachable');
}

// All USDT spot pairs, 24h ticker. Returns sorted by quote volume desc.
export async function fetchCryptoTickers(limit = 120) {
  const all = await bget('/api/v3/ticker/24hr');
  const rows = (Array.isArray(all) ? all : [])
    .filter(t => t.symbol.endsWith('USDT') && !t.symbol.endsWith('UPUSDT') && !t.symbol.endsWith('DOWNUSDT') && !t.symbol.endsWith('BULLUSDT') && !t.symbol.endsWith('BEARUSDT'))
    .map(t => ({
      symbol: t.symbol,
      base: t.symbol.replace(/USDT$/, ''),
      price: parseFloat(t.lastPrice),
      changePct: parseFloat(t.priceChangePercent),
      high: parseFloat(t.highPrice),
      low: parseFloat(t.lowPrice),
      volume: parseFloat(t.quoteVolume), // USDT turnover 24h
      trades: parseInt(t.count || '0', 10),
    }))
    .filter(t => Number.isFinite(t.price) && t.volume > 0)
    .sort((a, b) => b.volume - a.volume);
  return rows.slice(0, limit);
}

function emaSeries(values, period) {
  const k = 2 / (period + 1);
  const out = [];
  let e = values[0];
  values.forEach((v, i) => { e = i === 0 ? v : v * k + e * (1 - k); out.push(e); });
  return out;
}

function rsiSeries(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  let gain = 0, loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= period) { gain += g; loss += l; if (i === period) { out[i] = 100 - 100 / (1 + (gain / period) / Math.max(loss / period, 1e-9)); } }
    else { gain = (gain * (period - 1) + g) / period; loss = (loss * (period - 1) + l) / period; out[i] = 100 - 100 / (1 + gain / Math.max(loss, 1e-9)); }
  }
  return out;
}

// Full analysis for one symbol from 1h klines (200 candles). No key.
export async function analyzeCoin(symbol = 'BTCUSDT', interval = '1h', limit = 200) {
  const kl = await bget(`/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`);
  const candles = kl.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
  const closes = candles.map(c => c.c);
  const last = closes[closes.length - 1];
  const ema20 = emaSeries(closes, 20), ema50 = emaSeries(closes, 50), ema200 = emaSeries(closes, 200);
  const rsiArr = rsiSeries(closes, 14);
  const ema12 = emaSeries(closes, 12), ema26 = emaSeries(closes, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]);
  const macdSignal = emaSeries(macdLine, 9);
  const macdHist = macdLine[macdLine.length - 1] - macdSignal[macdSignal.length - 1];
  // ATR%
  let atr = 0;
  for (let i = candles.length - 14; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    atr += Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
  }
  atr /= 14;
  // Support / resistance: swing extremes of last 100 candles
  const win = candles.slice(-100);
  const resistance = Math.max(...win.map(c => c.h));
  const support = Math.min(...win.map(c => c.l));
  // VWAP-ish (typical price weighted)
  let pv = 0, vv = 0;
  win.forEach(c => { const tp = (c.h + c.l + c.c) / 3; pv += tp * c.v; vv += c.v; });
  const vwap = vv ? pv / vv : last;
  // Simple score: trend (EMA stack) + momentum (RSI/MACD) + position vs VWAP
  let score = 0;
  if (ema20.at(-1) > ema50.at(-1)) score += 2; else score -= 2;
  if (ema50.at(-1) > ema200.at(-1)) score += 2; else score -= 2;
  if (last > ema20.at(-1)) score += 1; else score -= 1;
  const rsi = rsiArr.at(-1);
  if (rsi > 70) score -= 2; else if (rsi > 55) score += 1; else if (rsi < 30) score += 1; else if (rsi < 45) score -= 1;
  score += macdHist > 0 ? 1 : -1;
  score += last > vwap ? 1 : -1;
  const bias = score >= 4 ? 'STRONG BULLISH' : score >= 2 ? 'BULLISH' : score <= -4 ? 'STRONG BEARISH' : score <= -2 ? 'BEARISH' : 'NEUTRAL';
  // --- Reuse the stock Pattern Radar engine on crypto candles ---
  let patterns = [], tradePlan = null;
  try {
    const pc = candles.map(x => ({ open: x.o, high: x.h, low: x.l, close: x.c, volume: x.v, timestamp: x.t }));
    patterns = detectAllPatterns(pc) || [];
    const hit = patterns.find(p => p && p.plan && (p.bias === 'BULLISH' || p.bias === 'BEARISH'));
    if (hit) tradePlan = { source: 'pattern', pattern: hit.label, bias: hit.bias, ...hit.plan };
  } catch (_) {}
  if (!tradePlan) {
    // Fallback: indicator-bias based plan with ATR risk (always gives Entry/SL/Targets)
    const bull = score >= 0;
    const risk = Math.max(atr, last * 0.002);
    tradePlan = bull
      ? { source: 'indicator-fallback', pattern: bias, bias: 'BULLISH', entry: last, sl: last - 1.5 * risk, target1: last + 1.5 * risk, target2: last + 2.5 * risk, rr: 1.5 }
      : { source: 'indicator-fallback', pattern: bias, bias: 'BEARISH', entry: last, sl: last + 1.5 * risk, target1: last - 1.5 * risk, target2: last - 2.5 * risk, rr: 1.5 };
  }
  const _round = (x) => Math.round(x * 1e4) / 1e4;
  if (tradePlan) ['entry','sl','target1','target2'].forEach(k => { if (Number.isFinite(tradePlan[k])) tradePlan[k] = _round(tradePlan[k]); });

  return {
    patterns: patterns.map(p => ({ label: p.label, bias: p.bias, detail: p.detail || '' })),
    tradePlan,
    symbol, interval, price: last, candles: candles.length,
    ema20: ema20.at(-1), ema50: ema50.at(-1), ema200: ema200.at(-1),
    spark: closes.slice(-60), sparkEma20: ema20.slice(-60),
    rsi, macdHist, atrPct: (atr / last) * 100, vwap, support, resistance, score, bias,
    distSupportPct: ((last - support) / last) * 100,
    distResistancePct: ((resistance - last) / last) * 100,
  };
}
