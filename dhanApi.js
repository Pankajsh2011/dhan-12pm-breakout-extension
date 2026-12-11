const DHAN_BASE = 'https://api.dhan.co/v2';

/**
 * Returns reliable IST (Asia/Kolkata) date and time breakdown.
 */
export function getIstTimeInfo(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    weekday: 'short'
  }).formatToParts(date);

  const map = {};
  for (const p of parts) map[p.type] = p.value;

  const year = map.year;
  const month = map.month;
  const day = map.day;
  const hour = parseInt(map.hour === '24' ? '0' : map.hour, 10);
  const minute = parseInt(map.minute, 10);
  const second = parseInt(map.second, 10);
  const totalMinutes = hour * 60 + minute;
  const isWeekday = !['Sat', 'Sun'].includes(map.weekday);

  return {
    dateStr: `${year}-${month}-${day}`,
    timeStr: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`,
    hour,
    minute,
    totalMinutes,
    isBefore12Pm: totalMinutes < 12 * 60,
    isAfter12Pm: totalMinutes >= 12 * 60,
    isMarketOpen: isWeekday && totalMinutes >= 9 * 60 + 15 && totalMinutes <= 15 * 60 + 30
  };
}

function buildHeaders(clientId, accessToken) {
  const headers = {
    'Content-Type': 'application/json',
    'access-token': (accessToken || '').trim()
  };
  if (clientId && clientId.trim()) {
    headers['client-id'] = clientId.trim();
  }
  return headers;
}

/**
 * Fetches live LTP + Day OHLC for multiple Indices (IDX_I) and Stocks (NSE_EQ).
 * Endpoint: POST https://api.dhan.co/v2/marketfeed/ohlc
 */
export async function fetchMarketOhlc({ clientId, accessToken, idxIds = [], eqIds = [], segments = null }) {
  if (!accessToken || !accessToken.trim()) {
    throw new Error('Dhan 24h Access Token missing. Please enter it in Settings.');
  }

  const body = {};
  if (idxIds.length > 0) body.IDX_I = idxIds.map(Number);
  if (eqIds.length > 0) body.NSE_EQ = eqIds.map(Number);
  if (segments && typeof segments === 'object') {
    for (const [seg, ids] of Object.entries(segments)) {
      if (Array.isArray(ids) && ids.length > 0) body[seg] = ids.map(Number);
    }
  }

  const res = await fetch(`${DHAN_BASE}/marketfeed/ohlc`, {
    method: 'POST',
    headers: buildHeaders(clientId, accessToken),
    body: JSON.stringify(body)
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.status === 'failed') {
    const msg = json.errorMessage || json.message || `Dhan API Error (${res.status})`;
    throw new Error(msg);
  }

  return json.data || {};
}

/**
 * Fetches 5-min intraday candles from 09:15 IST up to 12:00 PM IST for a single instrument
 * so that 12:00 PM High & Low are exact even if the extension is opened after 12:00 PM.
 * Endpoint: POST https://api.dhan.co/v2/charts/intraday
 */
export async function fetchIntradayCandles({
  clientId,
  accessToken,
  securityId,
  exchangeSegment,
  instrument = 'EQUITY',
  interval = '5',
  dateStr
}) {
  if (!accessToken || !accessToken.trim()) {
    throw new Error('Dhan 24h Access Token missing.');
  }

  const payload = {
    securityId: String(securityId),
    exchangeSegment,
    instrument,
    interval: String(interval),
    oi: false,
    fromDate: dateStr,
    toDate: dateStr
  };

  const res = await fetch(`${DHAN_BASE}/charts/intraday`, {
    method: 'POST',
    headers: buildHeaders(clientId, accessToken),
    body: JSON.stringify(payload)
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.status === 'failed') {
    const msg = json.errorMessage || json.message || `Intraday API Error (${res.status})`;
    throw new Error(msg);
  }

  const opens = json.open || [];
  const highs = json.high || [];
  const lows = json.low || [];
  const closes = json.close || [];
  const volumes = json.volume || [];
  const timestamps = json.timestamp || [];

  const candles = [];
  let high12 = -Infinity;
  let low12 = Infinity;
  let candleCount12 = 0;

  for (let i = 0; i < timestamps.length; i++) {
    const c = {
      open: Number(opens[i]),
      high: Number(highs[i]),
      low: Number(lows[i]),
      close: Number(closes[i]),
      volume: Number(volumes[i] || 0),
      timestamp: Number(timestamps[i])
    };
    candles.push(c);

    const dt = new Date(c.timestamp * 1000);
    const ist = getIstTimeInfo(dt);
    if (ist.dateStr === dateStr && ist.totalMinutes >= 9 * 60 + 15 && ist.totalMinutes < 12 * 60) {
      if (Number.isFinite(c.high) && c.high > high12) high12 = c.high;
      if (Number.isFinite(c.low) && c.low < low12) low12 = c.low;
      candleCount12++;
    }
  }

  return {
    candles,
    range12: candleCount12 > 0 && Number.isFinite(high12) && Number.isFinite(low12)
      ? { high12, low12, candleCount: candleCount12 }
      : null
  };
}

export async function fetch12PmRangeFromIntraday(params) {
  const data = await fetchIntradayCandles(params);
  return data.range12;
}

/**
 * Option chain expiry list for an underlying index.
 * Endpoint: POST https://api.dhan.co/v2/optionchain/expirylist
 * Rate limit: 1 request / 3 seconds (shared with optionchain).
 */
export async function fetchExpiryList({ clientId, accessToken, underSecurityId, underExchangeSegment }) {
  if (!accessToken || !accessToken.trim()) {
    throw new Error('Dhan 24h Access Token missing.');
  }
  const res = await fetch(`${DHAN_BASE}/optionchain/expirylist`, {
    method: 'POST',
    headers: buildHeaders(clientId, accessToken),
    body: JSON.stringify({
      UnderlyingScrip: Number(underSecurityId),
      UnderlyingSeg: String(underExchangeSegment)
    })
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.status === 'failure' || json.status === 'failed') {
    throw new Error(json.errorMessage || json.message || `Expiry List API Error (${res.status})`);
  }
  return json.data ?? json;
}

/**
 * Real-time option chain (OI, Greeks, LTP, IV) for one expiry.
 * Endpoint: POST https://api.dhan.co/v2/optionchain
 * Payload fields are PascalCase per Dhan API.
 */
export async function fetchOptionChain({ clientId, accessToken, underSecurityId, underExchangeSegment, expiry }) {
  if (!accessToken || !accessToken.trim()) {
    throw new Error('Dhan 24h Access Token missing.');
  }
  const res = await fetch(`${DHAN_BASE}/optionchain`, {
    method: 'POST',
    headers: buildHeaders(clientId, accessToken),
    body: JSON.stringify({
      UnderlyingScrip: Number(underSecurityId),
      UnderlyingSeg: String(underExchangeSegment),
      Expiry: String(expiry)
    })
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.status === 'failure' || json.status === 'failed') {
    throw new Error(json.errorMessage || json.message || `Option Chain API Error (${res.status})`);
  }
  return json;
}
