import { INDICES, DEFAULT_MOMENTUM_STOCKS, DEFAULT_CONFIG, COMMODITIES, DEFAULT_LOT_SIZES } from './instruments.js';
import { getCachedMstockLotSizes } from './mstockApi.js';
import {
  fetchMarketOhlcUnified,
  fetchIntradayCandlesUnified,
  getIstTimeInfo,
  hasBrokerCredentials,
  getBrokerDisplayName
} from './brokerApi.js';
import { evaluateInstrumentSignal } from './detector.js';
import { detectAllPatterns, evaluateTradeExit } from './patterns.js';
import { evaluateOptionMomentum, evaluateCommodities, scanSelectedIndexOptions } from './fnoRadar.js';

const ALARM_NAME = 'dhan_12pm_radar_scan';

async function getConfig() {
  const { config } = await chrome.storage.local.get('config');
  return { ...DEFAULT_CONFIG, ...(config || {}) };
}

function emptyRadarState(todayStr) {
  return {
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
}

async function getRadarState(todayStr) {
  const { radarState } = await chrome.storage.local.get('radarState');
  if (radarState && radarState.dateStr === todayStr) {
    // Normalize: states saved by older versions / cloud may miss some maps.
    // Reading state.snapshots[selectedIndexKey] on a missing snapshots object
    // was the crash: "Cannot read properties of undefined (reading 'NIFTY')".
    const base = emptyRadarState(todayStr);
    return {
      ...base,
      ...radarState,
      ranges12Pm: radarState.ranges12Pm || {},
      detectorStates: radarState.detectorStates || {},
      snapshots: radarState.snapshots || {},
      patternsBySymbol: radarState.patternsBySymbol || {},
      alerts: Array.isArray(radarState.alerts) ? radarState.alerts : []
    };
  }
  return emptyRadarState(todayStr);
}

function getAllTrackedStocks(config) {
  const custom = Array.isArray(config.customStocks) ? config.customStocks : [];
  const merged = [...DEFAULT_MOMENTUM_STOCKS];
  for (const c of custom) {
    if (c && c.securityId && c.symbol && !merged.some((m) => Number(m.securityId) === Number(c.securityId))) {
      merged.push({ ...c, exchangeSegment: 'NSE_EQ', indexGroup: c.indexGroup || 'ALL' });
    }
  }
  return merged;
}

async function fetchCloudState(config) {
  const base = (config.cloudUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('Cloud Relay URL is empty. Set it in Settings.');
  const res = await fetch(`${base}/api/state`, {
    headers: { 'x-desk-key': (config.deskKey || '').trim() }
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.ok) {
    throw new Error(json.error || `Cloud Server Error (${res.status})`);
  }
  return json.state;
}

async function runMarketScan({ forceIntradayBackfill = false, scanPatterns = false } = {}) {
  const ist = getIstTimeInfo();
  const config = await getConfig();

  // CLOUD RELAY MODE: Any computer on any network fetches live signals from central server
  if (config.mode === 'CLOUD') {
    const prevState = await getRadarState(ist.dateStr);
    try {
      const cloudState = await fetchCloudState(config);
      const prevIds = new Set((prevState.alerts || []).map((a) => a.id));
      const incomingAlerts = (cloudState.alerts || []).filter((a) => !prevIds.has(a.id));

      if (incomingAlerts.length > 0 && config.notificationsEnabled) {
        for (const alert of incomingAlerts.slice(0, 3)) {
          chrome.notifications.create(alert.id, {
            type: 'basic',
            iconUrl: 'icons/icon128.png',
            title: `[CLOUD] ${alert.symbol}: ${alert.signalLabel}`,
            message: `LTP: ₹${Number(alert.ltp || 0).toFixed(2)} | ${alert.detail || `12PM H: ${Number(alert.high12 || 0).toFixed(2)} / L: ${Number(alert.low12 || 0).toFixed(2)}`}`
          });
        }
      }

      if ((cloudState.alerts || []).length > 0) {
        chrome.action.setBadgeText({ text: String(cloudState.alerts.length) });
        chrome.action.setBadgeBackgroundColor({
          color: cloudState.alerts[0].bias === 'BULLISH' ? '#10B981' : '#EF4444'
        });
      }

      await chrome.storage.local.set({ radarState: cloudState });
      return cloudState;
    } catch (err) {
      prevState.lastError = `Cloud Sync: ${err.message}`;
      prevState.lastScanAt = Date.now();
      await chrome.storage.local.set({ radarState: prevState });
      return prevState;
    }
  }

  // LOCAL DIRECT BROKER API MODE
  const state = await getRadarState(ist.dateStr);

  if (!hasBrokerCredentials(config)) {
    const bName = getBrokerDisplayName(config);
    state.lastError = `${bName} API credentials not set. Open Settings tab to enter your ${bName} credentials or switch to Cloud Sync.`;
    await chrome.storage.local.set({ radarState: state });
    return state;
  }

  const stocks = getAllTrackedStocks(config);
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
    const shouldScanPatterns = scanPatterns || (now - (state.lastPatternScanAt || 0) >= 60 * 1000);
    const interval = config.patternInterval || '25';

    // 1. Evaluate all Indices
    for (const idx of INDICES) {
      const item = idxFeed[String(idx.securityId)];
      if (!item) continue;
      const ltp = Number(item.last_price);
      const ohlc = item.ohlc || {};
      const key = idx.key;

      let range = state.ranges12Pm[key];
      const needIntraday =
        (ist.isAfter12Pm && (!range || !range.lockedAt12Pm)) ||
        forceIntradayBackfill ||
        (shouldScanPatterns && idx.key === config.selectedIndexKey);

      if (needIntraday) {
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
        const dayHigh = Number(ohlc.high || ltp);
        const dayLow = Number(ohlc.low || ltp);
        range = {
          high12: range?.high12 ? Math.max(range.high12, dayHigh) : dayHigh,
          low12: range?.low12 ? Math.min(range.low12, dayLow) : dayLow,
          lockedAt12Pm: false,
          source: 'LIVE_PRE_12PM'
        };
        state.ranges12Pm[key] = range;
      } else if (!range) {
        range = {
          high12: Number(ohlc.high || ltp),
          low12: Number(ohlc.low || ltp),
          lockedAt12Pm: true,
          source: 'OHLC_FALLBACK'
        };
        state.ranges12Pm[key] = range;
      }

      const result = evaluateInstrumentSignal({
        symbol: idx.key,
        name: idx.name,
        type: 'INDEX',
        indexGroup: idx.key,
        selectedIndexKey: config.selectedIndexKey,
        ltp,
        ohlc,
        high12: range?.high12,
        low12: range?.low12,
        prevState: state.detectorStates[idx.key],
        config
      });

      result.patterns = (state.patternsBySymbol[key] || []).filter((p) => {
        if (!p?.plan?.sl || !Number.isFinite(ltp)) return true;
        if (p.bias === 'BULLISH' && ltp <= p.plan.sl) return false;
        if (p.bias === 'BEARISH' && ltp >= p.plan.sl) return false;
        return true;
      });
      state.detectorStates[idx.key] = result.nextState;
      state.snapshots[idx.key] = result;
      if (result.newAlert) newAlerts.push(result.newAlert);
    }

    const selectedIdxSnap = state.snapshots[config.selectedIndexKey];
    const indexBias = selectedIdxSnap?.bias || 'NEUTRAL';

    // 2. Evaluate High-Momentum Stocks
    const stockRows = [];
    for (const st of stocks) {
      const item = eqFeed[String(st.securityId)];
      if (!item) continue;
      const ltp = Number(item.last_price);
      const ohlc = item.ohlc || {};
      const key = st.symbol;

      let range = state.ranges12Pm[key];
      if (ist.isBefore12Pm) {
        const dayHigh = Number(ohlc.high || ltp);
        const dayLow = Number(ohlc.low || ltp);
        range = {
          high12: range?.high12 ? Math.max(range.high12, dayHigh) : dayHigh,
          low12: range?.low12 ? Math.min(range.low12, dayLow) : dayLow,
          lockedAt12Pm: false,
          source: 'LIVE_PRE_12PM'
        };
        state.ranges12Pm[key] = range;
      } else if (!range || !range.lockedAt12Pm) {
        range = {
          high12: Number(ohlc.high || ltp),
          low12: Number(ohlc.low || ltp),
          lockedAt12Pm: true,
          source: 'OHLC_SNAPSHOT'
        };
        state.ranges12Pm[key] = range;
      }

      const result = evaluateInstrumentSignal({
        symbol: st.symbol,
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
      stockRows.push({ st, result, ltp, ohlc });
      if (result.newAlert) {
        result.newAlert.indexAlignedSignal = result.indexAlignedSignal;
        newAlerts.push(result.newAlert);
      }
    }

    // 3. Pattern scan: all stocks on manual scanPatterns, top 8 on periodic 60s scan
    if (shouldScanPatterns) {
      const sortedStocks = [...stockRows]
        .sort((a, b) => Math.abs(b.result.changePct || 0) - Math.abs(a.result.changePct || 0));
      const targets = scanPatterns ? sortedStocks : sortedStocks.slice(0, 20);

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
      if (config.fnoEnabled !== false && (ist.isMarketOpen || scanPatterns || forceIntradayBackfill) && now - (state.lastOptionScanAt || 0) >= 60000) {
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
      if (config.notificationsEnabled) {
        for (const alert of newAlerts.slice(0, 3)) {
          chrome.notifications.create(alert.id, {
            type: 'basic',
            iconUrl: 'icons/icon128.png',
            title: `${alert.symbol}: ${alert.signalLabel}`,
            message: `LTP: ₹${alert.ltp.toFixed(2)} | ${alert.detail || `12PM H: ${alert.high12.toFixed(2)} / L: ${alert.low12.toFixed(2)}`}`
          });
        }
      }
      chrome.action.setBadgeText({ text: String(state.alerts.length) });
      chrome.action.setBadgeBackgroundColor({
        color: newAlerts[0].bias === 'BULLISH' ? '#10B981' : '#EF4444'
      });
    }

    state.lastScanAt = now;
    state.lastError = null;
    await chrome.storage.local.set({ radarState: state });
    return state;
  } catch (err) {
    state.lastError = err.message;
    state.lastScanAt = Date.now();
    await chrome.storage.local.set({ radarState: state });
    return state;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    const ist = getIstTimeInfo();
    getConfig().then((cfg) => {
      if (cfg.mode === 'CLOUD' || ist.isMarketOpen) {
        runMarketScan();
      }
    });
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'SCAN_NOW') {
    runMarketScan({
      forceIntradayBackfill: Boolean(msg.forceIntradayBackfill),
      scanPatterns: Boolean(msg.scanPatterns)
    })
      .then((state) => sendResponse({ ok: true, state }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg?.type === 'CLEAR_SIGNALS') {
    chrome.storage.local.get('radarState').then(async ({ radarState }) => {
      if (radarState) {
        radarState.alerts = [];
        await chrome.storage.local.set({ radarState });
      }
      chrome.action.setBadgeText({ text: '' });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg?.type === 'TEST_ALERT') {
    chrome.notifications.create(`test-${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'NIFTY: Double Bottom + 12PM Breakout (Test)',
      message: 'LTP: ₹24,520.50 | 12PM H: 24,500.00 / L: 24,380.00 (+0.65%)'
    });
    sendResponse({ ok: true });
    return true;
  }
});
