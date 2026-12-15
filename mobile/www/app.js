import { fetchCryptoTickers, analyzeCoin } from './crypto.js';

const $ = (id) => document.getElementById(id);
const fmt = (n) => new Intl.NumberFormat('en-IN').format(Math.round(Number(n) || 0));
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

let activeTab = 'radar';
let selectedIndex = localStorage.getItem('radarIdx') || 'NIFTY';
let stockFilter = 'ALL';
let stockQuery = '';
let screenerTab = 'GAINERS';
let globalRegion = 'US';
let globalCache = { loading: false, rows: [], error: '' };
let cryptoState = { loading: false, rows: [], search: '', error: '', updatedAt: 0 };
let pollTimer = null;
let lastState = null;
let activeDetail = null;

function fmtNum(n) {
  if (!Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function syncSettingsInputs() {
  $('inpUrl').value = CFG.url;
  $('inpPass').value = CFG.pass;
}

function saveSettings() {
  CFG.url = $('inpUrl').value.trim().replace(/\/+$/, '');
  CFG.pass = $('inpPass').value.trim();
  localStorage.setItem('radarCloudUrl', CFG.url);
  localStorage.setItem('radarPass', CFG.pass);
}

function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  $('paneRadar').classList.toggle('hidden', tab !== 'radar');
  $('paneSignals').classList.toggle('hidden', tab !== 'signals');
  $('paneScreeners').classList.toggle('hidden', tab !== 'screeners');
  $('paneCrypto').classList.toggle('hidden', tab !== 'crypto');
  $('paneSettings').classList.toggle('hidden', tab !== 'settings');
  if (tab === 'crypto' && !cryptoState.rows.length) loadCrypto();
  if (tab === 'screeners' && !globalCache.rows.length) loadGlobalMarkets();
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

function closeDetailModal() {
  activeDetail = null;
  $('detailOverlay')?.classList.add('hidden');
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
          ${a?.tradePlan ? '<button class="btn" id="btnCopyPlan">📋 Copy</button>' : ''}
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
        <button class="btn danger" id="btnCloseDetail">✕ Close</button>
      </div>
    </div>
    <div style="margin-top:10px;">
      <div style="font-size:22px;font-weight:900;">₹${fmtNum(ltp)}</div>
      <div class="${chg >= 0 ? 'pos' : 'neg'}" style="font-weight:700;font-size:13px;">
        ${chg >= 0 ? '+' : ''}${Number(chg).toFixed(2)}% <span class="sub">· ${sigLabel}</span>
      </div>
    </div>
    ${alertObj?.detail ? `<div class="plan-box" style="margin-top:10px;"><strong>📝 Signal Description</strong><div class="sub" style="margin-top:4px;color:var(--text);">${alertObj.detail}</div></div>` : ''}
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
        ${activePat ? `<div style="margin-top:8px;"><strong>🎯 Trade Plan — ${activePat.label}</strong></div>${renderPlanHtml(activePat.plan)}` : ''}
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
}

function renderScreeners(allStocks, idxSnap, fno) {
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

  $('scrCount').textContent = String(list.length);
  $('scrBody').innerHTML = list.length ? list.slice(0, 20).map((s) => `
    <div class="row-item" data-open-sym="${s.symbol}">
      <span><b>${s.symbol}</b>${(s.patterns || []).length ? ` <span class="sub">🧩${s.patterns.length}</span>` : ''}</span>
      <span>₹${fmt(s.ltp)}</span>
      <span class="${s.changePct >= 0 ? 'pos' : 'neg'}">${(s.changePct || 0) >= 0 ? '+' : ''}${(s.changePct || 0).toFixed(2)}%</span>
      <span class="sig-badge sig-${s.signal}">${s.signalLabel || s.signal}</span>
    </div>
  `).join('') : 'No matching stocks yet.';

  // Option Chain Analysis
  $('ocMeta').textContent = fno?.expiry ? `Exp ${fno.expiry}` : '';
  if (fno?.ce || fno?.pe || fno?.strikes?.length) {
    $('ocBody').innerHTML = `
      <div class="metrics-grid">
        <div class="metric"><div class="label">PCR (PE/CE)</div><div class="val ${fno.pcr >= 1 ? 'pos' : 'neg'}">${fno.pcr ?? '—'}</div></div>
        <div class="metric"><div class="label">Max Pain</div><div class="val">${fno.maxPain ? fmt(fno.maxPain) : '—'}</div></div>
        <div class="metric"><div class="label">Res (Max CE OI)</div><div class="val neg">${fno.maxCeOiStrike ? fmt(fno.maxCeOiStrike) : '—'}</div></div>
        <div class="metric"><div class="label">Sup (Max PE OI)</div><div class="val pos">${fno.maxPeOiStrike ? fmt(fno.maxPeOiStrike) : '—'}</div></div>
      </div>
      ${fno.strikes?.length ? `
        <table class="mini-tbl">
          <thead><tr><th>CE OI</th><th>CE</th><th>Strike</th><th>PE</th><th>PE OI</th></tr></thead>
          <tbody>
            ${fno.strikes.map((r) => `
              <tr style="${r.strike === fno.atmStrike ? 'background:rgba(45,212,255,0.12);font-weight:700;' : ''}">
                <td>${fmt(r.ceOi)}</td><td class="pos">₹${fmt(r.ceLtp)}</td><td><b>${fmt(r.strike)}</b></td><td class="neg">₹${fmt(r.peLtp)}</td><td>${fmt(r.peOi)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      ` : ''}
    `;
  } else {
    $('ocBody').innerHTML = fno?.error ? `<span class="neg">⚠️ ${fno.error}</span>` : 'Waiting option scan…';
  }

  // Pivots
  $('pivIdx').textContent = selectedIndex;
  const ohlc = idxSnap?.ohlc;
  if (ohlc && ohlc.high > 0 && ohlc.low > 0 && ohlc.close > 0) {
    const h = Number(ohlc.high), l = Number(ohlc.low), c = Number(ohlc.close);
    const pp = (h + l + c) / 3;
    const r1 = 2 * pp - l, s1 = 2 * pp - h;
    const r2 = pp + (h - l), s2 = pp - (h - l);
    const r3 = h + 2 * (pp - l), s3 = l - 2 * (h - pp);
    $('pivBody').innerHTML = `
      <div class="metrics-grid">
        <div class="metric"><div class="label">Pivot (PP)</div><div class="val">${fmtNum(pp)}</div></div>
        <div class="metric"><div class="label">R1 / S1</div><div class="val"><span class="pos">${fmtNum(r1)}</span> / <span class="neg">${fmtNum(s1)}</span></div></div>
        <div class="metric"><div class="label">R2 / S2</div><div class="val"><span class="pos">${fmtNum(r2)}</span> / <span class="neg">${fmtNum(s2)}</span></div></div>
        <div class="metric"><div class="label">R3 / S3</div><div class="val"><span class="pos">${fmtNum(r3)}</span> / <span class="neg">${fmtNum(s3)}</span></div></div>
      </div>
    `;
  } else {
    $('pivBody').innerHTML = 'Waiting index OHLC data…';
  }
}

function updateCalc() {
  const cap = Number($('calcCap')?.value || 100000);
  const risk = Number($('calcRisk')?.value || 1);
  const entry = Number($('calcEntry')?.value || 100);
  const sl = Number($('calcSl')?.value || 95);
  const tgt = Number($('calcTarget')?.value || 112);
  const riskAmt = (cap * risk) / 100;
  const diff = Math.abs(entry - sl);
  const qty = diff > 0 ? Math.floor(riskAmt / diff) : 0;
  const rr = diff > 0 ? (Math.abs(tgt - entry) / diff).toFixed(2) : '—';
  $('calcOut').innerHTML = `
    <div class="metric"><div class="label">Qty</div><div class="val">${qty}</div></div>
    <div class="metric"><div class="label">Max Risk</div><div class="val neg">₹${fmtNum(riskAmt)}</div></div>
    <div class="metric"><div class="label">Reward</div><div class="val pos">₹${fmtNum(qty * Math.abs(tgt - entry))}</div></div>
    <div class="metric"><div class="label">Risk : Reward</div><div class="val">1 : ${rr}</div></div>
  `;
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
  $('cryptoStatus').textContent = '⏳ Loading live Binance / CoinGecko prices…';
  try {
    cryptoState.rows = await fetchCryptoTickers();
    cryptoState.updatedAt = Date.now();
    cryptoState.error = '';
    $('cryptoStatus').textContent = `Live • ${cryptoState.rows.length} coins • Tap any coin for TF & Trade Plan`;
  } catch (e) {
    cryptoState.error = e.message;
    $('cryptoStatus').textContent = `⚠️ ${e.message}`;
  } finally {
    cryptoState.loading = false;
    renderCrypto();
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
  const snaps = state.snapshots || {};
  const idxSym = snaps[selectedIndex] ? selectedIndex : (INDEX_ORDER.find((s) => snaps[s]) || selectedIndex);
  const idx = snaps[idxSym];
  $('idxTitle').textContent = idxSym;
  if (idx) {
    $('idxLtp').textContent = fmt(idx.ltp);
    $('idxHigh').textContent = fmt(idx.high12);
    $('idxLow').textContent = fmt(idx.low12);
    const badge = $('idxSignal');
    badge.textContent = idx.signalLabel || idx.signal || 'Waiting';
    badge.className = 'sig-badge sig-' + (idx.signal || 'WAIT_12PM');
    $('patternChips').innerHTML = (idx.patterns || []).map((p) =>
      `<span class="chip" data-open-sym="${idxSym}">${p.label}</span>`).join('');
  } else {
    $('idxLtp').textContent = '—';
    $('idxHigh').textContent = '—';
    $('idxLow').textContent = '—';
    $('idxSignal').textContent = 'Waiting';
    $('patternChips').innerHTML = '';
  }
  $('idxCard').onclick = () => openDetailModal(idxSym);

  const fno = state.fno;
  if (fno?.error) {
    $('fnoBody').innerHTML = `<span style="color:#f87171">⚠️ ${fno.error}</span>`;
  } else if (fno?.ce || fno?.pe) {
    $('fnoExpiry').textContent = fno.expiry ? 'Exp ' + fno.expiry : '';
    const row = (side, r) => r ? `<div class="row-item"><span>${side} ${fmt(r.strike)}</span><span>Prem ₹${fmt(r.ltp)} <b class="${r.changePct >= 0 ? 'pos' : 'neg'}">${r.changePct >= 0 ? '+' : ''}${(r.changePct || 0).toFixed(1)}%</b></span></div>` : '';
    const pcrLine = fno.pcr != null ? ` · PCR <b>${fno.pcr}</b>` : '';
    const mpLine = fno.maxPain ? ` · MaxPain <b>${fmt(fno.maxPain)}</b>` : '';
    $('fnoBody').innerHTML = row('CE', fno.ce) + row('PE', fno.pe) + `<div class="sub">ATM ${fmt(fno.atmStrike)}${pcrLine}${mpLine}</div>`;
  }

  const comms = Object.values(snaps).filter((s) => s.type === 'COMMODITY');
  $('commBody').innerHTML = comms.length ? comms.map((s) =>
    `<div class="row-item" data-open-sym="${s.symbol}"><span><b>${s.symbol}</b></span><span>₹${fmt(s.ltp)} <b class="${s.changePct >= 0 ? 'pos' : 'neg'}">${(s.changePct || 0).toFixed(1)}%</b></span><span class="sig-badge sig-${s.signal}">${s.signalLabel || s.signal}</span></div>`).join('')
    : 'MCX data waiting… (market hours me aayega)';

  const allStocks = Object.values(snaps).filter((s) => s.type === 'STOCK');
  let stocks = [...allStocks];
  if (stockQuery) {
    const q = stockQuery.toUpperCase();
    stocks = stocks.filter((s) => s.symbol.includes(q));
  }
  if (stockFilter === 'SIG') stocks = stocks.filter((s) => s.signal && s.signal !== 'WAIT_12PM' && s.signal !== 'INSIDE_RANGE');
  if (stockFilter === 'PAT') stocks = stocks.filter((s) => (s.patterns || []).length > 0);
  stocks.sort((a, b) => Math.abs(b.changePct || 0) - Math.abs(a.changePct || 0));
  $('stockCount').textContent = String(stocks.length);

  $('stockBody').innerHTML = stocks.length ? stocks.map((s) => {
    const pCount = (s.patterns || []).length;
    return `<div class="row-item" data-open-sym="${s.symbol}"><span><b>${s.symbol}</b>${pCount ? ` <span class="sub">🧩${pCount}</span>` : ''}</span><span>₹${fmt(s.ltp)}</span><span class="${s.changePct >= 0 ? 'pos' : 'neg'}">${(s.changePct || 0).toFixed(2)}%</span><span class="sig-badge sig-${s.signal}">${s.signalLabel || s.signal}</span></div>`;
  }).join('') : 'No matching stocks';

  renderScreeners(allStocks, idx, fno);

  const alerts = state.alerts || [];
  $('tabSignalsBtn').textContent = `🔔 Signals (${alerts.length})`;
  $('sigCountLabel').textContent = String(alerts.length);
  $('alertsBody').innerHTML = alerts.length ? alerts.slice(0, 40).map((a, i) =>
    `<div class="alert-item" data-alert-idx="${i}"><b>${a.symbol}</b> <span class="sig-badge sig-${a.signal}">${a.signalLabel || a.signal}</span><div class="detail">${a.detail || ''}</div></div>`).join('')
    : 'No signals yet';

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
  pollTimer = setInterval(() => { refresh(); }, 10000);
}

document.querySelectorAll('.tab-btn').forEach((b) => {
  b.onclick = () => switchTab(b.dataset.tab);
});

document.querySelectorAll('[data-filter]').forEach((b) => {
  b.onclick = () => {
    stockFilter = b.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach((x) => x.classList.toggle('active', x === b));
    if (lastState) render(lastState);
  };
});

document.querySelectorAll('[data-scr]').forEach((b) => {
  b.onclick = () => {
    screenerTab = b.dataset.scr;
    document.querySelectorAll('[data-scr]').forEach((x) => x.classList.toggle('active', x === b));
    if (lastState) render(lastState);
  };
});

document.querySelectorAll('[data-greg]').forEach((b) => {
  b.onclick = () => {
    globalRegion = b.dataset.greg;
    document.querySelectorAll('[data-greg]').forEach((x) => x.classList.toggle('active', x === b));
    renderGlobalMarkets();
  };
});

$('stockSearch').oninput = (e) => {
  stockQuery = e.target.value.trim();
  if (lastState) render(lastState);
};

$('cryptoSearch').oninput = (e) => {
  cryptoState.search = e.target.value;
  renderCrypto();
};

$('btnRefreshCrypto').onclick = () => loadCrypto();
$('btnRefreshGlobal').onclick = () => loadGlobalMarkets();
$('btnRefresh').onclick = () => triggerCloudManualScan(false).catch((e) => { $('statusLine').textContent = '⚠️ ' + e.message; });
$('btnManualPatterns').onclick = () => triggerCloudManualScan(true).catch((e) => { $('statusLine').textContent = '⚠️ ' + e.message; });

['calcCap', 'calcRisk', 'calcEntry', 'calcSl', 'calcTarget'].forEach((id) => {
  $(id)?.addEventListener('input', updateCalc);
});

$('btnSave').onclick = async () => {
  saveSettings();
  await refresh();
  switchTab('radar');
  startPolling();
};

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

syncSettingsInputs();
renderIndexBar();
updateCalc();
refresh();
startPolling();
