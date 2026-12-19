import { getIstTimeInfo } from './dhanApi.js';

const SHOONYA_BASE = 'https://api.shoonya.com/NorenWClientTP';

// Map Dhan index securityIds to Shoonya exchange + token
const INDEX_MAP = {
  13: { exch: 'NSE', token: '26000', tsym: 'NIFTY' },
  25: { exch: 'NSE', token: '26009', tsym: 'BANKNIFTY' },
  27: { exch: 'NSE', token: '26037', tsym: 'FINNIFTY' },
  442: { exch: 'NSE', token: '26074', tsym: 'MIDCPNIFTY' },
  51: { exch: 'BSE', token: '1', tsym: 'SENSEX' }
};

async function shoonyaPost(endpoint, payload, sessionToken) {
  const jData = JSON.stringify(payload);
  const body = `jData=${encodeURIComponent(jData)}&jKey=${encodeURIComponent((sessionToken || '').trim())}`;
  const res = await fetch(`${SHOONYA_BASE}/${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.emsg || `Shoonya API Error (${res.status})`);
  }
  if (json && json.stat === 'Not_Ok') {
    throw new Error(json.emsg || 'Shoonya API returned Not_Ok');
  }
  return json;
}

function normalizeShoonyaQuote(q) {
  if (!q || q.stat === 'Not_Ok') return null;
  const ltp = Number(q.lp ?? q.c ?? 0);
  if (!Number.isFinite(ltp) || ltp <= 0) return null;
  const open = Number(q.o ?? ltp);
  const high = Number(q.h ?? ltp);
  const low = Number(q.l ?? ltp);
  const close = Number(q.c ?? ltp);
  return {
    last_price: ltp,
    ohlc: { open, high, low, close }
  };
}

/**
 * Fetches live quotes from Shoonya (GetQuotes) in controlled parallel batches
 * and normalizes to Dhan's feed structure: { IDX_I: {...}, NSE_EQ: {...}, MCX_COMM: {...} }.
 */
export async function fetchShoonyaOhlc({
  userId,
  sessionToken,
  idxIds = [],
  eqIds = [],
  segments = null
}) {
  const uid = (userId || '').trim();
  const jKey = (sessionToken || '').trim();
  if (!uid || !jKey) {
    throw new Error('Shoonya User ID or Session Token (jKey) missing. Please enter it in Settings.');
  }

  const tasks = [];
  for (const id of idxIds) {
    const m = INDEX_MAP[Number(id)];
    if (!m) continue;
    tasks.push({ seg: 'IDX_I', id: String(id), exch: m.exch, token: m.token });
  }
  for (const id of eqIds) {
    tasks.push({ seg: 'NSE_EQ', id: String(id), exch: 'NSE', token: String(id) });
  }
  if (segments && typeof segments === 'object') {
    for (const [seg, ids] of Object.entries(segments)) {
      if (!Array.isArray(ids)) continue;
      const exch = seg === 'MCX_COMM' ? 'MCX' : seg === 'NSE_EQ' ? 'NSE' : seg;
      for (const id of ids) {
        tasks.push({ seg, id: String(id), exch, token: String(id) });
      }
    }
  }

  const out = { IDX_I: {}, NSE_EQ: {}, MCX_COMM: {} };
  const BATCH_SIZE = 6;
  let firstAuthError = null;
  let successCount = 0;

  for (let i = 0; i < tasks.length; i += BATCH_SIZE) {
    const chunk = tasks.slice(i, i + BATCH_SIZE);
    const results = await Promise.allSettled(
      chunk.map(async (t) => {
        const q = await shoonyaPost('GetQuotes', { uid, exch: t.exch, token: t.token }, jKey);
        return { t, q };
      })
    );
    for (const r of results) {
      if (r.status === 'fulfilled') {
        const norm = normalizeShoonyaQuote(r.value.q);
        if (norm) {
          (out[r.value.t.seg] ||= {})[r.value.t.id] = norm;
          successCount++;
        }
      } else if (!firstAuthError) {
        firstAuthError = r.reason;
      }
    }
  }

  if (successCount === 0 && firstAuthError) {
    throw firstAuthError;
  }

  return out;
}

/**
 * Fetches intraday candles from Shoonya TPSeries and computes 09:15-12:00 IST range.
 */
export async function fetchShoonyaIntradayCandles({
  userId,
  sessionToken,
  securityId,
  exchangeSegment,
  interval = '5',
  dateStr
}) {
  const uid = (userId || '').trim();
  const jKey = (sessionToken || '').trim();
  if (!uid || !jKey) {
    throw new Error('Shoonya User ID or Session Token (jKey) missing.');
  }

  let exch = exchangeSegment === 'MCX_COMM' ? 'MCX' : 'NSE';
  let token = String(securityId);
  if (exchangeSegment === 'IDX_I' && INDEX_MAP[Number(securityId)]) {
    exch = INDEX_MAP[Number(securityId)].exch;
    token = INDEX_MAP[Number(securityId)].token;
  }

  const startEpoch = Math.floor(new Date(`${dateStr}T09:00:00+05:30`).getTime() / 1000);
  const endEpoch = Math.floor(new Date(`${dateStr}T15:35:00+05:30`).getTime() / 1000);
  const intrv = String(interval === '25' ? '5' : (interval || '5'));

  const raw = await shoonyaPost('TPSeries', {
    uid,
    exch,
    token,
    st: String(startEpoch),
    et: String(endEpoch),
    intrv
  }, jKey);

  const rows = Array.isArray(raw) ? raw : [];
  // Shoonya returns newest-first; sort ascending by ssboe
  rows.sort((a, b) => Number(a.ssboe || 0) - Number(b.ssboe || 0));

  const candles = [];
  let high12 = -Infinity;
  let low12 = Infinity;
  let candleCount12 = 0;

  for (const r of rows) {
    const ts = Number(r.ssboe || 0);
    const open = Number(r.into);
    const high = Number(r.inth);
    const low = Number(r.intl);
    const close = Number(r.intc);
    const volume = Number(r.intv || 0);
    if (!Number.isFinite(ts) || ts <= 0 || !Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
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

  let finalCandles = candles;
  if (String(interval) === '25') {
    const buckets = new Map();
    for (const c of candles) {
      const ist = getIstTimeInfo(new Date(c.timestamp * 1000));
      const idx = Math.floor((ist.totalMinutes - (9 * 60 + 15)) / 25);
      const key = `${ist.dateStr}#${idx}`;
      const cur = buckets.get(key);
      if (!cur) buckets.set(key, { ...c });
      else {
        cur.high = Math.max(cur.high, c.high);
        cur.low = Math.min(cur.low, c.low);
        cur.close = c.close;
        cur.volume = (cur.volume || 0) + (c.volume || 0);
      }
    }
    finalCandles = [...buckets.values()].sort((a, b) => a.timestamp - b.timestamp);
  }

  return {
    candles: finalCandles,
    range12: candleCount12 > 0 && Number.isFinite(high12) && Number.isFinite(low12)
      ? { high12, low12, candleCount: candleCount12 }
      : null
  };
}

/**
 * Fetches Shoonya Option Chain around ATM strike for an index.
 */
export async function fetchShoonyaOptionChain({ userId, sessionToken, indexKey, atmStrike }) {
  const uid = (userId || '').trim();
  const jKey = (sessionToken || '').trim();
  if (!uid || !jKey) {
    throw new Error('Shoonya User ID or Session Token missing.');
  }

  const exch = indexKey === 'SENSEX' ? 'BFO' : 'NFO';
  const res = await shoonyaPost('GetOptionChain', {
    uid,
    exch,
    tsym: indexKey,
    strprc: String(atmStrike),
    cnt: '5'
  }, jKey);

  const values = Array.isArray(res?.values) ? res.values : (Array.isArray(res) ? res : []);
  const ce = [];
  const pe = [];

  for (const item of values) {
    const row = {
      strike: Number(item.strprc || 0),
      ltp: Number(item.lp || 0),
      oi: Number(item.oi || 0),
      volume: Number(item.v || 0),
      iv: Number(item.iv || 0),
      delta: 0,
      prevClose: Number(item.c || 0)
    };
    if (String(item.optt || '').toUpperCase() === 'CE') ce.push(row);
    else if (String(item.optt || '').toUpperCase() === 'PE') pe.push(row);
  }

  return { ce, pe };
}
