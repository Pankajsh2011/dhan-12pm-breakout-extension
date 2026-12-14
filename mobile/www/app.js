const $ = (id) => document.getElementById(id);
const fmt = (n) => new Intl.NumberFormat('en-IN').format(Math.round(Number(n) || 0));
const CFG = {
  url: localStorage.getItem('radarCloudUrl') || 'https://dhan-12pm-breakout-extension.onrender.com',
  pass: localStorage.getItem('radarPass') || ''
};
const INDEX_ORDER = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'];
let activeTab = 'radar';
let selectedIndex = localStorage.getItem('radarIdx') || 'NIFTY';
let stockFilter = 'ALL';
let stockQuery = '';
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
  $('paneSettings').classList.toggle('hidden', tab !== 'settings');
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

function renderPlanHtml(plan) {
  if (!plan) return '<div class="sub" style="margin-top:6px;">Is signal ke liye trade plan available nahi hai.</div>';
  return `<div class="plan-box">
    <div class="plan-grid">
      <div><span class="sub">Entry</span><div><b>₹${fmtNum(plan.entry)}</b></div></div>
      <div><span class="sub">Stop Loss</span><div><b class="neg">₹${fmtNum(plan.sl)}</b></div></div>
      <div><span class="sub">Target 1</span><div><b class="pos">₹${fmtNum(plan.target1)}</b></div></div>
      <div><span class="sub">Target 2 (RR ${plan.rr || '—'})</span><div><b class="pos">₹${fmtNum(plan.target2)}</b></div></div>
    </div>
    ${plan.rationale ? `<div class="sub" style="margin-top:6px;">${plan.rationale}</div>` : ''}
  </div>`;
}

function openDetailModal(sym, alertObj = null) {
  const snaps = lastState?.snapshots || {};
  const sn = Object.values(snaps).find((x) => x.symbol === sym) || snaps[sym] || null;
  activeDetail = { sym, sn, alertObj, selPattern: 0 };
  renderDetailModal();
}

function closeDetailModal() {
  activeDetail = null;
  $('detailOverlay')?.classList.add('hidden');
}

function renderDetailModal() {
  const overlay = $('detailOverlay');
  const box = $('detailBox');
  if (!overlay || !box || !activeDetail) return;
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
      try {
        await navigator.clipboard.writeText(txt);
        copyBtn.textContent = '✅ Copied';
      } catch (_) {}
    };
  }
}

async function fetchState() {
  const res = await fetch(`${CFG.url}/api/state`, { headers: { 'x-desk-key': CFG.pass } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) throw new Error(j.error || `Server error (${res.status})`);
  return j.state;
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
      `<span class="chip" data-open-sym="${idxSym}" title="${String(p.detail || '').replace(/"/g, '&quot;')}">${p.label}</span>`).join('');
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
    $('fnoBody').innerHTML = row('CE', fno.ce) + row('PE', fno.pe) + `<div class="sub">ATM Strike: ${fmt(fno.atmStrike)}</div>`;
  }

  const comms = Object.values(snaps).filter((s) => s.type === 'COMMODITY');
  $('commBody').innerHTML = comms.length ? comms.map((s) =>
    `<div class="row-item" data-open-sym="${s.symbol}"><span><b>${s.symbol}</b></span><span>₹${fmt(s.ltp)} <b class="${s.changePct >= 0 ? 'pos' : 'neg'}">${(s.changePct || 0).toFixed(1)}%</b></span><span class="sig-badge sig-${s.signal}">${s.signalLabel || s.signal}</span></div>`).join('')
    : 'MCX data waiting… (market hours me aayega)';

  let stocks = Object.values(snaps).filter((s) => s.type === 'STOCK');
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

$('stockSearch').oninput = (e) => {
  stockQuery = e.target.value.trim();
  if (lastState) render(lastState);
};

$('btnRefresh').onclick = () => refresh();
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
refresh();
startPolling();
