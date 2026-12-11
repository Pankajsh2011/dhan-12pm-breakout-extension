import { INDICES, DEFAULT_CONFIG } from './instruments.js';
import { getIstTimeInfo } from './dhanApi.js';

const root = document.getElementById('app');

let activeTab = 'radar'; // 'radar' | 'signals' | 'settings'
let stockFilter = 'ALL'; // 'ALL' | 'SIGNALS' | 'PATTERNS' | 'ALIGNED'
let searchQuery = '';
let config = { ...DEFAULT_CONFIG };
let radarState = null;
let pollTimer = null;
let isScanning = false;
let lastAlertCountSeen = 0;
let cloudPushMsg = '';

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

function getTokenStatus() {
  if (config.mode === 'CLOUD') {
    return config.cloudUrl
      ? { label: '☁️ Cloud Sync', cls: 'ok' }
      : { label: '☁️ Set Cloud URL', cls: 'warn' };
  }
  if (!config.accessToken || !config.accessToken.trim()) {
    return { label: 'No Token', cls: 'err' };
  }
  if (!config.tokenSavedAt) {
    return { label: 'Token Set', cls: 'ok' };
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
  const data = await chrome.storage.local.get(['config', 'radarState']);
  config = { ...DEFAULT_CONFIG, ...(data.config || {}) };
  radarState = data.radarState || null;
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
  render();
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'SCAN_NOW',
      forceIntradayBackfill,
      scanPatterns
    });
    if (res?.state) {
      radarState = res.state;
      if (radarState.alerts?.length > lastAlertCountSeen) {
        playChime(radarState.alerts[0]?.bias === 'BULLISH');
      }
      lastAlertCountSeen = radarState.alerts?.length || 0;
    }
  } catch (e) {
    console.error(e);
  } finally {
    isScanning = false;
    render();
  }
}

function restartLivePolling() {
  if (pollTimer) clearInterval(pollTimer);
  const ms = Math.max(3, Number(config.pollIntervalSec || 5)) * 1000;
  pollTimer = setInterval(() => {
    const ist = getIstTimeInfo();
    if (config.mode === 'CLOUD' && config.cloudUrl) {
      triggerScan(false, false);
    } else if (config.accessToken && ist.isMarketOpen) {
      triggerScan(false, false);
    }
  }, ms);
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
  const alerts = radarState?.alerts || [];
  const isDashboard = document.body.classList.contains('dashboard-mode');

  const stockSnaps = Object.values(snapshots)
    .filter((s) => s.type === 'STOCK')
    .filter((s) => {
      if (stockFilter === 'SIGNALS') {
        return ['BREAKOUT_HIGH', 'BREAKOUT_LOW', 'REVERSE_FROM_HIGH', 'REVERSE_FROM_LOW', 'TOUCH_HIGH', 'TOUCH_LOW'].includes(s.signal);
      }
      if (stockFilter === 'PATTERNS') {
        return Array.isArray(s.patterns) && s.patterns.length > 0;
      }
      if (stockFilter === 'ALIGNED') {
        return s.indexAlignedSignal;
      }
      return true;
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
      <button class="tab ${activeTab === 'settings' ? 'active' : ''}" data-tab="settings">⚙️ API &amp; Cloud</button>
    </div>

    <div class="content">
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
            <div style="display:flex;gap:5px;">
              <button class="btn amber" id="btnSync12Pm" title="Fetch exact 09:15–12:00 PM candles">🕒 Sync 12PM</button>
              <button class="btn primary" id="btnScanPatterns" title="Detect Chart, Engulfing, FVG, OB & Volume Patterns">📊 Patterns</button>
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
            </div>
            <div class="metric">
              <div class="label">ATM PE Strike</div>
              <div class="val">${fno.pe ? formatNum(fno.pe.strike) : '—'}</div>
              <div class="mini ${fno.pe && fno.pe.changePct >= 0 ? 'pos' : 'neg'}">${fno.pe ? `Prem ₹${formatNum(fno.pe.ltp)} (${fno.pe.changePct >= 0 ? '+' : ''}${fno.pe.changePct.toFixed(1)}%)` : '—'}</div>
            </div>
            <div class="metric">
              <div class="label">ATM Strike</div>
              <div class="val">${fno.atmStrike ? formatNum(fno.atmStrike) : '—'}</div>
              <div class="mini sub">Spot ${idxSnap ? formatNum(idxSnap.ltp) : '—'}</div>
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
                  <tr>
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
            </div>
          </div>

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
                  <tr>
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
                <div class="sub">${new Date(a.timestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</div>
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
          <strong style="display:block;margin-bottom:8px;">🔑 DhanHQ 24-Hour API Credentials</strong>
          <div class="form-grid">
            <div class="field full">
              <label>Dhan Client ID</label>
              <input id="inpClientId" placeholder="e.g. 1100123456" value="${config.clientId || ''}" />
            </div>
            <div class="field full">
              <label>Dhan 24h Access Token (JWT)</label>
              <textarea id="inpAccessToken" rows="3" placeholder="Paste your 24-hour DhanHQ Access Token here...">${config.accessToken || ''}</textarea>
            </div>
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
  const newToken = document.getElementById('inpAccessToken').value.trim();
  const tokenChanged = newToken !== (config.accessToken || '').trim();
  return {
    ...config,
    mode: document.getElementById('inpMode').value,
    patternInterval: document.getElementById('inpInterval').value,
    cloudUrl: document.getElementById('inpCloudUrl').value.trim().replace(/\/+$/, ''),
    deskKey: document.getElementById('inpDeskKey').value.trim(),
    clientId: document.getElementById('inpClientId').value.trim(),
    accessToken: newToken,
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
    btn.onclick = () => { activeTab = btn.dataset.tab; render(); };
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
            clientId: config.clientId,
            accessToken: config.accessToken,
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
  if (config.mode === 'CLOUD' ? config.cloudUrl : config.accessToken) {
    triggerScan(false, true);
  }
});
