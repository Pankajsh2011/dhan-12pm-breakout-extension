import { fetchCryptoTickers, analyzeCoin } from './crypto.js';

const $ = (id) => document.getElementById(id);
const fmt = (n) => new Intl.NumberFormat('en-IN').format(Math.round(Number(n) || 0));
const fmtNum = (n) => Number.isFinite(Number(n))
  ? Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  : '—';
const fmtIstTime = (ts) => {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }) + ' IST';
};
const fmtUsd = (n) => {
  if (!Number.isFinite(Number(n))) return '—';
  const v = Number(n);
  return '$' + v.toLocaleString('en-US', { maximumFractionDigits: v >= 1 ? 2 : v >= 0.01 ? 4 : 6 });
};

const CFG = {
  url: localStorage.getItem('radarCloudUrl') || 'https://dhan-12pm-breakout-extension.onrender.com',
  pass: localStorage.getItem('radarPass') || ''
};
const INDEX_ORDER = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'];
const CRYPTO_TFS = ['5m', '15m', '1h', '4h', '1d'];

let activeTab = 'home';
let selectedIndex = localStorage.getItem('radarIdx') || 'NIFTY';
let actionSegment = 'ALL'; // 'ALL' | 'FNO' | 'CRYPTO'
let screenerTab = 'GAINERS';
let selectedPatternCode = 'ALL';
let sigSegment = 'ALL'; // Signals tab: ALL | STOCK | COMMODITY | OPTION
let sigPattern = 'ALL'; // Signals tab: exact signal/pattern code
let stockQuery = '';
let globalRegion = 'US';
let globalCache = { loading: false, rows: [], error: '' };
let cryptoState = { loading: false, rows: [], search: '', error: '' };
let pollTimer = null;
let lastState = null;
let activeDetail = null;
let paperTrades = [];
try { paperTrades = JSON.parse(localStorage.getItem('radarPaperTrades') || '[]'); } catch (_) { paperTrades = []; }

function savePaperTrades() {
  localStorage.setItem('radarPaperTrades', JSON.stringify(paperTrades));
}

const MOB_START_CAP = 1500000;
const MOB_DEFAULT_LOTS = { NIFTY: 75, BANKNIFTY: 30, FINNIFTY: 65, MIDCPNIFTY: 120, SENSEX: 20 };

function getMobLotSize(segment, baseSym) {
  if (segment === 'EQUITY' || segment === 'CRYPTO') return 1;
  const k = String(baseSym || '').toUpperCase();
  const live = lastState?.lotSizes?.[k];
  if (live && Number(live) > 0) return Number(live);
  if (lastState?.fno?.indexKey === k && lastState?.fno?.lotSize > 0) return Number(lastState.fno.lotSize);
  if (MOB_DEFAULT_LOTS[k]) return MOB_DEFAULT_LOTS[k];
  return 1;
}

function getPaperLtp(sym, tr = null) {
  const s = String(sym || '').toUpperCase();
  if (tr?.segment === 'INDEX_OPT' || /\s+\d+\s+(CE|PE)$/.test(s)) {
    const parts = s.split(/\s+/);
    const base = tr?.baseSymbol || parts[0];
    const strike = Number(tr?.strike || parts[1] || 0);
    const optSide = tr?.optSide || parts[2] || 'CE';
    const fno = lastState?.fnoByIndex?.[base] || (lastState?.fno?.indexKey === base || !lastState?.fno?.indexKey ? lastState?.fno : null);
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
  const baseKey = tr?.baseSymbol || s.replace(/\s+FUT$/, '');
  const snap = lastState?.snapshots?.[baseKey] || Object.values(lastState?.snapshots || {}).find((x) => x.symbol === baseKey);
  if (snap && Number.isFinite(Number(snap.ltp)) && Number(snap.ltp) > 0) return Number(snap.ltp);
  const cr = (cryptoState.rows || []).find((c) => c.symbol === s || c.base === s);
  if (cr && Number.isFinite(Number(cr.price)) && Number(cr.price) > 0) return Number(cr.price);
  return null;
}

function calcMobMargin(tr) {
  const val = Number(tr.entry || 0) * Number(tr.qty || 1);
  if (tr.segment === 'STOCK_FUT') return val * 0.274; // ~27.4% NSE Stock Future SPAN+Exposure margin
  if (tr.segment === 'INDEX_FUT') return val * 0.15;  // ~15% NSE Index Future margin
  if (tr.segment === 'INDEX_OPT' && tr.side === 'SELL') {
    const notional = Number(tr.strike || tr.entry || 0) * Number(tr.qty || 1);
    return Math.max(val, notional * 0.18); // ~18% Option Writer margin
  }
  return val; // EQUITY & Option Buying = 100% premium/cash
}

function calcMobPnl(tr, ltp) {
  const px = Number(ltp || tr.exitPrice || tr.entry);
  const diff = tr.side === 'SELL' ? (Number(tr.entry) - px) : (px - Number(tr.entry));
  const pnl = diff * Number(tr.qty || 1);
  const pct = Number(tr.entry) > 0 ? (diff / Number(tr.entry)) * 100 : 0;
  return { pnl, pct, px };
}

function evaluateMobPaperTrades() {
  if (!paperTrades.length) return;
  let changed = false;
  const now = Date.now();
  for (const tr of paperTrades) {
    if (tr.status !== 'OPEN') continue;
    const ltp = getPaperLtp(tr.symbol);
    if (ltp == null) continue;
    const sl = Number(tr.sl || 0), tgt = Number(tr.target || 0);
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
      tr.pnl = calcMobPnl(tr, hitPrice).pnl;
      changed = true;
    }
  }
  if (changed) savePaperTrades();
}

function updateMobTicketUi() {
  const seg = $('mpSegment')?.value || 'EQUITY';
  const isOpt = seg === 'INDEX_OPT';
  const isCr = seg === 'CRYPTO';
  $('mpStrikeWrap')?.classList.toggle('hidden', !isOpt);
  $('mpOptSideWrap')?.classList.toggle('hidden', !isOpt);
  const baseSym = ($('mpSym')?.value || (isCr ? 'BTCUSDT' : (seg === 'INDEX_OPT' || seg === 'INDEX_FUT' ? 'NIFTY' : 'RELIANCE'))).trim().toUpperCase();
  if ($('mpSym') && !$('mpSym').value) $('mpSym').value = baseSym;
  if (isCr && !cryptoState.rows.length) loadCrypto();
  const lotSize = getMobLotSize(seg, baseSym);
  const lots = isCr ? Math.max(0.0001, Number($('mpLots')?.value || 1)) : Math.max(1, Number($('mpLots')?.value || 1));
  const totalQty = lots * lotSize;
  if ($('mpLotLbl')) $('mpLotLbl').textContent = isCr ? 'Qty (Coins)' : (seg === 'EQUITY' ? 'Qty (Shares)' : `Lots (1L=${lotSize})`);
  const reqMargin = calcMobMargin({
    segment: seg,
    side: $('mpSide')?.value || 'BUY',
    strike: Number($('mpStrike')?.value || 0),
    qty: totalQty,
    entry: Number($('mpEntry')?.value || 0)
  });
  if ($('mpLotInfo')) $('mpLotInfo').textContent = isCr
    ? `Total Qty: ${totalQty} • Est. Value: ${fmtUsd(reqMargin)}`
    : `Total Qty: ${totalQty} • Lot: ${lotSize} • Req Margin: ₹${fmtNum(reqMargin)}`;

  const fno = lastState?.fnoByIndex?.[baseSym] || lastState?.fno;
  const strikes = (fno?.strikes || []).map((r) => r.strike);
  if ($('mpStrikeList')) $('mpStrikeList').innerHTML = strikes.map((st) => `<option value="${st}"></option>`).join('');
  if (isOpt && $('mpStrike') && !$('mpStrike').value && (fno?.atmStrike || strikes[0])) {
    $('mpStrike').value = fno?.atmStrike || strikes[0];
  }
}

function renderPaperSection() {
  const open = paperTrades.filter((t) => t.status === 'OPEN');
  const closed = paperTrades.filter((t) => t.status === 'CLOSED');
  $('navPaperLbl').textContent = open.length ? `Paper (${open.length})` : 'Paper';
  $('mpOpenCount').textContent = String(open.length);

  let unrealized = 0;
  let usedMargin = 0;
  for (const tr of open) {
    usedMargin += calcMobMargin(tr);
    const ltp = getPaperLtp(tr.symbol, tr);
    if (ltp != null) unrealized += calcMobPnl(tr, ltp).pnl;
  }
  let realized = 0, wins = 0, gw = 0, gl = 0;
  for (const tr of closed) {
    const p = Number(tr.pnl ?? calcMobPnl(tr, tr.exitPrice).pnl);
    realized += p;
    if (p > 0) { wins++; gw += p; } else if (p < 0) gl += Math.abs(p);
  }
  const net = realized + unrealized;
  const availCap = MOB_START_CAP + realized - usedMargin;
  const netWorth = MOB_START_CAP + net;
  const wr = closed.length ? ((wins / closed.length) * 100).toFixed(1) : '0.0';
  const pf = gl > 0 ? (gw / gl).toFixed(2) : (gw > 0 ? '∞' : '—');

  $('paperSummary').innerHTML = `
    <div class="metric"><div class="label">Available Cap</div><div class="val">₹${fmtNum(availCap)}</div></div>
    <div class="metric"><div class="label">Net Worth (₹15L)</div><div class="val ${net >= 0 ? 'pos' : 'neg'}">₹${fmtNum(netWorth)}</div></div>
    <div class="metric"><div class="label">Unrealized · Realized</div><div class="val"><span class="${unrealized >= 0 ? 'pos' : 'neg'}">${unrealized >= 0 ? '+' : ''}₹${fmtNum(unrealized)}</span> · <span class="${realized >= 0 ? 'pos' : 'neg'}">${realized >= 0 ? '+' : ''}₹${fmtNum(realized)}</span></div></div>
    <div class="metric"><div class="label">Win Rate · PF</div><div class="val">${wr}% · ${pf}</div></div>
  `;

  const segNow = $('mpSegment')?.value || 'EQUITY';
  const crSyms = (cryptoState.rows || []).length ? cryptoState.rows.map((c) => c.symbol) : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT'];
  const syms = segNow === 'CRYPTO'
    ? crSyms
    : [...new Set([...INDEX_ORDER, ...Object.values(lastState?.snapshots || {}).filter((s) => s.type === 'STOCK').map((s) => s.symbol)])];
  if ($('mpSymList')) $('mpSymList').innerHTML = syms.map((s) => `<option value="${s}"></option>`).join('');
  updateMobTicketUi();

  $('mpOpenBody').innerHTML = open.length ? open.map((tr) => {
    const isCr = tr.segment === 'CRYPTO';
    const pxFmt = (v) => isCr ? fmtUsd(v) : '₹' + fmtNum(v);
    const ltp = getPaperLtp(tr.symbol, tr);
    const { pnl, pct } = ltp != null ? calcMobPnl(tr, ltp) : { pnl: 0, pct: 0 };
    return `
      <div style="border-bottom:1px solid var(--line);padding:8px 0;">
        <div class="row-between">
          <div>
            <b>${tr.symbol}</b> <span class="sig-badge ${tr.side === 'BUY' ? 'sig-BREAKOUT_HIGH' : 'sig-BREAKOUT_LOW'}">${tr.side} × ${tr.qty}${tr.lotSize > 1 ? ` (${tr.lots}L)` : ''}</span>
            <div class="sub">${tr.segment || 'EQUITY'} · Entry ${pxFmt(tr.entry)} · Live <b>${ltp != null ? pxFmt(ltp) : '—'}</b></div>
          </div>
          <div style="text-align:right;">
            <div class="${pnl >= 0 ? 'pos' : 'neg'}" style="font-weight:800;">${pnl >= 0 ? '+' : ''}${pxFmt(pnl)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)</div>
            <button class="btn danger" data-mp-exit="${tr.id}" style="padding:3px 8px;font-size:11px;margin-top:4px;">✕ Exit @ LTP</button>
          </div>
        </div>
        <div style="display:flex;gap:6px;margin-top:6px;align-items:center;">
          <span class="sub">SL</span><input data-mp-sl="${tr.id}" type="number" step="0.05" value="${tr.sl || ''}" style="padding:4px 6px;font-size:12px;">
          <span class="sub">Tgt</span><input data-mp-tgt="${tr.id}" type="number" step="0.05" value="${tr.target || ''}" style="padding:4px 6px;font-size:12px;">
          <button class="btn" data-mp-mod="${tr.id}" style="padding:4px 8px;font-size:11px;">Update</button>
        </div>
      </div>
    `;
  }).join('') : 'No open positions.';

  $('mpClosedBody').innerHTML = closed.length ? [...closed].reverse().slice(0, 40).map((tr) => {
    const isCr = tr.segment === 'CRYPTO';
    const pxFmt = (v) => isCr ? fmtUsd(v) : '₹' + fmtNum(v);
    const p = Number(tr.pnl ?? calcMobPnl(tr, tr.exitPrice).pnl);
    return `
      <div class="row-between" style="border-bottom:1px solid var(--line);padding:6px 0;">
        <div><b>${tr.symbol}</b> <span class="sub">${tr.side} × ${tr.qty} · ${tr.exitReason || 'Closed'}</span><div class="sub">${pxFmt(tr.entry)} → ${pxFmt(tr.exitPrice)}</div></div>
        <div class="${p >= 0 ? 'pos' : 'neg'}" style="font-weight:800;">${p >= 0 ? '+' : ''}${pxFmt(p)}</div>
      </div>
    `;
  }).join('') : 'No closed trades yet.';

  $('mpOpenBody').querySelectorAll('[data-mp-exit]').forEach((b) => {
    b.onclick = () => {
      const tr = paperTrades.find((t) => t.id === b.dataset.mpExit);
      if (!tr) return;
      const ltp = getPaperLtp(tr.symbol, tr) ?? tr.entry;
      tr.status = 'CLOSED';
      tr.exitPrice = ltp;
      tr.exitReason = 'Manual Exit';
      tr.closedAt = Date.now();
      tr.pnl = calcMobPnl(tr, ltp).pnl;
      savePaperTrades();
      renderPaperSection();
    };
  });

  $('mpOpenBody').querySelectorAll('[data-mp-mod]').forEach((b) => {
    b.onclick = () => {
      const id = b.dataset.mpMod;
      const tr = paperTrades.find((t) => t.id === id);
      if (!tr) return;
      const sl = Number(document.querySelector(`[data-mp-sl="${id}"]`)?.value || 0);
      const tgt = Number(document.querySelector(`[data-mp-tgt="${id}"]`)?.value || 0);
      tr.sl = sl > 0 ? sl : null;
      tr.target = tgt > 0 ? tgt : null;
      savePaperTrades();
      renderPaperSection();
    };
  });
}

function syncSettingsInputs() {
  $('inpUrl').value = CFG.url;
  $('inpPass').value = CFG.pass;
  if ($('inpBrokerKey') && !($('inpBrokerKey').value)) {
    $('inpBrokerKey').value = localStorage.getItem('radarBrokerKey') || '';
  }
  if ($('inpMobMstockUser') && !($('inpMobMstockUser').value)) {
    $('inpMobMstockUser').value = localStorage.getItem('radarMstockUser') || '';
  }
  updateMobGenBoxVisibility();
}

function updateMobGenBoxVisibility() {
  const box = $('mobMstockGenBox');
  if (!box) return;
  const show = $('inpBroker')?.value === 'MSTOCK' && $('inpMstockType')?.value === 'TYPEA';
  box.classList.toggle('hidden', !show);
}

function saveSettings() {
  CFG.url = $('inpUrl').value.trim().replace(/\/+$/, '');
  CFG.pass = $('inpPass').value.trim();
  localStorage.setItem('radarCloudUrl', CFG.url);
  localStorage.setItem('radarPass', CFG.pass);
}

function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  $('paneHome').classList.toggle('hidden', tab !== 'home');
  $('paneSignals').classList.toggle('hidden', tab !== 'signals');
  $('panePaper').classList.toggle('hidden', tab !== 'paper');
  $('paneCrypto').classList.toggle('hidden', tab !== 'crypto');
  $('paneSettings').classList.toggle('hidden', tab !== 'settings');
  if (tab === 'crypto' && !cryptoState.rows.length) loadCrypto();
  if (tab === 'paper') renderPaperSection();
}

function renderIndexBar() {
  const bar = $('idxBar');
  if (!bar) return;
  bar.innerHTML = INDEX_ORDER.map((k) =>
    `<button class="idx-pill ${k === selectedIndex ? 'active' : ''}" data-idx="${k}">${k}</button>`
  ).join('');
  bar.querySelectorAll('[data-idx]').forEach((b) => {
    b.onclick = () => {
      selectedIndex = b.dataset.idx;
      localStorage.setItem('radarIdx', selectedIndex);
      renderIndexBar();
      if (lastState) render(lastState);
      triggerCloudManualScan(true).catch(() => {});
    };
  });
}

function renderPlanHtml(plan, priceFmt = (x) => '₹' + fmtNum(x)) {
  if (!plan) return '<div class="sub" style="margin-top:6px;">Is signal ke liye trade plan available nahi hai.</div>';
  return `<div class="plan-box">
    <div class="plan-grid">
      <div><span class="sub">Entry</span><div><b>${priceFmt(plan.entry)}</b></div></div>
      <div><span class="sub">Stop Loss</span><div><b class="neg">${priceFmt(plan.sl)}</b></div></div>
      <div><span class="sub">Target 1</span><div><b class="pos">${priceFmt(plan.target1)}</b></div></div>
      <div><span class="sub">Target 2 (RR ${plan.rr || '—'})</span><div><b class="pos">${priceFmt(plan.target2)}</b></div></div>
    </div>
    ${plan.rationale ? `<div class="sub" style="margin-top:6px;">${plan.rationale}</div>` : ''}
  </div>`;
}

function closeDetailModal() {
  activeDetail = null;
  $('detailOverlay')?.classList.add('hidden');
}

function openToolModal(tool) {
  const overlay = $('detailOverlay');
  const box = $('detailBox');
  const fno = lastState?.fno;
  const snaps = lastState?.snapshots || {};
  const idx = snaps[selectedIndex];

  let title = '📊 Tool';
  let body = '';

  if (tool === 'OC' || tool === 'PCR' || tool === 'MAXPAIN' || tool === 'CHAIN') {
    title = `🎯 ${selectedIndex} Option Chain Analysis`;
    if (fno?.error) {
      body = `<div class="neg" style="margin-top:8px;">⚠️ ${fno.error}</div>`;
    } else if (!fno || (!fno.ce && !fno.pe && !fno.strikes?.length)) {
      body = '<div class="sub" style="margin-top:8px;">Waiting for Option Chain scan… Tap 🧩 Patterns above to scan now.</div>';
    } else {
      body = `
        <div class="sub">${fno.expiry ? `Expiry: ${fno.expiry}` : ''}</div>
        <div class="metrics-grid">
          <div class="metric"><div class="label">PCR (PE/CE OI)</div><div class="val ${fno.pcr >= 1 ? 'pos' : 'neg'}">${fno.pcr ?? '—'}</div></div>
          <div class="metric"><div class="label">Max Pain</div><div class="val">${fno.maxPain ? fmt(fno.maxPain) : '—'}</div></div>
          <div class="metric"><div class="label">Resistance (Max CE OI)</div><div class="val neg">${fno.maxCeOiStrike ? fmt(fno.maxCeOiStrike) : '—'}</div></div>
          <div class="metric"><div class="label">Support (Max PE OI)</div><div class="val pos">${fno.maxPeOiStrike ? fmt(fno.maxPeOiStrike) : '—'}</div></div>
        </div>
        ${fno.strikes?.length ? `
          <table class="mini-tbl">
            <thead><tr><th>CE OI</th><th>CE LTP</th><th>Strike</th><th>PE LTP</th><th>PE OI</th></tr></thead>
            <tbody>
              ${fno.strikes.map((r) => `
                <tr style="${r.strike === fno.atmStrike ? 'background:#eff6ff;font-weight:700;' : ''}">
                  <td>${fmt(r.ceOi)}</td><td class="pos">₹${fmtNum(r.ceLtp)}</td><td><b>${fmt(r.strike)}</b></td><td class="neg">₹${fmtNum(r.peLtp)}</td><td>${fmt(r.peOi)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        ` : ''}
      `;
    }
  } else if (tool === 'PIVOTS') {
    title = `📐 Trading Levels — ${selectedIndex}`;
    const ohlc = idx?.ohlc;
    if (!ohlc || !ohlc.high || !ohlc.low || !ohlc.close) {
      body = '<div class="sub" style="margin-top:8px;">Index OHLC data waiting… Tap ⟳ Scan first.</div>';
    } else {
      const h = Number(ohlc.high), l = Number(ohlc.low), c = Number(ohlc.close);
      const pp = (h + l + c) / 3;
      const r1 = 2 * pp - l, s1 = 2 * pp - h;
      const r2 = pp + (h - l), s2 = pp - (h - l);
      const r3 = h + 2 * (pp - l), s3 = l - 2 * (h - pp);
      body = `
        <div class="metrics-grid">
          <div class="metric"><div class="label">Pivot (PP)</div><div class="val">${fmtNum(pp)}</div></div>
          <div class="metric"><div class="label">R1 / S1</div><div class="val"><span class="pos">${fmtNum(r1)}</span> / <span class="neg">${fmtNum(s1)}</span></div></div>
          <div class="metric"><div class="label">R2 / S2</div><div class="val"><span class="pos">${fmtNum(r2)}</span> / <span class="neg">${fmtNum(s2)}</span></div></div>
          <div class="metric"><div class="label">R3 / S3</div><div class="val"><span class="pos">${fmtNum(r3)}</span> / <span class="neg">${fmtNum(s3)}</span></div></div>
        </div>
      `;
    }
  } else if (tool === 'CALC') {
    title = '🧮 Position Size & Risk Calculator';
    body = `
      <div class="metrics-grid">
        <label>Capital (₹)<input id="mCap" type="number" value="100000"></label>
        <label>Risk (%)<input id="mRisk" type="number" step="0.1" value="1"></label>
        <label>Entry (₹)<input id="mEntry" type="number" step="0.05" value="100"></label>
        <label>Stop Loss (₹)<input id="mSl" type="number" step="0.05" value="95"></label>
      </div>
      <label>Target (₹)<input id="mTgt" type="number" step="0.05" value="112"></label>
      <div id="mCalcOut" class="metrics-grid" style="margin-top:10px;"></div>
    `;
  }

  box.innerHTML = `<div class="row-between"><strong>${title}</strong><button class="btn danger" id="btnCloseDetail">✕ Close</button></div><div>${body}</div>`;
  overlay.classList.remove('hidden');
  $('btnCloseDetail').onclick = closeDetailModal;
  overlay.onclick = (e) => { if (e.target === overlay) closeDetailModal(); };

  if (tool === 'CALC') {
    const upd = () => {
      const cap = Number($('mCap').value || 0), r = Number($('mRisk').value || 0);
      const en = Number($('mEntry').value || 0), sl = Number($('mSl').value || 0), tg = Number($('mTgt').value || 0);
      const riskAmt = (cap * r) / 100;
      const diff = Math.abs(en - sl);
      const qty = diff > 0 ? Math.floor(riskAmt / diff) : 0;
      const rr = diff > 0 ? (Math.abs(tg - en) / diff).toFixed(2) : '—';
      $('mCalcOut').innerHTML = `
        <div class="metric"><div class="label">Qty</div><div class="val">${qty}</div></div>
        <div class="metric"><div class="label">Max Risk</div><div class="val neg">₹${fmtNum(riskAmt)}</div></div>
        <div class="metric"><div class="label">Reward</div><div class="val pos">₹${fmtNum(qty * Math.abs(tg - en))}</div></div>
        <div class="metric"><div class="label">Risk : Reward</div><div class="val">1 : ${rr}</div></div>
      `;
    };
    ['mCap', 'mRisk', 'mEntry', 'mSl', 'mTgt'].forEach((id) => $(id)?.addEventListener('input', upd));
    upd();
  }
}

function openDetailModal(sym, alertObj = null) {
  const snaps = lastState?.snapshots || {};
  const sn = Object.values(snaps).find((x) => x.symbol === sym) || snaps[sym] || null;
  activeDetail = { type: 'stock', sym, sn, alertObj, selPattern: 0 };
  renderDetailModal();
}

async function openCryptoDetail(sym, tf = '1h') {
  const tk = cryptoState.rows.find((r) => r.symbol === sym) || null;
  activeDetail = { type: 'crypto', sym, tk, activeTf: tf, tfs: {} };
  renderDetailModal();
  try {
    const a = await analyzeCoin(sym, tf);
    if (activeDetail && activeDetail.sym === sym) {
      activeDetail.tfs[tf] = a;
      renderDetailModal();
    }
  } catch (e) {
    if (activeDetail && activeDetail.sym === sym) {
      activeDetail.tfs[tf] = { error: e.message };
      renderDetailModal();
    }
  }
}

function renderDetailModal() {
  const overlay = $('detailOverlay');
  const box = $('detailBox');
  if (!overlay || !box || !activeDetail) return;

  if (activeDetail.type === 'crypto') {
    const { sym, tk, activeTf, tfs } = activeDetail;
    const a = tfs[activeTf];
    box.innerHTML = `
      <div class="row-between">
        <strong>🪙 ${sym}</strong>
        <div style="display:flex;gap:6px;">
          ${a?.tradePlan ? '<button class="btn" id="btnCopyPlan">📋 Copy</button><button class="btn blue" id="btnMobPaper">📝 Paper</button>' : ''}
          <button class="btn danger" id="btnCloseDetail">✕ Close</button>
        </div>
      </div>
      <div style="margin-top:8px;">
        <div style="font-size:22px;font-weight:900;">${tk ? fmtUsd(tk.price) : (a && !a.error ? fmtUsd(a.price) : '—')}</div>
        ${tk ? `<div class="${tk.changePct >= 0 ? 'pos' : 'neg'}" style="font-weight:700;font-size:13px;">${tk.changePct >= 0 ? '+' : ''}${tk.changePct.toFixed(2)}% (24h)</div>` : ''}
      </div>
      <div class="scr-bar" style="margin-top:8px;">
        ${CRYPTO_TFS.map((t) => `<button class="filter-pill ${t === activeTf ? 'active' : ''}" data-ctf="${t}">${t}</button>`).join('')}
      </div>
      ${!a ? '<div class="sub" style="margin-top:8px;">Analyzing live candles…</div>' : a.error ? `<div class="sub neg">⚠️ ${a.error}</div>` : `
        <div class="metrics-grid">
          <div class="metric"><div class="label">Bias · Score</div><div class="val">${a.bias} · ${a.score}</div></div>
          <div class="metric"><div class="label">RSI(14)</div><div class="val">${a.rsi != null ? a.rsi.toFixed(1) : '—'}</div></div>
          <div class="metric"><div class="label">Support</div><div class="val neg">${fmtUsd(a.support)}</div></div>
          <div class="metric"><div class="label">Resistance</div><div class="val pos">${fmtUsd(a.resistance)}</div></div>
        </div>
        ${a.patterns?.length ? `<div style="margin-top:8px;">${a.patterns.slice(0, 6).map((p) => `<span class="pat-chip ${p.bias || ''}">${p.label}</span>`).join('')}</div>` : ''}
        <div style="margin-top:8px;"><strong>🎯 Trade Plan</strong></div>
        ${renderPlanHtml(a.tradePlan, fmtUsd)}
      `}
    `;
    overlay.classList.remove('hidden');
    $('btnCloseDetail').onclick = closeDetailModal;
    overlay.onclick = (e) => { if (e.target === overlay) closeDetailModal(); };
    box.querySelectorAll('[data-ctf]').forEach((b) => {
      b.onclick = () => openCryptoDetail(sym, b.dataset.ctf);
    });
    const copyBtn = $('btnCopyPlan');
    if (copyBtn && a?.tradePlan) {
      copyBtn.onclick = async () => {
        const p = a.tradePlan;
        const txt = `${sym} (${activeTf}) ${p.pattern}\nEntry: ${fmtUsd(p.entry)}\nSL: ${fmtUsd(p.sl)}\nT1: ${fmtUsd(p.target1)} (RR ${p.rr})\nT2: ${fmtUsd(p.target2)}`;
        try { await navigator.clipboard.writeText(txt); copyBtn.textContent = '✅ Copied'; } catch (_) {}
      };
    }
    const cryptoPaperBtn = $('btnMobPaper');
    if (cryptoPaperBtn && a?.tradePlan) {
      cryptoPaperBtn.onclick = () => {
        $('mpSegment').value = 'CRYPTO';
        $('mpSym').value = sym;
        $('mpSide').value = a.tradePlan.bias === 'BEARISH' ? 'SELL' : 'BUY';
        $('mpLots').value = 1;
        $('mpEntry').value = a.tradePlan.entry || tk?.price || '';
        $('mpSl').value = a.tradePlan.sl || '';
        $('mpTarget').value = a.tradePlan.target1 || '';
        closeDetailModal();
        switchTab('paper');
      };
    }
    return;
  }

  const { sym, sn, alertObj } = activeDetail;
  const pats = sn?.patterns || [];
  const sel = Math.min(activeDetail.selPattern || 0, Math.max(0, pats.length - 1));
  const activePat = pats[sel] && pats[sel].plan ? pats[sel] : pats.find((p) => p.plan) || pats[sel] || null;
  const ltp = sn?.ltp ?? alertObj?.ltp;
  const high12 = sn?.high12 ?? alertObj?.high12;
  const low12 = sn?.low12 ?? alertObj?.low12;
  const chg = sn?.changePct ?? alertObj?.changePct ?? 0;
  const sigLabel = alertObj?.signalLabel || sn?.signalLabel || sn?.signal || 'Waiting';

  box.innerHTML = `
    <div class="row-between">
      <strong>📈 ${sym}</strong>
      <div style="display:flex;gap:6px;">
        ${activePat?.plan ? '<button class="btn" id="btnCopyPlan">📋 Copy</button>' : ''}
        <button class="btn blue" id="btnMobPaper">📝 Paper</button>
        <button class="btn danger" id="btnCloseDetail">✕ Close</button>
      </div>
    </div>
    <div style="margin-top:10px;">
      <div style="font-size:22px;font-weight:900;">₹${fmtNum(ltp)}</div>
      <div class="${chg >= 0 ? 'pos' : 'neg'}" style="font-weight:700;font-size:13px;">
        ${chg >= 0 ? '+' : ''}${Number(chg).toFixed(2)}% <span class="sub">· ${sigLabel}</span>
      </div>
    </div>
    ${alertObj?.detail || alertObj?.timestamp ? `<div class="plan-box" style="margin-top:10px;"><strong>📝 Signal Description</strong>${alertObj?.timestamp ? `<div class="sub" style="margin-top:2px;">⏰ Signal Time: <b>${fmtIstTime(alertObj.timestamp)}</b></div>` : ''}${alertObj?.detail ? `<div class="sub" style="margin-top:4px;color:var(--text);">${alertObj.detail}</div>` : ''}</div>` : ''}
    <div class="metrics-grid">
      <div class="metric"><div class="label">12PM High</div><div class="val pos">₹${fmtNum(high12)}</div></div>
      <div class="metric"><div class="label">12PM Low</div><div class="val neg">₹${fmtNum(low12)}</div></div>
      <div class="metric"><div class="label">Type / Group</div><div class="val">${sn?.type || alertObj?.type || 'STOCK'} · ${sn?.indexGroup || alertObj?.indexGroup || '—'}</div></div>
      <div class="metric"><div class="label">Index Aligned</div><div class="val">${(sn?.indexAlignedSignal ?? alertObj?.indexAlignedSignal) ? '🎯 Yes' : 'No'}</div></div>
    </div>
    ${pats.length ? `
      <div style="margin-top:12px;">
        <strong>Patterns (tap for Trade Plan):</strong>
        <div style="margin-top:4px;">
          ${pats.map((p, i) => `<button class="pat-chip ${p.bias || ''} ${i === sel ? 'active' : ''}" data-pat-idx="${i}">${p.label}</button>`).join('')}
        </div>
        ${activePat?.detail ? `<div class="sub" style="margin-top:6px;">${activePat.detail}</div>` : ''}
        ${activePat ? `<div style="margin-top:8px;"><strong>🎯 Trade Plan — ${activePat.label}</strong>${activePat.candleTime ? ` <span class="sub">⏰ ${activePat.candleTime}</span>` : ''}</div>${renderPlanHtml(activePat.plan)}` : ''}
      </div>
    ` : '<div class="sub" style="margin-top:10px;">Is instrument par abhi koi pattern detect nahi hua.</div>'}
  `;

  overlay.classList.remove('hidden');
  $('btnCloseDetail').onclick = closeDetailModal;
  overlay.onclick = (e) => { if (e.target === overlay) closeDetailModal(); };
  box.querySelectorAll('[data-pat-idx]').forEach((b) => {
    b.onclick = () => {
      activeDetail.selPattern = Number(b.dataset.patIdx || 0);
      renderDetailModal();
    };
  });
  const copyBtn = $('btnCopyPlan');
  if (copyBtn && activePat?.plan) {
    copyBtn.onclick = async () => {
      const p = activePat.plan;
      const txt = `${sym} ${activePat.label} (${activePat.bias})\nEntry: ₹${fmtNum(p.entry)}\nSL: ₹${fmtNum(p.sl)}\nT1: ₹${fmtNum(p.target1)} (RR ${p.rr})\nT2: ₹${fmtNum(p.target2)}`;
      try { await navigator.clipboard.writeText(txt); copyBtn.textContent = '✅ Copied'; } catch (_) {}
    };
  }
  const mobPaperBtn = $('btnMobPaper');
  if (mobPaperBtn) {
    mobPaperBtn.onclick = () => {
      $('mpSegment').value = sn?.type === 'INDEX' ? 'INDEX_FUT' : 'EQUITY';
      $('mpSym').value = sym;
      $('mpLots').value = sn?.type === 'INDEX' ? 1 : 10;
      $('mpSide').value = (activePat?.bias === 'BEARISH' || sn?.bias === 'BEARISH') ? 'SELL' : 'BUY';
      $('mpEntry').value = activePat?.plan?.entry || ltp || '';
      $('mpSl').value = activePat?.plan?.sl || '';
      $('mpTarget').value = activePat?.plan?.target1 || '';
      closeDetailModal();
      switchTab('paper');
    };
  }
}

function renderStockAction(allStocks, fno) {
  $('stockActionControls').classList.toggle('hidden', actionSegment !== 'ALL');

  if (actionSegment === 'CRYPTO') {
    if (!cryptoState.rows.length) { loadCrypto(); }
    const rows = (cryptoState.rows || []).slice(0, 6);
    $('stockCount').textContent = String(rows.length);
    $('stockActionBody').innerHTML = rows.length ? `<div class="stock-grid">${rows.map((c) => `
      <div class="st-card" data-crypto-sym="${c.symbol}">
        <div class="st-sym"><span>${c.base || c.symbol}</span><span class="sub">USDT</span></div>
        <div class="st-price"><span>${fmtUsd(c.price)}</span><span class="${c.changePct >= 0 ? 'pos' : 'neg'}" style="font-size:12px;">${c.changePct >= 0 ? '+' : ''}${c.changePct.toFixed(2)}%</span></div>
      </div>
    `).join('')}</div>` : '<div class="sub">Loading live crypto…</div>';
    $('stockActionBody').querySelectorAll('[data-crypto-sym]').forEach((el) => {
      el.onclick = () => openCryptoDetail(el.dataset.cryptoSym);
    });
    return;
  }

  if (actionSegment === 'FNO') {
    const strikes = fno?.strikes || [];
    $('stockCount').textContent = String(strikes.length);
    if (fno?.error) {
      $('stockActionBody').innerHTML = `<div class="neg">⚠️ ${fno.error}</div>`;
      return;
    }
    if (!strikes.length) {
      $('stockActionBody').innerHTML = '<div class="sub">Waiting Option Chain… Tap 🧩 Patterns above to scan now.</div>';
      return;
    }
    $('stockActionBody').innerHTML = `<div class="stock-grid">${strikes.slice(0, 6).map((r) => `
      <div class="st-card" data-open-tool="CHAIN">
        <div class="st-sym"><span>${selectedIndex} ${fmt(r.strike)}</span></div>
        <div class="st-price"><span class="pos">CE ₹${fmt(r.ceLtp)}</span><span class="neg" style="font-size:12px;">PE ₹${fmt(r.peLtp)}</span></div>
      </div>
    `).join('')}</div>`;
    $('stockActionBody').querySelectorAll('[data-open-tool]').forEach((el) => {
      el.onclick = () => openToolModal(el.dataset.openTool);
    });
    return;
  }

  let list = [...allStocks];
  if (stockQuery) {
    const q = stockQuery.toUpperCase();
    list = list.filter((s) => s.symbol.includes(q));
  }
  if (screenerTab === 'GAINERS') {
    list = list.filter((s) => (s.changePct || 0) >= 0).sort((a, b) => (b.changePct || 0) - (a.changePct || 0));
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
    list = list.filter((s) => ['REVERSE_FROM_HIGH', 'REVERSE_FROM_LOW'].includes(s.signal));
  } else if (screenerTab === 'PATTERNS') {
    list = list.filter((s) => (s.patterns || []).length > 0);
  } else if (screenerTab === 'ENGULF_12PM') {
    const isEngulf = (s) => (s.patterns || []).some((p) => /ENGULF|OTE/i.test(p.code || p.label || ''));
    const is12Pm = (s) => ['REVERSE_FROM_HIGH', 'REVERSE_FROM_LOW'].includes(s.signal);
    list = list
      .filter((s) => isEngulf(s) || is12Pm(s))
      .sort((a, b) => ((isEngulf(b) && is12Pm(b) ? 2 : 0) + (isEngulf(b) ? 1 : 0)) - ((isEngulf(a) && is12Pm(a) ? 2 : 0) + (isEngulf(a) ? 1 : 0)));
  }

  // Render dynamic per-pattern filter pills from live detected patterns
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
  const patItems = [...patCounts.values()].sort((a, b) => b.count - a.count);
  const pfBar = $('patternFilterBar');
  if (pfBar) {
    pfBar.innerHTML = patItems.length
      ? `<button class="filter-pill ${selectedPatternCode === 'ALL' ? 'active' : ''}" data-pat-filter="ALL">All Patterns</button>` +
        patItems.map((it) => `<button class="filter-pill ${selectedPatternCode === it.code ? 'active' : ''}" data-pat-filter="${it.code}">${it.label} (${it.count})</button>`).join('')
      : '';
    pfBar.querySelectorAll('[data-pat-filter]').forEach((b) => {
      b.onclick = () => {
        selectedPatternCode = b.dataset.patFilter;
        renderStockAction(allStocks, fno);
      };
    });
  }

  if (selectedPatternCode !== 'ALL') {
    list = list.filter((s) => (s.patterns || []).some((p) => (p.code || p.label) === selectedPatternCode));
  }

  $('stockCount').textContent = String(list.length);
  if (!list.length) {
    $('stockActionBody').innerHTML = '<div class="sub">No matching stocks yet — tap ⟳ Scan.</div>';
    return;
  }

  $('stockActionBody').innerHTML = `<div class="stock-grid">${list.slice(0, 50).map((s) => {
    const lo = Number(s.ohlc?.low || s.low12 || s.ltp);
    const hi = Number(s.ohlc?.high || s.high12 || s.ltp);
    const pct = hi > lo ? Math.max(5, Math.min(95, ((s.ltp - lo) / (hi - lo)) * 100)) : 50;
    const isPos = (s.changePct || 0) >= 0;
    const pCount = (s.patterns || []).length;
    return `
      <div class="st-card" data-open-sym="${s.symbol}">
        <div class="st-sym"><span>${s.symbol}</span>${pCount ? `<span class="sub">🧩${pCount}</span>` : ''}</div>
        <div class="st-price">
          <span>₹${fmtNum(s.ltp)}</span>
          <span class="${isPos ? 'pos' : 'neg'}" style="font-size:12px;">${isPos ? '+' : ''}${(s.changePct || 0).toFixed(2)}%</span>
        </div>
        <div class="range-bar">
          <div class="range-fill ${isPos ? '' : 'neg-fill'}" style="width:${pct}%"></div>
          <div class="range-dot" style="left:${pct}%"></div>
        </div>
      </div>
    `;
  }).join('')}</div>`;

  $('stockActionBody').querySelectorAll('[data-open-sym]').forEach((el) => {
    el.onclick = () => openDetailModal(el.dataset.openSym);
  });
}

async function loadGlobalMarkets() {
  globalCache.loading = true;
  renderGlobalMarkets();
  try {
    const r = await fetch(`${CFG.url}/api/global`, { headers: { 'x-desk-key': CFG.pass } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || `Error (${r.status})`);
    globalCache.rows = j.markets || [];
    globalCache.error = '';
  } catch (e) {
    globalCache.error = e.message;
  } finally {
    globalCache.loading = false;
    renderGlobalMarkets();
  }
}

function renderGlobalMarkets() {
  if (globalCache.loading) { $('globalBody').innerHTML = 'Loading live global markets…'; return; }
  if (globalCache.error) { $('globalBody').innerHTML = `<span class="neg">⚠️ ${globalCache.error}</span>`; return; }
  const rows = globalCache.rows.filter((r) => r.region === globalRegion);
  $('globalBody').innerHTML = rows.length ? rows.map((g) => `
    <div class="row-item">
      <b>${g.name}</b>
      <span><b>${fmtNum(g.price)}</b> <span class="${g.changePct >= 0 ? 'pos' : 'neg'}">${g.changePct >= 0 ? '+' : ''}${g.changePct.toFixed(2)}%</span></span>
    </div>
  `).join('') : 'Tap ⟳ to load live global markets.';
}

async function loadCrypto() {
  if (cryptoState.loading) return;
  cryptoState.loading = true;
  $('cryptoStatus').textContent = '⏳ Loading live Binance prices…';
  try {
    cryptoState.rows = await fetchCryptoTickers();
    cryptoState.error = '';
    $('cryptoStatus').textContent = `Live • ${cryptoState.rows.length} coins • Tap any coin for TF & Trade Plan`;
  } catch (e) {
    cryptoState.error = e.message;
    $('cryptoStatus').textContent = `⚠️ ${e.message}`;
  } finally {
    cryptoState.loading = false;
    renderCrypto();
    evaluateMobPaperTrades();
    if (activeTab === 'paper') renderPaperSection();
    if (actionSegment === 'CRYPTO' && lastState) {
      renderStockAction(Object.values(lastState.snapshots || {}).filter((s) => s.type === 'STOCK'), lastState.fno);
    }
  }
}

function renderCrypto() {
  const q = cryptoState.search.trim().toUpperCase();
  const list = (cryptoState.rows || []).filter((r) => !q || r.symbol.includes(q) || (r.base || '').includes(q));
  $('cryptoBody').innerHTML = list.length ? list.slice(0, 40).map((c) => `
    <div class="row-item" data-crypto-sym="${c.symbol}">
      <span><b>${c.base || c.symbol}</b> <span class="sub">/USDT</span></span>
      <span>${fmtUsd(c.price)}</span>
      <span class="${c.changePct >= 0 ? 'pos' : 'neg'}"><b>${c.changePct >= 0 ? '+' : ''}${c.changePct.toFixed(2)}%</b></span>
    </div>
  `).join('') : (cryptoState.loading ? 'Loading…' : 'No coins found.');

  $('cryptoBody').querySelectorAll('[data-crypto-sym]').forEach((el) => {
    el.onclick = () => openCryptoDetail(el.dataset.cryptoSym);
  });
}

async function fetchState() {
  const res = await fetch(`${CFG.url}/api/state`, { headers: { 'x-desk-key': CFG.pass } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) throw new Error(j.error || `Server error (${res.status})`);
  return j.state;
}

async function triggerCloudManualScan(forceOptions = true) {
  $('statusLine').textContent = '⏳ Scanning market, patterns & option chain…';
  const res = await fetch(`${CFG.url}/api/scan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-desk-key': CFG.pass },
    body: JSON.stringify({ selectedIndexKey: selectedIndex, forceOptions })
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) throw new Error(j.error || `Scan error (${res.status})`);
  if (j.state) render(j.state);
}

function render(state) {
  if (!state) return;
  lastState = state;
  evaluateMobPaperTrades();
  renderPaperSection();
  const snaps = state.snapshots || {};
  const idxSym = selectedIndex;
  const idx = snaps[idxSym] || null;
  const fno = state.fnoByIndex?.[idxSym] || (state.fno?.indexKey === idxSym || !state.fno?.indexKey ? state.fno : null);

  $('idxTitle').textContent = idxSym;
  if (idx) {
    const chg = Number(idx.changePct || 0);
    $('idxLtpRow').innerHTML = `${fmtNum(idx.ltp)} <span class="${chg >= 0 ? 'pos' : 'neg'}" style="font-size:13px;">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span>`;
    $('idxHigh').textContent = fmtNum(idx.high12);
    $('idxLow').textContent = fmtNum(idx.low12);
    $('idxPcr').textContent = `${fno?.pcr ?? '—'} / ${fno?.maxPain ? fmt(fno.maxPain) : '—'}`;
    const badge = $('idxSignal');
    badge.textContent = idx.signalLabel || idx.signal || 'Waiting';
    badge.className = 'sig-badge sig-' + (idx.signal || 'WAIT_12PM');
    $('patternChips').innerHTML = (idx.patterns || []).map((p) =>
      `<span class="chip" data-open-sym="${idxSym}">${p.label}</span>`).join('');
  } else {
    $('idxLtpRow').textContent = '—';
    $('idxHigh').textContent = '—';
    $('idxLow').textContent = '—';
    $('idxPcr').textContent = '—';
    $('idxSignal').textContent = 'Waiting';
    $('patternChips').innerHTML = '';
  }

  const allStocks = Object.values(snaps).filter((s) => s.type === 'STOCK');
  renderStockAction(allStocks, fno);

  const comms = Object.values(snaps).filter((s) => s.type === 'COMMODITY');
  $('commBody').innerHTML = comms.length ? comms.map((s) =>
    `<div class="row-item" data-open-sym="${s.symbol}"><span><b>${s.symbol}</b></span><span>₹${fmtNum(s.ltp)} <b class="${s.changePct >= 0 ? 'pos' : 'neg'}">${(s.changePct || 0).toFixed(1)}%</b></span><span class="sig-badge sig-${s.signal}">${s.signalLabel || s.signal}</span></div>`).join('')
    : 'MCX data waiting… (market hours me aayega)';

  const alerts = state.alerts || [];
  $('navSigLbl').textContent = `Signals (${alerts.length})`;
  // Segment pills (server alert.type: STOCK/COMMODITY/OPTION)
  const segCounts = new Map();
  for (const a of alerts) { const k = a.type || 'OTHER'; segCounts.set(k, (segCounts.get(k) || 0) + 1); }
  const segBar = $('sigSegBar');
  if (segBar) {
    segBar.innerHTML = `<button class="filter-pill ${sigSegment === 'ALL' ? 'active' : ''}" data-sig-seg="ALL">All Segments</button>` +
      [...segCounts.entries()].sort((x, y) => y[1] - x[1]).map(([k, c]) =>
        `<button class="filter-pill ${sigSegment === k ? 'active' : ''}" data-sig-seg="${k}">${k} (${c})</button>`).join('');
    segBar.querySelectorAll('[data-sig-seg]').forEach((b) => { b.onclick = () => { sigSegment = b.dataset.sigSeg; if (lastState) render(lastState); }; });
  }
  // Pattern pills (server alert.signal = pattern code for pattern alerts)
  const sigPatCounts = new Map();
  for (const a of alerts) { const k = a.signal; if (!k) continue; const cur = sigPatCounts.get(k) || { code: k, label: a.signalLabel || k, count: 0 }; cur.count++; sigPatCounts.set(k, cur); }
  const sigPatBar = $('sigPatternBar');
  if (sigPatBar) {
    const patItems = [...sigPatCounts.values()].sort((a, b) => b.count - a.count);
    sigPatBar.innerHTML = patItems.length ? `<button class="filter-pill ${sigPattern === 'ALL' ? 'active' : ''}" data-sig-pat="ALL">All Patterns</button>` +
      patItems.map((it) => `<button class="filter-pill ${sigPattern === it.code ? 'active' : ''}" data-sig-pat="${it.code}">${it.label} (${it.count})</button>`).join('') : '';
    sigPatBar.querySelectorAll('[data-sig-pat]').forEach((b) => { b.onclick = () => { sigPattern = b.dataset.sigPat; if (lastState) render(lastState); }; });
  }
  const filteredAlerts = alerts.filter((a) =>
    (sigSegment === 'ALL' || (a.type || 'OTHER') === sigSegment) &&
    (sigPattern === 'ALL' || a.signal === sigPattern));
  $('sigCountLabel').textContent = `${filteredAlerts.length}/${alerts.length}`;
  $('alertsBody').innerHTML = filteredAlerts.length ? filteredAlerts.slice(0, 40).map((a, i) =>
    `<div class="alert-item ${a.bias || ''}" data-alert-idx="${alerts.indexOf(a)}"><div class="row-between"><div><b>${a.symbol}</b> <span class="sig-badge sig-${a.signal}">${a.signalLabel || a.signal}</span></div><span class="sub">⏰ ${fmtIstTime(a.timestamp)}</span></div>${a.indexAlignedSignal ? '<span class="pill ok">🎯 Index Aligned</span> ' : ''}<div class="detail">LTP: ₹${fmtNum(a.ltp)} • ${a.detail || ''} • ${a.changePct >= 0 ? '+' : ''}${Number(a.changePct || 0).toFixed(2)}%</div></div>`).join('')
    : (alerts.length ? 'Is filter par koi signal nahi — dusra pattern/segment chuno.' : 'No signals yet');

  document.querySelectorAll('[data-open-sym]').forEach((el) => {
    el.onclick = (e) => { e.stopPropagation(); openDetailModal(el.dataset.openSym); };
  });
  document.querySelectorAll('[data-alert-idx]').forEach((el) => {
    el.onclick = () => {
      const a = alerts[Number(el.dataset.alertIdx)];
      if (a) openDetailModal(a.symbol, a);
    };
  });

  const t = state.lastScanAt ? new Date(state.lastScanAt).toLocaleTimeString('en-IN', { hour12: false }) : '—';
  $('statusLine').textContent = `☁️ Cloud Sync • Last scan ${t}${state.lastError ? ' • ⚠️ ' + state.lastError : ''}`;
}

async function refresh() {
  try { render(await fetchState()); }
  catch (e) { $('statusLine').textContent = '⚠️ ' + e.message; }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    refresh();
    if (activeTab === 'paper' && paperTrades.some((t) => t.status === 'OPEN' && t.segment === 'CRYPTO')) {
      loadCrypto();
    }
  }, 5000);
}

document.querySelectorAll('.nav-btn').forEach((b) => {
  b.onclick = () => switchTab(b.dataset.tab);
});

document.querySelectorAll('[data-seg]').forEach((b) => {
  b.onclick = () => {
    actionSegment = b.dataset.seg;
    document.querySelectorAll('[data-seg]').forEach((x) => x.classList.toggle('active', x === b));
    if (lastState) renderStockAction(Object.values(lastState.snapshots || {}).filter((s) => s.type === 'STOCK'), lastState.fno);
  };
});

document.querySelectorAll('[data-scr]').forEach((b) => {
  b.onclick = () => {
    screenerTab = b.dataset.scr;
    document.querySelectorAll('[data-scr]').forEach((x) => x.classList.toggle('active', x === b));
    if (lastState) renderStockAction(Object.values(lastState.snapshots || {}).filter((s) => s.type === 'STOCK'), lastState.fno);
  };
});

document.querySelectorAll('[data-scr-jump]').forEach((b) => {
  b.onclick = () => {
    actionSegment = 'ALL';
    screenerTab = b.dataset.scrJump;
    document.querySelectorAll('[data-seg]').forEach((x) => x.classList.toggle('active', x.dataset.seg === 'ALL'));
    document.querySelectorAll('[data-scr]').forEach((x) => x.classList.toggle('active', x.dataset.scr === screenerTab));
    if (lastState) renderStockAction(Object.values(lastState.snapshots || {}).filter((s) => s.type === 'STOCK'), lastState.fno);
    $('stockActionControls').scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
});

document.querySelectorAll('[data-tool]').forEach((b) => {
  b.onclick = (e) => { e.stopPropagation(); openToolModal(b.dataset.tool); };
});

document.querySelectorAll('[data-greg]').forEach((b) => {
  b.onclick = () => {
    globalRegion = b.dataset.greg;
    document.querySelectorAll('[data-greg]').forEach((x) => x.classList.toggle('active', x === b));
    renderGlobalMarkets();
  };
});

$('idxCard').onclick = (e) => {
  if (e.target.closest('button')) return;
  openDetailModal(selectedIndex);
};

$('stockSearch').oninput = (e) => {
  stockQuery = e.target.value.trim();
  if (lastState) renderStockAction(Object.values(lastState.snapshots || {}).filter((s) => s.type === 'STOCK'), lastState.fno);
};

$('cryptoSearch').oninput = (e) => {
  cryptoState.search = e.target.value;
  renderCrypto();
};

$('btnRefreshCrypto').onclick = () => loadCrypto();
$('btnRefreshGlobal').onclick = () => loadGlobalMarkets();
$('btnRefresh').onclick = () => triggerCloudManualScan(false).catch((e) => { $('statusLine').textContent = '⚠️ ' + e.message; });
$('btnManualPatterns').onclick = () => triggerCloudManualScan(true).catch((e) => { $('statusLine').textContent = '⚠️ ' + e.message; });
$('btnScanEngulf12Pm').onclick = async () => {
  switchTab('home');
  actionSegment = 'ALL';
  screenerTab = 'ENGULF_12PM';
  document.querySelectorAll('[data-seg]').forEach((x) => x.classList.toggle('active', x.dataset.seg === 'ALL'));
  document.querySelectorAll('[data-scr]').forEach((x) => x.classList.toggle('active', x.dataset.scr === 'ENGULF_12PM'));
  try { await triggerCloudManualScan(true); }
  catch (e) { $('statusLine').textContent = '⚠️ ' + e.message; }
};

$('btnSave').onclick = async () => {
  saveSettings();
  await refresh();
  switchTab('home');
  startPolling();
};

const btnMobGenMstock = $('btnMobGenMstock');
if (btnMobGenMstock) {
  btnMobGenMstock.onclick = async () => {
    const apiKey = $('inpBrokerKey').value.trim();
    const username = $('inpMobMstockUser').value.trim();
    const password = $('inpMobMstockPass').value || '';
    const totp = $('inpMobMstockTotp').value.trim();
    if (!apiKey) { $('mobGenMsg').textContent = '❌ Enter mStock API Key above first.'; return; }
    if (!username || !password) { $('mobGenMsg').textContent = '❌ Enter mStock Client ID and Password.'; return; }
    if (!totp) { $('mobGenMsg').textContent = '❌ Enter 6-digit Google Auth TOTP / OTP.'; return; }
    localStorage.setItem('radarBrokerKey', apiKey);
    localStorage.setItem('radarMstockUser', username);
    $('mobGenMsg').textContent = '⏳ Generating mStock Access Token...';
    try {
      const formHeaders = { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Mirae-Version': '1' };
      const loginRes = await fetch('https://api.mstock.trade/openapi/typea/connect/login', {
        method: 'POST',
        headers: formHeaders,
        body: new URLSearchParams({ username, password }).toString()
      });
      const loginJson = await loginRes.json().catch(() => ({}));
      if (!loginRes.ok || loginJson.status === 'error' || loginJson.status === false) {
        throw new Error(loginJson.message || loginJson.error || `Login Error (${loginRes.status})`);
      }
      const totpRes = await fetch('https://api.mstock.trade/openapi/typea/session/verifytotp', {
        method: 'POST',
        headers: formHeaders,
        body: new URLSearchParams({ api_key: apiKey, totp }).toString()
      });
      const totpJson = await totpRes.json().catch(() => ({}));
      let tok = totpJson?.data?.access_token || totpJson?.access_token;
      if (!totpRes.ok || !tok) {
        const reqTok = totpJson?.data?.request_token || totp;
        const sessRes = await fetch('https://api.mstock.trade/openapi/typea/session/token', {
          method: 'POST',
          headers: formHeaders,
          body: new URLSearchParams({ api_key: apiKey, request_token: reqTok, checksum: 'W' }).toString()
        });
        const sessJson = await sessRes.json().catch(() => ({}));
        tok = sessJson?.data?.access_token || sessJson?.access_token;
        if (!sessRes.ok || !tok) {
          throw new Error(sessJson?.message || totpJson?.message || `Token Error (${sessRes.status})`);
        }
      }
      $('inpBrokerToken').value = tok;
      $('mobGenMsg').textContent = '✅ Token generated & filled! Tap "Push Token to Cloud" below.';
    } catch (e) {
      $('mobGenMsg').textContent = '❌ ' + e.message;
    }
  };
}

$('inpBroker')?.addEventListener('change', updateMobGenBoxVisibility);
$('inpMstockType')?.addEventListener('change', updateMobGenBoxVisibility);

const btnPushToken = $('btnPushToken');
if (btnPushToken) {
  btnPushToken.onclick = async () => {
    saveSettings();
    const broker = $('inpBroker').value;
    const mstockApiType = $('inpMstockType').value;
    const keyVal = $('inpBrokerKey').value.trim();
    const tokVal = $('inpBrokerToken').value.trim();
    const payload = { broker };
    if (broker === 'MSTOCK') {
      payload.mstockApiType = mstockApiType;
      payload.mstockApiKey = keyVal;
      payload.mstockAccessToken = tokVal;
    } else if (broker === 'SHOONYA') {
      payload.shoonyaUserId = keyVal;
      payload.shoonyaSessionToken = tokVal;
    } else {
      payload.clientId = keyVal;
      payload.accessToken = tokVal;
    }
    $('pushMsg').textContent = '⏳ Pushing to Cloud...';
    try {
      const res = await fetch(`${CFG.url}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-desk-key': CFG.pass },
        body: JSON.stringify(payload)
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) throw new Error(j.error || `Error (${res.status})`);
      $('pushMsg').textContent = '✅ Token pushed! Live scan started.';
      if (j.state) render(j.state);
    } catch (e) {
      $('pushMsg').textContent = '❌ ' + e.message;
    }
  };
}

$('mpSegment')?.addEventListener('change', () => {
  const seg = $('mpSegment').value;
  if (seg === 'CRYPTO') {
    $('mpSym').value = 'BTCUSDT';
  } else if ((seg === 'INDEX_OPT' || seg === 'INDEX_FUT') && !INDEX_ORDER.includes($('mpSym').value.trim().toUpperCase())) {
    $('mpSym').value = selectedIndex;
  } else if (seg === 'EQUITY' || seg === 'STOCK_FUT') {
    $('mpSym').value = 'RELIANCE';
  }
  $('mpEntry').value = '';
  renderPaperSection();
});
$('mpSym')?.addEventListener('change', () => { $('mpEntry').value = ''; updateMobTicketUi(); });
$('mpStrike')?.addEventListener('change', () => { $('mpEntry').value = ''; updateMobTicketUi(); });
$('mpOptSide')?.addEventListener('change', () => { $('mpEntry').value = ''; updateMobTicketUi(); });
$('mpLots')?.addEventListener('input', updateMobTicketUi);
$('mpEntry')?.addEventListener('input', updateMobTicketUi);
$('mpSide')?.addEventListener('change', updateMobTicketUi);

$('btnMpReset')?.addEventListener('click', () => {
  paperTrades = [];
  savePaperTrades();
  renderPaperSection();
});

$('btnMpFillLtp')?.addEventListener('click', () => {
  const seg = $('mpSegment').value || 'EQUITY';
  const baseSym = ($('mpSym').value || '').trim().toUpperCase();
  const strike = Number($('mpStrike')?.value || 0);
  const optSide = $('mpOptSide')?.value || 'CE';
  const disp = seg === 'INDEX_OPT' ? `${baseSym} ${strike} ${optSide}` : baseSym;
  const ltp = getPaperLtp(disp, { segment: seg, baseSymbol: baseSym, strike, optSide });
  if (ltp != null) $('mpEntry').value = ltp;
});

$('btnMpPlace')?.addEventListener('click', () => {
  const segment = $('mpSegment').value || 'EQUITY';
  const baseSymbol = ($('mpSym').value || '').trim().toUpperCase();
  const strike = Number($('mpStrike')?.value || 0);
  const optSide = $('mpOptSide')?.value || 'CE';
  const side = $('mpSide').value || 'BUY';
  const lots = segment === 'CRYPTO'
    ? Math.max(0.0001, Number($('mpLots').value || 1))
    : Math.max(1, Number($('mpLots').value || 1));
  const lotSize = getMobLotSize(segment, baseSymbol);
  const qty = lots * lotSize;
  const symbol = segment === 'INDEX_OPT'
    ? `${baseSymbol} ${strike} ${optSide}`
    : (segment === 'INDEX_FUT' || segment === 'STOCK_FUT' ? `${baseSymbol} FUT` : baseSymbol);
  const meta = { segment, baseSymbol, strike, optSide };
  const entry = Number($('mpEntry').value || getPaperLtp(symbol, meta) || 0);
  const sl = Number($('mpSl').value || 0);
  const target = Number($('mpTarget').value || 0);
  if (!baseSymbol || !Number.isFinite(entry) || entry <= 0) return;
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
  savePaperTrades();
  renderPaperSection();
});

$('btnMpClearClosed')?.addEventListener('click', () => {
  paperTrades = paperTrades.filter((t) => t.status === 'OPEN');
  savePaperTrades();
  renderPaperSection();
});

syncSettingsInputs();
renderIndexBar();
refresh();
loadGlobalMarkets();
startPolling();
