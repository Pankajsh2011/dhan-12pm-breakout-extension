/**
 * Evaluates a single instrument (Index or Stock) against its 12:00 PM Day High (H12) and Day Low (L12).
 * Detects:
 *  - BREAKOUT_HIGH: Price decisively breaks above H12 + breakoutBufferPct
 *  - BREAKOUT_LOW: Price decisively breaks below L12 - breakoutBufferPct
 *  - REVERSE_FROM_HIGH: Price touched/entered H12 zone (or poked slightly above) and reversed down
 *  - REVERSE_FROM_LOW: Price touched/entered L12 zone (or dipped slightly below) and bounced up
 *  - TOUCH_HIGH / TOUCH_LOW: Price is currently testing the 12 PM High/Low zone
 */
export function evaluateInstrumentSignal({
  symbol,
  name,
  type, // 'INDEX' | 'STOCK'
  indexGroup,
  selectedIndexKey,
  ltp,
  ohlc,
  high12,
  low12,
  prevState = {},
  config = {}
}) {
  const breakoutBufferPct = Number(config.breakoutBufferPct ?? 0.05);
  const touchZonePct = Number(config.touchZonePct ?? 0.08);
  const reversalPct = Number(config.reversalPct ?? 0.06);

  const prevClose = Number(ohlc?.close || ohlc?.open || ltp || 1);
  const changePct = prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0;

  const nextState = {
    touchedHigh: Boolean(prevState.touchedHigh),
    touchedLow: Boolean(prevState.touchedLow),
    peakSinceTouchHigh: prevState.peakSinceTouchHigh ?? null,
    troughSinceTouchLow: prevState.troughSinceTouchLow ?? null,
    lastSignalType: prevState.lastSignalType || null,
    lastAlertAt: prevState.lastAlertAt || 0
  };

  if (!Number.isFinite(ltp) || !Number.isFinite(high12) || !Number.isFinite(low12) || high12 <= 0 || low12 <= 0) {
    return {
      symbol,
      name,
      type,
      indexGroup,
      ltp,
      ohlc,
      high12,
      low12,
      changePct,
      signal: 'WAIT_12PM',
      signalLabel: 'Waiting 12PM Range',
      bias: 'NEUTRAL',
      alignedWithIndex: false,
      newAlert: null,
      nextState
    };
  }

  const highBreakLevel = high12 * (1 + breakoutBufferPct / 100);
  const lowBreakLevel = low12 * (1 - breakoutBufferPct / 100);
  const highTouchFloor = high12 * (1 - touchZonePct / 100);
  const lowTouchCeil = low12 * (1 + touchZonePct / 100);

  // Track touches of 12PM High / Low zones
  if (ltp >= highTouchFloor) {
    nextState.touchedHigh = true;
    nextState.peakSinceTouchHigh = nextState.peakSinceTouchHigh
      ? Math.max(nextState.peakSinceTouchHigh, ltp)
      : ltp;
  }
  if (ltp <= lowTouchCeil) {
    nextState.touchedLow = true;
    nextState.troughSinceTouchLow = nextState.troughSinceTouchLow
      ? Math.min(nextState.troughSinceTouchLow, ltp)
      : ltp;
  }

  // Reset touch memory if price moves deep into opposite side
  const mid = (high12 + low12) / 2;
  if (ltp < mid && nextState.touchedHigh) {
    nextState.touchedHigh = false;
    nextState.peakSinceTouchHigh = null;
  }
  if (ltp > mid && nextState.touchedLow) {
    nextState.touchedLow = false;
    nextState.troughSinceTouchLow = null;
  }

  let signal = 'INSIDE_RANGE';
  let signalLabel = 'Inside 12PM Range';
  let bias = 'NEUTRAL';

  // 1. Check Breakout High / Breakdown Low
  if (ltp >= highBreakLevel) {
    signal = 'BREAKOUT_HIGH';
    signalLabel = '12PM High Breakout';
    bias = 'BULLISH';
  } else if (ltp <= lowBreakLevel) {
    signal = 'BREAKOUT_LOW';
    signalLabel = '12PM Low Breakdown';
    bias = 'BEARISH';
  } else if (
    nextState.touchedHigh &&
    nextState.peakSinceTouchHigh &&
    ltp <= nextState.peakSinceTouchHigh * (1 - reversalPct / 100) &&
    ltp < high12
  ) {
    // 2. Touched 12PM High (or slightly poked) and reversed downward
    signal = 'REVERSE_FROM_HIGH';
    signalLabel = 'Touch High & Reverse ↓';
    bias = 'BEARISH';
  } else if (
    nextState.touchedLow &&
    nextState.troughSinceTouchLow &&
    ltp >= nextState.troughSinceTouchLow * (1 + reversalPct / 100) &&
    ltp > low12
  ) {
    // 3. Touched 12PM Low (or slightly dipped) and bounced upward
    signal = 'REVERSE_FROM_LOW';
    signalLabel = 'Touch Low & Reverse ↑';
    bias = 'BULLISH';
  } else if (ltp >= highTouchFloor) {
    signal = 'TOUCH_HIGH';
    signalLabel = 'Testing 12PM High';
    bias = 'WATCH_HIGH';
  } else if (ltp <= lowTouchCeil) {
    signal = 'TOUCH_LOW';
    signalLabel = 'Testing 12PM Low';
    bias = 'WATCH_LOW';
  }

  const isActionable = ['BREAKOUT_HIGH', 'BREAKOUT_LOW', 'REVERSE_FROM_HIGH', 'REVERSE_FROM_LOW'].includes(signal);
  const cooldownMs = Number(config.cooldownMinutes ?? 5) * 60 * 1000;
  const now = Date.now();

  let newAlert = null;
  if (
    isActionable &&
    (nextState.lastSignalType !== signal || now - nextState.lastAlertAt >= cooldownMs)
  ) {
    nextState.lastSignalType = signal;
    nextState.lastAlertAt = now;
    newAlert = {
      id: `${symbol}-${signal}-${now}`,
      symbol,
      name,
      type,
      indexGroup,
      signal,
      signalLabel,
      bias,
      ltp,
      high12,
      low12,
      changePct,
      timestamp: now
    };
  }

  const alignedWithIndex =
    type === 'STOCK' &&
    (indexGroup === selectedIndexKey || indexGroup === 'ALL' || selectedIndexKey === 'NIFTY');

  return {
    symbol,
    name,
    type,
    indexGroup,
    ltp,
    ohlc,
    high12,
    low12,
    changePct,
    signal,
    signalLabel,
    bias,
    alignedWithIndex,
    newAlert,
    nextState
  };
}
