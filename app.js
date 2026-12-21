import { INDICES, DEFAULT_CONFIG, DEFAULT_LOT_SIZES, DEFAULT_MOMENTUM_STOCKS } from './instruments.js';
import { getIstTimeInfo, hasBrokerCredentials, getBrokerDisplayName } from './brokerApi.js';
import { generateMstockTypeAToken } from './mstockApi.js';
import { fetchCryptoTickers, analyzeCoin } from './crypto.js';

const root = document.getElementById('app');

let activeTab = 'radar'; // 'radar' | 'signals' | 'screeners' | 'settings' | 'crypto'
let stockFilter = 'ALL'; // 'ALL' | 'SIGNALS' | 'PATTERNS' | 'ALIGNED' | 'ENGULF_12PM'
let selectedPatternCode = 'ALL'; // 'ALL' or exact pattern code/label
let screenerTab = 'GAINERS'; // 'GAINERS' | 'LOSERS' | 'OPEN_LOW' | 'OPEN_HIGH' | 'BREAKOUT' | 'PATTERNS'
let globalMarkets = { loading: false, at: 0, region: 'US', rows: [], error: '' };
let calcState = { capital: 100000, riskPct: 1, entry: 100, sl: 95, target: 112 };
let searchQuery = '';
let config = { ...DEFAULT_CONFIG };
let radarState = null;
let pollTimer = null;
let isScanning = false;
let lastAlertCountSeen = 0;
let cloudPushMsg = '';
let mstockGenMsg = '';
let cryptoState = { loading: false, error: '', rows: [], search: '', selected: 'BTCUSDT', analysis: null, analysisLoading: false, updatedAt: 0 };
let cryptoTimer = null;
let detail = null; // { type:'crypto'|'stock', sym, loading, tfs:{}, activeTf, error }
const PAPER_START_CAPITAL = 1500000;
let paperTrades = []; // [{ id, segment, symbol, baseSymbol, side:'BUY'|'SELL', lots, lotSize, qty, entry, sl, target, status:'OPEN'|'CLOSED', openedAt, closedAt, exitPrice, exitReason, pnl }]
let paperDraft = { segment: 'EQUITY', symbol: 'RELIANCE', optSide: 'CE', optStrike: '', lots: 1, entry: '', sl: '', target: '' };
const CRYPTO_TFS = ['1s','1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M'];

function playChime(isBullish) {
  if (!config.soundEnabled) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isBullish ? 880 : 440, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(isBullish ? 1320 : 280, ctx.currentTime + 0.18);
    gain.gain.setValueAtTime(0.18, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.24);
  } catch (_) {}
}

function formatNum(n) {
  if (!Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function computePivots(ohlc) {
  if (!ohlc) return null;
  const h = Number(ohlc.high || 0);
  const l = Number(ohlc.low || 0);
  const c = Number(ohlc.close || 0);
  if (h <= 0 || l <= 0 || c <= 0) return null;
  const pp = (h + l + c) / 3;
  return {
    pp,
    r1: 2 * pp - l,
    s1: 2 * pp - h,
    r2: pp + (h - l),
    s2: pp - (h - l),
    r3: h + 2 * (pp - l),
    s3: l - 2 * (h - pp)
  };
}

async function loadGlobalMarkets(force = false) {
  if (globalMarkets.loading) return;
  if (!force && Date.now() - globalMarkets.at < 60000 && globalMarkets.rows.length) return;
  globalMarkets.loading = true;
  globalMarkets.error = '';
  if (activeTab === 'screeners') render();
  try {
    if (config.mode === 'CLOUD' && config.cloudUrl) {
      const r = await fetch(`${config.cloudUrl}/api/global`, { headers: { 'x-desk-key': config.deskKey || '' } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
      globalMarkets.rows = j.markets || [];
    } else {
      const syms = [
        { region: 'US', name: 'DOW JONES', ticker: '^DJI' },
        { region: 'US', name: 'NASDAQ', ticker: '^IXIC' },
        { region: 'US', name: 'S&P 500', ticker: '^GSPC' },
        { region: 'Europe', name: 'FTSE 100', ticker: '^FTSE' },
        { region: 'Europe', name: 'DAX', ticker: '^GDAXI' },
        { region: 'Asia', name: 'NIKKEI 225', ticker: '^N225' },
        { region: 'Asia', name: 'HANG SENG', ticker: '^HSI' }
      ];
      const res = await Promise.allSettled(syms.map(async (g) => {
        const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(g.ticker)}?interval=1d&range=2d`);
        const j = await r.json().catch(() => ({}));
        const meta = j?.chart?.result?.[0]?.meta;
        const price = Number(meta?.regularMarketPrice || 0);
        const prev = Number(meta?.chartPreviousClose || meta?.previousClose || price || 1);
        return { ...g, price, change: price - prev, changePct: prev > 0 ? ((price - prev) / prev) * 100 : 0 };
      }));
      globalMarkets.rows = res.filter((x) => x.status === 'fulfilled' && x.value.price > 0).map((x) => x.value);
    }
    globalMarkets.at = Date.now();
  } catch (e) {
    globalMarkets.error = e.message;
  } finally {
    globalMarkets.loading = false;
    if (activeTab === 'screeners') render();
  }
}

function renderScreenersTab(allStocks, idxSnap, fno) {
  let list = [...allStocks];
  if (screenerTab === 'GAINERS') {
    list = list.filter((s) => (s.changePct || 0) > 0).sort((a, b) => (b.changePct || 0) - (a.changePct || 0));
  } else if (screenerTab === 'LOSERS') {
    list = list.filter((s) => (s.changePct || 0) < 0).sort((a, b) => (a.changePct || 0) - (b.changePct || 0));
  } else if (screenerTab === 'OPEN_LOW') {
    list = list.filter((s) => {
      const o = Number(s.ohlc?.open || 0), l = Number(s.ohlc?.low || 0);
      return o > 0 && l > 0 && Math.abs(o - l) / l <= 0.0025;
    }).sort((a, b) => (b.changePct || 0) - (a.changePct || 0));
  } else if (screenerTab === 'OPEN_HIGH') {
    list = list.filter((s) => {
      const o = Number(s.ohlc?.open || 0), h = Number(s.ohlc?.high || 0);
      return o > 0 && h > 0 && Math.abs(o - h) / h <= 0.0025;
    }).sort((a, b) => (a.changePct || 0) - (b.changePct || 0));
  } else if (screenerTab === 'BREAKOUT') {
    list = list.filter((s) => s.signal === 'BREAKOUT_HIGH' || s.signal === 'BREAKOUT_LOW');
  } else if (screenerTab === 'PATTERNS') {
    list = list.filter((s) => (s.patterns || []).length > 0);
  }

  const piv = computePivots(idxSnap?.ohlc);
  const gRows = globalMarkets.rows.filter((r) => r.region === globalMarkets.region);
  const riskAmt = (Number(calcState.capital) * Number(calcState.riskPct)) / 100;
  const slDiff = Math.abs(Number(calcState.entry) - Number(calcState.sl));
  const qty = slDiff > 0 ? Math.floor(riskAmt / slDiff) : 0;
  const rewardPerShare = Math.abs(Number(calcState.target) - Number(calcState.entry));
  const rr = slDiff > 0 ? (rewardPerShare / slDiff).toFixed(2) : '—';

  return `
    <div class="card">
      <div class="row-between" style="margin-bottom:8px;">
        <strong>📊 Live Stock Screeners</strong>
        <button class="btn primary" id="btnManualFullScan">⟳ Scan All &amp; Patterns</button>
      </div>
      <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px;">
        <button class="idx-btn ${screenerTab === 'GAINERS' ? 'active' : ''}" data-scr="GAINERS">🔥 Top Gainers</button>
        <button class="idx-btn ${screenerTab === 'LOSERS' ? 'active' : ''}" data-scr="LOSERS">📉 Top Losers</button>
        <button class="idx-btn ${screenerTab === 'OPEN_LOW' ? 'active' : ''}" data-scr="OPEN_LOW">🟢 Open = Low</button>
        <button class="idx-btn ${screenerTab === 'OPEN_HIGH' ? 'active' : ''}" data-scr="OPEN_HIGH">🔴 Open = High</button>
        <button class="idx-btn ${screenerTab === 'BREAKOUT' ? 'active' : ''}" data-scr="BREAKOUT">⚡ Breakouts</button>
        <button class="idx-btn ${screenerTab === 'PATTERNS' ? 'active' : ''}" data-scr="PATTERNS">🧩 Patterns</button>
      </div>
      <div style="overflow-x:auto;max-height:240px;">
        <table>
          <thead><tr><th>Stock</th><th>LTP</th><th>Chg %</th><th>Open / H / L</th><th>Signal &amp; Patterns</th></tr></thead>
          <tbody>
            ${list.slice(0, 20).map((s) => `
              <tr data-stock-sym="${s.symbol}" style="cursor:pointer;">
                <td><strong>${s.symbol}</strong><div class="sub">${s.indexGroup || ''}</div></td>
                <td><strong>${formatNum(s.ltp)}</strong></td>
                <td class="${s.changePct >= 0 ? 'pos' : 'neg'}"><strong>${s.changePct >= 0 ? '+' : ''}${(s.changePct || 0).toFixed(2)}%</strong></td>
                <td class="sub">O ${formatNum(s.ohlc?.open)}<br/>H ${formatNum(s.ohlc?.high)} / L ${formatNum(s.ohlc?.low)}</td>
                <td><span class="sig-badge sig-${s.signal}">${s.signalLabel || s.signal}</span>${(s.patterns || []).length ? `<div style="margin-top:3px;">${renderPatternChips(s.patterns)}</div>` : ''}</td>
              </tr>
            `).join('') || '<tr><td colspan="5" class="sub" style="text-align:center;padding:12px;">No matching stocks yet — click Scan.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="row-between" style="margin-bottom:6px;">
        <strong>🎯 Option Chain Analysis (${config.selectedIndexKey})</strong>
        <span class="sub">${fno?.expiry ? `Exp ${fno.expiry}` : 'Waiting scan'}</span>
      </div>
      <div class="metrics-grid">
        <div class="metric"><div class="label">PCR (PE/CE OI)</div><div class="val ${fno?.pcr >= 1 ? 'pos' : 'neg'}">${fno?.pcr ?? '—'}</div><div class="mini sub">${fno?.pcr >= 1.2 ? 'Bullish OI' : fno?.pcr && fno.pcr <= 0.7 ? 'Bearish OI' : 'Balanced'}</div></div>
        <div class="metric"><div class="label">Max Pain</div><div class="val">${fno?.maxPain ? formatNum(fno.maxPain) : '—'}</div><div class="mini sub">ATM ${fno?.atmStrike ? formatNum(fno.atmStrike) : '—'}</div></div>
        <div class="metric"><div class="label">Max CE OI (Res)</div><div class="val neg">${fno?.maxCeOiStrike ? formatNum(fno.maxCeOiStrike) : '—'}</div><div class="mini sub">Call Resistance</div></div>
        <div class="metric"><div class="label">Max PE OI (Sup)</div><div class="val pos">${fno?.maxPeOiStrike ? formatNum(fno.maxPeOiStrike) : '—'}</div><div class="mini sub">Put Support</div></div>
      </div>
      ${fno?.strikes?.length ? `
        <div style="overflow-x:auto;margin-top:8px;">
          <table>
            <thead><tr><th>CE OI</th><th>CE LTP</th><th>Strike</th><th>PE LTP</th><th>PE OI</th></tr></thead>
            <tbody>
              ${fno.strikes.map((r) => `
                <tr style="${r.strike === fno.atmStrike ? 'background:rgba(56,189,248,0.12);font-weight:700;' : ''}">
                  <td class="sub">${Number(r.ceOi || 0).toLocaleString('en-IN')}</td>
                  <td class="pos">₹${formatNum(r.ceLtp)}</td>
                  <td><strong>${formatNum(r.strike)}</strong></td>
                  <td class="neg">₹${formatNum(r.peLtp)}</td>
                  <td class="sub">${Number(r.peOi || 0).toLocaleString('en-IN')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}
    </div>

    <div class="card">
      <div class="row-between" style="margin-bottom:6px;">
        <strong>📐 Trading Levels — ${config.selectedIndexKey} Pivots</strong>
        <span class="sub">Standard Floor Pivots</span>
      </div>
      ${piv ? `
        <div class="metrics-grid">
          <div class="metric"><div class="label">Pivot (PP)</div><div class="val">${formatNum(piv.pp)}</div></div>
          <div class="metric"><div class="label">R1 / S1</div><div class="val"><span class="pos">${formatNum(piv.r1)}</span> / <span class="neg">${formatNum(piv.s1)}</span></div></div>
          <div class="metric"><div class="label">R2 / S2</div><div class="val"><span class="pos">${formatNum(piv.r2)}</span> / <span class="neg">${formatNum(piv.s2)}</span></div></div>
          <div class="metric"><div class="label">R3 / S3</div><div class="val"><span class="pos">${formatNum(piv.r3)}</span> / <span class="neg">${formatNum(piv.s3)}</span></div></div>
        </div>
      ` : '<div class="sub">Scan index first to compute live Pivot Levels.</div>'}
    </div>

    <div class="card">
      <div class="row-between" style="margin-bottom:6px;">
        <strong>🌍 Global Markets (Live)</strong>
        <div style="display:flex;gap:4px;">
          ${['US', 'Europe', 'Asia'].map((rg) => `<button class="idx-btn ${globalMarkets.region === rg ? 'active' : ''}" data-greg="${rg}">${rg}</button>`).join('')}
          <button class="btn" id="btnRefreshGlobal">⟳</button>
        </div>
      </div>
      ${globalMarkets.loading ? '<div class="sub">Loading live global indices…</div>' : ''}
      ${globalMarkets.error ? `<div class="sub neg">⚠️ ${globalMarkets.error}</div>` : ''}
      ${gRows.length ? gRows.map((g) => `
        <div class="row-between" style="padding:5px 0;border-bottom:1px solid var(--border);">
          <strong>${g.name}</strong>
          <span><b>${formatNum(g.price)}</b> <span class="${g.changePct >= 0 ? 'pos' : 'neg'}">${g.change >= 0 ? '+' : ''}${g.change.toFixed(2)} (${g.changePct >= 0 ? '+' : ''}${g.changePct.toFixed(2)}%)</span></span>
        </div>
      `).join('') : '<div class="sub">Click ⟳ to load live US / Europe / Asia indices.</div>'}
    </div>

    <div class="card">
      <strong style="display:block;margin-bottom:6px;">🧮 Position Size &amp; Risk-Reward Calculator</strong>
      <div class="form-grid">
        <div class="field"><label>Capital (₹)</label><input id="calcCap" type="number" value="${calcState.capital}" /></div>
        <div class="field"><label>Risk (%)</label><input id="calcRisk" type="number" step="0.1" value="${calcState.riskPct}" /></div>
        <div class="field"><label>Entry (₹)</label><input id="calcEntry" type="number" step="0.05" value="${calcState.entry}" /></div>
        <div class="field"><label>Stop Loss (₹)</label><input id="calcSl" type="number" step="0.05" value="${calcState.sl}" /></div>
        <div class="field full"><label>Target (₹)</label><input id="calcTarget" type="number" step="0.05" value="${calcState.target}" /></div>
      </div>
      <div class="metrics-grid" style="margin-top:8px;">
        <div class="metric"><div class="label">Qty</div><div class="val">${qty}</div></div>
        <div class="metric"><div class="label">Max Risk</div><div class="val neg">₹${formatNum(riskAmt)}</div></div>
        <div class="metric"><div class="label">Est. Reward</div><div class="val pos">₹${formatNum(qty * rewardPerShare)}</div></div>
        <div class="metric"><div class="label">Risk : Reward</div><div class="val">1 : ${rr}</div></div>
      </div>
    </div>
  `;
}

function getPaperLotSize(segment, baseSym) {
  if (segment === 'EQUITY' || segment === 'CRYPTO') return 1;
  const key = String(baseSym || '').toUpperCase();
  const liveLots = radarState?.lotSizes?.[key];
  if (liveLots && Number(liveLots) > 0) return Number(liveLots);
  if (radarState?.fno?.indexKey === key && radarState?.fno?.lotSize > 0) return Number(radarState.fno.lotSize);
  if (DEFAULT_LOT_SIZES[key]) return DEFAULT_LOT_SIZES[key];
  return 1;
}

function getLivePaperLtp(symbol, tr = null) {
  const sym = String(symbol || '').toUpperCase();
  if (tr?.segment === 'INDEX_OPT' || /\s+\d+\s+(CE|PE)$/.test(sym)) {
    const parts = sym.split(/\s+/);
    const base = tr?.baseSymbol || parts[0];
    const strike = Number(tr?.strike || parts[1] || 0);
    const optSide = tr?.optSide || parts[2] || 'CE';
    const fno = radarState?.fnoByIndex?.[base] || (radarState?.fno?.indexKey === base || !radarState?.fno?.indexKey ? radarState?.fno : null);
    if (fno) {
      const row = (fno.strikes || []).find((r) => Number(r.strike) === strike);
      if (row) {
        const px = optSide === 'PE' ? Number(row.peLtp) : Number(row.ceLtp);
        if (Number.isFinite(px) && px > 0) return px;
      }
      if (optSide === 'CE' && fno.ce && Number(fno.ce.strike) === strike && fno.ce.ltp > 0) return Number(fno.ce.ltp);
      if (optSide === 'PE' && fno.pe && Number(fno.pe.strike) === strike && fno.pe.ltp > 0) return Number(fno.pe.ltp);
    }
    return null;
  }
  const baseKey = tr?.baseSymbol || sym.replace(/\s+FUT$/, '');
  const snap = radarState?.snapshots?.[baseKey] || Object.values(radarState?.snapshots || {}).find((s) => s.symbol === baseKey);
  if (snap && Number.isFinite(Number(snap.ltp)) && Number(snap.ltp) > 0) return Number(snap.ltp);
  const cr = (cryptoState.rows || []).find((c) => c.symbol === sym || c.base === sym);
  if (cr && Number.isFinite(Number(cr.price)) && Number(cr.price) > 0) return Number(cr.price);
  return null;
}

function calcTradeMargin(tr) {
  const val = Number(tr.entry || 0) * Number(tr.qty || 1);
  if (tr.segment === 'STOCK_FUT') return val * 0.274; // ~27.4% NSE Stock Future SPAN+Exposure margin
  if (tr.segment === 'INDEX_FUT') return val * 0.15;  // ~15% NSE Index Future margin
  if (tr.segment === 'INDEX_OPT' && tr.side === 'SELL') {
    const notional = Number(tr.strike || tr.entry || 0) * Number(tr.qty || 1);
    return Math.max(val, notional * 0.18); // ~18% Option Writer margin
  }
  return val; // EQUITY & Option Buying = 100% premium/cash
}

function calcTradePnl(tr, ltp) {
  const px = Number(ltp || tr.exitPrice || tr.entry);
  const diff = tr.side === 'SELL' ? (Number(tr.entry) - px) : (px - Number(tr.entry));
  const pnl = diff * Number(tr.qty || 1);
  const pct = Number(tr.entry) > 0 ? (diff / Number(tr.entry)) * 100 : 0;
  return { pnl, pct, px };
}

async function evaluatePaperTrades() {
  if (!paperTrades.length) return;
  let changed = false;
  const now = Date.now();
  for (const tr of paperTrades) {
    if (tr.status !== 'OPEN') continue;
    const ltp = getLivePaperLtp(tr.symbol, tr);
    if (ltp == null) continue;
    const sl = Number(tr.sl || 0);
    const tgt = Number(tr.target || 0);
    let hitPrice = null, hitReason = '';
    if (tr.side === 'BUY') {
      if (sl > 0 && ltp <= sl) { hitPrice = sl; hitReason = '🛑 SL Hit'; }
      else if (tgt > 0 && ltp >= tgt) { hitPrice = tgt; hitReason = '🎯 Target Hit'; }
    } else {
      if (sl > 0 && ltp >= sl) { hitPrice = sl; hitReason = '🛑 SL Hit'; }
      else if (tgt > 0 && ltp <= tgt) { hitPrice = tgt; hitReason = '🎯 Target Hit'; }
    }
    if (hitPrice !== null) {
      tr.status = 'CLOSED';
      tr.exitPrice = hitPrice;
      tr.exitReason = hitReason;
      tr.closedAt = now;
      tr.pnl = calcTradePnl(tr, hitPrice).pnl;
      changed = true;
    }
  }
  if (changed) {
    await chrome.storage.local.set({ paperTrades });
  }
}

function renderPaperTab() {
  const open = paperTrades.filter((t) => t.status === 'OPEN');
  const closed = paperTrades.filter((t) => t.status === 'CLOSED');
  let unrealized = 0;
  let usedMargin = 0;
  for (const tr of open) {
    usedMargin += calcTradeMargin(tr);
    const ltp = getLivePaperLtp(tr.symbol, tr);
    if (ltp != null) unrealized += calcTradePnl(tr, ltp).pnl;
  }
  let realized = 0, wins = 0, grossWin = 0, grossLoss = 0;
  for (const tr of closed) {
    const p = Number(tr.pnl ?? calcTradePnl(tr, tr.exitPrice).pnl);
    realized += p;
    if (p > 0) { wins++; grossWin += p; }
    else if (p < 0) { grossLoss += Math.abs(p); }
  }
  const net = realized + unrealized;
  const availableCap = PAPER_START_CAPITAL + realized - usedMargin;
  const netWorth = PAPER_START_CAPITAL + net;
  const winRate = closed.length ? ((wins / closed.length) * 100).toFixed(1) : '0.0';
  const pf = grossLoss > 0 ? (grossWin / grossLoss).toFixed(2) : (grossWin > 0 ? '∞' : '—');

  const seg = paperDraft.segment || 'EQUITY';
  const idxKeys = INDICES.map((i) => i.key);
  const stockSyms = [...new Set([
    ...Object.values(radarState?.snapshots || {}).filter((s) => s.type === 'STOCK').map((s) => s.symbol),
    ...DEFAULT_MOMENTUM_STOCKS.map((s) => s.symbol)
  ])];
  const cryptoSyms = (cryptoState.rows || []).length
    ? cryptoState.rows.map((c) => c.symbol)
    : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT'];
  const symOptions = seg === 'CRYPTO' ? cryptoSyms : ((seg === 'INDEX_OPT' || seg === 'INDEX_FUT') ? idxKeys : stockSyms);
  if (!symOptions.includes(paperDraft.symbol)) paperDraft.symbol = symOptions[0];

  const fno = radarState?.fnoByIndex?.[paperDraft.symbol] || radarState?.fno;
  const strikes = (fno?.strikes || []).map((r) => r.strike);
  const activeStrike = Number(paperDraft.optStrike || fno?.atmStrike || strikes[0] || 0);
  const lotSize = getPaperLotSize(seg, paperDraft.symbol);
  const lots = Math.max(1, Number(paperDraft.lots || 1));
  const totalQty = lots * lotSize;
  const fullDisplaySym = seg === 'INDEX_OPT'
    ? `${paperDraft.symbol} ${activeStrike} ${paperDraft.optSide || 'CE'}`
    : (seg === 'INDEX_FUT' || seg === 'STOCK_FUT' ? `${paperDraft.symbol} FUT` : paperDraft.symbol);
  const draftLtp = getLivePaperLtp(fullDisplaySym, {
    segment: seg,
    baseSymbol: paperDraft.symbol,
    strike: activeStrike,
    optSide: paperDraft.optSide || 'CE'
  });

  return `
    <div class="card">
      <div class="row-between" style="margin-bottom:8px;">
        <strong>📝 Paper Trading &amp; Backtest (₹15,00,000)</strong>
        <button class="btn danger" id="btnResetPaperCap" style="padding:3px 9px;font-size:10px;">🔄 Reset ₹15L</button>
      </div>
      <div class="metrics-grid">
        <div class="metric"><div class="label">Available Capital</div><div class="val">₹${formatNum(availableCap)}</div><div class="mini sub">Used: ₹${formatNum(usedMargin)}</div></div>
        <div class="metric"><div class="label">Net Worth (Start ₹15L)</div><div class="val ${net >= 0 ? 'pos' : 'neg'}">₹${formatNum(netWorth)}</div><div class="mini ${net >= 0 ? 'pos' : 'neg'}">${net >= 0 ? '+' : ''}₹${formatNum(net)}</div></div>
        <div class="metric"><div class="label">Unrealized · Realized</div><div class="val"><span class="${unrealized >= 0 ? 'pos' : 'neg'}">${unrealized >= 0 ? '+' : ''}₹${formatNum(unrealized)}</span> · <span class="${realized >= 0 ? 'pos' : 'neg'}">${realized >= 0 ? '+' : ''}₹${formatNum(realized)}</span></div></div>
        <div class="metric"><div class="label">Win Rate · PF</div><div class="val">${winRate}% · ${pf}</div><div class="mini sub">${wins}W / ${closed.length - wins}L (${closed.length} closed)</div></div>
      </div>
    </div>

    <div class="card">
      <strong style="display:block;margin-bottom:8px;">➕ Order Ticket — Equity / Futures / Index Options</strong>
      <div class="form-grid">
        <div class="field">
          <label>Segment</label>
          <select id="pSegment">
            <option value="EQUITY" ${seg === 'EQUITY' ? 'selected' : ''}>📈 Equity (Cash)</option>
            <option value="INDEX_OPT" ${seg === 'INDEX_OPT' ? 'selected' : ''}>🎯 Index Options (CE/PE)</option>
            <option value="INDEX_FUT" ${seg === 'INDEX_FUT' ? 'selected' : ''}>📊 Index Futures</option>
            <option value="STOCK_FUT" ${seg === 'STOCK_FUT' ? 'selected' : ''}>⚡ Stock Futures</option>
            <option value="CRYPTO" ${seg === 'CRYPTO' ? 'selected' : ''}>🪙 Crypto (USDT)</option>
          </select>
        </div>
        <div class="field">
          <label>Symbol</label>
          <input id="pSym" list="pSymList" value="${paperDraft.symbol}" placeholder="e.g. RELIANCE, NIFTY" />
          <datalist id="pSymList">${symOptions.map((s) => `<option value="${s}"></option>`).join('')}</datalist>
        </div>
        ${seg === 'INDEX_OPT' ? `
          <div class="field">
            <label>Option Strike</label>
            <input id="pOptStrike" list="pStrikeList" type="number" value="${activeStrike || ''}" placeholder="Strike" />
            <datalist id="pStrikeList">${strikes.map((st) => `<option value="${st}"></option>`).join('')}</datalist>
          </div>
          <div class="field">
            <label>Option Type</label>
            <select id="pOptSide">
              <option value="CE" ${(paperDraft.optSide || 'CE') === 'CE' ? 'selected' : ''}>CE (Call)</option>
              <option value="PE" ${paperDraft.optSide === 'PE' ? 'selected' : ''}>PE (Put)</option>
            </select>
          </div>
        ` : ''}
        <div class="field">
          <label>Side</label>
          <select id="pSide">
            <option value="BUY" ${paperDraft.side === 'BUY' ? 'selected' : ''}>🟢 BUY (Long)</option>
            <option value="SELL" ${paperDraft.side === 'SELL' ? 'selected' : ''}>🔴 SELL (Short)</option>
          </select>
        </div>
        <div class="field">
          <label>${seg === 'CRYPTO' ? 'Qty (Coins, e.g. 0.05)' : (seg === 'EQUITY' ? 'Qty (Shares)' : `Lots (1 Lot = ${lotSize} Qty)`)}</label>
          <input id="pLots" type="number" step="${seg === 'CRYPTO' ? 'any' : '1'}" min="${seg === 'CRYPTO' ? '0.0001' : '1'}" value="${lots}" />
          <div class="sub">Total Qty: <b>${totalQty}</b></div>
        </div>
        <div class="field">
          <label>Entry Price ${draftLtp ? `(Live ${seg === 'CRYPTO' ? fmtUsd(draftLtp) : '₹' + formatNum(draftLtp)})` : ''}</label>
          <input id="pEntry" type="number" step="any" value="${paperDraft.entry || draftLtp || ''}" placeholder="Live LTP" />
        </div>
        <div class="field">
          <label>Stop Loss (SL)</label>
          <input id="pSl" type="number" step="0.05" value="${paperDraft.sl || ''}" placeholder="Optional SL" />
        </div>
        <div class="field">
          <label>Target</label>
          <input id="pTarget" type="number" step="0.05" value="${paperDraft.target || ''}" placeholder="Optional Target" />
        </div>
      </div>
      <div class="row-between" style="margin-top:8px;gap:6px;">
        <button class="btn" id="btnPaperFillLtp">⟳ Use Live LTP</button>
        <span class="sub">Req. Margin: <b>${seg === 'CRYPTO' ? fmtUsd(Number(paperDraft.entry || draftLtp || 0) * totalQty) : '₹' + formatNum(calcTradeMargin({ segment: seg, side: paperDraft.side || 'BUY', strike: activeStrike, qty: totalQty, entry: Number(paperDraft.entry || draftLtp || 0) }))}</b></span>
        <button class="btn primary" id="btnPlacePaper">📝 Place ${fullDisplaySym} (${totalQty} Qty)</button>
      </div>
    </div>

    <div class="card">
      <div class="row-between" style="margin-bottom:6px;">
        <strong>⚡ Open Paper Positions (${open.length})</strong>
      </div>
      ${open.length ? open.map((tr) => {
        const isCr = tr.segment === 'CRYPTO';
        const pxFmt = (v) => isCr ? fmtUsd(v) : '₹' + formatNum(v);
        const ltp = getLivePaperLtp(tr.symbol, tr);
        const { pnl, pct } = ltp != null ? calcTradePnl(tr, ltp) : { pnl: 0, pct: 0 };
        return `
          <div style="border-bottom:1px solid var(--border);padding:8px 0;">
            <div class="row-between">
              <div>
                <strong>${tr.symbol}</strong> <span class="sig-badge ${tr.side === 'BUY' ? 'sig-BREAKOUT_HIGH' : 'sig-BREAKOUT_LOW'}">${tr.side} × ${tr.qty}${tr.lotSize > 1 ? ` (${tr.lots}L)` : ''}</span>
                <div class="sub">${tr.segment || 'EQUITY'} • Entry ${pxFmt(tr.entry)} • Live: <b>${ltp != null ? pxFmt(ltp) : '—'}</b></div>
              </div>
              <div style="text-align:right;">
                <div class="${pnl >= 0 ? 'pos' : 'neg'}" style="font-weight:800;font-size:13px;">${pnl >= 0 ? '+' : ''}${pxFmt(pnl)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)</div>
                <button class="btn danger" data-exit-paper="${tr.id}" style="padding:2px 8px;font-size:10px;margin-top:4px;">✕ Exit @ LTP</button>
              </div>
            </div>
            <div style="display:flex;gap:6px;margin-top:6px;align-items:center;">
              <span class="sub">SL:</span><input data-mod-sl="${tr.id}" type="number" step="0.05" value="${tr.sl || ''}" style="width:76px;padding:3px 6px;font-size:11px;" />
              <span class="sub">Tgt:</span><input data-mod-tgt="${tr.id}" type="number" step="0.05" value="${tr.target || ''}" style="width:76px;padding:3px 6px;font-size:11px;" />
              <button class="btn" data-save-mod="${tr.id}" style="padding:3px 8px;font-size:10px;">Update SL/Tgt</button>
            </div>
          </div>
        `;
      }).join('') : '<div class="sub">No open paper positions. Place one above or from F&amp;O / Signal popup!</div>'}
    </div>

    <div class="card">
      <div class="row-between" style="margin-bottom:6px;">
        <strong>📜 Closed Trades / Backtest Log (${closed.length})</strong>
        ${closed.length ? '<button class="btn danger" id="btnClearPaper" style="padding:3px 8px;font-size:10px;">Clear Closed</button>' : ''}
      </div>
      ${closed.length ? [...closed].reverse().slice(0, 40).map((tr) => {
        const isCr = tr.segment === 'CRYPTO';
        const pxFmt = (v) => isCr ? fmtUsd(v) : '₹' + formatNum(v);
        const p = Number(tr.pnl ?? calcTradePnl(tr, tr.exitPrice).pnl);
        return `
          <div class="row-between" style="border-bottom:1px solid var(--border);padding:6px 0;">
            <div>
              <strong>${tr.symbol}</strong> <span class="sub">${tr.side} × ${tr.qty} • ${tr.exitReason || 'Closed'}</span>
              <div class="sub">Entry ${pxFmt(tr.entry)} → Exit ${pxFmt(tr.exitPrice)}</div>
            </div>
            <div class="${p >= 0 ? 'pos' : 'neg'}" style="font-weight:800;">${p >= 0 ? '+' : ''}${pxFmt(p)}</div>
          </div>
        `;
      }).join('') : '<div class="sub">No closed paper trades yet.</div>'}
    </div>
  `;
}

function getTokenStatus() {
  if (config.mode === 'CLOUD') {
    return config.cloudUrl
      ? { label: '☁️ Cloud Sync', cls: 'ok' }
      : { label: '☁️ Set Cloud URL', cls: 'warn' };
  }
  const bName = getBrokerDisplayName(config);
  if (!hasBrokerCredentials(config)) {
    return { label: `No ${bName} Key`, cls: 'err' };
  }
  if ((config.broker || 'DHAN') !== 'DHAN') {
    return { label: `${bName} Ready`, cls: 'ok' };
  }
  if (!config.tokenSavedAt) {
    return { label: 'Dhan Token Set', cls: 'ok' };
  }
  const ageMs = Date.now() - config.tokenSavedAt;
  const remainMs = 24 * 60 * 60 * 1000 - ageMs;
  if (remainMs <= 0) {
    return { label: 'Token Expired (24h)', cls: 'err' };
  }
  const hrs = Math.floor(remainMs / (60 * 60 * 1000));
  const mins = Math.floor((remainMs % (60 * 60 * 1000)) / (60 * 1000));
  return {
    label: `Token ${hrs}h ${mins}m left`,
    cls: hrs < 2 ? 'warn' : 'ok'
  };
}

async function loadState() {
  const data = await chrome.storage.local.get(['config', 'radarState', 'paperTrades']);
  config = { ...DEFAULT_CONFIG, ...(data.config || {}) };
  radarState = data.radarState || null;
  paperTrades = Array.isArray(data.paperTrades) ? data.paperTrades : [];
  await evaluatePaperTrades();
  if (radarState?.alerts) {
    if (lastAlertCountSeen > 0 && radarState.alerts.length > lastAlertCountSeen) {
      playChime(radarState.alerts[0]?.bias === 'BULLISH');
    }
    lastAlertCountSeen = radarState.alerts.length;
  }
  render();
}

async function triggerScan(forceIntradayBackfill = false, scanPatterns = false) {
  if (isScanning) return;
  isScanning = true;
  if (activeTab !== 'settings') render();
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'SCAN_NOW',
      forceIntradayBackfill,
      scanPatterns
    });
    if (res?.state) {
      radarState = res.state;
      await evaluatePaperTrades();
      if (radarState.alerts?.length > lastAlertCountSeen) {
        playChime(radarState.alerts[0]?.bias === 'BULLISH');
      }
      lastAlertCountSeen = radarState.alerts?.length || 0;
    }
  } catch (e) {
    console.error(e);
  } finally {
    isScanning = false;
    if (activeTab !== 'settings') render();
  }
}

function restartLivePolling() {
  if (pollTimer) clearInterval(pollTimer);
  const ms = Math.max(3, Number(config.pollIntervalSec || 5)) * 1000;
  pollTimer = setInterval(() => {
    if (activeTab === 'settings') return;
    const ist = getIstTimeInfo();
    if (config.mode === 'CLOUD' && config.cloudUrl) {
      triggerScan(false, false);
    } else if (hasBrokerCredentials(config) && ist.isMarketOpen) {
      triggerScan(false, false);
    }
  }, ms);
}


function fmtUsd(n) {
  if (!Number.isFinite(Number(n))) return '—';
  const v = Number(n);
  return '$' + v.toLocaleString('en-US', { maximumFractionDigits: v >= 1 ? 2 : v >= 0.01 ? 4 : 6 });
}
function fmtVol(n) {
  const v = Number(n) || 0;
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
  return '$' + v.toFixed(0);
}
function renderCryptoSection() {
  const rows = cryptoState.rows.filter(r => !cryptoState.search || r.symbol.toLowerCase().includes(cryptoState.search.toLowerCase()));
  const a = cryptoState.analysis;
  const biasCls = a && /BULL/.test(a.bias) ? 'pos' : a && /BEAR/.test(a.bias) ? 'neg' : '';
  return `
    <div class="card">
      <div class="row-between">
        <div><strong>🪙 Crypto — Live Market</strong> <span class="sub">Binance public API · No key needed${cryptoState.updatedAt ? ' · ' + new Date(cryptoState.updatedAt).toLocaleTimeString() : ''}</span></div>
        <button class="btn primary" id="btnCryptoRefresh">${cryptoState.loading ? '⏳...' : '⟳ Refresh'}</button>
      </div>
      ${cryptoState.error ? `<div class="error-banner"><span>⚠️ ${cryptoState.error}</span></div>` : ''}
      <div style="margin:8px 0;"><input id="cryptoSearch" class="inp" placeholder="Search coin… e.g. BTC, SOL, DOGE" value="${cryptoState.search}" style="width:100%;" /></div>
      ${a?.tradePlan ? `
      <div style="margin-top:8px;padding:8px;border:1px solid var(--border);border-radius:8px;">
        <strong>🎯 Trade Plan (${a.tradePlan.source === 'pattern' ? 'Pattern: ' + a.tradePlan.pattern : 'Indicator fallback'})</strong>
        <span class="sub">Bias: </span><span class="${a.tradePlan.bias === 'BULLISH' ? 'pos' : 'neg'}" style="font-weight:800;">${a.tradePlan.bias}</span>
        ${a.patterns?.length ? '<div style="margin-top:4px;">' + a.patterns.slice(0,6).map(p => `<span class="pat-chip ${p.bias === 'BULLISH' ? 'BULLISH' : p.bias === 'BEARISH' ? 'BEARISH' : ''}" title="${p.detail || ''}">${p.label}</span>`).join('') + '</div>' : ''}
        <div class="metrics-grid" style="margin-top:6px;">
          <div class="metric"><div class="label">Entry</div><div class="val" style="font-size:16px;">${fmtUsd(a.tradePlan.entry)}</div></div>
          <div class="metric"><div class="label">Stop Loss</div><div class="val neg" style="font-size:16px;">${fmtUsd(a.tradePlan.sl)}</div><div class="mini sub">${(((a.tradePlan.entry - a.tradePlan.sl) / a.tradePlan.entry) * 100).toFixed(2)}% risk</div></div>
          <div class="metric"><div class="label">Target 1</div><div class="val pos" style="font-size:16px;">${fmtUsd(a.tradePlan.target1)}</div><div class="mini sub">RR ${a.tradePlan.rr}</div></div>
          <div class="metric"><div class="label">Target 2</div><div class="val pos" style="font-size:16px;">${fmtUsd(a.tradePlan.target2)}</div><div class="mini sub">Full exit</div></div>
        </div>
        <div class="sub">Exit rule: T1 hit → SL entry par trail karo · T2 hit → full exit · SL hit → exit. (Same rule engine as stock patterns)</div>
      </div>` : ''}
      ${a ? `
      <div class="metrics-grid">
        <div class="metric"><div class="label">${a.symbol} (${a.interval})</div><div class="val">${fmtUsd(a.price)}</div><div class="mini ${biasCls}" style="font-weight:800;">${a.bias} · Score ${a.score}</div></div>
        <div class="metric"><div class="label">RSI(14)</div><div class="val">${a.rsi != null ? a.rsi.toFixed(1) : '—'}</div><div class="mini sub">EMA20 ${fmtUsd(a.ema20)} · EMA50 ${fmtUsd(a.ema50)}</div></div>
        <div class="metric"><div class="label">Support / Resistance</div><div class="val" style="font-size:15px;">${fmtUsd(a.support)} / ${fmtUsd(a.resistance)}</div><div class="mini sub">-${a.distSupportPct.toFixed(1)}% · +${a.distResistancePct.toFixed(1)}%</div></div>
        <div class="metric"><div class="label">VWAP · ATR%</div><div class="val" style="font-size:15px;">${fmtUsd(a.vwap)} · ${a.atrPct.toFixed(2)}%</div><div class="mini sub">MACD hist ${a.macdHist >= 0 ? '+' : ''}${a.macdHist.toFixed(2)} · EMA200 ${fmtUsd(a.ema200)}</div></div>
      </div>` : (cryptoState.analysisLoading ? '<div class="sub">Analysis loading…</div>' : '<div class="sub">Kisi coin par click karo — RSI, EMA, MACD, VWAP, Support/Resistance analysis ayega.</div>')}
    </div>
    <div class="card">
      <div class="sub" style="font-weight:700;margin-bottom:6px;">Top USDT Pairs by 24h Volume (${rows.length}) — click row for analysis</div>
      ${rows.length ? `<table class="tbl"><thead><tr><th>#</th><th>Coin</th><th>Price</th><th>24h %</th><th>24h Volume</th></tr></thead><tbody>
        ${rows.map((r, i) => `<tr data-crypto-sym="${r.symbol}" style="cursor:pointer;${r.symbol === cryptoState.selected ? 'background:rgba(198,92,46,.12);' : ''}"><td>${i + 1}</td><td><strong>${r.base}</strong><span class="sub">/USDT</span></td><td>${fmtUsd(r.price)}</td><td class="${r.changePct >= 0 ? 'pos' : 'neg'}">${r.changePct >= 0 ? '+' : ''}${r.changePct.toFixed(2)}%</td><td>${fmtVol(r.volume)}</td></tr>`).join('')}
      </tbody></table>` : '<div class="sub">Coins load ho rahe hain… Crypto tab khulte hi auto-load hoga.</div>'}
    </div>`;
}

async function loadCrypto(withAnalysis = true) {
  if (cryptoState.loading) return;
  cryptoState.loading = true; cryptoState.error = '';
  if (activeTab === 'crypto') render();
  try {
    cryptoState.rows = await fetchCryptoTickers(120);
    cryptoState.updatedAt = Date.now();
    if (withAnalysis) {
      cryptoState.analysisLoading = true;
      try { cryptoState.analysis = await analyzeCoin(cryptoState.selected); } catch (e) { cryptoState.analysis = null; }
      cryptoState.analysisLoading = false;
    }
  } catch (e) { cryptoState.error = 'Crypto API unreachable: ' + e.message; }
  cryptoState.loading = false;
  if (activeTab === 'crypto') render();
}


function openCryptoDetail(sym) {
  cryptoState.selected = sym;
  detail = { type: 'crypto', sym, loading: true, tfs: {}, activeTf: '1h', error: '' };
  render();
  (async () => {
    for (const tf of [detail.activeTf]) {
      try { detail.tfs[tf] = await analyzeCoin(sym, tf); }
      catch (e) { detail.tfs[tf] = { error: e.message }; }
      if (detail && detail.sym === sym) render();
    }
    const snap = cryptoState.rows.find(r => r.symbol === sym);
    if (detail) { detail.loading = false; detail.ticker = snap || null; render(); }
  })();
}
function openStockDetail(sym) {
  const snaps = radarState?.snapshots || {};
  const snap = Object.values(snaps).find(x => x.symbol === sym) || snaps[sym] || null;
  detail = { type: 'stock', sym, loading: false, snap };
  render();
}
function closeDetail() { detail = null; render(); }

function planBox(plan, fmt) {
  if (!plan) return '<div class="sub">Is time koi directional pattern nahi mila — koi trade plan nahi.</div>';
  const riskPct = plan.entry ? Math.abs(((plan.entry - plan.sl) / plan.entry) * 100) : 0;
  return `<div class="metrics-grid" style="margin-top:6px;">
    <div class="metric"><div class="label">Entry</div><div class="val" style="font-size:16px;">${fmt(plan.entry)}</div></div>
    <div class="metric"><div class="label">Stop Loss</div><div class="val neg" style="font-size:16px;">${fmt(plan.sl)}</div><div class="mini sub">${riskPct.toFixed(2)}% risk</div></div>
    <div class="metric"><div class="label">Target 1</div><div class="val pos" style="font-size:16px;">${fmt(plan.target1)}</div><div class="mini sub">RR ${plan.rr}</div></div>
    <div class="metric"><div class="label">Target 2</div><div class="val pos" style="font-size:16px;">${fmt(plan.target2)}</div><div class="mini sub">Full exit</div></div>
  </div>
  <div class="sub">Exit rule: T1 hit → SL entry par trail · T2 hit → full exit · SL hit → exit.</div>`;
}

function rsiGauge(rsi) {
  if (rsi == null || !Number.isFinite(rsi)) return '';
  const clamped = Math.max(0, Math.min(100, rsi));
  const zone = rsi >= 70 ? 'Overbought' : rsi <= 30 ? 'Oversold' : 'Neutral';
  const color = rsi >= 70 ? '#f87171' : rsi <= 30 ? '#34d399' : '#fbbf24';
  return `<div style="margin-top:6px;"><div class="row-between"><span class="sub">RSI(14) Gauge</span><strong style="color:${color};">${rsi.toFixed(1)} · ${zone}</strong></div>
  <div style="height:10px;border-radius:5px;background:linear-gradient(90deg,#34d399 0%,#a3e635 30%,#fbbf24 50%,#fb923c 70%,#f87171 100%);position:relative;margin-top:3px;">
  <div style="position:absolute;left:calc(${clamped}% - 2px);top:-3px;width:4px;height:16px;background:#fff;border:1px solid #000;border-radius:2px;"></div></div></div>`;
}

function tfAnalysisCard(a, fmt) {
  if (!a) return '<div class="sub">Loading…</div>';
  if (a.error) return `<div class="sub">⚠️ ${a.error}</div>`;
  const biasCls = /BULL/.test(a.bias) ? 'pos' : /BEAR/.test(a.bias) ? 'neg' : '';
  return `
    <div class="metrics-grid" style="margin-top:8px;">
      <div class="metric"><div class="label">Bias · Score</div><div class="val ${biasCls}" style="font-size:15px;">${a.bias} · ${a.score}</div><div class="mini sub">Price ${fmt(a.price)}</div></div>
      <div class="metric"><div class="label">EMA 20 / 50 / 200</div><div class="val" style="font-size:13px;">${fmt(a.ema20)} / ${fmt(a.ema50)} / ${fmt(a.ema200)}</div><div class="mini sub">Trend stack ${a.ema20 > a.ema50 && a.ema50 > a.ema200 ? '🟢 Bullish stack' : a.ema20 < a.ema50 && a.ema50 < a.ema200 ? '🔴 Bearish stack' : '⚪ Mixed'}</div></div>
      <div class="metric"><div class="label">Support</div><div class="val neg" style="font-size:15px;">${fmt(a.support)}</div><div class="mini sub">-${a.distSupportPct.toFixed(1)}% neeche</div></div>
      <div class="metric"><div class="label">Resistance</div><div class="val pos" style="font-size:15px;">${fmt(a.resistance)}</div><div class="mini sub">+${a.distResistancePct.toFixed(1)}% upar</div></div>
      <div class="metric"><div class="label">VWAP · ATR%</div><div class="val" style="font-size:15px;">${fmt(a.vwap)} · ${a.atrPct.toFixed(2)}%</div><div class="mini sub">Price VWAP ${a.price > a.vwap ? 'ke upar' : 'ke neeche'}</div></div>
      <div class="metric"><div class="label">MACD Histogram</div><div class="val ${a.macdHist >= 0 ? 'pos' : 'neg'}" style="font-size:15px;">${a.macdHist >= 0 ? '+' : ''}${a.macdHist.toFixed(2)}</div><div class="mini sub">${a.macdHist >= 0 ? 'Bullish momentum' : 'Bearish momentum'}</div></div>
    </div>
    ${rsiGauge(a.rsi)}
    ${a.spark && a.spark.length > 5 ? `<div style="margin-top:8px;"><div class="sub" style="font-weight:700;">Price Chart (last 60 candles, EMA20 line)</div><canvas id="tfSpark" width="520" height="140" style="width:100%;height:140px;background:rgba(0,0,0,.25);border-radius:8px;"></canvas></div>` : ''}
    ${a.patterns && a.patterns.length ? '<div style="margin-top:8px;">' + a.patterns.slice(0, 8).map(pp => `<span class="pat-chip ${pp.bias === 'BULLISH' ? 'BULLISH' : pp.bias === 'BEARISH' ? 'BEARISH' : ''}" title="${pp.detail || ''}">${pp.label}</span>`).join('') + '</div>' : '<div class="sub" style="margin-top:6px;">Is timeframe par koi pattern nahi mila.</div>'}
    <div style="margin-top:8px;"><strong>🎯 Trade Plan</strong> <span class="sub">${a.tradePlan ? `${a.tradePlan.pattern} · ${a.tradePlan.source}` : ''}</span></div>
    ${planBox(a.tradePlan, fmt)}`;
}

function renderDetailModal() {
  if (!detail) return '';
  let title = '', body = '';
  if (detail.type === 'crypto') {
    const tk = detail.ticker || cryptoState.rows.find(r => r.symbol === detail.sym);
    const tf = detail.activeTf || '1h';
    const a = detail.tfs[tf];
    title = `🪙 ${detail.sym}`;
    body += `<div class="card" style="margin:0;padding:10px;">
      <div class="row-between">
        <div><div style="font-size:22px;font-weight:800;">${tk ? fmtUsd(tk.price) : (a && !a.error ? fmtUsd(a.price) : '—')}</div>
        ${tk ? `<div class="${tk.changePct >= 0 ? 'pos' : 'neg'}" style="font-weight:700;">${tk.changePct >= 0 ? '+' : ''}${tk.changePct.toFixed(2)}% <span class="sub">(24h)</span></div>` : ''}</div>
        <div style="display:flex;gap:4px;">
          <button class="btn" id="btnCopyPlan">📋 Copy Plan</button>
          <button class="btn primary" id="btnDetailRefresh">⟳</button>
        </div>
      </div>
      ${tk ? `<div class="sub">24h High ${fmtUsd(tk.high)} · Low ${fmtUsd(tk.low)} · Volume ${fmtVol(tk.volume)}</div>` : ''}
      <div style="display:flex;gap:4px;margin-top:10px;overflow-x:auto;padding-bottom:2px;">
        ${CRYPTO_TFS.map(x => `<button class="idx-btn ${x === tf ? 'active' : ''}" data-tf="${x}" style="flex:0 0 auto;">${x}${detail.tfs[x] && detail.tfs[x].bias ? '·' + detail.tfs[x].bias.split(' ')[0] : ''}</button>`).join('')}
      </div>
      <div class="sub">Saare timeframes: 1s → 1M · tab click par us TF ka analysis live load hota hai</div>
      ${tfAnalysisCard(a, fmtUsd)}
    </div>`;
  } else {
    const sn = Object.values(radarState?.snapshots || {}).find(x => x.symbol === detail.sym) || detail.snap;
    if (sn) detail.snap = sn;
    title = `📈 ${detail.sym}`;
    if (!sn) body = '<div class="sub">Snapshot nahi mila — Scan karke dobara kholo.</div>';
    else {
      const rows = [['LTP', '₹' + formatNum(sn.ltp)], ['Change', `${sn.changePct >= 0 ? '+' : ''}${(sn.changePct || 0).toFixed(2)}%`], ['12PM High', '₹' + formatNum(sn.high12)], ['12PM Low', '₹' + formatNum(sn.low12)], ['Type / Group', `${sn.type || 'STOCK'} · ${sn.indexGroup || '—'}`], ['Index Aligned', sn.indexAlignedSignal ? '🎯 Yes' : 'No']];
      body = `<div class="sub" style="font-weight:700;">Pattern Timeframe (Dhan candles):</div>
        <div style="display:flex;gap:4px;margin:4px 0 8px;">${['5','15','25'].map(x => `<button class="idx-btn ${String(config.patternInterval || '5') === x ? 'active' : ''}" data-stock-tf="${x}" style="flex:1;">${x}m${String(config.patternInterval || '5') === x ? ' · active' : ''}</button>`).join('')}</div>
      <div class="card" style="margin:0;padding:10px;">
        <div class="row-between"><div><div style="font-size:22px;font-weight:800;">₹${formatNum(sn.ltp)}</div>
        <div class="${sn.changePct >= 0 ? 'pos' : 'neg'}" style="font-weight:700;">${sn.changePct >= 0 ? '+' : ''}${(sn.changePct || 0).toFixed(2)}% <span class="sub">· ${sn.signalLabel || sn.signal}</span></div></div>
        <button class="btn" id="btnCopyPlan">📋 Copy Plan</button>
        <button class="btn primary" id="btnQuickPaper" style="margin-left:4px;">📝 Paper Trade</button></div>
        <div class="metrics-grid" style="margin-top:8px;">${rows.map(([k, v]) => `<div class="metric"><div class="label">${k}</div><div class="val" style="font-size:14px;">${v}</div></div>`).join('')}</div>`;
      if (sn.patterns && sn.patterns.length) {
        const sel = Math.min(detail.selPattern || 0, sn.patterns.length - 1);
        body += `<div style="margin-top:10px;"><strong>Patterns — chip par click karke plan dekho:</strong><div style="margin-top:4px;">` +
          sn.patterns.map((pp, i) => `<button class="pat-chip ${pp.bias} ${i === sel ? 'active' : ''}" data-pat-idx="${i}" style="${i === sel ? 'outline:2px solid currentColor;' : ''}" title="${pp.detail || ''}">${pp.label}</button>`).join('') + '</div></div>';
        const withPlan = sn.patterns[sel] && sn.patterns[sel].plan ? sn.patterns[sel] : sn.patterns.find(pp => pp.plan);
        if (withPlan) body += `<div style="margin-top:8px;"><strong>🎯 Trade Plan — ${withPlan.label} (${withPlan.bias})</strong>${withPlan.candleTime ? ` <span class="sub">⏰ ${withPlan.candleTime}</span>` : ''}</div>` + planBox(withPlan.plan, (x) => '₹' + formatNum(x));
        else body += '<div class="sub" style="margin-top:6px;">In patterns ke paas abhi trade plan nahi hai.</div>';
      } else body += '<div class="sub" style="margin-top:8px;">Is stock par abhi koi pattern detect nahi hua (Patterns scan ke baad dikhega).</div>';
      body += '</div>';
    }
  }
  return `<div class="detail-overlay" id="detailOverlay"><div class="detail-box">
    <div class="row-between"><strong>${title} — Interactive Card</strong><button class="btn danger" id="btnDetailClose">✕ Close</button></div>
    <div style="margin-top:8px;">${body}</div>
  </div></div>`;
}

function drawSparkline() {
  const cv = document.getElementById('tfSpark');
  if (!cv || !detail || detail.type !== 'crypto') return;
  const a = detail.tfs[detail.activeTf || '1h'];
  if (!a || !a.spark || a.spark.length < 2) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height, pad = 8;
  const all = a.spark.concat(a.sparkEma20 || []);
  const min = Math.min(...all), max = Math.max(...all), range = (max - min) || 1;
  const X = i => pad + (i / (a.spark.length - 1)) * (W - 2 * pad);
  const Y = v => H - pad - ((v - min) / range) * (H - 2 * pad);
  ctx.clearRect(0, 0, W, H);
  // grid
  ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) { const y = (H / 4) * i; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  // EMA20 line
  if (a.sparkEma20) { ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2; ctx.beginPath(); a.sparkEma20.forEach((v, i) => i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v))); ctx.stroke(); }
  // price line + fill
  ctx.beginPath(); a.spark.forEach((v, i) => i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)));
  ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2.5; ctx.stroke();
  ctx.lineTo(X(a.spark.length - 1), H); ctx.lineTo(X(0), H); ctx.closePath();
  ctx.fillStyle = 'rgba(56,189,248,.15)'; ctx.fill();
}

function renderPatternChips(patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return '';
  return `<div>${patterns.map((p) => `<span class="pat-chip ${p.bias}" title="${p.detail || ''}">${p.label}</span>`).join('')}</div>`;
}

function render() {
  const ist = getIstTimeInfo();
  const tok = getTokenStatus();
  const snapshots = radarState?.snapshots || {};
  const idxSnap = snapshots[config.selectedIndexKey] || null;
  const idxRange = radarState?.ranges12Pm?.[config.selectedIndexKey] || null;
  const fno = radarState?.fno || null;
  const commoditySnaps = Object.values(snapshots).filter((x) => x.type === 'COMMODITY');
  const allStocks = Object.values(snapshots).filter((s) => s.type === 'STOCK');
  const alerts = radarState?.alerts || [];
  const isDashboard = document.body.classList.contains('dashboard-mode');

  const stockSnaps = Object.values(snapshots)
    .filter((s) => s.type === 'STOCK')
    .filter((s) => {
      if (stockFilter === 'SIGNALS') {
        return ['REVERSE_FROM_HIGH', 'REVERSE_FROM_LOW'].includes(s.signal);
      }
      if (stockFilter === 'PATTERNS') {
        return Array.isArray(s.patterns) && s.patterns.length > 0;
      }
      if (stockFilter === 'ALIGNED') {
        return s.indexAlignedSignal;
      }
      if (stockFilter === 'ENGULF_12PM') {
        const hasEngulf = Array.isArray(s.patterns) && s.patterns.some((p) => /ENGULF|OTE/i.test(p.code || p.label || ''));
        const has12PmRev = ['REVERSE_FROM_HIGH', 'REVERSE_FROM_LOW'].includes(s.signal);
        return hasEngulf || has12PmRev;
      }
      return true;
    })
    .filter((s) => {
      if (selectedPatternCode === 'ALL') return true;
      return Array.isArray(s.patterns) && s.patterns.some((p) => (p.code || p.label) === selectedPatternCode);
    })
    .filter((s) => !searchQuery || s.symbol.toLowerCase().includes(searchQuery.toLowerCase()))
    .sort((a, b) => {
      const score = (x) =>
        (['BREAKOUT_HIGH', 'BREAKOUT_LOW', 'REVERSE_FROM_HIGH', 'REVERSE_FROM_LOW'].includes(x.signal) ? 3 : 0) +
        (Array.isArray(x.patterns) && x.patterns.length > 0 ? 2 : 0) +
        (['TOUCH_HIGH', 'TOUCH_LOW'].includes(x.signal) ? 1 : 0);
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
      return Math.abs(b.changePct || 0) - Math.abs(a.changePct || 0);
    });

  root.innerHTML = `
    <div class="topbar">
      <div class="brand">
        <img src="icons/icon48.png" alt="Logo" />
        <div>
          <h1>Dhan 12PM + Pattern Radar</h1>
          <div class="sub">IST ${ist.timeStr} • ${ist.isMarketOpen ? '🟢 Market Open' : '⚪ Closed'} • ${config.mode === 'CLOUD' ? '☁️ Cloud Relay' : '💻 Local API'}</div>
        </div>
      </div>
      <div class="topbar-actions">
        <span class="pill ${tok.cls}">${tok.label}</span>
        <button class="btn" id="btnScanNow">${isScanning ? '⏳...' : '⟳ Scan'}</button>
        ${!isDashboard ? '<button class="btn" id="btnOpenTab" title="Open Full Screen Desk">↗ Desk</button>' : ''}
      </div>
    </div>

    <div class="tabs">
      <button class="tab ${activeTab === 'radar' ? 'active' : ''}" data-tab="radar">📡 Live Radar</button>
      <button class="tab ${activeTab === 'signals' ? 'active' : ''}" data-tab="signals">🔔 Signals (${alerts.length})</button>
      <button class="tab ${activeTab === 'screeners' ? 'active' : ''}" data-tab="screeners">📊 Screeners</button>
      <button class="tab ${activeTab === 'paper' ? 'active' : ''}" data-tab="paper">📝 Paper (${paperTrades.filter((t) => t.status === 'OPEN').length})</button>
      <button class="tab ${activeTab === 'crypto' ? 'active' : ''}" data-tab="crypto">🪙 Crypto</button>
      <button class="tab ${activeTab === 'settings' ? 'active' : ''}" data-tab="settings">⚙️ API &amp; Cloud</button>
    </div>

    <div class="content">
      ${renderDetailModal()}
      ${radarState?.lastError ? `
        <div class="error-banner">
          <span>⚠️ ${radarState.lastError}</span>
          <button class="btn" id="btnGoSettings">Settings</button>
        </div>
      ` : ''}

      ${activeTab === 'radar' ? `
        <div class="card">
          <div class="row-between">
            <div class="index-tabs">
              ${INDICES.map((i) => `
                <button class="idx-btn ${config.selectedIndexKey === i.key ? 'active' : ''}" data-idx="${i.key}">${i.name}</button>
              `).join('')}
            </div>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button class="btn amber" id="btnSync12Pm" title="Fetch exact 09:15–12:00 PM candles">🕒 Sync 12PM</button>
              <button class="btn primary" id="btnScanPatterns" title="Detect Chart, Engulfing, FVG, OB & Volume Patterns">📊 Patterns</button>
              <button class="btn" id="btnScanEngulf12Pm" style="background:#7c3aed;color:#fff;border-color:#7c3aed;" title="Scan Perfect Engulfing + 12PM Breakout/Reversal">🔥 Engulfing / 12PM</button>
            </div>
          </div>

          <div class="metrics-grid">
            <div class="metric">
              <div class="label">${config.selectedIndexKey} LTP</div>
              <div class="val">${idxSnap ? formatNum(idxSnap.ltp) : '—'}</div>
              <div class="mini ${idxSnap && idxSnap.changePct >= 0 ? 'pos' : 'neg'}">
                ${idxSnap ? `${idxSnap.changePct >= 0 ? '+' : ''}${idxSnap.changePct.toFixed(2)}%` : 'Click Scan'}
              </div>
            </div>
            <div class="metric">
              <div class="label">12:00 PM High</div>
              <div class="val pos">${idxSnap?.high12 ? formatNum(idxSnap.high12) : '—'}</div>
              <div class="mini sub">${idxRange?.lockedAt12Pm ? '🔒 Locked' : 'Live pre-12'}</div>
            </div>
            <div class="metric">
              <div class="label">12:00 PM Low</div>
              <div class="val neg">${idxSnap?.low12 ? formatNum(idxSnap.low12) : '—'}</div>
              <div class="mini sub">${idxRange?.source || '—'}</div>
            </div>
            <div class="metric">
              <div class="label">Index Signal</div>
              <div style="margin-top:4px;">
                <span class="sig-badge sig-${idxSnap?.signal || 'WAIT_12PM'}">${idxSnap?.signalLabel || 'Waiting'}</span>
              </div>
            </div>
          </div>

          ${idxSnap?.patterns?.length ? `
            <div style="margin-top:8px;padding-top:6px;border-top:1px solid var(--border);">
              <span class="sub" style="font-weight:700;">Detected Index Patterns (${config.patternInterval || '5'}m): </span>
              ${renderPatternChips(idxSnap.patterns)}
            </div>
          ` : ''}
        </div>

        <div class="card">
          <div class="row-between" style="margin-bottom:8px;">
            <strong>🎯 F&amp;O Momentum — ${config.selectedIndexKey} ATM Options</strong>
            <span class="sub">${fno?.expiry ? `Expiry ${fno.expiry}` : (config.fnoEnabled === false ? 'Disabled in settings' : 'Waiting first scan…')}</span>
          </div>
          ${fno?.ce || fno?.pe ? `
          <div class="metrics-grid">
            <div class="metric">
              <div class="label">ATM CE Strike</div>
              <div class="val">${fno.ce ? formatNum(fno.ce.strike) : '—'}</div>
              <div class="mini ${fno.ce && fno.ce.changePct >= 0 ? 'pos' : 'neg'}">${fno.ce ? `Prem ₹${formatNum(fno.ce.ltp)} (${fno.ce.changePct >= 0 ? '+' : ''}${fno.ce.changePct.toFixed(1)}%)` : '—'}</div>
              ${fno.ce ? `<button class="btn primary" data-buy-opt="CE" style="padding:2px 7px;font-size:10px;margin-top:4px;">📝 Buy CE</button>` : ''}
            </div>
            <div class="metric">
              <div class="label">ATM PE Strike</div>
              <div class="val">${fno.pe ? formatNum(fno.pe.strike) : '—'}</div>
              <div class="mini ${fno.pe && fno.pe.changePct >= 0 ? 'pos' : 'neg'}">${fno.pe ? `Prem ₹${formatNum(fno.pe.ltp)} (${fno.pe.changePct >= 0 ? '+' : ''}${fno.pe.changePct.toFixed(1)}%)` : '—'}</div>
              ${fno.pe ? `<button class="btn danger" data-buy-opt="PE" style="padding:2px 7px;font-size:10px;margin-top:4px;">📝 Buy PE</button>` : ''}
            </div>
            <div class="metric">
              <div class="label">ATM Strike · PCR</div>
              <div class="val">${fno.atmStrike ? formatNum(fno.atmStrike) : '—'}${fno.pcr != null ? ` · <span class="${fno.pcr >= 1 ? 'pos' : 'neg'}">${fno.pcr}</span>` : ''}</div>
              <div class="mini sub">${fno.maxPain ? `MaxPain ${formatNum(fno.maxPain)}` : `Spot ${idxSnap ? formatNum(idxSnap.ltp) : '—'}`}</div>
            </div>
            <div class="metric">
              <div class="label">Option Signal</div>
              <div style="margin-top:4px;"><span class="sig-badge sig-${idxSnap?.signal || 'WAIT_12PM'}">${idxSnap?.signalLabel || 'Waiting'}</span></div>
              <div class="mini sub">Index 12PM H/L ke saath CE/PE premium confirm hone par alert aayega</div>
            </div>
          </div>` : `<div class="sub">F&amp;O radar waiting for first option-chain scan (har ~60s, market hours me). Index 12PM high/low break + ATM premium momentum yahan dikhega.${fno?.error ? `<div style="color:#f87171;margin-top:4px;">⚠️ Last F&amp;O error: ${fno.error}</div>` : ''}</div>`}
          ${commoditySnaps.length ? `
          <div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border);">
            <span class="sub" style="font-weight:700;">Commodity (MCX) — 12PM High/Low:</span>
            <div style="overflow-x:auto;margin-top:6px;">
              <table>
                <thead><tr><th>Commodity</th><th>LTP</th><th>Chg %</th><th>12PM H / L</th><th>Signal</th></tr></thead>
                <tbody>
                ${commoditySnaps.map((x) => `
                  <tr data-stock-sym="${x.symbol}" style="cursor:pointer;" title="Click for full details">
                    <td><strong>${x.symbol}</strong></td>
                    <td><strong>${formatNum(x.ltp)}</strong></td>
                    <td class="${x.changePct >= 0 ? 'pos' : 'neg'}"><strong>${x.changePct >= 0 ? '+' : ''}${(x.changePct || 0).toFixed(2)}%</strong></td>
                    <td><span class="pos">${formatNum(x.high12)}</span><br/><span class="neg">${formatNum(x.low12)}</span></td>
                    <td><span class="sig-badge sig-${x.signal}">${x.signalLabel || x.signal}</span></td>
                  </tr>`).join('')}
                </tbody>
              </table>
            </div>
          </div>` : `<div class="sub" style="margin-top:8px;">MCX commodity abhi disabled hai — instruments.js me real securityId bharne par GOLD/SILVER/CRUDEOIL aadi live detect honge.${radarState?.commodityError ? `<div style="color:#f87171;margin-top:4px;">⚠️ MCX error: ${radarState.commodityError}</div>` : ''}</div>`}
        </div>

        <div class="card">
          <div class="row-between" style="margin-bottom:8px;">
            <strong>⚡ High-Momentum Stocks (${stockSnaps.length})</strong>
            <div style="display:flex; gap:4px; align-items:center; flex-wrap:wrap;">
              <input id="stockSearch" placeholder="Search..." value="${searchQuery}" style="background:var(--panel-2);border:1px solid var(--border);color:var(--text);border-radius:5px;padding:3px 7px;font-size:10px;width:90px;" />
              <button class="idx-btn ${stockFilter === 'ALL' ? 'active' : ''}" data-filter="ALL">All</button>
              <button class="idx-btn ${stockFilter === 'SIGNALS' ? 'active' : ''}" data-filter="SIGNALS">12PM Sig</button>
              <button class="idx-btn ${stockFilter === 'PATTERNS' ? 'active' : ''}" data-filter="PATTERNS">Patterns</button>
              <button class="idx-btn ${stockFilter === 'ALIGNED' ? 'active' : ''}" data-filter="ALIGNED">Aligned</button>
              <button class="idx-btn ${stockFilter === 'ENGULF_12PM' ? 'active' : ''}" data-filter="ENGULF_12PM">🔥 Engulfing/12PM</button>
            </div>
          </div>
          ${(() => {
            const patCounts = new Map();
            for (const st of allStocks) {
              for (const p of (st.patterns || [])) {
                const k = p.code || p.label;
                if (!k) continue;
                const cur = patCounts.get(k) || { code: k, label: p.label || k, count: 0 };
                cur.count++;
                patCounts.set(k, cur);
              }
            }
            const items = [...patCounts.values()].sort((a, b) => b.count - a.count);
            if (!items.length) return '';
            return `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid var(--border);">
              <button class="idx-btn ${selectedPatternCode === 'ALL' ? 'active' : ''}" data-pat-filter="ALL">All Patterns</button>
              ${items.map((it) => `<button class="idx-btn ${selectedPatternCode === it.code ? 'active' : ''}" data-pat-filter="${it.code}">${it.label} (${it.count})</button>`).join('')}
            </div>`;
          })()}

          <div style="overflow-x:auto;">
            <table>
              <thead>
                <tr>
                  <th>Stock</th>
                  <th>LTP</th>
                  <th>Mom %</th>
                  <th>12PM H / L</th>
                  <th>Signal &amp; Patterns</th>
                </tr>
              </thead>
              <tbody>
                ${stockSnaps.map((s) => `
                  <tr data-stock-sym="${s.symbol}" style="cursor:pointer;" title="Click for full details">
                    <td>
                      <strong>${s.symbol}</strong>
                      ${s.indexAlignedSignal ? '<span title="Aligned with Index Direction">🎯</span>' : ''}
                      <div class="sub">${s.indexGroup || ''}</div>
                    </td>
                    <td><strong>${formatNum(s.ltp)}</strong></td>
                    <td class="${s.changePct >= 0 ? 'pos' : 'neg'}"><strong>${s.changePct >= 0 ? '+' : ''}${s.changePct.toFixed(2)}%</strong></td>
                    <td>
                      <span class="pos">${formatNum(s.high12)}</span><br/>
                      <span class="neg">${formatNum(s.low12)}</span>
                    </td>
                    <td>
                      <span class="sig-badge sig-${s.signal}">${s.signalLabel}</span>
                      ${renderPatternChips(s.patterns)}
                    </td>
                  </tr>
                `).join('') || `
                  <tr><td colspan="5" style="text-align:center;color:var(--muted);padding:18px;">
                    Click "⟳ Scan" or configure Dhan Token / Cloud Sync in Settings.
                  </td></tr>
                `}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}

      ${activeTab === 'crypto' ? renderCryptoSection() : ''}

      ${activeTab === 'screeners' ? renderScreenersTab(allStocks, idxSnap, fno) : ''}

      ${activeTab === 'paper' ? renderPaperTab() : ''}

      ${activeTab === 'signals' ? `
        <div class="card">
          <div class="row-between" style="margin-bottom:8px;">
            <strong>🔔 Live Breakouts, Reversals &amp; Patterns</strong>
            <button class="btn danger" id="btnClearAlerts">Clear All</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:7px;">
            ${alerts.map((a) => `
              <div class="alert-item ${a.bias}">
                <div>
                  <div>
                    <strong>${a.symbol}</strong>
                    <span class="sig-badge sig-${a.signal}" style="margin-left:5px;">${a.signalLabel}</span>
                    ${a.indexAlignedSignal ? '<span class="pill ok" style="margin-left:4px;">🎯 Index Aligned</span>' : ''}
                  </div>
                  <div class="sub" style="margin-top:3px;">
                    LTP: ₹${formatNum(a.ltp)} • ${a.detail ? a.detail : `12PM H: ${formatNum(a.high12)} / L: ${formatNum(a.low12)}`} • ${a.changePct >= 0 ? '+' : ''}${Number(a.changePct || 0).toFixed(2)}%
                  </div>
                </div>
                <div class="sub">⏰ ${new Date(a.timestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })} IST</div>
              </div>
            `).join('') || '<div class="sub" style="text-align:center;padding:24px;">No alerts triggered yet today.</div>'}
          </div>
        </div>
      ` : ''}

      ${activeTab === 'settings' ? `
        <div class="card">
          <strong style="display:block;margin-bottom:8px;">☁️ Sync Mode (Ek Token Se Sabhi Computers Par Live Signal)</strong>
          <div class="form-grid">
            <div class="field">
              <label>Connection Mode</label>
              <select id="inpMode">
                <option value="LOCAL" ${config.mode === 'LOCAL' ? 'selected' : ''}>💻 Local Direct (This PC calls Dhan)</option>
                <option value="CLOUD" ${config.mode === 'CLOUD' ? 'selected' : ''}>☁️ Cloud Sync (Any PC / Any Network)</option>
              </select>
            </div>
            <div class="field">
              <label>Pattern Candle Timeframe</label>
              <select id="inpInterval">
                <option value="5" ${config.patternInterval === '5' ? 'selected' : ''}>5 min</option>
                <option value="15" ${config.patternInterval === '15' ? 'selected' : ''}>15 min</option>
                <option value="25" ${config.patternInterval === '25' ? 'selected' : ''}>25 min</option>
              </select>
            </div>
            <div class="field">
              <label>Cloud Server URL (Render / VPS)</label>
              <input id="inpCloudUrl" placeholder="https://dhan-12pm-cloud-radar.onrender.com" value="${config.cloudUrl || ''}" />
            </div>
            <div class="field">
              <label>Shared Desk Passcode</label>
              <input id="inpDeskKey" placeholder="Your desk passcode (same on all PCs)" value="${config.deskKey || ''}" />
            </div>
          </div>
          ${cloudPushMsg ? `<div class="sub pos" style="margin-top:6px;">${cloudPushMsg}</div>` : ''}
        </div>

        <div class="card">
          <strong style="display:block;margin-bottom:8px;">🔑 Broker API Credentials (${getBrokerDisplayName(config)})</strong>
          <div class="form-grid">
            <div class="field full">
              <label>Select Broker API</label>
              <select id="inpBroker">
                <option value="DHAN" ${(config.broker || 'DHAN') === 'DHAN' ? 'selected' : ''}>🟢 DhanHQ v2 API</option>
                <option value="MSTOCK" ${config.broker === 'MSTOCK' ? 'selected' : ''}>🔵 mStock (Mirae Asset) API</option>
                <option value="SHOONYA" ${config.broker === 'SHOONYA' ? 'selected' : ''}>🟠 Shoonya (Finvasia) API</option>
              </select>
            </div>
            ${(config.broker || 'DHAN') === 'DHAN' ? `
              <div class="field full">
                <label>Dhan Client ID</label>
                <input id="inpClientId" placeholder="e.g. 1100123456" value="${config.clientId || ''}" />
              </div>
              <div class="field full">
                <label>Dhan 24h Access Token (JWT)</label>
                <textarea id="inpAccessToken" rows="3" placeholder="Paste your 24-hour DhanHQ Access Token here...">${config.accessToken || ''}</textarea>
              </div>
            ` : ''}
            ${config.broker === 'MSTOCK' ? `
              <div class="field full">
                <label>mStock API Type</label>
                <select id="inpMstockApiType">
                  <option value="TYPEB" ${(config.mstockApiType || 'TYPEB') === 'TYPEB' ? 'selected' : ''}>Type B (Bearer JWT + X-PrivateKey)</option>
                  <option value="TYPEA" ${config.mstockApiType === 'TYPEA' ? 'selected' : ''}>Type A (token api_key:access_token)</option>
                </select>
              </div>
              <div class="field full">
                <label>mStock API Key / Private Key</label>
                <input id="inpMstockApiKey" placeholder="Paste your mStock API Key" value="${config.mstockApiKey || ''}" />
              </div>
              <div class="field full">
                <label>mStock Access Token / JWT</label>
                <textarea id="inpMstockAccessToken" rows="3" placeholder="Paste your mStock Access Token / JWT here...">${config.mstockAccessToken || ''}</textarea>
              </div>
              ${(config.mstockApiType || 'TYPEB') === 'TYPEA' ? `
                <div class="field full" style="background:rgba(59,130,246,0.08);border:1px solid rgba(59,130,246,0.25);border-radius:8px;padding:8px;">
                  <div class="sub" style="font-weight:700;margin-bottom:6px;">⚡ Generate Type A Access Token (via Google Auth TOTP / OTP)</div>
                  <div class="form-grid">
                    <div class="field">
                      <label>mStock Client ID / Username</label>
                      <input id="inpMstockUserId" placeholder="e.g. MA123456" value="${config.mstockUserId || ''}" />
                    </div>
                    <div class="field">
                      <label>Password</label>
                      <input id="inpMstockPassword" type="password" placeholder="Trading password" />
                    </div>
                    <div class="field">
                      <label>Google Auth TOTP / OTP</label>
                      <input id="inpMstockTotp" placeholder="6-digit code" />
                    </div>
                    <div class="field" style="display:flex;align-items:flex-end;">
                      <button class="btn primary" id="btnGenMstockToken" style="width:100%;">⚡ Generate Token</button>
                    </div>
                  </div>
                  ${mstockGenMsg ? `<div class="sub" style="margin-top:6px;">${mstockGenMsg}</div>` : ''}
                </div>
              ` : ''}
            ` : ''}
            ${config.broker === 'SHOONYA' ? `
              <div class="field full">
                <label>Shoonya User ID (uid)</label>
                <input id="inpShoonyaUserId" placeholder="e.g. FA12345" value="${config.shoonyaUserId || ''}" />
              </div>
              <div class="field full">
                <label>Shoonya Session Token (jKey / susertoken)</label>
                <textarea id="inpShoonyaSessionToken" rows="3" placeholder="Paste your Shoonya session token (jKey / susertoken) here...">${config.shoonyaSessionToken || ''}</textarea>
              </div>
            ` : ''}
            <div class="field">
              <label>Live Poll Interval (sec)</label>
              <input id="inpPollSec" type="number" min="3" max="60" value="${config.pollIntervalSec}" />
            </div>
            <div class="field">
              <label>Alert Cooldown (min)</label>
              <input id="inpCooldown" type="number" min="1" max="60" value="${config.cooldownMinutes}" />
            </div>
            <div class="field">
              <label>Breakout Buffer (%)</label>
              <input id="inpBreakBuf" type="number" step="0.01" value="${config.breakoutBufferPct}" />
            </div>
            <div class="field">
              <label>Touch Zone (%)</label>
              <input id="inpTouchZone" type="number" step="0.01" value="${config.touchZonePct}" />
            </div>
            <div class="field">
              <label>Reversal Trigger (%)</label>
              <input id="inpRevPct" type="number" step="0.01" value="${config.reversalPct}" />
            </div>
            <div class="field" style="display:flex;flex-direction:column;justify-content:flex-end;gap:4px;">
              <label><input type="checkbox" id="chkNotif" ${config.notificationsEnabled ? 'checked' : ''} style="width:auto;" /> Desktop Alerts</label>
              <label><input type="checkbox" id="chkSound" ${config.soundEnabled ? 'checked' : ''} style="width:auto;" /> Sound Chime</label>
            </div>
          </div>
          <div class="row-between" style="margin-top:10px;gap:6px;">
            <button class="btn" id="btnTestAlert">🔔 Test</button>
            <button class="btn amber" id="btnPushCloud">☁️ Push Token to Cloud</button>
            <button class="btn primary" id="btnSaveSettings">💾 Save &amp; Scan</button>
          </div>
        </div>

        <div class="card">
          <strong style="display:block;margin-bottom:8px;">➕ Add Custom NSE Stock (Optional)</strong>
          <div class="form-grid">
            <div class="field">
              <label>Symbol</label>
              <input id="inpCustomSym" placeholder="e.g. KALYANKJIL" />
            </div>
            <div class="field">
              <label>Dhan NSE_EQ Security ID</label>
              <input id="inpCustomId" type="number" placeholder="e.g. 2955" />
            </div>
          </div>
          <button class="btn" id="btnAddStock" style="margin-top:8px;width:100%;">+ Add Stock to Radar</button>
          ${(config.customStocks || []).length > 0 ? `
            <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:5px;">
              ${config.customStocks.map((cs, i) => `
                <span class="pill">${cs.symbol} (${cs.securityId}) <button class="btn danger" data-rm-stock="${i}" style="padding:0 4px;margin-left:3px;">✕</button></span>
              `).join('')}
            </div>
          ` : ''}
        </div>
      ` : ''}
    </div>
  `;

  bindEvents();
}

function readSettingsFromDom() {
  const brokerEl = document.getElementById('inpBroker');
  const broker = brokerEl ? brokerEl.value : (config.broker || 'DHAN');
  const clientIdEl = document.getElementById('inpClientId');
  const tokenEl = document.getElementById('inpAccessToken');
  const newToken = tokenEl ? tokenEl.value.trim() : (config.accessToken || '').trim();
  const tokenChanged = newToken !== (config.accessToken || '').trim();
  const mstockTypeEl = document.getElementById('inpMstockApiType');
  const mstockKeyEl = document.getElementById('inpMstockApiKey');
  const mstockTokEl = document.getElementById('inpMstockAccessToken');
  const mstockUserEl = document.getElementById('inpMstockUserId');
  const shoonyaUidEl = document.getElementById('inpShoonyaUserId');
  const shoonyaTokEl = document.getElementById('inpShoonyaSessionToken');

  return {
    ...config,
    mode: document.getElementById('inpMode').value,
    broker,
    patternInterval: document.getElementById('inpInterval').value,
    cloudUrl: document.getElementById('inpCloudUrl').value.trim().replace(/\/+$/, ''),
    deskKey: document.getElementById('inpDeskKey').value.trim(),
    clientId: clientIdEl ? clientIdEl.value.trim() : (config.clientId || ''),
    accessToken: newToken,
    mstockApiType: mstockTypeEl ? mstockTypeEl.value : (config.mstockApiType || 'TYPEB'),
    mstockApiKey: mstockKeyEl ? mstockKeyEl.value.trim() : (config.mstockApiKey || ''),
    mstockAccessToken: mstockTokEl ? mstockTokEl.value.trim() : (config.mstockAccessToken || ''),
    mstockUserId: mstockUserEl ? mstockUserEl.value.trim() : (config.mstockUserId || ''),
    shoonyaUserId: shoonyaUidEl ? shoonyaUidEl.value.trim() : (config.shoonyaUserId || ''),
    shoonyaSessionToken: shoonyaTokEl ? shoonyaTokEl.value.trim() : (config.shoonyaSessionToken || ''),
    tokenSavedAt: tokenChanged && newToken ? Date.now() : (newToken ? (config.tokenSavedAt || Date.now()) : 0),
    pollIntervalSec: Number(document.getElementById('inpPollSec').value) || 5,
    cooldownMinutes: Number(document.getElementById('inpCooldown').value) || 5,
    breakoutBufferPct: Number(document.getElementById('inpBreakBuf').value) || 0.05,
    touchZonePct: Number(document.getElementById('inpTouchZone').value) || 0.08,
    reversalPct: Number(document.getElementById('inpRevPct').value) || 0.06,
    notificationsEnabled: document.getElementById('chkNotif').checked,
    soundEnabled: document.getElementById('chkSound').checked
  };
}

function bindEvents() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.onclick = () => {
      activeTab = btn.dataset.tab;
      if (activeTab === 'screeners') loadGlobalMarkets(false);
      render();
    };
  });

  document.querySelectorAll('[data-scr]').forEach((btn) => {
    btn.onclick = () => { screenerTab = btn.dataset.scr; render(); };
  });
  document.querySelectorAll('[data-greg]').forEach((btn) => {
    btn.onclick = () => { globalMarkets.region = btn.dataset.greg; render(); };
  });
  const btnRefreshGlobal = document.getElementById('btnRefreshGlobal');
  if (btnRefreshGlobal) btnRefreshGlobal.onclick = () => loadGlobalMarkets(true);
  const btnManualFullScan = document.getElementById('btnManualFullScan');
  if (btnManualFullScan) btnManualFullScan.onclick = () => triggerScan(true, true);
  ['calcCap', 'calcRisk', 'calcEntry', 'calcSl', 'calcTarget'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.onchange = () => {
        calcState = {
          capital: Number(document.getElementById('calcCap')?.value || 100000),
          riskPct: Number(document.getElementById('calcRisk')?.value || 1),
          entry: Number(document.getElementById('calcEntry')?.value || 100),
          sl: Number(document.getElementById('calcSl')?.value || 95),
          target: Number(document.getElementById('calcTarget')?.value || 112)
        };
        render();
      };
    }
  });

  document.querySelectorAll('[data-idx]').forEach((btn) => {
    btn.onclick = async () => {
      config.selectedIndexKey = btn.dataset.idx;
      await chrome.storage.local.set({ config });
      triggerScan(false, true);
    };
  });

  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.onclick = () => { stockFilter = btn.dataset.filter; render(); };
  });

  document.querySelectorAll('[data-pat-filter]').forEach((btn) => {
    btn.onclick = async () => {
      selectedPatternCode = btn.dataset.patFilter;
      render();
    };
  });

  const searchInp = document.getElementById('stockSearch');
  if (searchInp) {
    searchInp.oninput = (e) => {
      searchQuery = e.target.value;
      render();
      const el = document.getElementById('stockSearch');
      if (el) { el.focus(); el.setSelectionRange(searchQuery.length, searchQuery.length); }
    };
  }

  const btnScan = document.getElementById('btnScanNow');
  if (btnScan) btnScan.onclick = () => triggerScan(false, false);

  const btnSync12 = document.getElementById('btnSync12Pm');
  if (btnSync12) btnSync12.onclick = () => triggerScan(true, false);

  const btnScanPats = document.getElementById('btnScanPatterns');
  if (btnScanPats) btnScanPats.onclick = () => triggerScan(false, true);

  const btnEngulf12 = document.getElementById('btnScanEngulf12Pm');
  if (btnEngulf12) {
    btnEngulf12.onclick = async () => {
      stockFilter = 'ENGULF_12PM';
      await triggerScan(true, true);
    };
  }

  const btnOpenTab = document.getElementById('btnOpenTab');
  if (btnOpenTab) btnOpenTab.onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });

  const btnGoSettings = document.getElementById('btnGoSettings');
  if (btnGoSettings) btnGoSettings.onclick = () => { activeTab = 'settings'; render(); };

  const btnClear = document.getElementById('btnClearAlerts');
  if (btnClear) {
    btnClear.onclick = async () => {
      await chrome.runtime.sendMessage({ type: 'CLEAR_SIGNALS' });
      await loadState();
    };
  }

  const inpBroker = document.getElementById('inpBroker');
  if (inpBroker) {
    inpBroker.onchange = async () => {
      config = readSettingsFromDom();
      await chrome.storage.local.set({ config });
      render();
    };
  }

  const inpMstockApiType = document.getElementById('inpMstockApiType');
  if (inpMstockApiType) {
    inpMstockApiType.onchange = async () => {
      config = readSettingsFromDom();
      await chrome.storage.local.set({ config });
      render();
    };
  }

  const btnGenMstockToken = document.getElementById('btnGenMstockToken');
  if (btnGenMstockToken) {
    btnGenMstockToken.onclick = async () => {
      config = readSettingsFromDom();
      const password = document.getElementById('inpMstockPassword')?.value || '';
      const totp = document.getElementById('inpMstockTotp')?.value.trim() || '';
      mstockGenMsg = '⏳ Generating mStock Access Token...';
      render();
      try {
        const token = await generateMstockTypeAToken({
          apiKey: config.mstockApiKey,
          username: config.mstockUserId,
          password,
          totp
        });
        config = { ...config, mstockAccessToken: token };
        await chrome.storage.local.set({ config });
        mstockGenMsg = '✅ Access Token generated & saved! Click "Save & Scan".';
      } catch (e) {
        mstockGenMsg = `❌ ${e.message}`;
      }
      render();
    };
  }

  const btnTest = document.getElementById('btnTestAlert');
  if (btnTest) {
    btnTest.onclick = () => {
      playChime(true);
      chrome.runtime.sendMessage({ type: 'TEST_ALERT' });
    };
  }

  const btnPushCloud = document.getElementById('btnPushCloud');
  if (btnPushCloud) {
    btnPushCloud.onclick = async () => {
      config = readSettingsFromDom();
      await chrome.storage.local.set({ config });
      if (!config.cloudUrl) {
        cloudPushMsg = '❌ Enter Cloud Server URL first.';
        render();
        return;
      }
      try {
        const res = await fetch(`${config.cloudUrl}/api/config`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-desk-key': config.deskKey || ''
          },
          body: JSON.stringify({
            broker: config.broker,
            clientId: config.clientId,
            accessToken: config.accessToken,
            mstockApiType: config.mstockApiType,
            mstockApiKey: config.mstockApiKey,
            mstockAccessToken: config.mstockAccessToken,
            shoonyaUserId: config.shoonyaUserId,
            shoonyaSessionToken: config.shoonyaSessionToken,
            selectedIndexKey: config.selectedIndexKey,
            patternInterval: config.patternInterval,
            breakoutBufferPct: config.breakoutBufferPct,
            touchZonePct: config.touchZonePct,
            reversalPct: config.reversalPct,
            cooldownMinutes: config.cooldownMinutes,
            customStocks: config.customStocks
          })
        });
        const j = await res.json();
        if (!res.ok || !j.ok) throw new Error(j.error || 'Failed');
        cloudPushMsg = '✅ Token & Settings pushed to Cloud! Any computer using this Cloud URL will now receive live signals.';
        if (j.state) radarState = j.state;
      } catch (e) {
        cloudPushMsg = `❌ Cloud Push Error: ${e.message}`;
      }
      render();
    };
  }

  const btnSave = document.getElementById('btnSaveSettings');
  if (btnSave) {
    btnSave.onclick = async () => {
      config = readSettingsFromDom();
      await chrome.storage.local.set({ config });
      restartLivePolling();
      activeTab = 'radar';
      await triggerScan(true, true);
    };
  }

  const btnAddStock = document.getElementById('btnAddStock');
  if (btnAddStock) {
    btnAddStock.onclick = async () => {
      const sym = document.getElementById('inpCustomSym').value.trim().toUpperCase();
      const sid = parseInt(document.getElementById('inpCustomId').value, 10);
      if (!sym || !sid) return;
      const customStocks = [...(config.customStocks || []), { symbol: sym, name: sym, securityId: sid, indexGroup: 'ALL' }];
      config = { ...config, customStocks };
      await chrome.storage.local.set({ config });
      render();
    };
  }


  // --- Crypto tab bindings + 20s live polling while tab is open ---
  if (cryptoTimer) { clearInterval(cryptoTimer); cryptoTimer = null; }
  if (activeTab === 'crypto' || (activeTab === 'paper' && (paperDraft.segment === 'CRYPTO' || paperTrades.some((t) => t.status === 'OPEN' && t.segment === 'CRYPTO')))) {
    if (!cryptoState.rows.length && !cryptoState.loading) loadCrypto(true);
    cryptoTimer = setInterval(async () => { await loadCrypto(false); await evaluatePaperTrades(); }, 10000);
  }
  if (activeTab === 'crypto') {
    const cs = document.getElementById('cryptoSearch');
    if (cs) cs.oninput = (e) => {
      cryptoState.search = e.target.value; render();
      const el = document.getElementById('cryptoSearch');
      if (el) { el.focus(); el.setSelectionRange(cryptoState.search.length, cryptoState.search.length); }
    };
    const br = document.getElementById('btnCryptoRefresh');
    if (br) br.onclick = () => loadCrypto(true);
    document.querySelectorAll('[data-crypto-sym]').forEach((tr) => {
      tr.onclick = async () => {
        openCryptoDetail(tr.dataset.cryptoSym);
        cryptoState.analysisLoading = true;
        try { cryptoState.analysis = await analyzeCoin(cryptoState.selected); } catch (e) { cryptoState.error = e.message; }
        cryptoState.analysisLoading = false; if (activeTab === 'crypto') render();
      };
    });
  }

  document.querySelectorAll('[data-stock-sym]').forEach((tr) => {
    tr.onclick = () => openStockDetail(tr.dataset.stockSym);
  });
  document.querySelectorAll('[data-tf]').forEach((b) => {
    b.onclick = async () => {
      if (!detail || detail.type !== 'crypto') return;
      detail.activeTf = b.dataset.tf;
      if (!detail.tfs[detail.activeTf]) { detail.tfs[detail.activeTf] = null; render();
        try { detail.tfs[detail.activeTf] = await analyzeCoin(detail.sym, detail.activeTf); } catch (e) { detail.tfs[detail.activeTf] = { error: e.message }; }
      }
      render();
    };
  });
  document.querySelectorAll('[data-stock-tf]').forEach((b) => {
    b.onclick = async () => {
      config.patternInterval = b.dataset.stockTf;
      await chrome.storage.local.set({ config });
      detail.activeTf = b.dataset.stockTf;
      render();
      await triggerScan(false, true); // background patterns fresh TF par scan karega; detail card live snap se update hoga
    };
  });
  document.querySelectorAll('[data-pat-idx]').forEach((b) => { b.onclick = () => { if (detail) { detail.selPattern = parseInt(b.dataset.patIdx, 10); render(); } }; });
  const btnCopyPlan = document.getElementById('btnCopyPlan');
  if (btnCopyPlan) btnCopyPlan.onclick = async () => {
    let txt = '';
    if (detail && detail.type === 'crypto') {
      const a = detail.tfs[detail.activeTf || '1h'];
      if (a && a.tradePlan) { const p = a.tradePlan; txt = `${detail.sym} (${detail.activeTf}) ${p.pattern} ${p.bias}\nEntry: ${fmtUsd(p.entry)}\nSL: ${fmtUsd(p.sl)}\nT1: ${fmtUsd(p.target1)} (RR ${p.rr})\nT2: ${fmtUsd(p.target2)}`; }
    } else if (detail && detail.type === 'stock' && detail.snap) {
      const pp = (detail.snap.patterns || [])[detail.selPattern || 0] || (detail.snap.patterns || []).find(x => x.plan);
      if (pp && pp.plan) { const p = pp.plan; txt = `${detail.sym} ${pp.label} ${pp.bias}\nEntry: ₹${formatNum(p.entry)}\nSL: ₹${formatNum(p.sl)}\nT1: ₹${formatNum(p.target1)} (RR ${p.rr})\nT2: ₹${formatNum(p.target2)}`; }
    }
    if (txt) { try { await navigator.clipboard.writeText(txt); btnCopyPlan.textContent = '✅ Copied!'; setTimeout(() => render(), 1200); } catch (e) { btnCopyPlan.textContent = '❌ Copy failed'; } }
  };
  const btnDetailRefresh = document.getElementById('btnDetailRefresh');
  if (btnDetailRefresh) btnDetailRefresh.onclick = () => { if (detail && detail.type === 'crypto') openCryptoDetail(detail.sym); };
  drawSparkline();

  document.querySelectorAll('[data-buy-opt]').forEach((b) => {
    b.onclick = () => {
      const optSide = b.dataset.buyOpt;
      const fno = radarState?.fno;
      const row = optSide === 'PE' ? fno?.pe : fno?.ce;
      if (!row) return;
      paperDraft = {
        segment: 'INDEX_OPT',
        symbol: config.selectedIndexKey,
        optSide,
        optStrike: row.strike,
        side: 'BUY',
        lots: 1,
        entry: row.ltp || '',
        sl: '',
        target: ''
      };
      activeTab = 'paper';
      render();
    };
  });

  const btnQuickPaper = document.getElementById('btnQuickPaper');
  if (btnQuickPaper) {
    btnQuickPaper.onclick = () => {
      if (detail && detail.type === 'stock' && detail.snap) {
        const sn = detail.snap;
        const pp = (sn.patterns || [])[detail.selPattern || 0] || (sn.patterns || []).find((x) => x.plan);
        const plan = pp?.plan;
        paperDraft = {
          segment: sn.type === 'INDEX' ? 'INDEX_FUT' : 'EQUITY',
          symbol: detail.sym,
          optSide: 'CE',
          optStrike: '',
          side: (pp?.bias === 'BEARISH' || sn.bias === 'BEARISH') ? 'SELL' : 'BUY',
          lots: sn.type === 'INDEX' ? 1 : 10,
          entry: plan?.entry || sn.ltp || '',
          sl: plan?.sl || '',
          target: plan?.target1 || ''
        };
      } else if (detail && detail.type === 'crypto') {
        const a = detail.tfs[detail.activeTf || '1h'];
        paperDraft = {
          segment: 'CRYPTO',
          symbol: detail.sym,
          optSide: 'CE',
          optStrike: '',
          side: a?.tradePlan?.bias === 'BEARISH' ? 'SELL' : 'BUY',
          lots: 1,
          entry: a?.tradePlan?.entry || detail.ticker?.price || '',
          sl: a?.tradePlan?.sl || '',
          target: a?.tradePlan?.target1 || ''
        };
      }
      detail = null;
      activeTab = 'paper';
      render();
    };
  }

  const pSegEl = document.getElementById('pSegment');
  if (pSegEl) {
    pSegEl.onchange = () => {
      paperDraft.segment = pSegEl.value;
      paperDraft.entry = '';
      render();
    };
  }
  const pSymEl = document.getElementById('pSym');
  if (pSymEl) {
    pSymEl.onchange = () => {
      paperDraft.symbol = pSymEl.value.trim().toUpperCase();
      paperDraft.entry = '';
      render();
    };
  }
  const pStrikeEl = document.getElementById('pOptStrike');
  if (pStrikeEl) {
    pStrikeEl.onchange = () => {
      paperDraft.optStrike = pStrikeEl.value;
      paperDraft.entry = '';
      render();
    };
  }
  const pOptSideEl = document.getElementById('pOptSide');
  if (pOptSideEl) {
    pOptSideEl.onchange = () => {
      paperDraft.optSide = pOptSideEl.value;
      paperDraft.entry = '';
      render();
    };
  }
  const pLotsEl = document.getElementById('pLots');
  if (pLotsEl) {
    pLotsEl.onchange = () => {
      paperDraft.lots = Math.max(1, Number(pLotsEl.value || 1));
      render();
    };
  }

  const btnResetPaperCap = document.getElementById('btnResetPaperCap');
  if (btnResetPaperCap) {
    btnResetPaperCap.onclick = async () => {
      paperTrades = [];
      await chrome.storage.local.set({ paperTrades });
      render();
    };
  }

  const btnPaperFillLtp = document.getElementById('btnPaperFillLtp');
  if (btnPaperFillLtp) {
    btnPaperFillLtp.onclick = () => {
      const seg = document.getElementById('pSegment')?.value || paperDraft.segment;
      const baseSym = (document.getElementById('pSym')?.value || paperDraft.symbol).trim().toUpperCase();
      const strike = Number(document.getElementById('pOptStrike')?.value || 0);
      const optSide = document.getElementById('pOptSide')?.value || 'CE';
      const disp = seg === 'INDEX_OPT' ? `${baseSym} ${strike} ${optSide}` : baseSym;
      const ltp = getLivePaperLtp(disp, { segment: seg, baseSymbol: baseSym, strike, optSide });
      if (ltp != null) {
        paperDraft.entry = ltp;
        document.getElementById('pEntry').value = ltp;
      }
    };
  }

  const btnPlacePaper = document.getElementById('btnPlacePaper');
  if (btnPlacePaper) {
    btnPlacePaper.onclick = async () => {
      const segment = document.getElementById('pSegment')?.value || 'EQUITY';
      const baseSymbol = (document.getElementById('pSym')?.value || '').trim().toUpperCase();
      const strike = Number(document.getElementById('pOptStrike')?.value || 0);
      const optSide = document.getElementById('pOptSide')?.value || 'CE';
      const side = document.getElementById('pSide')?.value || 'BUY';
      const lots = segment === 'CRYPTO'
        ? Math.max(0.0001, Number(document.getElementById('pLots')?.value || 1))
        : Math.max(1, Number(document.getElementById('pLots')?.value || 1));
      const lotSize = getPaperLotSize(segment, baseSymbol);
      const qty = lots * lotSize;
      const symbol = segment === 'INDEX_OPT'
        ? `${baseSymbol} ${strike} ${optSide}`
        : (segment === 'INDEX_FUT' || segment === 'STOCK_FUT' ? `${baseSymbol} FUT` : baseSymbol);
      const meta = { segment, baseSymbol, strike, optSide };
      const entry = Number(document.getElementById('pEntry')?.value || getLivePaperLtp(symbol, meta) || 0);
      const sl = Number(document.getElementById('pSl')?.value || 0);
      const target = Number(document.getElementById('pTarget')?.value || 0);
      if (!baseSymbol || !Number.isFinite(entry) || entry <= 0) return;
      paperDraft = { segment, symbol: baseSymbol, optSide, optStrike: strike || '', side, lots, entry, sl: sl || '', target: target || '' };
      paperTrades.unshift({
        id: `${symbol}-${Date.now()}`,
        segment,
        symbol,
        baseSymbol,
        strike: segment === 'INDEX_OPT' ? strike : null,
        optSide: segment === 'INDEX_OPT' ? optSide : null,
        side,
        lots,
        lotSize,
        qty,
        entry,
        sl: sl > 0 ? sl : null,
        target: target > 0 ? target : null,
        status: 'OPEN',
        openedAt: Date.now()
      });
      await chrome.storage.local.set({ paperTrades });
      render();
    };
  }

  document.querySelectorAll('[data-exit-paper]').forEach((b) => {
    b.onclick = async () => {
      const tr = paperTrades.find((t) => t.id === b.dataset.exitPaper);
      if (!tr) return;
      const ltp = getLivePaperLtp(tr.symbol, tr) ?? tr.entry;
      tr.status = 'CLOSED';
      tr.exitPrice = ltp;
      tr.exitReason = 'Manual Exit';
      tr.closedAt = Date.now();
      tr.pnl = calcTradePnl(tr, ltp).pnl;
      await chrome.storage.local.set({ paperTrades });
      render();
    };
  });

  document.querySelectorAll('[data-save-mod]').forEach((b) => {
    b.onclick = async () => {
      const id = b.dataset.saveMod;
      const tr = paperTrades.find((t) => t.id === id);
      if (!tr) return;
      const sl = Number(document.querySelector(`[data-mod-sl="${id}"]`)?.value || 0);
      const tgt = Number(document.querySelector(`[data-mod-tgt="${id}"]`)?.value || 0);
      tr.sl = sl > 0 ? sl : null;
      tr.target = tgt > 0 ? tgt : null;
      await chrome.storage.local.set({ paperTrades });
      render();
    };
  });

  const btnClearPaper = document.getElementById('btnClearPaper');
  if (btnClearPaper) {
    btnClearPaper.onclick = async () => {
      paperTrades = paperTrades.filter((t) => t.status === 'OPEN');
      await chrome.storage.local.set({ paperTrades });
      render();
    };
  }

  const btnDetailClose = document.getElementById('btnDetailClose');
  if (btnDetailClose) btnDetailClose.onclick = () => closeDetail();
  const detailOverlay = document.getElementById('detailOverlay');
  if (detailOverlay) detailOverlay.onclick = (e) => { if (e.target === detailOverlay) closeDetail(); };

  document.querySelectorAll('[data-rm-stock]').forEach((btn) => {
    btn.onclick = async () => {
      const idx = parseInt(btn.dataset.rmStock, 10);
      const customStocks = (config.customStocks || []).filter((_, i) => i !== idx);
      config = { ...config, customStocks };
      await chrome.storage.local.set({ config });
      render();
    };
  });
}

loadState().then(() => {
  restartLivePolling();
  if (config.mode === 'CLOUD' ? config.cloudUrl : hasBrokerCredentials(config)) {
    triggerScan(false, true);
  }
});
