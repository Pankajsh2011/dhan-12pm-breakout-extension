const $ = (id) => document.getElementById(id);
const fmt = (n) => new Intl.NumberFormat('en-IN').format(Math.round(Number(n) || 0));
const CFG = {
  url: localStorage.getItem('radarCloudUrl') || 'https://dhan-12pm-breakout-extension.onrender.com',
  pass: localStorage.getItem('radarPass') || '',
  mins: Number(localStorage.getItem('radarUnlockMins') || 30)
};
let INDEX_ORDER = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'];
let pollTimer = null;

function syncSettingsInputs() {
  $('inpUrl').value = CFG.url;
  $('inpPass').value = CFG.pass;
  $('inpUnlockMins').value = CFG.mins;
  window.AdGate.unlockMinutes = CFG.mins;
}
function saveSettings() {
  CFG.url = $('inpUrl').value.trim().replace(/\/+$/, '');
  CFG.pass = $('inpPass').value.trim();
  CFG.mins = Number($('inpUnlockMins').value || 30);
  localStorage.setItem('radarCloudUrl', CFG.url);
  localStorage.setItem('radarPass', CFG.pass);
  localStorage.setItem('radarUnlockMins', String(CFG.mins));
  window.AdGate.unlockMinutes = CFG.mins;
}
function updateLockUI() {
  const unlocked = window.AdGate.isUnlocked();
  $('lockOverlay').classList.toggle('hidden', unlocked);
  $('content').classList.toggle('locked-blur', !unlocked);
  $('unlockInfo').textContent = CFG.mins > 0
    ? `Unlocked rahega: ${CFG.mins} minute per ad view`
    : 'Per-scan mode: har manual Scan se pehle ad';
  return unlocked;
}
function watchAdThen(cb) {
  window.AdGate.unlockMinutes = CFG.mins;
  window.AdGate.showRewardAd(() => {
    if (CFG.mins > 0) window.AdGate.unlock();
    updateLockUI();
    cb?.();
  });
}

async function fetchState() {
  const res = await fetch(`${CFG.url}/api/state`, { headers: { 'x-desk-key': CFG.pass } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) throw new Error(j.error || `Server error (${res.status})`);
  return j.state;
}

function render(state) {
  if (!state) return;
  const snaps = state.snapshots || {};
  const idxSym = INDEX_ORDER.find((s) => snaps[s]) || Object.values(snaps)[0]?.symbol;
  const idx = snaps[idxSym];
  if (idx) {
    $('idxTitle').textContent = idxSym;
    $('idxLtp').textContent = fmt(idx.ltp);
    $('idxHigh').textContent = fmt(idx.high12);
    $('idxLow').textContent = fmt(idx.low12);
    const badge = $('idxSignal');
    badge.textContent = idx.signalLabel || idx.signal || 'Waiting';
    badge.className = 'sig-badge sig-' + (idx.signal || 'WAIT_12PM');
    $('patternChips').innerHTML = (idx.patterns || []).map((p) =>
      `<span class="chip" title="${String(p.detail || '').replace(/"/g, '&quot;')}">${p.label}</span>`).join('');
  }
  const fno = state.fno;
  if (fno?.error) {
    $('fnoBody').innerHTML = `<span style="color:#f87171">⚠️ ${fno.error}</span>`;
  } else if (fno?.ce || fno?.pe) {
    $('fnoExpiry').textContent = fno.expiry ? 'Expiry ' + fno.expiry : '';
    const row = (side, r) => r ? `<div class="row-item"><span>${side} ${fmt(r.strike)}</span><span>Prem ₹${fmt(r.ltp)} <b class="${r.changePct >= 0 ? 'pos' : 'neg'}">${r.changePct >= 0 ? '+' : ''}${(r.changePct || 0).toFixed(1)}%</b></span></div>` : '';
    $('fnoBody').innerHTML = row('CE', fno.ce) + row('PE', fno.pe) + `<div class="sub">ATM Strike: ${fmt(fno.atmStrike)}</div>`;
  }
  const comms = Object.values(snaps).filter((s) => s.type === 'COMMODITY');
  $('commBody').innerHTML = comms.length ? comms.map((s) =>
    `<div class="row-item"><span><b>${s.symbol}</b></span><span>₹${fmt(s.ltp)} <b class="${s.changePct >= 0 ? 'pos' : 'neg'}">${(s.changePct || 0).toFixed(1)}%</b></span><span class="sig-badge sig-${s.signal}">${s.signalLabel || s.signal}</span></div>`).join('')
    : 'MCX data waiting… (market hours me aayega)';
  const stocks = Object.values(snaps).filter((s) => s.type === 'STOCK')
    .sort((a, b) => Math.abs(b.changePct || 0) - Math.abs(a.changePct || 0)).slice(0, 18);
  $('stockBody').innerHTML = stocks.length ? stocks.map((s) =>
    `<div class="row-item"><span><b>${s.symbol}</b> <span class="sub">${s.indexGroup || ''}</span></span><span>₹${fmt(s.ltp)}</span><span class="${s.changePct >= 0 ? 'pos' : 'neg'}">${(s.changePct || 0).toFixed(2)}%</span><span class="sig-badge sig-${s.signal}">${s.signalLabel || s.signal}</span></div>`).join('')
    : 'Loading…';
  const alerts = state.alerts || [];
  $('alertsBody').innerHTML = alerts.length ? alerts.slice(0, 20).map((a) =>
    `<div class="alert-item"><b>${a.symbol}</b> <span class="sig-badge sig-${a.signal}">${a.signalLabel || a.signal}</span><div class="detail">${a.detail || ''}</div></div>`).join('')
    : 'No signals yet';
  const t = state.lastScanAt ? new Date(state.lastScanAt).toLocaleTimeString('en-IN', { hour12: false }) : '—';
  $('statusLine').textContent = `☁️ Cloud Sync • Last scan ${t}${state.lastError ? ' • ⚠️ ' + state.lastError : ''}`;
}

async function refresh(manual = false) {
  if (CFG.mins <= 0 && manual) {
    watchAdThen(async () => { try { render(await fetchState()); } catch (e) { $('statusLine').textContent = '⚠️ ' + e.message; } });
    return;
  }
  if (!updateLockUI()) return;
  try { render(await fetchState()); }
  catch (e) { $('statusLine').textContent = '⚠️ ' + e.message; }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (window.AdGate.isUnlocked()) refresh(false); else updateLockUI(); }, 10000);
}

$('btnWatchAd').onclick = () => watchAdThen(() => refresh(false));
$('btnRefresh').onclick = () => refresh(true);
$('btnSave').onclick = async () => {
  saveSettings();
  if (CFG.mins > 0 && !window.AdGate.isUnlocked()) { watchAdThen(() => refresh(false)); }
  else { updateLockUI(); await refresh(true); }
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
updateLockUI();
if (window.AdGate.isUnlocked()) refresh(false);
startPolling();
