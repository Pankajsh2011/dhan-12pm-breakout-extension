import { getIstTimeInfo } from './dhanApi.js';

const MSTOCK_BASE = 'https://api.mstock.trade/openapi';

// Map Dhan index securityIds to NSE/BSE exchange tokens & Type A symbols (no-space + aliases)
const INDEX_MAP = {
  13: { exch: 'NSE', token: '26000', typeASymbol: 'NIFTY50', aliases: ['NSE:NIFTY50', 'NSE:NIFTY 50'] },
  25: { exch: 'NSE', token: '26009', typeASymbol: 'NIFTYBANK', aliases: ['NSE:NIFTYBANK', 'NSE:NIFTY BANK', 'NSE:BANKNIFTY'] },
  27: { exch: 'NSE', token: '26037', typeASymbol: 'NIFTYFINSERVICE', aliases: ['NSE:NIFTYFINSERVICE', 'NSE:NIFTY FIN SERVICE', 'NSE:FINNIFTY'] },
  442: { exch: 'NSE', token: '26074', typeASymbol: 'NIFTYMIDSELECT', aliases: ['NSE:NIFTYMIDSELECT', 'NSE:NIFTY MID SELECT', 'NSE:MIDCPNIFTY'] },
  51: { exch: 'BSE', token: '1', typeASymbol: 'SENSEX', aliases: ['BSE:SENSEX'] }
};

function buildMstockHeaders({ apiType, apiKey, accessToken }) {
  const key = (apiKey || '').trim();
  const tok = (accessToken || '').trim();
  const headers = {
    'Content-Type': 'application/json',
    'X-Mirae-Version': '1'
  };
  if (apiType === 'TYPEA') {
    headers['Authorization'] = `token ${key}:${tok}`;
  } else {
    headers['Authorization'] = `Bearer ${tok}`;
    if (key) headers['X-PrivateKey'] = key;
  }
  return headers;
}

function resampleTo25Min(candles) {
  if (!Array.isArray(candles) || !candles.length) return [];
  const buckets = new Map();
  for (const c of candles) {
    const ist = getIstTimeInfo(new Date(c.timestamp * 1000));
    const idx = Math.floor((ist.totalMinutes - (9 * 60 + 15)) / 25);
    const key = `${ist.dateStr}#${idx}`;
    const cur = buckets.get(key);
    if (!cur) {
      buckets.set(key, { ...c });
    } else {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.volume = (cur.volume || 0) + (c.volume || 0);
    }
  }
  return [...buckets.values()].sort((a, b) => a.timestamp - b.timestamp);
}

function mapIntervalToMstock(interval) {
  const s = String(interval || '25');
  const map = {
    '1': 'ONE_MINUTE',
    '3': 'THREE_MINUTE',
    '5': 'FIVE_MINUTE',
    '10': 'TEN_MINUTE',
    '15': 'FIFTEEN_MINUTE',
    '25': 'FIVE_MINUTE',
    '30': 'THIRTY_MINUTE',
    '60': 'ONE_HOUR'
  };
  return map[s] || 'FIVE_MINUTE';
}

function mapTypeAInterval(interval) {
  const s = String(interval || '25');
  const map = {
    '1': 'minute',
    '3': '3minute',
    '5': '5minute',
    '10': '10minute',
    '15': '15minute',
    '25': '5minute',
    '30': '30minute',
    '60': '60minute'
  };
  return map[s] || '5minute';
}

function normalizeOhlcItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ohlcSrc = raw.ohlc || raw;
  const ltp = Number(raw.last_price ?? raw.ltp ?? raw.lp ?? ohlcSrc.close ?? 0);
  const open = Number(ohlcSrc.open ?? raw.open ?? ltp);
  const high = Number(ohlcSrc.high ?? raw.high ?? ltp);
  const low = Number(ohlcSrc.low ?? raw.low ?? ltp);
  const close = Number(ohlcSrc.close ?? raw.close ?? raw.prev_close ?? ltp);
  if (!Number.isFinite(ltp) || ltp <= 0) return null;
  return {
    last_price: ltp,
    ohlc: { open, high, low, close }
  };
}

/**
 * Fetches live LTP + Day OHLC from mStock (Type B or Type A) and normalizes
 * to Dhan's feed structure: { IDX_I: {...}, NSE_EQ: {...}, MCX_COMM: {...} }.
 */
export async function fetchMstockOhlc({
  apiType = 'TYPEB',
  apiKey,
  accessToken,
  idxIds = [],
  eqIds = [],
  segments = null,
  stocks = []
}) {
  if (!accessToken || !accessToken.trim()) {
    throw new Error('mStock Access Token / JWT missing. Please enter it in Settings.');
  }

  const out = { IDX_I: {}, NSE_EQ: {}, MCX_COMM: {} };
  const headers = buildMstockHeaders({ apiType, apiKey, accessToken });

  if (apiType === 'TYPEA') {
    const queryPairs = [];
    const keyToTarget = new Map();

    for (const id of idxIds) {
      const m = INDEX_MAP[Number(id)];
      if (!m) continue;
      for (const alias of (m.aliases || [`${m.exch}:${m.typeASymbol}`])) {
        queryPairs.push(alias);
        keyToTarget.set(alias, { seg: 'IDX_I', id: String(id) });
      }
    }

    const stockById = new Map(stocks.map((s) => [String(s.securityId), s]));
    const idxTokenToTarget = new Map();
    const eqTokenToTarget = new Map();
    for (const id of idxIds) {
      const m = INDEX_MAP[Number(id)];
      if (m) idxTokenToTarget.set(String(m.token), { seg: 'IDX_I', id: String(id) });
    }
    for (const id of eqIds) {
      const st = stockById.get(String(id));
      if (!st) continue;
      const qKey = `NSE:${st.symbol}-EQ`;
      queryPairs.push(qKey);
      keyToTarget.set(qKey, { seg: 'NSE_EQ', id: String(id) });
      keyToTarget.set(`NSE:${st.symbol}`, { seg: 'NSE_EQ', id: String(id) });
      eqTokenToTarget.set(String(id), { seg: 'NSE_EQ', id: String(id) });
    }

    if (queryPairs.length === 0) return out;

    const BATCH = 40;
    const chunks = [];
    for (let i = 0; i < queryPairs.length; i += BATCH) {
      chunks.push(queryPairs.slice(i, i + BATCH));
    }
    let lastSampleKeys = 'none';
    const responses = await Promise.allSettled(
      chunks.map(async (chunk) => {
        const qs = chunk.map((p) => `i=${encodeURIComponent(p)}`).join('&');
        const res = await fetch(`${MSTOCK_BASE}/typea/instruments/quote/ohlc?${qs}`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(10000)
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json.status === 'error' || json.status === false) {
          throw new Error(json.message || json.error || `mStock Type A API Error (${res.status})`);
        }
        return json.data || {};
      })
    );

    let firstErr = null;
    for (const r of responses) {
      if (r.status !== 'fulfilled') {
        if (!firstErr) firstErr = r.reason;
        continue;
      }
      const data = r.value;
      const ks = Object.keys(data);
      if (ks.length) lastSampleKeys = ks.slice(0, 5).join(', ');
      for (const [k, raw] of Object.entries(data)) {
        const tokStr = raw?.instrument_token != null ? String(raw.instrument_token) : null;
        const target =
          keyToTarget.get(k) ||
          keyToTarget.get(k.replace(/-EQ$/, '')) ||
          (tokStr ? (idxTokenToTarget.get(tokStr) || eqTokenToTarget.get(tokStr)) : null);
        const norm = normalizeOhlcItem(raw);
        if (target && norm) out[target.seg][target.id] = norm;
      }
    }
    if (Object.keys(out.IDX_I).length === 0 && Object.keys(out.NSE_EQ).length === 0) {
      if (firstErr) throw firstErr;
      throw new Error(`mStock Type A returned no matching quotes (keys: ${lastSampleKeys}). Check API Type (A/B) or Token.`);
    }
    return out;
  }

  // TYPE B
  const exchangeTokens = {};
  const reverseLookup = new Map(); // `${exch}:${token}` -> { seg, id }

  for (const id of idxIds) {
    const m = INDEX_MAP[Number(id)];
    if (!m) continue;
    (exchangeTokens[m.exch] ||= []).push(m.token);
    reverseLookup.set(`${m.exch}:${m.token}`, { seg: 'IDX_I', id: String(id) });
  }

  for (const id of eqIds) {
    const tok = String(id);
    (exchangeTokens.NSE ||= []).push(tok);
    reverseLookup.set(`NSE:${tok}`, { seg: 'NSE_EQ', id: tok });
  }

  if (segments && typeof segments === 'object') {
    for (const [seg, ids] of Object.entries(segments)) {
      if (!Array.isArray(ids) || !ids.length) continue;
      const exch = seg === 'MCX_COMM' ? 'MCX' : seg === 'NSE_EQ' ? 'NSE' : seg;
      for (const id of ids) {
        const tok = String(id);
        (exchangeTokens[exch] ||= []).push(tok);
        reverseLookup.set(`${exch}:${tok}`, { seg, id: tok });
      }
    }
  }

  if (Object.keys(exchangeTokens).length === 0) return out;

  const res = await fetch(`${MSTOCK_BASE}/typeb/instruments/quote`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      mode: 'OHLC',
      exchangeTokens
    })
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.status === false || json.status === 'error') {
    throw new Error(json.message || json.error || `mStock Type B API Error (${res.status})`);
  }

  const fetched = json.data?.fetched || json.data || [];
  if (Array.isArray(fetched)) {
    for (const item of fetched) {
      const exch = item.exchange || 'NSE';
      const tok = String(item.symbolToken || item.symboltoken || item.token || '');
      const target = reverseLookup.get(`${exch}:${tok}`);
      const norm = normalizeOhlcItem(item);
      if (target && norm) {
        (out[target.seg] ||= {})[target.id] = norm;
      }
    }
  } else if (fetched && typeof fetched === 'object') {
    for (const [k, item] of Object.entries(fetched)) {
      const target = reverseLookup.get(k);
      const norm = normalizeOhlcItem(item);
      if (target && norm) {
        (out[target.seg] ||= {})[target.id] = norm;
      }
    }
  }

  return out;
}

/**
 * Fetches intraday candles from mStock and computes 09:15-12:00 IST range.
 */
export async function fetchMstockIntradayCandles({
  apiType = 'TYPEB',
  apiKey,
  accessToken,
  securityId,
  exchangeSegment,
  interval = '5',
  dateStr
}) {
  if (!accessToken || !accessToken.trim()) {
    throw new Error('mStock Access Token / JWT missing.');
  }

  const headers = buildMstockHeaders({ apiType, apiKey, accessToken });
  let exch = exchangeSegment === 'MCX_COMM' ? 'MCX' : 'NSE';
  let token = String(securityId);

  if (exchangeSegment === 'IDX_I' && INDEX_MAP[Number(securityId)]) {
    exch = INDEX_MAP[Number(securityId)].exch;
    token = INDEX_MAP[Number(securityId)].token;
  }

  let json;
  if (apiType === 'TYPEA') {
    const iv = mapTypeAInterval(interval);
    const fromDt = new Date(`${dateStr}T09:15:00+05:30`);
    fromDt.setDate(fromDt.getDate() - 4);
    const fromDateStr = getIstTimeInfo(fromDt).dateStr;
    const fromParam = encodeURIComponent(`${fromDateStr} 09:15:00`);
    const toParam = encodeURIComponent(`${dateStr} 15:30:00`);
    const url = `${MSTOCK_BASE}/typea/instruments/historical/${encodeURIComponent(exch)}/${encodeURIComponent(token)}/${encodeURIComponent(iv)}?from=${fromParam}&to=${toParam}`;
    const res = await fetch(url, { method: 'GET', headers });
    json = await res.json().catch(() => ({}));
    if (!res.ok || json.status === 'error' || json.status === false) {
      throw new Error(json.message || `mStock Intraday Error (${res.status})`);
    }
  } else {
    const iv = mapIntervalToMstock(interval);
    const res = await fetch(`${MSTOCK_BASE}/typeb/instruments/intraday`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        exchange: exch,
        symboltoken: token,
        interval: iv
      })
    });
    json = await res.json().catch(() => ({}));
    if (!res.ok || json.status === false || json.status === 'error') {
      throw new Error(json.message || `mStock Intraday Error (${res.status})`);
    }
  }

  const rawCandles = json.data?.candles || json.candles || (Array.isArray(json.data) ? json.data : []);
  const candles = [];
  let high12 = -Infinity;
  let low12 = Infinity;
  let candleCount12 = 0;

  const parseMstockTs = (rawTs) => {
    if (typeof rawTs === 'number') return rawTs > 1e12 ? Math.floor(rawTs / 1000) : rawTs;
    const s = String(rawTs || '').trim();
    if (!s) return NaN;
    const hasTz = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
    const iso = hasTz ? s : s.replace(' ', 'T') + '+05:30';
    return Math.floor(new Date(iso).getTime() / 1000);
  };

  for (const row of rawCandles) {
    let ts, open, high, low, close, volume;
    if (Array.isArray(row)) {
      ts = parseMstockTs(row[0]);
      open = Number(row[1]);
      high = Number(row[2]);
      low = Number(row[3]);
      close = Number(row[4]);
      volume = Number(row[5] || 0);
    } else if (row && typeof row === 'object') {
      ts = parseMstockTs(row.timestamp ?? row.time ?? row.date);
      open = Number(row.open);
      high = Number(row.high);
      low = Number(row.low);
      close = Number(row.close);
      volume = Number(row.volume || 0);
    } else {
      continue;
    }

    if (!Number.isFinite(ts) || !Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      continue;
    }

    candles.push({ open, high, low, close, volume, timestamp: ts });

    const ist = getIstTimeInfo(new Date(ts * 1000));
    if (ist.dateStr === dateStr && ist.totalMinutes >= 9 * 60 + 15 && ist.totalMinutes < 12 * 60) {
      if (high > high12) high12 = high;
      if (low < low12) low12 = low;
      candleCount12++;
    }
  }

  candles.sort((a, b) => a.timestamp - b.timestamp);
  const finalCandles = String(interval) === '25' ? resampleTo25Min(candles) : candles;

  return {
    candles: finalCandles,
    range12: candleCount12 > 0 && Number.isFinite(high12) && Number.isFinite(low12)
      ? { high12, low12, candleCount: candleCount12 }
      : null
  };
}

/**
 * Generates mStock Type A access_token using Client ID, Password, and Google Auth TOTP (or OTP).
 * 1) POST /openapi/typea/connect/login (username, password)
 * 2) POST /openapi/typea/session/verifytotp (api_key, totp) -> fallback to /session/token if needed
 */
export async function generateMstockTypeAToken({ apiKey, username, password, totp }) {
  const key = (apiKey || '').trim();
  const user = (username || '').trim();
  const pass = password || '';
  const code = (totp || '').trim();

  if (!key) throw new Error('mStock API Key is required.');
  if (!user || !pass) throw new Error('mStock Client Code / User ID and Password are required.');
  if (!code) throw new Error('6-digit Google Authenticator TOTP / OTP is required.');

  const formHeaders = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'X-Mirae-Version': '1'
  };

  // Step 1: Login
  const loginRes = await fetch(`${MSTOCK_BASE}/typea/connect/login`, {
    method: 'POST',
    headers: formHeaders,
    body: new URLSearchParams({ username: user, password: pass }).toString()
  });
  const loginJson = await loginRes.json().catch(() => ({}));
  if (!loginRes.ok || loginJson.status === 'error' || loginJson.status === false) {
    throw new Error(loginJson.message || loginJson.error || `mStock Login Error (${loginRes.status})`);
  }

  // Step 2: Verify TOTP
  const totpRes = await fetch(`${MSTOCK_BASE}/typea/session/verifytotp`, {
    method: 'POST',
    headers: formHeaders,
    body: new URLSearchParams({ api_key: key, totp: code }).toString()
  });
  const totpJson = await totpRes.json().catch(() => ({}));
  const tokFromTotp = totpJson?.data?.access_token || totpJson?.access_token;
  if (totpRes.ok && tokFromTotp) {
    return tokFromTotp;
  }

  // Fallback: session/token with request_token = code (for OTP / request_token flow)
  const reqToken = totpJson?.data?.request_token || code;
  const sessRes = await fetch(`${MSTOCK_BASE}/typea/session/token`, {
    method: 'POST',
    headers: formHeaders,
    body: new URLSearchParams({ api_key: key, request_token: reqToken, checksum: 'W' }).toString()
  });
  const sessJson = await sessRes.json().catch(() => ({}));
  const tokFromSess = sessJson?.data?.access_token || sessJson?.access_token;
  if (!sessRes.ok || !tokFromSess) {
    throw new Error(
      sessJson?.message || totpJson?.message || sessJson?.error || `mStock Token Generation Failed (${sessRes.status})`
    );
  }
  return tokFromSess;
}

const OPTION_UNDERLYINGS = new Set(['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX']);
let cachedOptionMaster = { dateStr: '', byUnderlying: null, lotSizes: {} };

export function getCachedMstockLotSizes() {
  return cachedOptionMaster.lotSizes || {};
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

async function getMstockOptionContracts({ apiType, apiKey, accessToken, todayStr }) {
  if (cachedOptionMaster.dateStr === todayStr && cachedOptionMaster.byUnderlying) {
    return cachedOptionMaster.byUnderlying;
  }

  const headers = buildMstockHeaders({ apiType, apiKey, accessToken });
  const res = await fetch(`${MSTOCK_BASE}/typea/instruments/scriptmaster`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) {
    throw new Error(`mStock ScriptMaster Error (${res.status})`);
  }

  const csv = await res.text();
  const lines = csv.split(/\r?\n/);
  if (lines.length < 2) {
    throw new Error('mStock ScriptMaster returned empty CSV.');
  }

  const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const idxToken = header.indexOf('instrument_token');
  const idxSym = header.indexOf('tradingsymbol');
  const idxName = header.indexOf('name');
  const idxExpiry = header.indexOf('expiry');
  const idxStrike = header.indexOf('strike');
  const idxType = header.indexOf('instrument_type');
  const idxExch = header.indexOf('exchange');
  const idxLot = header.indexOf('lot_size');

  const byUnderlying = { NIFTY: [], BANKNIFTY: [], FINNIFTY: [], MIDCPNIFTY: [], SENSEX: [] };
  const lotSizes = {};

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || (!line.includes('NFO') && !line.includes('BFO'))) continue;
    const isOpt = line.includes('CE') || line.includes('PE');
    const isFut = line.includes('FUT');
    if (!isOpt && !isFut) continue;
    const cols = line.includes('"') ? parseCsvLine(line) : line.split(',').map((s) => s.trim());
    const optType = (cols[idxType] || '').toUpperCase();
    const exch = (cols[idxExch] || '').toUpperCase();
    if (exch !== 'NFO' && exch !== 'BFO') continue;

    const name = (cols[idxName] || '').toUpperCase();
    const lotSize = idxLot >= 0 ? Number(cols[idxLot] || 0) : 0;
    if (name && lotSize > 0 && !lotSizes[name]) {
      lotSizes[name] = lotSize;
    }

    if (optType !== 'CE' && optType !== 'PE') continue;
    if (!OPTION_UNDERLYINGS.has(name)) continue;

    const expiry = (cols[idxExpiry] || '').slice(0, 10);
    if (!expiry || expiry < todayStr) continue;

    const strike = Number(cols[idxStrike]);
    const tradingsymbol = cols[idxSym] || '';
    const token = cols[idxToken] || '';
    if (!Number.isFinite(strike) || !tradingsymbol) continue;

    byUnderlying[name].push({
      token,
      tradingsymbol,
      expiry,
      strike,
      optType,
      exch,
      lotSize
    });
  }

  cachedOptionMaster = { dateStr: todayStr, byUnderlying, lotSizes };
  return byUnderlying;
}

/**
 * Fetches ATM ± 5 strikes Option Chain for an index on mStock using ScriptMaster + Quote API.
 */
export async function fetchMstockOptionChain({
  apiType = 'TYPEA',
  apiKey,
  accessToken,
  indexKey,
  atmStrike,
  step = 50
}) {
  if (!accessToken || !accessToken.trim()) {
    throw new Error('mStock Access Token missing.');
  }
  const todayStr = getIstTimeInfo().dateStr;
  const master = await getMstockOptionContracts({ apiType, apiKey, accessToken, todayStr });
  const list = master[indexKey] || [];
  if (!list.length) {
    throw new Error(`No active mStock option contracts found for ${indexKey}.`);
  }

  const expiries = [...new Set(list.map((c) => c.expiry))].sort();
  const expiry = expiries[0];
  const minStrike = atmStrike - 4 * step;
  const maxStrike = atmStrike + 4 * step;

  const selected = list.filter(
    (c) => c.expiry === expiry && c.strike >= minStrike && c.strike <= maxStrike
  );
  if (!selected.length) {
    throw new Error(`No strikes near ${atmStrike} for ${indexKey} (${expiry}).`);
  }

  const headers = buildMstockHeaders({ apiType, apiKey, accessToken });
  const ce = [];
  const pe = [];

  if (apiType === 'TYPEB') {
    const exchangeTokens = {};
    const byTok = new Map();
    for (const c of selected) {
      (exchangeTokens[c.exch] ||= []).push(c.token);
      byTok.set(`${c.exch}:${c.token}`, c);
    }
    const res = await fetch(`${MSTOCK_BASE}/typeb/instruments/quote`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'FULL', exchangeTokens })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.status === false || json.status === 'error') {
      throw new Error(json.message || `mStock Option Quote Error (${res.status})`);
    }
    const fetched = json.data?.fetched || json.data || [];
    for (const item of (Array.isArray(fetched) ? fetched : Object.values(fetched))) {
      const exch = item.exchange || 'NFO';
      const tok = String(item.symbolToken || item.symboltoken || item.token || '');
      const meta = byTok.get(`${exch}:${tok}`);
      if (!meta) continue;
      const row = {
        strike: meta.strike,
        ltp: Number(item.ltp ?? item.last_price ?? 0),
        oi: Number(item.opnInterest ?? item.oi ?? 0),
        volume: Number(item.tradeVolume ?? item.volume ?? 0),
        iv: 0,
        delta: 0,
        prevClose: Number(item.close ?? item.ohlc?.close ?? 0)
      };
      if (meta.optType === 'CE') ce.push(row);
      else pe.push(row);
    }
    return { expiry, lotSize: cachedOptionMaster.lotSizes?.[indexKey] || 0, chain: { ce, pe } };
  }

  // TYPE A: GET /typea/instruments/quote (falls back to /quote/ohlc)
  const qs = selected.map((c) => `i=${encodeURIComponent(`${c.exch}:${c.tradingsymbol}`)}`).join('&');
  let res = await fetch(`${MSTOCK_BASE}/typea/instruments/quote?${qs}`, { method: 'GET', headers });
  let json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.data) {
    res = await fetch(`${MSTOCK_BASE}/typea/instruments/quote/ohlc?${qs}`, { method: 'GET', headers });
    json = await res.json().catch(() => ({}));
  }
  if (!res.ok || json.status === 'error' || json.status === false) {
    throw new Error(json.message || json.error || `mStock Option Quote Error (${res.status})`);
  }

  const data = json.data || {};
  const byKey = new Map(selected.map((c) => [`${c.exch}:${c.tradingsymbol}`, c]));
  for (const [k, raw] of Object.entries(data)) {
    const meta = byKey.get(k);
    if (!meta || !raw) continue;
    const row = {
      strike: meta.strike,
      ltp: Number(raw.last_price ?? raw.ltp ?? 0),
      oi: Number(raw.oi ?? 0),
      volume: Number(raw.volume ?? 0),
      iv: 0,
      delta: 0,
      prevClose: Number(raw.ohlc?.close ?? raw.close ?? 0)
    };
    if (meta.optType === 'CE') ce.push(row);
    else pe.push(row);
  }

  return { expiry, lotSize: cachedOptionMaster.lotSizes?.[indexKey] || 0, chain: { ce, pe } };
}
