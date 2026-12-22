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


/** Build Entry/SL/T1/T2/RR plan for a directional pattern on the last candle. */
function buildTradePlan(candles, bias) {
  const n = candles.length;
  const last = candles[n - 1];
  const entry = Number(last.close);
  if (!entry || entry <= 0) return null;
  const win = candles.slice(Math.max(0, n - 16), n - 1);
  if (win.length < 5) return null;
  const f2 = (x) => Math.round(x * 100) / 100;
  if (bias === 'BULLISH') {
    const sl = Math.min(...win.map((c) => c.low), last.low) * 0.999;
    const risk = entry - sl;
    if (risk <= 0) return null;
    const resist = Math.max(...win.map((c) => c.high));
    const t1 = resist > entry && resist - entry >= 0.8 * risk ? resist : entry + 1.5 * risk;
    const t2 = Math.max(entry + 2.5 * risk, t1 + risk);
    return { entry: f2(entry), sl: f2(sl), target1: f2(t1), target2: f2(t2), rr: Math.round(((t1 - entry) / risk) * 100) / 100 };
  }
  if (bias === 'BEARISH') {
    const sl = Math.max(...win.map((c) => c.high), last.high) * 1.001;
    const risk = sl - entry;
    if (risk <= 0) return null;
    const support = Math.min(...win.map((c) => c.low));
    const t1 = support < entry && entry - support >= 0.8 * risk ? support : entry - 1.5 * risk;
    const t2 = Math.min(entry - 2.5 * risk, t1 - risk);
    return { entry: f2(entry), sl: f2(sl), target1: f2(t1), target2: f2(t2), rr: Math.round(((entry - t1) / risk) * 100) / 100 };
  }
  return null;
}

/**
 * Evaluate open-trade exit from latest price extremes.
 * trade: { side:'BULLISH'|'BEARISH', entry, sl, target1, target2, t1Hit? }
 * px: { ltp, high, low } for the latest candle/scan.
 */
export function evaluateTradeExit(trade, px) {
  const { ltp, high, low } = px;
  const f2 = (x) => Math.round(x * 100) / 100;
  if (trade.side === 'BULLISH') {
    if (low <= trade.sl) {
      return trade.sl >= trade.entry
        ? { action: 'EXIT_BE', label: 'Exit: Breakeven (SL→Entry)', bias: 'BULLISH', detail: `Price hit trailed SL ₹${f2(trade.sl)} after T1 — exit at breakeven, profit locked only if T1 booked.` }
        : { action: 'EXIT_SL', label: 'Exit: Stoploss Hit', bias: 'BEARISH', detail: `SL ₹${f2(trade.sl)} hit (entry ₹${f2(trade.entry)}) — exit trade.` };
    }
    if (high >= trade.target2) return { action: 'EXIT_T2', label: 'Exit: Target 2 Hit', bias: 'BULLISH', detail: `Target 2 ₹${f2(trade.target2)} hit — book full profit, exit.` };
    if (high >= trade.target1 && !trade.t1Hit) return { action: 'T1_HIT', label: 'Target 1 Hit — Trail SL to Entry', bias: 'BULLISH', newSl: trade.entry, t1Hit: true, detail: `T1 ₹${f2(trade.target1)} hit — book partial profit, SL trailed to entry ₹${f2(trade.entry)}.` };
  } else if (trade.side === 'BEARISH') {
    if (high >= trade.sl) {
      return trade.sl <= trade.entry
        ? { action: 'EXIT_BE', label: 'Exit: Breakeven (SL→Entry)', bias: 'BEARISH', detail: `Price hit trailed SL ₹${f2(trade.sl)} after T1 — exit at breakeven.` }
        : { action: 'EXIT_SL', label: 'Exit: Stoploss Hit', bias: 'BULLISH', detail: `SL ₹${f2(trade.sl)} hit (entry ₹${f2(trade.entry)}) — exit trade.` };
    }
    if (low <= trade.target2) return { action: 'EXIT_T2', label: 'Exit: Target 2 Hit', bias: 'BEARISH', detail: `Target 2 ₹${f2(trade.target2)} hit — book full profit, exit.` };
    if (low <= trade.target1 && !trade.t1Hit) return { action: 'T1_HIT', label: 'Target 1 Hit — Trail SL to Entry', bias: 'BEARISH', newSl: trade.entry, t1Hit: true, detail: `T1 ₹${f2(trade.target1)} hit — book partial profit, SL trailed to entry ₹${f2(trade.entry)}.` };
  }
  return { action: 'HOLD' };
}

export function detectAllPatterns(candles, liveLtp = null) {
  if (!Array.isArray(candles) || candles.length < 12) return [];

  const detected = [];
  const n = candles.length;
  const last = candles[n - 1];
  const prev = candles[n - 2];
  const prev2 = candles[n - 3];

  const istDateOf = (ts) => {
    if (!Number.isFinite(Number(ts)) || Number(ts) <= 0) return '';
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Number(ts) * 1000));
  };
  const todayIst = istDateOf(Date.now() / 1000);
  const lastIst = istDateOf(last.timestamp);
  // Engulfing uses the latest CLOSED candle (prev vs prev2) so live forming candles never flip Bullish <-> Bearish
  const engC2 = n >= 13 ? prev : last;
  const engC1 = n >= 13 ? prev2 : prev;
  const engIsToday = !lastIst || istDateOf(engC2.timestamp) === lastIst;
  const engTime = formatCandleIstSafe(engC2.timestamp);

  function formatCandleIstSafe(ts) {
    if (!Number.isFinite(Number(ts)) || Number(ts) <= 0) return 'Live IST';
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(Number(ts) * 1000)) + ' IST';
  }

  const candleTime = formatCandleIstSafe(last.timestamp);

  const makePlan = (bias, custom = null, planCandles = null) => {
    const f2 = (x) => Math.round(x * 100) / 100;
    const cList = planCandles || candles;
    if (custom && Number.isFinite(custom.entry) && Number.isFinite(custom.sl) && custom.entry > 0 && custom.sl > 0) {
      const entry = f2(custom.entry);
      const sl = f2(custom.sl);
      const risk = bias === 'BULLISH' ? entry - sl : sl - entry;
      if (risk > 0) {
        const t1 = Number.isFinite(custom.target1) ? f2(custom.target1) : f2(bias === 'BULLISH' ? entry + 2 * risk : entry - 2 * risk);
        const t2 = Number.isFinite(custom.target2) ? f2(custom.target2) : f2(bias === 'BULLISH' ? Math.max(entry + 3 * risk, t1 + risk) : Math.min(entry - 3 * risk, t1 - risk));
        const rr = Math.round((Math.abs(t1 - entry) / risk) * 100) / 100;
        return { entry, sl, target1: t1, target2: t2, rr };
      }
    }
    return buildTradePlan(cList, bias);
  };

  const add = (code, label, bias, category, detail, customTime = null, planCandles = null, customPlan = null) => {
    if (!detected.some((d) => d.code === code)) {
      const cTime = customTime || candleTime;
      const plan = bias === 'BULLISH' || bias === 'BEARISH' ? makePlan(bias, customPlan, planCandles) : null;
      const planText = plan
        ? ` | 🎯 Entry ₹${plan.entry} | SL ₹${plan.sl} | T1 ₹${plan.target1} | T2 ₹${plan.target2} (RR 1:${plan.rr})`
        : '';
      detected.push({
        code,
        label,
        bias,
        category,
        candleTime: cTime,
        detail: `⏰ ${cTime} • ${detail}${planText}`,
        price: (planCandles ? planCandles[planCandles.length - 1].close : last.close),
        ...(plan ? { plan } : {})
      });
    }
  };

  // 1. Perfect Bullish & Bearish Engulfing (on latest 2 CLOSED candles so live candle never flips, 100%+ engulfing)
  const engCandles = n >= 13 ? candles.slice(0, n - 1) : candles;
  const engSwingWin = engCandles.slice(Math.max(0, engCandles.length - 20));
  const engPrevHigh = engSwingWin.length ? Math.max(...engSwingWin.map((c) => c.high)) : engC2.high;
  const engPrevLow = engSwingWin.length ? Math.min(...engSwingWin.map((c) => c.low)) : engC2.low;
  for (const offset of [0, 1]) {
    const idx2 = engCandles.length - 1 - offset;
    const idx1 = idx2 - 1;
    if (idx1 < 1) continue;
    const c2 = engCandles[idx2];
    const c1 = engCandles[idx1];
    const cIsToday = !lastIst || istDateOf(c2.timestamp) === lastIst;
    const c1Body = Math.abs(c1.close - c1.open);
    const c2Body = Math.abs(c2.close - c2.open);
    const c2Range = Math.max(0.0001, c2.high - c2.low);
    const ratio = c1Body > 0 ? c2Body / c1Body : 0;
    const strong = c2Body / c2Range >= 0.45;
    const cTime = formatCandleIstSafe(c2.timestamp);
    const subCandles = engCandles.slice(0, idx2 + 1);
    if (
      !detected.some((d) => d.code === 'BULLISH_ENGULFING') &&
      cIsToday &&
      c1Body > 0 &&
      strong &&
      c1.close < c1.open &&
      c2.close > c2.open &&
      c2.open <= c1.close * 1.002 &&
      c2.close >= c1.open &&
      ratio >= 0.90 &&
      ratio <= 3.5
    ) {
      const sl = Math.min(c1.low, c2.low) * 0.999;
      const risk = c2.close - sl;
      const t1 = engPrevHigh > c2.close && (engPrevHigh - c2.close) >= 1.2 * risk ? engPrevHigh : c2.close + 2 * risk;
      add('BULLISH_ENGULFING', 'Perfect Bullish Engulfing', 'BULLISH', 'Candlestick', `Closed green candle engulfed ${(ratio * 100).toFixed(0)}% of prior red candle`, cTime, subCandles, { entry: c2.close, sl, target1: t1 });
    }
    if (
      !detected.some((d) => d.code === 'BEARISH_ENGULFING') &&
      cIsToday &&
      c1Body > 0 &&
      strong &&
      c1.close > c1.open &&
      c2.close < c2.open &&
      c2.open >= c1.close * 0.998 &&
      c2.close <= c1.open &&
      ratio >= 0.90 &&
      ratio <= 3.5
    ) {
      const sl = Math.max(c1.high, c2.high) * 1.001;
      const risk = sl - c2.close;
      const t1 = engPrevLow < c2.close && (c2.close - engPrevLow) >= 1.2 * risk ? engPrevLow : c2.close - 2 * risk;
      add('BEARISH_ENGULFING', 'Perfect Bearish Engulfing', 'BEARISH', 'Candlestick', `Closed red candle engulfed ${(ratio * 100).toFixed(0)}% of prior green candle`, cTime, subCandles, { entry: c2.close, sl, target1: t1 });
    }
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

  // ── Batch 2 (photo patterns): singles, multi-candle & gaps ──────────────
  const bodyOf = (c) => Math.abs(c.close - c.open);
  const rngOf = (c) => Math.max(c.high - c.low, 1e-9);
  const upWK = (c) => c.high - Math.max(c.open, c.close);
  const loWK = (c) => Math.min(c.open, c.close) - c.low;
  const avgRange = (arr) => arr.reduce((a, c) => a + rngOf(c), 0) / Math.max(arr.length, 1);
  const last10 = candles.slice(-11, -1);
  const hi10 = Math.max(...last10.map((c) => c.high));
  const lo10 = Math.min(...last10.map((c) => c.low));
  const b = bodyOf(last), r = rngOf(last), uw = upWK(last), lw = loWK(last);
  const isDoji = b / r <= 0.1;
  const nearHighs = last.high >= hi10 * 0.998;
  const nearLows = last.low <= lo10 * 1.002;

  if (lw >= 2 * b && uw <= Math.max(b * 0.6, r * 0.18) && last.close > last.open && nearLows && b / r > 0.08) {
    add('HAMMER', 'Hammer', 'BULLISH', 'Candlestick', 'Long lower wick rejection at lows');
  }
  if (uw >= 2 * b && lw <= Math.max(b * 0.6, r * 0.18) && last.close < last.open && nearHighs && b / r > 0.08) {
    add('SHOOTING_STAR', 'Shooting Star', 'BEARISH', 'Candlestick', 'Long upper wick rejection at highs');
  }
  if (isDoji && b / r <= 0.08 && uw >= 0.65 * r && lw <= 0.12 * r && nearHighs) {
    add('GRAVESTONE_DOJI', 'Gravestone Doji', 'BEARISH', 'Candlestick', 'Doji with long upper wick at highs');
  }
  if (isDoji && b / r <= 0.08 && lw >= 0.65 * r && uw <= 0.12 * r && nearLows) {
    add('DRAGONFLY_DOJI', 'Dragonfly Doji', 'BULLISH', 'Candlestick', 'Doji with long lower wick at lows');
  }
  if (isDoji && uw >= 0.32 * r && lw >= 0.32 * r) {
    add('LONG_LEGGED_DOJI', 'Long-Legged Doji', 'NEUTRAL', 'Candlestick', 'Doji with long wicks both sides (indecision)');
  } else if (!isDoji && b / r > 0.1 && b / r <= 0.35 && uw >= b * 0.5 && lw >= b * 0.5) {
    add('SPINNING_TOP', 'Spinning Top', 'NEUTRAL', 'Candlestick', 'Small body with wicks both sides');
  }
  // Bullish & Bearish Marubozu on latest CLOSED candle (entry at close, SL at candle low/high)
  {
    const mBody = Math.abs(engC2.close - engC2.open);
    const mRange = Math.max(0.0001, engC2.high - engC2.low);
    const mPrev10 = engCandles.slice(-11, -1);
    const mAvgR = mPrev10.length ? mPrev10.reduce((s, c) => s + (c.high - c.low), 0) / mPrev10.length : mRange;
    if (engIsToday && mRange >= 1.35 * mAvgR && mBody / mRange >= 0.80) {
      if (engC2.close > engC2.open) {
        const sl = engC2.low * 0.999;
        const risk = engC2.close - sl;
        const t1 = engPrevHigh > engC2.close && (engPrevHigh - engC2.close) >= 1.5 * risk ? engPrevHigh : engC2.close + 2 * risk;
        add('BULLISH_MARUBOZU', 'Bullish Marubozu', 'BULLISH', 'Candlestick', 'Full-body green expansion candle (SL below Marubozu low)', engTime, engCandles, { entry: engC2.close, sl, target1: t1 });
      }
      if (engC2.close < engC2.open) {
        const sl = engC2.high * 1.001;
        const risk = sl - engC2.close;
        const t1 = engPrevLow < engC2.close && (engC2.close - engPrevLow) >= 1.5 * risk ? engPrevLow : engC2.close - 2 * risk;
        add('BEARISH_MARUBOZU', 'Bearish Marubozu', 'BEARISH', 'Candlestick', 'Full-body red expansion candle (SL above Marubozu high)', engTime, engCandles, { entry: engC2.close, sl, target1: t1 });
      }
    }
  }
  // Pin bar (wick >= 2x body) at extremes — direction by location
  if (!isDoji && nearLows && lw >= 2 * b && lw >= 0.6 * r) add('PIN_BAR_BULL', 'Pin Bar (Bullish)', 'BULLISH', 'Price Action', 'Lower pin rejection at support/lows');
  if (!isDoji && nearHighs && uw >= 2 * b && uw >= 0.6 * r) add('PIN_BAR_BEAR', 'Pin Bar (Bearish)', 'BEARISH', 'Price Action', 'Upper pin rejection at resistance/highs');

  // Harami & Piercing / Dark Cloud (partial engulf variants)
  if (prev.close < prev.open && last.close > last.open && last.open > prev.close && last.close < prev.open && lastBody < prevBody * 0.75) {
    add('BULLISH_HARAMI', 'Bullish Harami', 'BULLISH', 'Candlestick', 'Small green inside prior big red body');
  }
  if (prev.close > prev.open && last.close < last.open && last.open < prev.close && last.close > prev.open && lastBody < prevBody * 0.75) {
    add('BEARISH_HARAMI', 'Bearish Harami', 'BEARISH', 'Candlestick', 'Small red inside prior big green body');
  }
  if (prev.close < prev.open && last.close > last.open && last.open <= prev.close && last.close > (prev.open + prev.close) / 2 && last.close < prev.open) {
    add('PIERCING_LINE', 'Piercing Line', 'BULLISH', 'Candlestick', 'Green closes into upper half of prior red body');
  }
  if (prev.close > prev.open && last.close < last.open && last.open >= prev.close && last.close < (prev.open + prev.close) / 2 && last.close > prev.open) {
    add('DARK_CLOUD_COVER', 'Dark Cloud Cover', 'BEARISH', 'Candlestick', 'Red closes into lower half of prior green body');
  }

  // Morning / Evening Star (3-candle reversal)
  const c1 = candles[n - 3];
  if (prev2 && prev && c1) {
    const starMidSmall = bodyOf(prev) <= 0.35 * Math.max(bodyOf(prev2), 1e-9);
    if (prev2.close < prev2.open && starMidSmall && last.close > last.open && last.close >= prev2.open - bodyOf(prev2) * 0.5 && last.close > prev2.close) {
      add('MORNING_STAR', 'Morning Star', 'BULLISH', 'Candlestick', 'Downtrend + star + strong green reversal');
    }
    if (prev2.close > prev2.open && starMidSmall && last.close < last.open && last.close <= prev2.open + bodyOf(prev2) * 0.5 && last.close < prev2.close) {
      add('EVENING_STAR', 'Evening Star', 'BEARISH', 'Candlestick', 'Uptrend + star + strong red reversal');
    }
    // Abandoned baby: doji gapped on both sides
    const midGapDown = prev.high < prev2.low && last.low > prev.high && prev2.close < prev2.open && last.close > last.open;
    const midGapUp = prev.low > prev2.high && last.high < prev.low && prev2.close > prev2.open && last.close < last.open;
    if (midGapDown && isDoji) add('ABANDONED_BABY_BULL', 'Abandoned Baby (Bullish)', 'BULLISH', 'Candlestick', 'Gapped doji between red and green legs');
    if (midGapUp && isDoji) add('ABANDONED_BABY_BEAR', 'Abandoned Baby (Bearish)', 'BEARISH', 'Candlestick', 'Gapped doji between green and red legs');
  }

  // Three Black Crows / Three White Soldiers
  const t3 = candles.slice(-3);
  if (t3.every((c) => c.close < c.open) && t3[1].close < t3[0].close && t3[2].close < t3[1].close && t3.every((c) => bodyOf(c) / rngOf(c) > 0.45)) {
    add('THREE_BLACK_CROWS', 'Three Black Crows', 'BEARISH', 'Candlestick', '3 large red candles closing lower each time');
  }
  if (t3.every((c) => c.close > c.open) && t3[1].close > t3[0].close && t3[2].close > t3[1].close && t3.every((c) => bodyOf(c) / rngOf(c) > 0.45)) {
    add('THREE_WHITE_SOLDIERS', 'Three White Soldiers', 'BULLISH', 'Candlestick', '3 large green candles closing higher each time');
  }

  // Tweezer Bottom / Top & Matching Low/High
  if (Math.abs(last.low - prev.low) / prev.low <= 0.001 && last.close > last.open && prev.close <= prev.open) {
    add('TWEEZER_BOTTOM', 'Tweezer Bottom', 'BULLISH', 'Candlestick', 'Equal lows with green rejection');
  }
  if (Math.abs(last.high - prev.high) / prev.high <= 0.001 && last.close < last.open && prev.close >= prev.open) {
    add('TWEEZER_TOP', 'Tweezer Top', 'BEARISH', 'Candlestick', 'Equal highs with red rejection');
  }
  if (Math.abs(last.low - prev.low) / prev.low <= 0.001 && last.close < last.open) {
    add('MATCHING_LOW', 'Matching Low', 'BEARISH', 'Candlestick', 'Equal lows, bearish continuation');
  }
  if (Math.abs(last.high - prev.high) / prev.high <= 0.001 && last.close > last.open) {
    add('MATCHING_HIGH', 'Matching High', 'BULLISH', 'Candlestick', 'Equal highs, bullish continuation');
  }

  // Tasuki gaps & gapping continuations (last 3 candles: c1, gap candle, engulf candle)
  if (prev2 && prev) {
    const gapUp = prev.low > prev2.high;
    const gapDown = prev.high < prev2.low;
    if (gapUp && prev2.close > prev2.open && prev.close > prev.open && last.close < last.open && last.close > prev2.high && last.open >= prev.open) {
      add('UPSIDE_TASUKI_GAP', 'Upside Tasuki Gap', 'BULLISH', 'Candlestick', 'Gap up continuation, red candle does not fill gap');
    }
    if (gapDown && prev2.close < prev2.open && prev.close < prev.open && last.close > last.open && last.close < prev2.low && last.open <= prev.open) {
      add('DOWNSIDE_TASUKI_GAP', 'Downside Tasuki Gap', 'BEARISH', 'Candlestick', 'Gap down continuation, green candle does not fill gap');
    }
    // Two black/white gapping: last two same-direction candles gapped apart
    if (prev.close < prev.open && last.close < last.open && last.high < prev.low) {
      add('TWO_BLACK_GAPPING', 'Two Black Gapping', 'BEARISH', 'Candlestick', 'Two red candles gapping down (continuation)');
    }
    if (prev.close > prev.open && last.close > last.open && last.low > prev.high) {
      add('TWO_WHITE_GAPPING', 'Two White Gapping', 'BULLISH', 'Candlestick', 'Two green candles gapping up (continuation)');
    }
    // Breakaway gap: gap + 2 continuation candles same direction
    if (gapUp && prev.close > prev.open && last.close > last.open && last.close > prev.close) {
      add('BULLISH_BREAKAWAY_GAP', 'Bullish Breakaway Gap', 'BULLISH', 'Candlestick', 'Gap up + continuation green candles');
    }
    if (gapDown && prev.close < prev.open && last.close < last.open && last.close < prev.close) {
      add('BEARISH_BREAKAWAY_GAP', 'Bearish Breakaway Gap', 'BEARISH', 'Candlestick', 'Gap down + continuation red candles');
    }
  }

  // Three Line Strike (4 candles)
  if (n >= 4) {
    const q = candles.slice(-4);
    const bullStrike = q[0].close < q[0].open && q[1].close < q[0].close && q[2].close < q[1].close && q[3].close > q[3].open && q[3].close >= q[0].open;
    const bearStrike = q[0].close > q[0].open && q[1].close > q[0].close && q[2].close > q[1].close && q[3].close < q[3].open && q[3].close <= q[0].open;
    if (bullStrike) add('BULLISH_THREE_LINE_STRIKE', 'Bullish Three Line Strike', 'BULLISH', 'Candlestick', '3 red closes then green engulfs first red open');
    if (bearStrike) add('BEARISH_THREE_LINE_STRIKE', 'Bearish Three Line Strike', 'BEARISH', 'Candlestick', '3 green closes then red engulfs first green open');
  }

  // Rising / Falling Three Methods (5 candles)
  if (n >= 5) {
    const f = candles.slice(-5);
    const inside = (arr, lo, hi) => arr.every((c) => c.low >= lo * 0.999 && c.high <= hi * 1.001);
    if (f[0].close > f[0].open && f.slice(1, 4).every((c) => c.close < c.open) && inside(f.slice(1, 4), f[0].low, f[0].high) && f[4].close > f[4].open && f[4].close > f[0].close) {
      add('RISING_THREE_METHODS', 'Rising Three Methods', 'BULLISH', 'Candlestick', 'Impulse + 3 small reds inside range + continuation');
    }
    if (f[0].close < f[0].open && f.slice(1, 4).every((c) => c.close > c.open) && inside(f.slice(1, 4), f[0].low, f[0].high) && f[4].close < f[4].open && f[4].close < f[0].close) {
      add('FALLING_THREE_METHODS', 'Falling Three Methods', 'BEARISH', 'Candlestick', 'Impulse + 3 small greens inside range + continuation');
    }
  }

  // Expansion breakout: giant range candle closing beyond last 10 extremes
  if (r >= 1.8 * avgRange(last10) && last.close > hi10 && last.close > last.open) {
    add('EXPANSION_BREAKOUT_BULL', 'Expansion Breakout ↑', 'BULLISH', 'Price Action', `Range ${((r / lo10) * 100).toFixed(2)}% candle broke 10-candle high (institutional move)`);
  }
  if (r >= 1.8 * avgRange(last10) && last.close < lo10 && last.close < last.open) {
    add('EXPANSION_BREAKOUT_BEAR', 'Expansion Breakout ↓', 'BEARISH', 'Price Action', `Giant red range candle broke 10-candle low`);
  }

  // Liquidity hunt break: wick through equal highs/lows, strong close back inside
  if (highs.length >= 2) {
    const lvl = highs[highs.length - 2].price;
    const lvl2 = highs[highs.length - 1].price;
    if (pctDiff(lvl, lvl2) <= 0.35 && last.high > Math.max(lvl, lvl2) && last.close < Math.max(lvl, lvl2) && last.close < last.open && b / r >= 0.4) {
      add('LIQUIDITY_HUNT_BREAK_BEAR', 'Liquidity Hunt + Break ↓', 'BEARISH', 'Price Action', `Grabbed equal-highs liquidity ${Math.max(lvl, lvl2).toFixed(2)} & rejected`);
    }
  }
  if (lows.length >= 2) {
    const lvl = lows[lows.length - 2].price;
    const lvl2 = lows[lows.length - 1].price;
    if (pctDiff(lvl, lvl2) <= 0.35 && last.low < Math.min(lvl, lvl2) && last.close > Math.min(lvl, lvl2) && last.close > last.open && b / r >= 0.4) {
      add('LIQUIDITY_HUNT_BREAK_BULL', 'Liquidity Hunt + Break ↑', 'BULLISH', 'Price Action', `Grabbed equal-lows liquidity ${Math.min(lvl, lvl2).toFixed(2)} & rejected`);
    }
  }

  // CHoCH: trend character change (break of last swing against prevailing swing trend)
  if (highs.length >= 2 && lows.length >= 2) {
    const hPrev = highs[highs.length - 2].price, hLast = highs[highs.length - 1].price;
    const lPrev = lows[lows.length - 2].price, lLast = lows[lows.length - 1].price;
    const downTrend = hLast < hPrev && lLast < lPrev;
    const upTrend = hLast > hPrev && lLast > lPrev;
    if (downTrend && last.close > hLast && last.close > last.open) add('CHOCH_BULL', 'Change of Character ↑ (CHoCH)', 'BULLISH', 'Price Action', 'Downtrend broken: close above last swing high');
    if (upTrend && last.close < lLast && last.close < last.open) add('CHOCH_BEAR', 'Change of Character ↓ (CHoCH)', 'BEARISH', 'Price Action', 'Uptrend broken: close below last swing low');
  }

  // ICT "One Setup for Life": Stop Hunt + Inversion FVG (IFVG) & Breaker Block reversal on closed candle (1:2 RR)
  {
    const engRecent = engCandles.slice(-30);
    const engSwings = findSwings(engRecent, 2);
    const stopHuntWin = engRecent.slice(-10);
    const stopHuntHi = stopHuntWin.length ? Math.max(...stopHuntWin.map((c) => c.high)) : engC2.high;
    const stopHuntLo = stopHuntWin.length ? Math.min(...stopHuntWin.map((c) => c.low)) : engC2.low;

    // 1st Confirmation: Inversion FVG (candle closes beyond prior opposite FVG, entry on next candle open = engC2.close)
    if (engIsToday && engRecent.length >= 6) {
      for (let k = engRecent.length - 2; k >= 3; k--) {
        const cA = engRecent[k - 2];
        const cC = engRecent[k];
        // Prior Bullish FVG (cC.low > cA.high) inverted bearish when engC2 closes below cA.high
        if (cC.low > cA.high && engC2.close < cA.high && engC1.close >= cA.high && engC2.close < engC2.open) {
          const sl = Math.max(stopHuntHi, cC.low, engC2.high) * 1.001;
          const risk = sl - engC2.close;
          add('INVERSION_FVG_BEAR', 'Inversion FVG ↓ (ICT)', 'BEARISH', 'Price Action', `Stop Hunt + closed below IFVG ${cA.high.toFixed(2)}–${cC.low.toFixed(2)} (1:2 RR)`, engTime, engCandles, { entry: engC2.close, sl, target1: engC2.close - 2 * risk, target2: engC2.close - 3 * risk });
          break;
        }
        // Prior Bearish FVG (cC.high < cA.low) inverted bullish when engC2 closes above cA.low
        if (cC.high < cA.low && engC2.close > cA.low && engC1.close <= cA.low && engC2.close > engC2.open) {
          const sl = Math.min(stopHuntLo, cC.high, engC2.low) * 0.999;
          const risk = engC2.close - sl;
          add('INVERSION_FVG_BULL', 'Inversion FVG ↑ (ICT)', 'BULLISH', 'Price Action', `Stop Hunt + closed above IFVG ${cC.high.toFixed(2)}–${cA.low.toFixed(2)} (1:2 RR)`, engTime, engCandles, { entry: engC2.close, sl, target1: engC2.close + 2 * risk, target2: engC2.close + 3 * risk });
          break;
        }
      }
    }

    // 2nd Confirmation: Breaker Block (Stop Hunt above swing high / below swing low + close beyond breaker level)
    if (engIsToday && engSwings.highs.length >= 1) {
      const priorHighs = engSwings.highs.filter((s) => s.index < engRecent.length - 3);
      if (priorHighs.length) {
        const lvl = priorHighs[priorHighs.length - 1].price;
        const sweptAbove = engRecent.slice(-8, -1).some((c) => c.high > lvl);
        if (sweptAbove && engC2.close < lvl && engC1.close >= lvl * 0.998 && engC2.close < engC2.open) {
          const sl = Math.max(stopHuntHi, engC2.high) * 1.001;
          const risk = sl - engC2.close;
          add('BREAKER_BEAR', 'Breaker Block Reversal ↓', 'BEARISH', 'Price Action', `Stop Hunt above ${lvl.toFixed(2)} + closed below Breaker (1:2 RR)`, engTime, engCandles, { entry: engC2.close, sl, target1: engC2.close - 2 * risk, target2: engC2.close - 3 * risk });
        }
      }
    }
    if (engIsToday && engSwings.lows.length >= 1) {
      const priorLows = engSwings.lows.filter((s) => s.index < engRecent.length - 3);
      if (priorLows.length) {
        const lvl = priorLows[priorLows.length - 1].price;
        const sweptBelow = engRecent.slice(-8, -1).some((c) => c.low < lvl);
        if (sweptBelow && engC2.close > lvl && engC1.close <= lvl * 1.002 && engC2.close > engC2.open) {
          const sl = Math.min(stopHuntLo, engC2.low) * 0.999;
          const risk = engC2.close - sl;
          add('BREAKER_BULL', 'Breaker Block Reversal ↑', 'BULLISH', 'Price Action', `Stop Hunt below ${lvl.toFixed(2)} + closed above Breaker (1:2 RR)`, engTime, engCandles, { entry: engC2.close, sl, target1: engC2.close + 2 * risk, target2: engC2.close + 3 * risk });
        }
      }
    }
  }

  // Fib 61.8% confluence reversal on the recent leg
  {
    const leg = recent;
    let troughIdx = 0, peakAfterIdx = -1;
    for (let i = 0; i < leg.length; i++) if (leg[i].low < leg[troughIdx].low) troughIdx = i;
    for (let i = troughIdx; i < leg.length; i++) if (peakAfterIdx < 0 || leg[i].high > leg[peakAfterIdx].high) peakAfterIdx = i;
    if (troughIdx > 2 && peakAfterIdx > troughIdx + 2) {
      const legHigh = Math.max(...leg.slice(0, troughIdx + 1).map((c) => c.high));
      const legLow = leg[troughIdx].low;
      const fib = legLow + 0.618 * (legHigh - legLow);
      if (last.low <= fib * 1.003 && last.low >= fib * 0.994 && last.close > last.open && last.close > prev.high) {
        add('FIB_618_REVERSAL_BULL', 'Fib 61.8% Confluence Reversal ↑', 'BULLISH', 'Price Action', `Bounced at 61.8% retracement ${fib.toFixed(2)} (${legLow.toFixed(2)}–${legHigh.toFixed(2)})`);
      }
    }
    let peakIdx = 0, troughAfterIdx = -1;
    for (let i = 0; i < leg.length; i++) if (leg[i].high > leg[peakIdx].high) peakIdx = i;
    for (let i = peakIdx; i < leg.length; i++) if (troughAfterIdx < 0 || leg[i].low < leg[troughAfterIdx].low) troughAfterIdx = i;
    if (peakIdx > 2 && troughAfterIdx > peakIdx + 2) {
      const legLow2 = Math.min(...leg.slice(0, peakIdx + 1).map((c) => c.low));
      const legHigh2 = leg[peakIdx].high;
      const fib2 = legHigh2 - 0.618 * (legHigh2 - legLow2);
      if (last.high >= fib2 * 0.997 && last.high <= fib2 * 1.006 && last.close < last.open && last.close < prev.low) {
        add('FIB_618_REVERSAL_BEAR', 'Fib 61.8% Confluence Reversal ↓', 'BEARISH', 'Price Action', `Rejected at 61.8% retracement ${fib2.toFixed(2)}`);
      }
    }
  }

  // Demand / Supply zone retest (rally-base-rally / drop-base-drop style bases) on closed candle
  {
    const engRecent = engCandles.slice(-30);
    const scanFrom = Math.max(0, engRecent.length - 20);
    for (let end = engRecent.length - 3; end >= Math.max(scanFrom, 6); end--) {
      for (const len of [3, 4, 5]) {
        const start = end - len + 1;
        if (start < 5) continue;
        const base = engRecent.slice(start, end + 1);
        const bHi = Math.max(...base.map((c) => c.high));
        const bLo = Math.min(...base.map((c) => c.low));
        if (bLo <= 0 || ((bHi - bLo) / bLo) * 100 > 0.65) continue;
        const prevClose5 = engRecent[start - 5]?.close;
        const baseClose = base[base.length - 1].close;
        const impulseIntoBase = prevClose5 ? ((baseClose - prevClose5) / prevClose5) * 100 : 0;
        const engulfBullNow = detected.some((d) => d.code === 'BULLISH_ENGULFING');
        const engulfBearNow = detected.some((d) => d.code === 'BEARISH_ENGULFING');
        if (engIsToday && impulseIntoBase < -0.5 && engC2.low <= bHi * 1.002 && engC2.low >= bLo * 0.996 && engC2.close > engC2.open && (engulfBullNow || engC2.close > bHi)) {
          const sl = Math.min(bLo, engC2.low) * 0.999;
          const risk = engC2.close - sl;
          add('DEMAND_ZONE_RETEST', 'Demand Zone Retest ↑ (RBR/DBR)', 'BULLISH', 'Price Action', `Returned to Demand Zone ${bLo.toFixed(2)}–${bHi.toFixed(2)} & bounced`, engTime, engCandles, { entry: engC2.close, sl, target1: engC2.close + 2 * risk, target2: engC2.close + 3 * risk });
        }
        if (engIsToday && impulseIntoBase > 0.5 && engC2.high >= bLo * 0.998 && engC2.high <= bHi * 1.004 && engC2.close < engC2.open && (engulfBearNow || engC2.close < bLo)) {
          const sl = Math.max(bHi, engC2.high) * 1.001;
          const risk = sl - engC2.close;
          add('SUPPLY_ZONE_RETEST', 'Supply Zone Retest ↓ (RBD/DBD)', 'BEARISH', 'Price Action', `Returned to Supply Zone ${bLo.toFixed(2)}–${bHi.toFixed(2)} & rejected`, engTime, engCandles, { entry: engC2.close, sl, target1: engC2.close - 2 * risk, target2: engC2.close - 3 * risk });
        }
      }
      if (detected.some((d) => d.code === 'DEMAND_ZONE_RETEST' || d.code === 'SUPPLY_ZONE_RETEST')) break;
    }
  }

  // Cup & Handle (loose structural check on last 50)
  if (recent.length >= 30) {
    const leftHigh = Math.max(...recent.slice(0, 8).map((c) => c.high));
    const trough = Math.min(...recent.map((c) => c.low));
    const rightHigh = Math.max(...recent.slice(-10).map((c) => c.high));
    const depthPct = ((leftHigh - trough) / leftHigh) * 100;
    if (pctDiff(leftHigh, rightHigh) <= 1.2 && depthPct >= 3 && depthPct <= 25 && last.close >= rightHigh * 0.998 && last.close > last.open) {
      add('CUP_AND_HANDLE', 'Cup & Handle', 'BULLISH', 'Chart Pattern', `Rounded base depth ${depthPct.toFixed(1)}%, rim ~${rightHigh.toFixed(2)}`);
    }
  }

  // Bullish / Bearish Pennant (pole + converging flag, only if flag not already tagged)
  if (recent.length >= 18 && !detected.some((d) => d.code === 'BULLISH_FLAG' || d.code === 'BEARISH_FLAG')) {
    const poleStart2 = recent[recent.length - 18].close;
    const poleMid2 = recent[recent.length - 10].close;
    const move2 = ((poleMid2 - poleStart2) / poleStart2) * 100;
    const pen = recent.slice(-8);
    const pHi = Math.max(...pen.map((c) => c.high));
    const pLo = Math.min(...pen.map((c) => c.low));
    const penRange = pLo > 0 ? ((pHi - pLo) / pLo) * 100 : 99;
    const firstHalfRange = Math.max(...pen.slice(0, 4).map((c) => c.high)) - Math.min(...pen.slice(0, 4).map((c) => c.low));
    const secondHalfRange = Math.max(...pen.slice(4).map((c) => c.high)) - Math.min(...pen.slice(4).map((c) => c.low));
    if (move2 > 1.2 && penRange < 0.9 && secondHalfRange < firstHalfRange && last.close >= pHi * 0.998) {
      add('BULLISH_PENNANT', 'Bullish Pennant', 'BULLISH', 'Chart Pattern', `Pole +${move2.toFixed(1)}% then contracting pennant breakout`);
    }
    if (move2 < -1.2 && penRange < 0.9 && secondHalfRange < firstHalfRange && last.close <= pLo * 1.002) {
      add('BEARISH_PENNANT', 'Bearish Pennant', 'BEARISH', 'Chart Pattern', `Pole ${move2.toFixed(1)}% then contracting pennant breakdown`);
    }
  }

  // ICT Kill Zones by candle timestamp (IST): London 12:30–15:30, New York 18:30–21:30
  try {
    const ts = Number(last.timestamp) || 0;
    if (ts > 0) {
      const d = new Date(ts < 1e12 ? ts * 1000 : ts);
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
      const hh = Number(parts.find((x) => x.type === 'hour')?.value || 0);
      const mm = Number(parts.find((x) => x.type === 'minute')?.value || 0);
      const mins = hh * 60 + mm;
      if (mins >= 12 * 60 + 30 && mins <= 15 * 60 + 30) add('KILL_ZONE_LONDON', 'Kill Zone: London Open', 'NEUTRAL', 'Time Window', 'High-volatility ICT London kill zone (IST 12:30–15:30)');
      else if (mins >= 20 * 60 && mins <= 21 * 60 + 30) add('KILL_ZONE_NEWYORK', 'Kill Zone: New York Open', 'NEUTRAL', 'Time Window', 'ICT New York AM kill zone 9:30–11:00 AM EST (IST 20:00–21:30)');
    }
  } catch (_) {}

  // ── Batch 3 (SMC checklist series): OTE, Silver Bullet, Asian sweep, A+ score ──
  const istMinsOf = (ts) => {
    const t = Number(ts) || 0;
    if (t <= 0) return null;
    const d = new Date(t < 1e12 ? t * 1000 : t);
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
    return Number(parts.find((x) => x.type === 'hour')?.value || 0) * 60 + Number(parts.find((x) => x.type === 'minute')?.value || 0);
  };
  const nowMins = istMinsOf(last.timestamp);
  const inLondonKZ = nowMins !== null && nowMins >= 12 * 60 + 30 && nowMins <= 15 * 60 + 30;
  const inNyKZ = nowMins !== null && nowMins >= 20 * 60 && nowMins <= 21 * 60 + 30;
  const inSilverBullet = nowMins !== null && nowMins >= 20 * 60 + 30 && nowMins <= 21 * 60 + 30;

  // Recent FVGs (last 10 candles) with CE (50%) levels
  const recentFvgs = [];
  for (let i = Math.max(2, n - 10); i < n; i++) {
    const a = candles[i - 2], c = candles[i];
    if (c.low > a.high) recentFvgs.push({ bias: 'BULLISH', lo: a.high, hi: c.low, ce: (a.high + c.low) / 2 });
    if (c.high < a.low) recentFvgs.push({ bias: 'BEARISH', lo: c.high, hi: a.low, ce: (c.high + a.low) / 2 });
  }
  const nearCe = (bias) => recentFvgs.some((g) => g.bias === bias && last.low <= g.ce * 1.002 && last.high >= g.ce * 0.998);

  // Silver Bullet: 10:00–11:00 AM EST (IST 20:30–21:30) FVG/CE pullback entry
  if (inSilverBullet && nearCe('BULLISH') && last.close > last.open) {
    add('SILVER_BULLET_BULL', 'Silver Bullet ↑ (NY 10–11AM)', 'BULLISH', 'Time Window', 'FVG CE pullback entry inside Silver Bullet window (IST 20:30–21:30)');
  }
  if (inSilverBullet && nearCe('BEARISH') && last.close < last.open) {
    add('SILVER_BULLET_BEAR', 'Silver Bullet ↓ (NY 10–11AM)', 'BEARISH', 'Time Window', 'Bearish FVG CE pullback entry inside Silver Bullet window');
  }

  // OTE zone (61.8–78.6% retracement) + FVG/engulf confirmation
  {
    const leg2 = recent;
    let tIdx = 0, pIdx = -1;
    for (let i = 0; i < leg2.length; i++) if (leg2[i].low < leg2[tIdx].low) tIdx = i;
    for (let i = tIdx; i < leg2.length; i++) if (pIdx < 0 || leg2[i].high > leg2[pIdx].high) pIdx = i;
    if (pIdx > tIdx + 3) {
      const hi = leg2[pIdx].high, lo = leg2[tIdx].low, rangeLeg = hi - lo;
      const oteHi = hi - 0.618 * rangeLeg, oteLo = hi - 0.786 * rangeLeg;
      const hasFvgBull = detected.some((d) => d.code === 'FVG_BULLISH');
      const engulfBull = detected.some((d) => d.code === 'BULLISH_ENGULFING');
      if (last.low <= oteHi && last.low >= oteLo * 0.998 && last.close > last.open && (hasFvgBull || engulfBull || nearCe('BULLISH'))) {
        add('OTE_ENTRY_BULL', 'OTE Zone Entry ↑ (61.8–78.6%)', 'BULLISH', 'Price Action', `Price in discount OTE ${oteLo.toFixed(2)}–${oteHi.toFixed(2)} with FVG/confirmation`);
      }
    }
    let pkIdx = 0, trIdx = -1;
    for (let i = 0; i < leg2.length; i++) if (leg2[i].high > leg2[pkIdx].high) pkIdx = i;
    for (let i = pkIdx; i < leg2.length; i++) if (trIdx < 0 || leg2[i].low < leg2[trIdx].low) trIdx = i;
    if (trIdx > pkIdx + 3) {
      const hi2 = leg2[pkIdx].high, lo2 = leg2[trIdx].low, rangeLeg2 = hi2 - lo2;
      const oteLo2 = lo2 + 0.618 * rangeLeg2, oteHi2 = lo2 + 0.786 * rangeLeg2;
      const hasFvgBear = detected.some((d) => d.code === 'FVG_BEARISH');
      const engulfBear = detected.some((d) => d.code === 'BEARISH_ENGULFING');
      if (last.high >= oteLo2 && last.high <= oteHi2 * 1.002 && last.close < last.open && (hasFvgBear || engulfBear || nearCe('BEARISH'))) {
        add('OTE_ENTRY_BEAR', 'OTE Zone Entry ↓ (61.8–78.6%)', 'BEARISH', 'Price Action', `Price in premium OTE ${oteLo2.toFixed(2)}–${oteHi2.toFixed(2)} with FVG/confirmation`);
      }
    }
  }

  // Asian range sweep (first-hour range swept & reversed) — London KZ manipulation style
  {
    const withTs = candles.filter((c) => Number(c.timestamp) > 0);
    let firstHour;
    if (withTs.length >= 6 && istMinsOf(withTs[0].timestamp) !== null) {
      firstHour = withTs.filter((c) => { const m = istMinsOf(c.timestamp); return m !== null && m < 10 * 60 + 15; });
    } else {
      firstHour = candles.slice(0, Math.min(12, n - 12));
    }
    if (firstHour.length >= 3) {
      const aHi = Math.max(...firstHour.map((c) => c.high));
      const aLo = Math.min(...firstHour.map((c) => c.low));
      if (last.low < aLo && last.close > aLo && last.close > last.open) {
        add('ASIAN_RANGE_SWEEP_BULL', 'Asian Range Sweep ↑', 'BULLISH', 'Price Action', `Swept first-hour low ${aLo.toFixed(2)} (SSL) & reversed up`);
      }
      if (last.high > aHi && last.close < aHi && last.close < last.open) {
        add('ASIAN_RANGE_SWEEP_BEAR', 'Asian Range Sweep ↓', 'BEARISH', 'Price Action', `Swept first-hour high ${aHi.toFixed(2)} (BSL) & reversed down`);
      }
    }
  }
  // SMC 7-step checklist composite (HTF bias, liquidity, BOS, kill zone, FVG/OB@OTE, entry@CE)
  {
    let htbias = null;
    if (highs.length >= 2 && lows.length >= 2) {
      const hP = highs[highs.length - 2].price, hL = highs[highs.length - 1].price;
      const lP = lows[lows.length - 2].price, lL = lows[lows.length - 1].price;
      if (hL > hP && lL > lP) htbias = 'BULLISH';
      else if (hL < hP && lL < lP) htbias = 'BEARISH';
    }
    if (htbias) {
      const has = (code) => detected.some((d) => d.code === code);
      const eqHighs = highs.length >= 2 && pctDiff(highs[highs.length - 2].price, highs[highs.length - 1].price) <= 0.4;
      const eqLows = lows.length >= 2 && pctDiff(lows[lows.length - 2].price, lows[lows.length - 1].price) <= 0.4;
      const liqMarked = htbias === 'BULLISH' ? eqLows : eqHighs;
      const swept = htbias === 'BULLISH'
        ? (has('BULLISH_FAKEOUT') || has('LIQUIDITY_HUNT_BREAK_BULL') || has('ASIAN_RANGE_SWEEP_BULL'))
        : (has('BEARISH_FAKEOUT') || has('LIQUIDITY_HUNT_BREAK_BEAR') || has('ASIAN_RANGE_SWEEP_BEAR'));
      const bos = htbias === 'BULLISH'
        ? (has('BOS_RETEST_BULL') || has('EXPANSION_BREAKOUT_BULL') || has('CHOCH_BULL'))
        : (has('SUPPLY_OB_RETEST') || has('EXPANSION_BREAKOUT_BEAR') || has('CHOCH_BEAR'));
      const kz = inLondonKZ || inNyKZ;
      const fvgOb = htbias === 'BULLISH'
        ? (has('OTE_ENTRY_BULL') || has('FVG_BULLISH') || has('DEMAND_ZONE_RETEST'))
        : (has('OTE_ENTRY_BEAR') || has('FVG_BEARISH') || has('SUPPLY_ZONE_RETEST'));
      const ceEntry = nearCe(htbias);
      const checks = [
        ['HTF bias', true],
        ['Liquidity marked', liqMarked],
        ['Liquidity swept', swept],
        ['BOS/displacement', bos],
        ['Kill zone', kz],
        ['FVG/OB at OTE', fvgOb],
        ['Entry near CE', ceEntry]
      ];
      const score = checks.filter((c) => c[1]).length;
      const detail = `SMC checklist ${score}/7 [${checks.map((c) => `${c[1] ? '✓' : '✗'}${c[0]}`).join(' · ')}]${score >= 6 ? ' — A+ setup, full confidence' : ''}`;
      if (score >= 6) {
        add(htbias === 'BULLISH' ? 'SMC_A_PLUS_LONG' : 'SMC_A_PLUS_SHORT', htbias === 'BULLISH' ? 'SMC A+ Long Setup (6+/7)' : 'SMC A+ Short Setup (6+/7)', htbias, 'SMC Checklist', detail);
      } else if (score >= 5) {
        add(htbias === 'BULLISH' ? 'SMC_SETUP_LONG' : 'SMC_SETUP_SHORT', htbias === 'BULLISH' ? 'SMC Long Setup (5/7)' : 'SMC Short Setup (5/7)', htbias, 'SMC Checklist', detail);
      }
    }
  }
  // ── Batch 4: Fresh OB formation, volume momentum, engulfing at S/R, SMC sell combo ──
  const avgVol10 = last10.reduce((a, c) => a + Number(c.volume || 0), 0) / Math.max(last10.length, 1);
  // Breakout momentum with volume confirmation
  if (avgVol10 > 0 && Number(last.volume || 0) >= 1.8 * avgVol10 && last.close > hi10 && last.close > last.open) {
    add('MOMENTUM_BREAKOUT_BULL', 'Momentum Breakout ↑ (Volume)', 'BULLISH', 'Momentum', `Broke 10-candle high on ${((Number(last.volume) / avgVol10)).toFixed(1)}x volume`);
  }
  if (avgVol10 > 0 && Number(last.volume || 0) >= 1.8 * avgVol10 && last.close < lo10 && last.close < last.open) {
    add('MOMENTUM_BREAKOUT_BEAR', 'Momentum Breakout ↓ (Volume)', 'BEARISH', 'Momentum', `Broke 10-candle low on ${((Number(last.volume) / avgVol10)).toFixed(1)}x volume`);
  }
  // Strong momentum surge: 4 of last 5 closes progressing HH/HL with large bodies
  {
    const w = candles.slice(-5);
    const bullRun = w.filter((c) => c.close > c.open).length >= 4 && w[4].close > w[0].close && bodyOf(w[4]) / rngOf(w[4]) >= 0.6;
    const bearRun = w.filter((c) => c.close < c.open).length >= 4 && w[4].close < w[0].close && bodyOf(w[4]) / rngOf(w[4]) >= 0.6;
    if (bullRun) add('MOMENTUM_SURGE_BULL', 'Strong Bullish Momentum', 'BULLISH', 'Momentum', '4/5 green candles, strong follow-through body');
    if (bearRun) add('MOMENTUM_SURGE_BEAR', 'Strong Bearish Momentum', 'BEARISH', 'Momentum', '4/5 red candles, strong follow-through body');
  }
  // Fresh Order Block formation: displacement candle leaves opposite candle as new OB
  if (r >= 1.8 * avgRange(last10) && b / r >= 0.65) {
    if (last.close > last.open && prev.close < prev.open) {
      add('FRESH_OB_BULL', 'Fresh Bullish OB Formed', 'BULLISH', 'Price Action', `Displacement green off last red candle zone ${prev.low.toFixed(2)}–${prev.high.toFixed(2)} (demand OB)`);
    }
    if (last.close < last.open && prev.close > prev.open) {
      add('FRESH_OB_BEAR', 'Fresh Bearish OB Formed', 'BEARISH', 'Price Action', `Displacement red off last green candle zone ${prev.low.toFixed(2)}–${prev.high.toFixed(2)} (supply OB)`);
    }
  }
  // Engulfing exactly at key swing support / resistance (on closed candle)
  {
    const swingLo = Math.min(...engCandles.slice(-25).map((c) => c.low));
    const swingHi = Math.max(...engCandles.slice(-25).map((c) => c.high));
    if (detected.some((d) => d.code === 'BULLISH_ENGULFING') && Math.min(engC1.low, engC2.low) <= swingLo * 1.004) {
      const sl = Math.min(swingLo, engC1.low, engC2.low) * 0.999;
      const risk = engC2.close - sl;
      const t1 = swingHi > engC2.close && (swingHi - engC2.close) >= 1.5 * risk ? swingHi : engC2.close + 2 * risk;
      add('ENGULF_AT_SUPPORT_BULL', 'Engulfing at Support ↑', 'BULLISH', 'Candlestick', `Bullish engulfing right at key support ${swingLo.toFixed(2)}`, engTime, engCandles, { entry: engC2.close, sl, target1: t1 });
    }
    if (detected.some((d) => d.code === 'BEARISH_ENGULFING') && Math.max(engC1.high, engC2.high) >= swingHi * 0.996) {
      const sl = Math.max(swingHi, engC1.high, engC2.high) * 1.001;
      const risk = sl - engC2.close;
      const t1 = swingLo < engC2.close && (engC2.close - swingLo) >= 1.5 * risk ? swingLo : engC2.close - 2 * risk;
      add('ENGULF_AT_RESISTANCE_BEAR', 'Engulfing at Resistance ↓', 'BEARISH', 'Candlestick', `Bearish engulfing right at key resistance ${swingHi.toFixed(2)}`, engTime, engCandles, { entry: engC2.close, sl, target1: t1 });
    }
  }
  // Fresh supply sell combo: momentum shift (CHoCH/breaker) + supply-zone rejection
  {
    const shiftBear = detected.some((d) => ['CHOCH_BEAR', 'BREAKER_BEAR', 'INVERSION_FVG_BEAR'].includes(d.code));
    const supplyRej = detected.some((d) => ['SUPPLY_ZONE_RETEST', 'SUPPLY_OB_RETEST', 'ENGULF_AT_RESISTANCE_BEAR'].includes(d.code));
    if (shiftBear && supplyRej && last.close < last.open) {
      add('FRESH_SUPPLY_SELL', 'Fresh Supply — Sell Setup ↓', 'BEARISH', 'SMC Checklist', 'Momentum shift + retrace into fresh supply OB + bearish rejection (sell on confirmation)');
    }
    const shiftBull = detected.some((d) => ['CHOCH_BULL', 'BREAKER_BULL', 'INVERSION_FVG_BULL'].includes(d.code));
    const demandRej = detected.some((d) => ['DEMAND_ZONE_RETEST', 'ENGULF_AT_SUPPORT_BULL'].includes(d.code));
    if (shiftBull && demandRej && last.close > last.open) {
      add('FRESH_DEMAND_BUY', 'Fresh Demand — Buy Setup ↑', 'BULLISH', 'SMC Checklist', 'Momentum shift + retrace into fresh demand OB + bullish rejection (buy on confirmation)');
    }
  }
  // Only keep the 7 requested setups enabled (Engulfing, Engulfing at S/R, Marubozu, ICT IFVG, Breaker, Demand/Supply Zone),
  // and filter out setups whose Stop Loss has already been broken by live LTP.
  const ENABLED_PATTERNS = new Set([
    'BULLISH_ENGULFING',
    'BEARISH_ENGULFING',
    'ENGULF_AT_SUPPORT_BULL',
    'ENGULF_AT_RESISTANCE_BEAR',
    'BULLISH_MARUBOZU',
    'BEARISH_MARUBOZU',
    'INVERSION_FVG_BULL',
    'INVERSION_FVG_BEAR',
    'BREAKER_BULL',
    'BREAKER_BEAR',
    'DEMAND_ZONE_RETEST',
    'SUPPLY_ZONE_RETEST'
  ]);
  const ltp = Number(liveLtp);
  return detected.filter((d) => {
    if (!ENABLED_PATTERNS.has(d.code)) return false;
    if (Number.isFinite(ltp) && ltp > 0 && d.plan?.sl) {
      if (d.bias === 'BULLISH' && ltp <= d.plan.sl) return false;
      if (d.bias === 'BEARISH' && ltp >= d.plan.sl) return false;
    }
    return true;
  });
}
