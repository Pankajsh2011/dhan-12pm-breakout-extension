import { fetchExpiryList, fetchOptionChain } from './dhanApi.js';
import { fetchShoonyaOptionChain } from './shoonyaApi.js';
import { fetchMstockOptionChain } from './mstockApi.js';
import { evaluateInstrumentSignal } from './detector.js';
import { COMMODITIES } from './instruments.js';

/**
 * F&O + Commodity momentum radar.
 * Options: REAL Dhan option chain (POST /v2/optionchain), ATM CE/PE around
 * spot; alert when the index breaks its locked 12:00 PM high/low AND the ATM
 * premium moves the same way, or on a fast premium jump vs prev close.
 * Commodity (MCX): entries with securityId > 0 use the same 12 PM high/low
 * breakout + touch-reversal engine. MCX ids change per expiry, so they stay
 * 0 (disabled) until filled from Dhan scrip master:
 * https://images.dhan.co/api-data/api-scrip-master.csv
 */

const STEP_BY_INDEX = { NIFTY: 50, BANKNIFTY: 100, FINNIFTY: 50, MIDCPNIFTY: 25, SENSEX: 100 };

function num(...vals) {
  for (const v of vals) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function pickRow(r) {
  return {
    strike: num(r.strikePrice, r.StrikePrice, r.strike, r.STRIKE),
    ltp: num(r.lastPrice, r.LTP, r.ltp, r.last_price, r.LastPrice),
    prevClose: num(r.previousClosePrice, r.previous_close_price, r.prevClosePrice, r.prev_close, r.previousClose),
    oi: num(r.openInterest, r.open_interest, r.oi, r.OpenInterest),
    iv: num(r.impliedVolatility, r.implied_volatility, r.iv, r.IV),
    securityId: num(r.securityId, r.security_id, r.token, r.scripId, r.ScripId) || null
  };
}

function findSideArrays(data) {
  const out = { ce: [], pe: [] };
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    for (const [k, v] of Object.entries(node)) {
      if (!Array.isArray(v)) { visit(v, depth + 1); continue; }
      const key = k.toLowerCase();
      const sample = v.find((x) => x && typeof x === 'object');
      const looksLikeStrike = sample && ('strikePrice' in sample || 'strike' in sample || 'StrikePrice' in sample);
      if (!looksLikeStrike) continue;
      if (key.includes('call') || key === 'ce' || key.endsWith('_ce')) out.ce = v.map(pickRow).filter((r) => r.strike > 0);
      else if (key.includes('put') || key === 'pe' || key.endsWith('_pe')) out.pe = v.map(pickRow).filter((r) => r.strike > 0);
    }
  };
  visit(data, 0);
  return out;
}

export function parseOptionChain(json) {
  const data = json?.data ?? json ?? {};
  const spot = num(data.last_price, data.spot_price, data.spotPrice, data.underlyingPrice);
  // Real Dhan v2 shape: data.oc is a MAP keyed by strike string ->
  // { ce: { security_id, last_price, oi, implied_volatility, ... }, pe: { ... } }
  const oc = data.oc || data.optionChain || data.chain;
  if (oc && typeof oc === 'object' && !Array.isArray(oc)) {
    const ce = [], pe = [];
    for (const [strikeStr, v] of Object.entries(oc)) {
      const strike = num(strikeStr, v?.strikePrice, v?.strike);
      if (!strike) continue;
      const ceRaw = v?.ce || v?.call || v?.CE;
      const peRaw = v?.pe || v?.put || v?.PE;
      if (ceRaw) { const r = pickRow(ceRaw); r.strike = strike; ce.push(r); }
      if (peRaw) { const r = pickRow(peRaw); r.strike = strike; pe.push(r); }
    }
    if (ce.length || pe.length) return { spot, ce, pe };
  }
  // Fallback: array-of-rows shapes (other SDKs / future changes)
  const { ce, pe } = findSideArrays(data);
  return { spot, ce, pe };
}

function nearestAtm(rows, spot) {
  if (!rows?.length || !spot) return null;
  return rows.reduce((best, r) => (Math.abs(r.strike - spot) < Math.abs(best.strike - spot) ? r : best));
}

function enrich(row, prevPremium) {
  if (!row) return null;
  const scanPct = prevPremium > 0 ? ((row.ltp - prevPremium) / prevPremium) * 100 : 0;
  const changePct = row.prevClose > 0 ? ((row.ltp - row.prevClose) / row.prevClose) * 100 : scanPct;
  return { ...row, changePct, scanPct };
}

/** Pure option-momentum evaluation. Testable without network. */
export function evaluateOptionMomentum({ indexKey, indexSnap, chain, prevFno = {}, config = {}, now = Date.now() }) {
  const spot = chain.spot || indexSnap?.ltp || 0;
  const ce = enrich(nearestAtm(chain.ce, spot), prevFno.ceLtp);
  const pe = enrich(nearestAtm(chain.pe, spot), prevFno.peLtp);
  const jumpPct = Number(config.fnoPremiumJumpPct || 8);
  const signals = [];
  const sig = indexSnap?.signal;
  const idxLtp = indexSnap?.ltp || spot;
  if (ce && pe) {
    if (sig === 'BREAKOUT_HIGH' && (ce.changePct >= 0 || ce.scanPct >= 1)) {
      signals.push({ code: 'OPT_CE_BREAKOUT', label: `ATM ${ce.strike} CE Momentum Up`, bias: 'BULLISH', side: 'CE', strike: ce.strike, premium: ce.ltp, detail: `${indexKey} 12PM High Breakout + CE premium ${ce.changePct.toFixed(1)}% vs prev close.` });
    }
    if (sig === 'BREAKOUT_LOW' && (pe.changePct >= 0 || pe.scanPct >= 1)) {
      signals.push({ code: 'OPT_PE_BREAKDOWN', label: `ATM ${pe.strike} PE Momentum Down`, bias: 'BEARISH', side: 'PE', strike: pe.strike, premium: pe.ltp, detail: `${indexKey} 12PM Low Breakdown + PE premium ${pe.changePct.toFixed(1)}% vs prev close.` });
    }
    if (sig === 'REVERSE_FROM_HIGH' && ce.scanPct <= -1) {
      signals.push({ code: 'OPT_CE_REVERSE', label: `CE ${ce.strike} Premium Reversal Down`, bias: 'BEARISH', side: 'CE', strike: ce.strike, premium: ce.ltp, detail: `${indexKey} touched 12PM High and reversed; CE premium falling ${ce.scanPct.toFixed(1)}% this scan.` });
    }
    if (sig === 'REVERSE_FROM_LOW' && pe.scanPct <= -1) {
      signals.push({ code: 'OPT_PE_REVERSE', label: `PE ${pe.strike} Premium Reversal Up`, bias: 'BULLISH', side: 'PE', strike: pe.strike, premium: pe.ltp, detail: `${indexKey} touched 12PM Low and bounced; PE premium falling ${pe.scanPct.toFixed(1)}% this scan.` });
    }
    if (Math.abs(ce.changePct) >= jumpPct) {
      signals.push({ code: 'OPT_FAST_CE', label: `Fast CE Move ${ce.changePct >= 0 ? 'Up' : 'Down'} ${ce.strike}`, bias: ce.changePct >= 0 ? 'BULLISH' : 'BEARISH', side: 'CE', strike: ce.strike, premium: ce.ltp, detail: `ATM CE premium ${ce.changePct >= 0 ? '+' : ''}${ce.changePct.toFixed(1)}% vs prev close (spot ${Math.round(idxLtp)}).` });
    }
    if (Math.abs(pe.changePct) >= jumpPct) {
      signals.push({ code: 'OPT_FAST_PE', label: `Fast PE Move ${pe.changePct >= 0 ? 'Up' : 'Down'} ${pe.strike}`, bias: pe.changePct >= 0 ? 'BULLISH' : 'BEARISH', side: 'PE', strike: pe.strike, premium: pe.ltp, detail: `ATM PE premium ${pe.changePct >= 0 ? '+' : ''}${pe.changePct.toFixed(1)}% vs prev close (spot ${Math.round(idxLtp)}).` });
    }
  }
  const totalCeOi = chain.ce.reduce((a, r) => a + (Number(r.oi) || 0), 0);
  const totalPeOi = chain.pe.reduce((a, r) => a + (Number(r.oi) || 0), 0);
  const pcr = totalCeOi > 0 ? Number((totalPeOi / totalCeOi).toFixed(2)) : null;

  let maxCeOiRow = null;
  for (const r of chain.ce) {
    if (!maxCeOiRow || (r.oi || 0) > (maxCeOiRow.oi || 0)) maxCeOiRow = r;
  }
  let maxPeOiRow = null;
  for (const r of chain.pe) {
    if (!maxPeOiRow || (r.oi || 0) > (maxPeOiRow.oi || 0)) maxPeOiRow = r;
  }

  // Merge strikes for chain table & Max Pain calculation
  const strikeMap = new Map();
  for (const r of chain.ce) {
    if (!r.strike) continue;
    const cur = strikeMap.get(r.strike) || { strike: r.strike, ceLtp: 0, ceOi: 0, peLtp: 0, peOi: 0 };
    cur.ceLtp = r.ltp || 0;
    cur.ceOi = r.oi || 0;
    strikeMap.set(r.strike, cur);
  }
  for (const r of chain.pe) {
    if (!r.strike) continue;
    const cur = strikeMap.get(r.strike) || { strike: r.strike, ceLtp: 0, ceOi: 0, peLtp: 0, peOi: 0 };
    cur.peLtp = r.ltp || 0;
    cur.peOi = r.oi || 0;
    strikeMap.set(r.strike, cur);
  }
  const allStrikes = [...strikeMap.values()].sort((a, b) => a.strike - b.strike);
  let maxPain = null;
  if (allStrikes.length && (totalCeOi > 0 || totalPeOi > 0)) {
    let bestLoss = Infinity;
    for (const cand of allStrikes) {
      let loss = 0;
      for (const row of allStrikes) {
        if (cand.strike > row.strike) loss += (cand.strike - row.strike) * row.ceOi;
        if (cand.strike < row.strike) loss += (row.strike - cand.strike) * row.peOi;
      }
      if (loss < bestLoss) { bestLoss = loss; maxPain = cand.strike; }
    }
  }
  const atm = ce?.strike ?? pe?.strike ?? spot;
  const strikes = allStrikes
    .sort((a, b) => Math.abs(a.strike - atm) - Math.abs(b.strike - atm))
    .slice(0, 9)
    .sort((a, b) => a.strike - b.strike);

  return {
    spot,
    atmStrike: ce?.strike ?? pe?.strike ?? null,
    ce,
    pe,
    pcr,
    totalCeOi,
    totalPeOi,
    maxCeOiStrike: maxCeOiRow?.oi > 0 ? maxCeOiRow.strike : null,
    maxPeOiStrike: maxPeOiRow?.oi > 0 ? maxPeOiRow.strike : null,
    maxPain,
    strikes,
    signals,
    updatedAt: now
  };
}

export function enabledCommodities() {
  return COMMODITIES.filter((c) => Number(c.securityId) > 0);
}

/**
 * Evaluate MCX commodities from feed[segment][String(securityId)] items.
 * Mutates state maps exactly like the index/stock loops. Returns {alerts, rows}.
 */
export function evaluateCommodities({ feed, state, config, ist, now = Date.now(), commodities }) {
  const list = commodities || enabledCommodities();
  const alerts = [];
  const rows = [];
  for (const c of list) {
    const segFeed = feed?.[c.exchangeSegment] || feed?.MCX_COMM || feed?.M || feed?.MCX;
    const item = segFeed?.[String(c.securityId)];
    if (!item) continue;
    const ltp = Number(item.last_price);
    if (!Number.isFinite(ltp) || ltp <= 0) continue;
    const ohlc = item.ohlc || {};
    const key = c.key;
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
    } else if (!range) {
      range = { high12: Number(ohlc.high || ltp), low12: Number(ohlc.low || ltp), lockedAt12Pm: true, source: 'OHLC_FALLBACK' };
      state.ranges12Pm[key] = range;
    }
    const result = evaluateInstrumentSignal({
      symbol: key,
      name: c.name,
      type: 'COMMODITY',
      indexGroup: 'COMMODITY',
      selectedIndexKey: config.selectedIndexKey,
      ltp,
      ohlc,
      high12: range?.high12,
      low12: range?.low12,
      prevState: state.detectorStates[key],
      config
    });
    state.detectorStates[key] = result.nextState;
    state.snapshots[key] = result;
    rows.push(result);
    if (result.newAlert) alerts.push(result.newAlert);
  }
  return { alerts, rows };
}

/**
 * Network scan for both local background and cloud relay. Dhan rate limit for
 * optionchain is 1 request / 3 seconds; callers throttle to ~60s via
 * state.lastOptionScanAt. Returns null on any failure (never throws).
 */
export async function scanSelectedIndexOptions({ config, indexDef, indexSnap }) {
  try {
    const broker = String(config?.broker || 'DHAN').toUpperCase();
    if (broker === 'SHOONYA') {
      const step = STEP_BY_INDEX[indexDef.key] || 50;
      const atmStrike = Math.round(Number(indexSnap?.ltp || 0) / step) * step;
      if (!atmStrike) return { error: 'Waiting for index LTP to fetch Shoonya Option Chain.' };
      const chain = await fetchShoonyaOptionChain({
        userId: config.shoonyaUserId,
        sessionToken: config.shoonyaSessionToken,
        indexKey: indexDef.key,
        atmStrike
      });
      if (!chain.ce.length && !chain.pe.length) {
        return { error: 'Shoonya Option Chain returned no CE/PE rows.' };
      }
      return { expiry: 'CURRENT', chain };
    }
    if (broker === 'MSTOCK') {
      const step = STEP_BY_INDEX[indexDef.key] || 50;
      const atmStrike = Math.round(Number(indexSnap?.ltp || 0) / step) * step;
      if (!atmStrike) return { error: 'Waiting for index LTP to fetch mStock Option Chain.' };
      const res = await fetchMstockOptionChain({
        apiType: config.mstockApiType || 'TYPEA',
        apiKey: config.mstockApiKey,
        accessToken: config.mstockAccessToken,
        indexKey: indexDef.key,
        atmStrike,
        step
      });
      if (!res?.chain?.ce?.length && !res?.chain?.pe?.length) {
        return { error: 'mStock Option Chain returned no CE/PE rows.' };
      }
      return res;
    }

    const expiriesRaw = await fetchExpiryList({
      clientId: config.clientId,
      accessToken: config.accessToken,
      underSecurityId: indexDef.securityId,
      underExchangeSegment: indexDef.exchangeSegment
    });
    const expiryList = (Array.isArray(expiriesRaw) ? expiriesRaw : expiriesRaw?.data || [])
      .map((e) => String(e).slice(0, 10))
      .filter(Boolean)
      .sort();
    if (!expiryList.length) return { error: 'No option expiries returned by Dhan for this index.' };
    const today = new Date().toISOString().slice(0, 10);
    const expiry = expiryList.find((e) => e >= today) || expiryList[0];
    const json = await fetchOptionChain({
      clientId: config.clientId,
      accessToken: config.accessToken,
      underSecurityId: indexDef.securityId,
      underExchangeSegment: indexDef.exchangeSegment,
      expiry
    });
    const chain = parseOptionChain(json);
    if (!chain.ce.length && !chain.pe.length) return { error: 'Option chain returned no CE/PE rows (response shape mismatch?) expiry=' + expiry };
    return { expiry, chain };
  } catch (e) {
    return { error: String(e?.message || e) };
  }
}
