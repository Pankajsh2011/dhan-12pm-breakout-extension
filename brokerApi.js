import {
  fetchMarketOhlc as fetchDhanOhlc,
  fetchIntradayCandles as fetchDhanIntraday,
  getIstTimeInfo
} from './dhanApi.js';
import {
  fetchMstockOhlc,
  fetchMstockIntradayCandles
} from './mstockApi.js';
import {
  fetchShoonyaOhlc,
  fetchShoonyaIntradayCandles
} from './shoonyaApi.js';

export { getIstTimeInfo };

export function getActiveBroker(config = {}) {
  const b = String(config.broker || 'DHAN').toUpperCase();
  if (b === 'MSTOCK' || b === 'SHOONYA') return b;
  return 'DHAN';
}

export function getBrokerDisplayName(config = {}) {
  const b = getActiveBroker(config);
  if (b === 'MSTOCK') return 'mStock';
  if (b === 'SHOONYA') return 'Shoonya';
  return 'DhanHQ';
}

export function hasBrokerCredentials(config = {}) {
  const b = getActiveBroker(config);
  if (b === 'MSTOCK') {
    return Boolean(config.mstockAccessToken && config.mstockAccessToken.trim());
  }
  if (b === 'SHOONYA') {
    return Boolean(
      config.shoonyaUserId && config.shoonyaUserId.trim() &&
      config.shoonyaSessionToken && config.shoonyaSessionToken.trim()
    );
  }
  return Boolean(config.accessToken && config.accessToken.trim());
}

export async function fetchMarketOhlcUnified(config, { idxIds = [], eqIds = [], segments = null, stocks = [] }) {
  const b = getActiveBroker(config);
  if (b === 'MSTOCK') {
    return fetchMstockOhlc({
      apiType: config.mstockApiType || 'TYPEB',
      apiKey: config.mstockApiKey,
      accessToken: config.mstockAccessToken,
      idxIds,
      eqIds,
      segments,
      stocks
    });
  }
  if (b === 'SHOONYA') {
    return fetchShoonyaOhlc({
      userId: config.shoonyaUserId,
      sessionToken: config.shoonyaSessionToken,
      idxIds,
      eqIds,
      segments
    });
  }
  return fetchDhanOhlc({
    clientId: config.clientId,
    accessToken: config.accessToken,
    idxIds,
    eqIds,
    segments
  });
}

export async function fetchIntradayCandlesUnified(config, {
  securityId,
  exchangeSegment,
  instrument = 'EQUITY',
  interval = '5',
  dateStr
}) {
  const b = getActiveBroker(config);
  if (b === 'MSTOCK') {
    return fetchMstockIntradayCandles({
      apiType: config.mstockApiType || 'TYPEB',
      apiKey: config.mstockApiKey,
      accessToken: config.mstockAccessToken,
      securityId,
      exchangeSegment,
      interval,
      dateStr
    });
  }
  if (b === 'SHOONYA') {
    return fetchShoonyaIntradayCandles({
      userId: config.shoonyaUserId,
      sessionToken: config.shoonyaSessionToken,
      securityId,
      exchangeSegment,
      interval,
      dateStr
    });
  }
  return fetchDhanIntraday({
    clientId: config.clientId,
    accessToken: config.accessToken,
    securityId,
    exchangeSegment,
    instrument,
    interval,
    dateStr
  });
}
