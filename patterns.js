/**
 * Candlestick, Smart-Money (SMC), Volume & Classic Chart Pattern Detector
 * Operates on DhanHQ intraday OHLCV candle arrays:
 *   [{ open, high, low, close, volume, timestamp }, ...]
 */

function computeEma(values, period) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function findSwings(candles, lookback = 2) {
  const highs = [];
  const lows = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= lookback; j++) {
      if (candles[i].high < candles[i - j].high || candles[i].high <= candles[i + j].high) isHigh = false;
      if (candles[i].low > candles[i - j].low || candles[i].low >= candles[i + j].low) isLow = false;
    }
    if (isHigh) highs.push({ index: i, price: candles[i].high });
    if (isLow) lows.push({ index: i, price: candles[i].low });
  }
  return { highs, lows };
}

function pctDiff(a, b) {
  if (!b) return 999;
  return (Math.abs(a - b) / b) * 100;
}

export function detectAllPatterns(candles) {
  if (!Array.isArray(candles) || candles.length < 12) return [];

  const detected = [];
  const n = candles.length;
  const last = candles[n - 1];
  const prev = candles[n - 2];
  const prev2 = candles[n - 3];

  const add = (code, label, bias, category, detail) => {
    if (!detected.some((d) => d.code === code)) {
      detected.push({ code, label, bias, category, detail, price: last.close });
    }
  };

  // 1. Bullish & Bearish Engulfing
  const prevBody = Math.abs(prev.close - prev.open);
  const lastBody = Math.abs(last.close - last.open);
  if (
    prev.close < prev.open &&
    last.close > last.open &&
    last.open <= prev.close &&
    last.close >= prev.open &&
    lastBody > prevBody * 1.05
  ) {
    add('BULLISH_ENGULFING', 'Bullish Engulfing', 'BULLISH', 'Candlestick', 'Green candle engulfed prior red candle');
  }
  if (
    prev.close > prev.open &&
    last.close < last.open &&
    last.open >= prev.close &&
    last.close <= prev.open &&
    lastBody > prevBody * 1.05
  ) {
    add('BEARISH_ENGULFING', 'Bearish Engulfing', 'BEARISH', 'Candlestick', 'Red candle engulfed prior green candle');
  }

  // 2. Fair Value Gap (Gap / Imbalance)
  if (prev2 && last.low > prev2.high && (last.low - prev2.high) / prev2.high > 0.0008) {
    add('FVG_BULLISH', 'Bullish Gap / Imbalance', 'BULLISH', 'Price Action', `FVG ${prev2.high.toFixed(2)}–${last.low.toFixed(2)}`);
  }
  if (prev2 && last.high < prev2.low && (prev2.low - last.high) / prev2.low > 0.0008) {
    add('FVG_BEARISH', 'Bearish Gap / Imbalance', 'BEARISH', 'Price Action', `FVG ${last.high.toFixed(2)}–${prev2.low.toFixed(2)}`);
  }

  // 3. Volume Climax / Buyer-Seller Exhaustion
  const win15 = candles.slice(-15);
  const vols = win15.map((c) => Number(c.volume || 0));
  const maxVol = Math.max(...vols);
  if (maxVol > 0) {
    const maxVolIdx = vols.indexOf(maxVol);
    if (maxVolIdx >= win15.length - 4 && maxVolIdx < win15.length - 1) {
      const peakCandle = win15[maxVolIdx];
      const highest15 = Math.max(...win15.map((c) => c.high));
      const lowest15 = Math.min(...win15.map((c) => c.low));
      if (peakCandle.high >= highest15 * 0.999 && last.close < peakCandle.close && last.volume < maxVol * 0.65) {
        add('VOL_EXHAUSTION_TOP', 'Volume Exhaustion (Top)', 'BEARISH', 'Volume', 'Peak volume at high + shrinking pullback volume');
      }
      if (peakCandle.low <= lowest15 * 1.001 && last.close > peakCandle.close && last.volume < maxVol * 0.65) {
        add('VOL_EXHAUSTION_BOTTOM', 'Volume Exhaustion (Bottom)', 'BULLISH', 'Volume', 'Peak volume at low + shrinking bounce volume');
      }
    }
  }

  // 4. EMA 9 / 21 Pullback Bounce & Rejection
  const closes = candles.map((c) => c.close);
  const ema9 = computeEma(closes, 9);
  const ema21 = computeEma(closes, 21);
  const e9 = ema9[n - 1];
  const e21 = ema21[n - 1];
  if (e9 > e21 && last.low <= e21 * 1.0015 && last.close > e9 && last.close > last.open) {
    add('EMA_PULLBACK_BULL', 'EMA Pullback Bounce ↑', 'BULLISH', 'Momentum', 'Uptrend pullback bounced off 21 EMA');
  }
  if (e9 < e21 && last.high >= e21 * 0.9985 && last.close < e9 && last.close < last.open) {
    add('EMA_PULLBACK_BEAR', 'EMA Pullback Reject ↓', 'BEARISH', 'Momentum', 'Downtrend pullback rejected from 21 EMA');
  }

  // 5. Swings for Liquidity Sweeps, Order Blocks, BOS & Classic Chart Patterns
  const recent = candles.slice(-50);
  const { highs, lows } = findSwings(recent, 2);

  // Liquidity Sweep / Fake Out
  if (lows.length >= 2) {
    const prevSwingLow = lows[lows.length - 2].price;
    if (last.low < prevSwingLow && last.close > prevSwingLow && last.close > last.open) {
      add('BULLISH_FAKEOUT', 'Bullish Fake Out (Sweep)', 'BULLISH', 'Price Action', `Swept ${prevSwingLow.toFixed(2)} & closed above`);
    }
  }
  if (highs.length >= 2) {
    const prevSwingHigh = highs[highs.length - 2].price;
    if (last.high > prevSwingHigh && last.close < prevSwingHigh && last.close < last.open) {
      add('BEARISH_FAKEOUT', 'Bearish Fake Out (Sweep)', 'BEARISH', 'Price Action', `Swept ${prevSwingHigh.toFixed(2)} & closed below`);
    }
  }

  // BOS + Structure Retest / Order Block Retrace
  if (highs.length >= 2) {
    const brokenHigh = highs[highs.length - 2].price;
    const brokeUp = recent.slice(-8, -1).some((c) => c.close > brokenHigh);
    if (brokeUp && last.low <= brokenHigh * 1.002 && last.close >= brokenHigh * 0.999 && last.close > last.open) {
      add('BOS_RETEST_BULL', 'BOS + Structure Retest ↑', 'BULLISH', 'Price Action', `Retested broken resistance ${brokenHigh.toFixed(2)}`);
    }
  }
  if (lows.length >= 2) {
    const brokenLow = lows[lows.length - 2].price;
    const brokeDown = recent.slice(-8, -1).some((c) => c.close < brokenLow);
    if (brokeDown && last.high >= brokenLow * 0.998 && last.close <= brokenLow * 1.001 && last.close < last.open) {
      add('SUPPLY_OB_RETEST', 'Supply / OB Retest ↓', 'BEARISH', 'Price Action', `Retested broken support/OB ${brokenLow.toFixed(2)}`);
    }
  }

  // Double / Triple Bottom & Double / Triple Top
  if (lows.length >= 2) {
    const l1 = lows[lows.length - 2];
    const l2 = lows[lows.length - 1];
    if (pctDiff(l1.price, l2.price) <= 0.35 && l2.index - l1.index >= 4 && last.close > l2.price * 1.002) {
      if (lows.length >= 3 && pctDiff(lows[lows.length - 3].price, l2.price) <= 0.4) {
        add('TRIPLE_BOTTOM', 'Triple Bottom', 'BULLISH', 'Chart Pattern', `3 equal lows near ${l2.price.toFixed(2)}`);
      } else {
        add('DOUBLE_BOTTOM', 'Double Bottom', 'BULLISH', 'Chart Pattern', `2 equal lows near ${l2.price.toFixed(2)}`);
      }
    }
  }
  if (highs.length >= 2) {
    const h1 = highs[highs.length - 2];
    const h2 = highs[highs.length - 1];
    if (pctDiff(h1.price, h2.price) <= 0.35 && h2.index - h1.index >= 4 && last.close < h2.price * 0.998) {
      if (highs.length >= 3 && pctDiff(highs[highs.length - 3].price, h2.price) <= 0.4) {
        add('TRIPLE_TOP', 'Triple Top', 'BEARISH', 'Chart Pattern', `3 equal highs near ${h2.price.toFixed(2)}`);
      } else {
        add('DOUBLE_TOP', 'Double Top', 'BEARISH', 'Chart Pattern', `2 equal highs near ${h2.price.toFixed(2)}`);
      }
    }
  }

  // Head & Shoulders / Inverse Head & Shoulders
  if (highs.length >= 3) {
    const [s1, head, s2] = highs.slice(-3);
    if (head.price > s1.price * 1.002 && head.price > s2.price * 1.002 && pctDiff(s1.price, s2.price) <= 0.5 && last.close < s2.price) {
      add('HEAD_AND_SHOULDERS', 'Head & Shoulders', 'BEARISH', 'Chart Pattern', `Head ${head.price.toFixed(2)} with lower shoulders`);
    }
  }
  if (lows.length >= 3) {
    const [s1, head, s2] = lows.slice(-3);
    if (head.price < s1.price * 0.998 && head.price < s2.price * 0.998 && pctDiff(s1.price, s2.price) <= 0.5 && last.close > s2.price) {
      add('INV_HEAD_AND_SHOULDERS', 'Inv. Head & Shoulders', 'BULLISH', 'Chart Pattern', `Inv Head ${head.price.toFixed(2)} with higher lows`);
    }
  }

  // Triangles & Wedges (requires at least 2 highs + 2 lows)
  if (highs.length >= 2 && lows.length >= 2) {
    const [hA, hB] = highs.slice(-2);
    const [lA, lB] = lows.slice(-2);
    const flatTop = pctDiff(hA.price, hB.price) <= 0.25;
    const flatBottom = pctDiff(lA.price, lB.price) <= 0.25;
    const risingHighs = hB.price > hA.price * 1.0015;
    const fallingHighs = hB.price < hA.price * 0.9985;
    const risingLows = lB.price > lA.price * 1.0015;
    const fallingLows = lB.price < lA.price * 0.9985;

    if (flatTop && risingLows) {
      add('ASCENDING_TRIANGLE', 'Ascending Triangle', 'BULLISH', 'Chart Pattern', `Flat top ${hB.price.toFixed(2)} + higher lows`);
    } else if (flatBottom && fallingHighs) {
      add('DESCENDING_TRIANGLE', 'Descending Triangle', 'BEARISH', 'Chart Pattern', `Flat support ${lB.price.toFixed(2)} + lower highs`);
    } else if (fallingHighs && risingLows) {
      add('SYMMETRICAL_TRIANGLE', 'Symmetrical Triangle', last.close >= hB.price ? 'BULLISH' : (last.close <= lB.price ? 'BEARISH' : 'NEUTRAL'), 'Chart Pattern', 'Converging highs & lows');
    } else if (risingHighs && risingLows && (hB.price - lB.price) < (hA.price - lA.price)) {
      add('RISING_WEDGE', 'Rising Wedge', 'BEARISH', 'Chart Pattern', 'Converging upward channel (bearish break risk)');
    } else if (fallingHighs && fallingLows && (hB.price - lB.price) < (hA.price - lA.price)) {
      add('FALLING_WEDGE', 'Falling Wedge', 'BULLISH', 'Chart Pattern', 'Converging downward channel (bullish break)');
    }
  }

  // Bullish / Bearish Flag (sharp pole followed by tight channel)
  if (recent.length >= 16) {
    const poleStart = recent[recent.length - 16].close;
    const poleMid = recent[recent.length - 8].close;
    const poleMovePct = ((poleMid - poleStart) / poleStart) * 100;
    const flagSlice = recent.slice(-8);
    const flagHigh = Math.max(...flagSlice.map((c) => c.high));
    const flagLow = Math.min(...flagSlice.map((c) => c.low));
    const flagRangePct = ((flagHigh - flagLow) / flagLow) * 100;
    if (poleMovePct > 0.8 && flagRangePct < 0.7 && last.close >= flagHigh * 0.998) {
      add('BULLISH_FLAG', 'Bullish Flag', 'BULLISH', 'Chart Pattern', `Impulse +${poleMovePct.toFixed(1)}% then tight flag`);
    }
    if (poleMovePct < -0.8 && flagRangePct < 0.7 && last.close <= flagLow * 1.002) {
      add('BEARISH_FLAG', 'Bearish Flag', 'BEARISH', 'Chart Pattern', `Drop ${poleMovePct.toFixed(1)}% then tight flag`);
    }
  }

  return detected;
}
