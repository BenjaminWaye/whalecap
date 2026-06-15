// ── Tab navigation ──────────────────────────────────────────────────────────
function switchTab(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.getElementById('view' + name).classList.add('active');
  event.currentTarget.classList.add('active');
  if (name === 'Activity') loadRequests();
  if (name === 'Connect')  loadConnect();
}

// ── Toast ───────────────────────────────────────────────────────────────────
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2500);
}

// ── Formatting helpers ──────────────────────────────────────────────────────
function fmtUsd(micro) {
  return '$' + (micro / 1_000_000).toFixed(2);
}

function fmtMs(ms) {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function timeAgo(ts) {
  const d = Date.now() - ts;
  if (d < 60_000)  return 'just now';
  if (d < 3600_000) return `${Math.floor(d / 60_000)}m ago`;
  return `${Math.floor(d / 3600_000)}h ago`;
}

// ── Status polling ──────────────────────────────────────────────────────────
async function loadStatus() {
  try {
    const r = await fetch('/api/status');
    const data = await r.json();
    renderStatus(data);
  } catch {
    document.getElementById('balanceSub').textContent = 'Unable to connect to runtime';
  }
}

function renderStatus(data) {
  const dot = document.getElementById('statusDot');

  if (!data.configured) {
    document.getElementById('balanceAmount').textContent = '—';
    document.getElementById('balanceSub').textContent = 'Run: npm run setup';
    dot.className = 'dot error';
    return;
  }

  const { balance, window: win, session_definition: sd } = data;

  // Balance card
  document.getElementById('balanceAmount').textContent = balance.remaining_usd;
  document.getElementById('balanceSub').textContent =
    `${fmtUsd(balance.total_spent)} spent of ${fmtUsd(balance.total_budget)} budget`;

  // Sessions card
  document.getElementById('sessionsNum').textContent = balance.estimated_sessions;
  document.getElementById('sessionsSub').textContent =
    `Based on ${(sd.input_tokens / 1000).toFixed(0)}k input + ${(sd.output_tokens / 1000).toFixed(0)}k output tokens`;

  // Window card
  if (win) {
    const badge = document.getElementById('windowBadge');
    badge.textContent = win.status === 'healthy' ? 'Safe' : win.status === 'low' ? 'Low' : 'Exhausted';
    badge.className = `status-badge ${win.status}`;

    document.getElementById('windowAvail').textContent = win.available_usd;
    document.getElementById('windowRollover').textContent = win.rollover_usd;
    document.getElementById('windowUsed').textContent = win.used_usd;
    document.getElementById('refillLabel').textContent = `Next refill: ${win.next_refill_label}`;

    const pct = Math.max(0, Math.min(100,
      (win.available / (win.allocation + win.rollover || 1)) * 100
    ));
    const fill = document.getElementById('windowProgress');
    fill.style.width = pct + '%';
    fill.className = 'progress-fill' +
      (win.status === 'low' ? ' warn' : win.status === 'exhausted' ? ' error' : '');

    dot.className = 'dot' +
      (win.status === 'low' ? ' warn' : win.status === 'exhausted' ? ' error' : '');
  }
}

// ── Activity ─────────────────────────────────────────────────────────────────
async function loadRequests() {
  try {
    const r = await fetch('/api/requests?limit=30');
    const { requests } = await r.json();
    renderRequests(requests);
  } catch {
    document.getElementById('reqList').innerHTML =
      '<div class="empty-state">Could not load requests</div>';
  }
}

function renderRequests(requests) {
  const list = document.getElementById('reqList');
  if (!requests || requests.length === 0) {
    list.innerHTML = '<div class="empty-state">No requests yet</div>';
    return;
  }
  list.innerHTML = requests.map(r => `
    <div class="req-item">
      <div class="req-item-left">
        <div class="req-item-model">${r.model}</div>
        <div class="req-item-tokens">${r.input_tokens.toLocaleString()} in · ${r.output_tokens.toLocaleString()} out · ${timeAgo(r.timestamp)}</div>
        ${r.compression_applied ? '<div class="req-item-cap">⚡ compressed</div>' : ''}
        ${r.catastrophic_cap_triggered ? '<div class="req-item-cap">⚠ cap triggered</div>' : ''}
      </div>
      <div class="req-item-cost">${fmtUsd(r.actual_cost)}</div>
    </div>
  `).join('');
}

// ── Connect ──────────────────────────────────────────────────────────────────
async function loadConnect() {
  try {
    const r = await fetch('/api/connect');
    const data = await r.json();
    document.getElementById('connectProxy').textContent = data.proxy_local;
    document.getElementById('connectWifi').textContent = data.dashboard_wifi;
  } catch {}

  // API key: not exposed via API for security; show placeholder
  document.getElementById('connectApiKey').textContent = '(see terminal output after setup)';
}

// ── QR Pairing ────────────────────────────────────────────────────────────────
document.getElementById('pairBtn').addEventListener('click', async () => {
  const btn = document.getElementById('pairBtn');
  btn.textContent = 'Generating…';
  btn.disabled = true;
  try {
    const r = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_name: 'My Phone' }),
    });
    const data = await r.json();
    document.getElementById('qrImg').src = data.qr;
    document.getElementById('qrSection').style.display = 'block';
    btn.textContent = 'Regenerate QR';
    toast('QR ready — scan with your phone');
  } catch {
    toast('Could not generate QR code');
    btn.textContent = 'Pair Phone (QR)';
  }
  btn.disabled = false;
});

// ── Auto-refresh every 30s ────────────────────────────────────────────────────
loadStatus();
setInterval(loadStatus, 30_000);
