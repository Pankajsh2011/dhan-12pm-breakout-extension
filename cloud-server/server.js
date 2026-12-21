import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INDICES, DEFAULT_MOMENTUM_STOCKS, DEFAULT_CONFIG, COMMODITIES, DEFAULT_LOT_SIZES } from '../instruments.js';
import { getCachedMstockLotSizes } from '../mstockApi.js';
import {
  fetchMarketOhlcUnified,
  fetchIntradayCandlesUnified,
  getIstTimeInfo,
  hasBrokerCredentials,
  getBrokerDisplayName
} from '../brokerApi.js';
import { evaluateInstrumentSignal } from '../detector.js';
import { detectAllPatterns, evaluateTradeExit } from '../patterns.js';
import { evaluateOptionMomentum, evaluateCommodities, scanSelectedIndexOptions } from '../fnoRadar.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.join(__dirname, 'cloud-config.json');
const PORT = Number(process.env.PORT || 8787);

let config = {
  ...DEFAULT_CONFIG,
  deskKey: process.env.DESK_KEY || DEFAULT_CONFIG.deskKey,
  clientId: process.env.DHAN_CLIENT_ID || '',
  accessToken: process.env.DHAN_ACCESS_TOKEN || ''
};

try {
  if (fs.existsSync(CONFIG_FILE)) {
    const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    config = { ...config, ...saved };
  }
} catch (_) {}

let state = {
  dateStr: getIstTimeInfo().dateStr,
  ranges12Pm: {},
  detectorStates: {},
  snapshots: {},
  patternsBySymbol: {},
  alerts: [],
  lastScanAt: 0,
  lastPatternScanAt: 0,
  lastError: null
};

function ensureTodayState(todayStr) {
  if (state.dateStr !== todayStr) {
    state = {
      dateStr: todayStr,
      ranges12Pm: {},
      detectorStates: {},
      snapshots: {},
      patternsBySymbol: {},
      alerts: [],
      lastScanAt: 0,
      lastPatternScanAt: 0,
      lastError: null
    };
  } else {
    // Normalize any missing maps so reads like state.snapshots[selectedIndexKey] never crash.
    state.ranges12Pm = state.ranges12Pm || {};
    state.detectorStates = state.detectorStates || {};
    state.snapshots = state.snapshots || {};
    state.patternsBySymbol = state.patternsBySymbol || {};
    state.alerts = Array.isArray(state.alerts) ? state.alerts : [];
  }
}

function getAllTrackedStocks() {
  const custom = Array.isArray(config.customStocks) ? config.customStocks : [];
  const merged = [...DEFAULT_MOMENTUM_STOCKS];
  for (const c of custom) {
    if (c && c.securityId && c.symbol && !merged.some((m) => Number(m.securityId) === Number(c.securityId))) {
      merged.push({ ...c, exchangeSegment: 'NSE_EQ', indexGroup: c.indexGroup || 'ALL' });
    }
  }
  return merged;
}

async function runCloudScan(forcePatterns = false) {
  const ist = getIstTimeInfo();
  ensureTodayState(ist.dateStr);

  if (!hasBrokerCredentials(config)) {
    const bName = getBrokerDisplayName(config);
    state.lastError = `Waiting for ${bName} API credentials via Extension Settings -> Push Token to Cloud.`;
    return;
  }

  const stocks = getAllTrackedStocks();
  const idxIds = INDICES.map((i) => i.securityId);
  const eqIds = stocks.map((s) => s.securityId);

  try {
    const feed = await fetchMarketOhlcUnified(config, {
      idxIds,
      eqIds,
      stocks
    });

    const idxFeed = feed.IDX_I || {};
    const eqFeed = feed.NSE_EQ || {};
    const newAlerts = [];
    const now = Date.now();
    const shouldScanPatterns = forcePatterns || (now - (state.lastPatternScanAt || 0) >= 60 * 1000);
    const interval = config.patternInterval || '25';

    for (const idx of INDICES) {
      const item = idxFeed[String(idx.securityId)];
      if (!item) continue;
      const ltp = Number(item.last_price);
      const ohlc = item.ohlc || {};
      const key = idx.key;
      let range = state.ranges12Pm[key];

      if ((ist.isAfter12Pm && (!range || !range.lockedAt12Pm)) || (shouldScanPatterns && key === config.selectedIndexKey)) {
        try {
          const intra = await fetchIntradayCandlesUnified(config, {
            securityId: idx.securityId,
            exchangeSegment: idx.exchangeSegment,
            instrument: idx.instrument,
            interval,
            dateStr: ist.dateStr
          });
          if (ist.isAfter12Pm && intra.range12) {
            range = { ...intra.range12, lockedAt12Pm: true, source: 'INTRADAY_12PM' };
            state.ranges12Pm[key] = range;
          }
          if (intra.candles?.length >= 12) {
            const pats = detectAllPatterns(intra.candles, ltp);
            state.patternsBySymbol[key] = pats;
            for (const p of pats) {
              const pKey = `${key}-PAT-${p.code}`;
              const lastPatAt = state.detectorStates[pKey]?.lastAlertAt || 0;
              if (now - lastPatAt >= (config.cooldownMinutes || 5) * 60 * 1000) {
                state.detectorStates[pKey] = { lastAlertAt: now };
                newAlerts.push({
                  id: `${pKey}-${now}`,
                  symbol: key,
                  name: idx.name,
                  type: 'INDEX',
                  signal: p.code,
                  signalLabel: p.label,
                  detail: p.detail,
                  bias: p.bias,
                  ltp,
                  high12: range?.high12 || ohlc.high,
                  low12: range?.low12 || ohlc.low,
                  changePct: ohlc.close ? ((ltp - ohlc.close) / ohlc.close) * 100 : 0,
                  timestamp: now
                });
              }
            }
          }
        } catch (_) {}
      }

      if (ist.isBefore12Pm) {
        range = {
          high12: range?.high12 ? Math.max(range.high12, Number(ohlc.high || ltp)) : Number(ohlc.high || ltp),
          low12: range?.low12 ? Math.min(range.low12, Number(ohlc.low || ltp)) : Number(ohlc.low || ltp),
          lockedAt12Pm: false,
          source: 'LIVE_PRE_12PM'
        };
        state.ranges12Pm[key] = range;
      } else if (!range) {
        range = { high12: Number(ohlc.high || ltp), low12: Number(ohlc.low || ltp), lockedAt12Pm: true, source: 'OHLC_FALLBACK' };
        state.ranges12Pm[key] = range;
      }

      const result = evaluateInstrumentSignal({
        symbol: key,
        name: idx.name,
        type: 'INDEX',
        indexGroup: key,
        selectedIndexKey: config.selectedIndexKey,
        ltp,
        ohlc,
        high12: range?.high12,
        low12: range?.low12,
        prevState: state.detectorStates[key],
        config
      });
      result.patterns = (state.patternsBySymbol[key] || []).filter((p) => {
        if (!p?.plan?.sl || !Number.isFinite(ltp)) return true;
        if (p.bias === 'BULLISH' && ltp <= p.plan.sl) return false;
        if (p.bias === 'BEARISH' && ltp >= p.plan.sl) return false;
        return true;
      });
      state.detectorStates[key] = result.nextState;
      state.snapshots[key] = result;
      if (result.newAlert) newAlerts.push(result.newAlert);
    }

    const indexBias = state.snapshots[config.selectedIndexKey]?.bias || 'NEUTRAL';
    const stockRows = [];

    for (const st of stocks) {
      const item = eqFeed[String(st.securityId)];
      if (!item) continue;
      const ltp = Number(item.last_price);
      const ohlc = item.ohlc || {};
      const key = st.symbol;
      let range = state.ranges12Pm[key];

      if (ist.isBefore12Pm) {
        range = {
          high12: range?.high12 ? Math.max(range.high12, Number(ohlc.high || ltp)) : Number(ohlc.high || ltp),
          low12: range?.low12 ? Math.min(range.low12, Number(ohlc.low || ltp)) : Number(ohlc.low || ltp),
          lockedAt12Pm: false,
          source: 'LIVE_PRE_12PM'
        };
        state.ranges12Pm[key] = range;
      } else if (!range || !range.lockedAt12Pm) {
        range = { high12: Number(ohlc.high || ltp), low12: Number(ohlc.low || ltp), lockedAt12Pm: true, source: 'OHLC_SNAPSHOT' };
        state.ranges12Pm[key] = range;
      }

      const result = evaluateInstrumentSignal({
        symbol: key,
        name: st.name,
        type: 'STOCK',
        indexGroup: st.indexGroup,
        selectedIndexKey: config.selectedIndexKey,
        ltp,
        ohlc,
        high12: range?.high12,
        low12: range?.low12,
        prevState: state.detectorStates[key],
        config
      });
      result.indexAlignedSignal =
        (indexBias === 'BULLISH' && result.bias === 'BULLISH') ||
        (indexBias === 'BEARISH' && result.bias === 'BEARISH');
      result.patterns = (state.patternsBySymbol[key] || []).filter((p) => {
        if (!p?.plan?.sl || !Number.isFinite(ltp)) return true;
        if (p.bias === 'BULLISH' && ltp <= p.plan.sl) return false;
        if (p.bias === 'BEARISH' && ltp >= p.plan.sl) return false;
        return true;
      });
      state.detectorStates[key] = result.nextState;
      state.snapshots[key] = result;
      stockRows.push({ st, result, ltp });
      if (result.newAlert) {
        result.newAlert.indexAlignedSignal = result.indexAlignedSignal;
        newAlerts.push(result.newAlert);
      }
    }

    if (shouldScanPatterns) {
      const sortedStocks = [...stockRows]
        .sort((a, b) => Math.abs(b.result.changePct || 0) - Math.abs(a.result.changePct || 0));
      const targets = forcePatterns ? sortedStocks : sortedStocks.slice(0, 20);
      for (let i = 0; i < targets.length; i += 10) {
        const batch = targets.slice(i, i + 10);
        await Promise.allSettled(batch.map(async ({ st, result, ltp }) => {
          try {
            const intra = await fetchIntradayCandlesUnified(config, {
              securityId: st.securityId,
              exchangeSegment: 'NSE_EQ',
              instrument: 'EQUITY',
              interval,
              dateStr: ist.dateStr
            });
            if (ist.isAfter12Pm && intra.range12) {
              state.ranges12Pm[st.symbol] = { ...intra.range12, lockedAt12Pm: true, source: 'INTRADAY_12PM' };
              result.high12 = intra.range12.high12;
              result.low12 = intra.range12.low12;
            }
            if (intra.candles?.length >= 12) {
              const lastC = intra.candles[intra.candles.length - 1];
              const dHigh = Math.max(Number(result.high12 || 0), Number(result.ohlc?.high || 0));
              const dLow = Math.min(Number(result.low12 || Infinity), Number(result.ohlc?.low || Infinity));
              if (dHigh > 0 && lastC.high >= dHigh * 0.9985 && lastC.close < lastC.open && lastC.close < dHigh) {
                result.signal = 'REVERSE_FROM_HIGH';
                result.signalLabel = 'Touch High & Reverse ↓';
                result.bias = 'BEARISH';
              } else if (Number.isFinite(dLow) && dLow > 0 && lastC.low <= dLow * 1.0015 && lastC.close > lastC.open && lastC.close > dLow) {
                result.signal = 'REVERSE_FROM_LOW';
                result.signalLabel = 'Touch Low & Reverse ↑';
                result.bias = 'BULLISH';
              }
              const pats = detectAllPatterns(intra.candles, ltp);
              state.patternsBySymbol[st.symbol] = pats;
              result.patterns = pats;
              for (const p of pats) {
                const pKey = `${st.symbol}-PAT-${p.code}`;
                const lastPatAt = state.detectorStates[pKey]?.lastAlertAt || 0;
                if (now - lastPatAt >= (config.cooldownMinutes || 5) * 60 * 1000) {
                  state.detectorStates[pKey] = { lastAlertAt: now };
                  newAlerts.push({
                    id: `${pKey}-${now}`,
                    symbol: st.symbol,
                    name: st.name,
                    type: 'STOCK',
                    indexGroup: st.indexGroup,
                    signal: p.code,
                    signalLabel: p.label,
                    detail: p.detail,
                    bias: p.bias,
                    ltp,
                    high12: result.high12,
                    low12: result.low12,
                    changePct: result.changePct,
                    indexAlignedSignal:
                      (indexBias === 'BULLISH' && p.bias === 'BULLISH') ||
                      (indexBias === 'BEARISH' && p.bias === 'BEARISH'),
                    timestamp: now
                  });
                }
              }
            }
          } catch (_) {}
        }));
      }
      state.lastPatternScanAt = now;
    }

    // F&O + Commodity radar (isolated: failures here never break the main scan)
    try {
      const mergedComms = COMMODITIES.filter((c) => Number(c.securityId) > 0);
      for (const c of (Array.isArray(config.customCommodities) ? config.customCommodities : [])) {
        if (c && Number(c.securityId) > 0 && !mergedComms.some((m) => String(m.securityId) === String(c.securityId))) {
          mergedComms.push({ exchangeSegment: 'MCX_COMM', ...c });
        }
      }
      if (config.commodityEnabled !== false && mergedComms.length) {
        const segments = {};
        for (const c of mergedComms) {
          const seg = c.exchangeSegment || 'MCX_COMM';
          (segments[seg] ||= []).push(Number(c.securityId));
        }
        const commFeed = await fetchMarketOhlcUnified(config, { segments });
        const { alerts: commAlerts } = evaluateCommodities({ feed: commFeed, state, config, ist, now, commodities: mergedComms });
        state.commodityError = null;
        newAlerts.push(...commAlerts);
      }
    } catch (e) { state.commodityError = String(e?.message || e); }
    try {
      if (config.fnoEnabled !== false && (ist.isMarketOpen || forcePatterns) && now - (state.lastOptionScanAt || 0) >= 60000) {
        const indexSnap = state.snapshots[config.selectedIndexKey];
        const indexDef = INDICES.find((i) => i.key === config.selectedIndexKey);
        if (indexSnap && indexDef) {
          state.lastOptionScanAt = now;
          const res = await scanSelectedIndexOptions({ config, indexDef, indexSnap });
          if (res && !res.chain && res.error) { state.fno = { error: res.error, updatedAt: now }; }
          if (res && res.chain) {
            const ev = evaluateOptionMomentum({
              indexKey: config.selectedIndexKey,
              indexSnap,
              chain: res.chain,
              prevFno: { ceLtp: state.fno?.ce?.ltp, peLtp: state.fno?.pe?.ltp },
              config,
              now
            });
            state.fno = {
              indexKey: config.selectedIndexKey,
              expiry: res.expiry,
              lotSize: res.lotSize || getCachedMstockLotSizes()[config.selectedIndexKey] || DEFAULT_LOT_SIZES[config.selectedIndexKey] || 1,
              atmStrike: ev.atmStrike,
              ce: ev.ce,
              pe: ev.pe,
              pcr: ev.pcr,
              totalCeOi: ev.totalCeOi,
              totalPeOi: ev.totalPeOi,
              maxCeOiStrike: ev.maxCeOiStrike,
              maxPeOiStrike: ev.maxPeOiStrike,
              maxPain: ev.maxPain,
              strikes: ev.strikes,
              updatedAt: now
            };
            state.fnoByIndex = state.fnoByIndex || {};
            state.fnoByIndex[config.selectedIndexKey] = state.fno;
            state.lotSizes = { ...DEFAULT_LOT_SIZES, ...getCachedMstockLotSizes() };
            for (const signal of ev.signals) {
              const pKey = `${config.selectedIndexKey}-${signal.code}`;
              const lastAt = state.detectorStates[pKey]?.lastAlertAt || 0;
              if (now - lastAt >= (config.cooldownMinutes || 5) * 60 * 1000) {
                state.detectorStates[pKey] = { lastAlertAt: now };
                newAlerts.push({
                  id: `${pKey}-${now}`,
                  symbol: config.selectedIndexKey,
                  name: signal.label,
                  type: 'OPTION',
                  signal: signal.code,
                  signalLabel: signal.label,
                  detail: signal.detail,
                  bias: signal.bias,
                  ltp: indexSnap.ltp,
                  high12: indexSnap.high12,
                  low12: indexSnap.low12,
                  timestamp: now
                });
              }
            }
          }
        }
      }
    } catch (_) {}

    // Trade-plan exits: register pattern trades, emit SL/T1/BE exit alerts
    try {
      state.activeTrades ||= {};
      for (const [sym, tr] of Object.entries(state.activeTrades)) {
        const snap = state.snapshots[sym];
        if (!snap) continue;
        const ex = evaluateTradeExit(tr, { ltp: snap.ltp, high: snap.ohlc?.high ?? snap.ltp, low: snap.ohlc?.low ?? snap.ltp });
        if (ex.t1Hit) tr.t1Hit = true;
        if (ex.newSl) tr.sl = ex.newSl;
        if (ex.action && ex.action !== 'HOLD') {
          newAlerts.push({
            id: `${sym}-EXIT-${ex.action}-${now}`,
            symbol: sym,
            name: tr.patternLabel || sym,
            type: 'TRADE_EXIT',
            signal: ex.action,
            signalLabel: ex.label,
            detail: ex.detail,
            bias: ex.bias,
            ltp: snap.ltp,
            high12: snap.high12,
            low12: snap.low12,
            timestamp: now
          });
          if (ex.action !== 'T1_HIT') delete state.activeTrades[sym];
        }
      }
      for (const snap of Object.values(state.snapshots)) {
        const sym = snap.symbol;
        if (!sym || state.activeTrades[sym] || !Array.isArray(snap.patterns)) continue;
        const pat = snap.patterns.find((x) => x.plan && (x.bias === 'BULLISH' || x.bias === 'BEARISH'));
        if (pat) {
          state.activeTrades[sym] = {
            side: pat.bias, patternCode: pat.code, patternLabel: pat.label,
            entry: pat.plan.entry, sl: pat.plan.sl, target1: pat.plan.target1, target2: pat.plan.target2,
            rr: pat.plan.rr, t1Hit: false, createdAt: now
          };
        }
      }
    } catch (_) {}

    if (newAlerts.length > 0) {
      state.alerts = [...newAlerts, ...state.alerts].slice(0, 100);
    }
    state.lastScanAt = now;
    state.lastError = null;
  } catch (err) {
    state.lastError = err.message;
    state.lastScanAt = Date.now();
  }
}

const GLOBAL_SYMBOLS = [
  { region: 'US', name: 'DOW JONES', ticker: '^DJI' },
  { region: 'US', name: 'NASDAQ', ticker: '^IXIC' },
  { region: 'US', name: 'S&P 500', ticker: '^GSPC' },
  { region: 'Europe', name: 'FTSE 100', ticker: '^FTSE' },
  { region: 'Europe', name: 'DAX', ticker: '^GDAXI' },
  { region: 'Asia', name: 'NIKKEI 225', ticker: '^N225' },
  { region: 'Asia', name: 'HANG SENG', ticker: '^HSI' }
];
let globalCache = { at: 0, markets: [] };

async function fetchGlobalMarketsCached() {
  if (Date.now() - globalCache.at < 60000 && globalCache.markets.length) {
    return globalCache.markets;
  }
  const results = await Promise.allSettled(
    GLOBAL_SYMBOLS.map(async (g) => {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(g.ticker)}?interval=1d&range=2d`;
      const r = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(5000)
      });
      const j = await r.json().catch(() => ({}));
      const meta = j?.chart?.result?.[0]?.meta;
      const price = Number(meta?.regularMarketPrice || 0);
      const prev = Number(meta?.chartPreviousClose || meta?.previousClose || price || 1);
      const change = price - prev;
      const changePct = prev > 0 ? (change / prev) * 100 : 0;
      return { ...g, price, change, changePct };
    })
  );
  const markets = results
    .filter((r) => r.status === 'fulfilled' && r.value.price > 0)
    .map((r) => r.value);
  if (markets.length) globalCache = { at: Date.now(), markets };
  return markets.length ? markets : globalCache.markets;
}

function sendJson(res, code, body) {
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, x-desk-key',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return sendJson(res, 204, {});

  if (req.url === '/health' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      service: 'dhan-12pm-cloud-signal-server',
      version: process.env.RENDER_GIT_COMMIT || 'local-dev',
      features: { fnoOptions: true, commodity: true },
      hasToken: hasBrokerCredentials(config),
      broker: config.broker || 'DHAN',
      lastScanAt: state.lastScanAt,
      lastError: state.lastError
    });
  }

  const key = req.headers['x-desk-key'] || '';
  if (config.deskKey && key !== config.deskKey) {
    return sendJson(res, 401, { ok: false, error: 'Invalid Desk Key (x-desk-key)' });
  }

  if (req.url === '/api/state' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, state });
  }

  if (req.url === '/api/scan' && req.method === 'POST') {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', async () => {
      try {
        const body = JSON.parse(raw || '{}');
        if (body.selectedIndexKey) config.selectedIndexKey = String(body.selectedIndexKey);
        if (body.patternInterval) config.patternInterval = String(body.patternInterval);
        if (body.forceOptions) state.lastOptionScanAt = 0;
        await runCloudScan(true);
        return sendJson(res, 200, { ok: true, state });
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e.message });
      }
    });
    return;
  }

  if (req.url === '/api/global' && req.method === 'GET') {
    try {
      const markets = await fetchGlobalMarketsCached();
      return sendJson(res, 200, { ok: true, markets });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }

  if (req.url === '/api/config' && req.method === 'POST') {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', async () => {
      try {
        const body = JSON.parse(raw || '{}');
        config = {
          ...config,
          ...body,
          tokenSavedAt: body.accessToken ? Date.now() : config.tokenSavedAt
        };
        try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2)); } catch (_) {}
        await runCloudScan(true);
        return sendJson(res, 200, { ok: true, state });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    });
    return;
  }

  return sendJson(res, 404, { ok: false, error: 'Not found' });
});

setInterval(() => {
  const ist = getIstTimeInfo();
  if (hasBrokerCredentials(config) && ist.isMarketOpen) {
    runCloudScan(false);
  }
}, 5000);

server.listen(PORT, () => {
  console.log(`Dhan 12PM Cloud Signal Server running on port ${PORT}`);
});
