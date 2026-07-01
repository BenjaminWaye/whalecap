import * as p from '@clack/prompts';
import chalk from 'chalk';
import { nanoid } from 'nanoid';
import { networkInterfaces, homedir } from 'os';
import { exec, execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { getDb, setConfig, getConfig } from '../db/ledger';
import { startProxyServer, PROXY_PORT } from '../proxy/server';
import { startDashboardServer, DASHBOARD_PORT } from '../dashboard/server';

const OPENCODE_DIR = path.join(homedir(), '.config', 'opencode');

// ── Network helpers ──────────────────────────────────────────────────────────

function getLocalIp(): string {
  const nets = networkInterfaces();
  for (const ifaces of Object.values(nets)) {
    for (const iface of ifaces ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}

function getTailscaleIp(): string | null {
  try {
    const out = execSync('tailscale ip -4', { stdio: 'pipe' }).toString().trim();
    const ip = out.split(/\s+/).find(v => /^\d+\.\d+\.\d+\.\d+$/.test(v));
    return ip ?? null;
  } catch { return null; }
}

function tailscaleAvailable(): boolean {
  try { execSync('tailscale version', { stdio: 'pipe' }); return true; }
  catch { return false; }
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'start ""'
    : 'xdg-open';
  exec(`${cmd} "${url}"`);
}

function openTailscale(): void {
  if (process.platform === 'darwin') {
    try { exec('open -a Tailscale'); } catch { /* optional */ }
  }
}

function brewAvailable(): boolean {
  try { execSync('which brew', { stdio: 'pipe' }); return true; }
  catch { return false; }
}

// ── Workspace auto-detection ─────────────────────────────────────────────────

function findGitRoot(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, '.git'))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function firstExistingDirectory(paths: string[]): string | null {
  for (const candidate of paths) {
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate;
    } catch { /* try next */ }
  }
  return null;
}

function resolveWorkspaceDir(): string {
  const envWorkspace = process.env['WHALECAP_WORKSPACE'];
  if (envWorkspace?.trim()) return path.resolve(envWorkspace);

  const gitRoot = findGitRoot(process.cwd());
  const setupRoot = gitRoot && path.basename(gitRoot) === 'whalecap'
    ? path.dirname(gitRoot)
    : gitRoot;

  const existing = firstExistingDirectory([
    setupRoot ?? '',
    path.join(homedir(), 'Sites'),
    path.join(homedir(), 'workspace'),
  ].filter(Boolean));

  const workspaceDir = existing ?? path.join(homedir(), 'workspace');
  fs.mkdirSync(workspaceDir, { recursive: true });
  return workspaceDir;
}

// ── opencode ─────────────────────────────────────────────────────────────────

function opencodeDesktopInstalled(): boolean {
  if (process.platform === 'darwin') {
    return fs.existsSync('/Applications/OpenCode.app');
  }
  return false;
}

function opencodeAvailable(): boolean {
  try { execSync('opencode --version', { stdio: 'pipe' }); return true; }
  catch { return opencodeDesktopInstalled(); }
}

const OPENCODE_WEB_PORT = 7878;

function startOpencodeWeb(): void {
  const child = spawn('opencode', ['web', '--hostname', '0.0.0.0', '--port', String(OPENCODE_WEB_PORT)], {
    stdio: 'ignore',
    detached: false,
  });
  child.on('error', () => { /* opencode not in PATH — desktop app may still be running */ });
}

async function waitForHttp(url: string, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok || res.status === 401 || res.status === 302 || res.status === 404) return true;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 2000));
  }
  return false;
}

async function installOpencode(): Promise<boolean> {
  const platform = process.platform;
  console.log('');
  console.log('  ' + chalk.bold('Installing opencode desktop'));

  if (platform === 'darwin') {
    if (opencodeDesktopInstalled()) {
      console.log(chalk.dim('  Already installed at /Applications/OpenCode.app\n'));
      return true;
    }
    if (!brewAvailable()) {
      console.log(chalk.yellow('  Homebrew is required to install the opencode desktop app.'));
      console.log(chalk.dim('  Install Homebrew first: https://brew.sh'));
      console.log(chalk.dim('  Then run: brew install --cask opencode-desktop\n'));
      return false;
    }
    console.log(chalk.dim('  brew install --cask opencode-desktop\n'));
    try {
      execSync('brew install --cask opencode-desktop', { stdio: 'inherit' });
      return true;
    } catch {
      // Homebrew refuses to reinstall if the app already exists outside its own
      // management (e.g. installed manually). Treat that as success, not failure.
      if (opencodeDesktopInstalled()) {
        console.log(chalk.dim('  App already present — continuing.\n'));
        return true;
      }
      console.log('\n' + chalk.red('  Homebrew install failed.'));
      console.log(chalk.dim('  Try manually: brew install --cask opencode-desktop\n'));
      return false;
    }
  }

  if (platform === 'win32') {
    console.log(chalk.yellow('  Automatic install not supported on Windows.'));
    console.log(chalk.dim('  Download the installer from: https://opencode.ai/download'));
    console.log(chalk.dim('  Or via Scoop: scoop install opencode-desktop\n'));
    return false;
  }

  // Linux — fall back to npm CLI since no universal package manager
  console.log(chalk.dim('  npm install -g opencode-ai  (terminal version — desktop app: https://opencode.ai/download)\n'));
  try {
    execSync('npm install -g opencode-ai', { stdio: 'inherit' });
    return true;
  } catch {
    console.log('\n' + chalk.red('  npm install failed.'));
    console.log(chalk.dim('  Download the desktop AppImage from: https://opencode.ai/download\n'));
    return false;
  }
}

function writeOpencodeConfig(localApiKey: string): void {
  fs.mkdirSync(OPENCODE_DIR, { recursive: true });
  const configPath = path.join(OPENCODE_DIR, 'opencode.json');

  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch { /* fresh install */ }

  const provider = (existing['provider'] as Record<string, unknown>) ?? {};
  const config = {
    ...existing,
    $schema: 'https://opencode.ai/config.json',
    provider: {
      ...provider,
      'whalecap': {
        npm: '@ai-sdk/openai-compatible',
        name: 'Whalecap (DeepSeek)',
        options: {
          baseURL: `http://localhost:${PROXY_PORT}/v1`,
          apiKey: localApiKey,
        },
        models: {
          'deepseek-v4-pro': { name: 'DeepSeek V4 Pro' },
        },
      },
    },
    model: 'whalecap/deepseek-v4-pro',
  };

  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
}

// ── Tailscale ────────────────────────────────────────────────────────────────

async function installTailscaleViaBrew(): Promise<boolean> {
  console.log('');
  console.log('  ' + chalk.bold('Installing Tailscale via Homebrew'));
  try {
    execSync('brew install --cask tailscale', { stdio: 'inherit' });
    openTailscale();
    return true;
  } catch {
    console.log('\n' + chalk.yellow('  Tailscale install failed. Install it later from tailscale.com/download'));
    return false;
  }
}

async function waitForTailscaleIp(timeoutMs = 120_000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ip = getTailscaleIp();
    if (ip) return ip;
    await new Promise(r => setTimeout(r, 3_000));
  }
  return null;
}

async function setupRemotePhoneAccess(): Promise<string | null> {
  const wantRemote = await p.confirm({
    message: 'Enable private phone access away from home? (Tailscale)',
    initialValue: true,
  });
  if (p.isCancel(wantRemote) || !wantRemote) return null;

  let available = tailscaleAvailable();
  const isMac = process.platform === 'darwin';
  if (!available && isMac && brewAvailable()) {
    available = await installTailscaleViaBrew();
  }

  if (!available) {
    console.log('');
    console.log(chalk.yellow('  Install Tailscale on this computer and your phone, then re-run setup for remote access:'));
    console.log(chalk.cyan('  https://tailscale.com/download\n'));
    return null;
  }

  let ip = getTailscaleIp();
  if (ip) return ip;

  openTailscale();
  const spinner = p.spinner();
  spinner.start('Waiting for Tailscale login');
  ip = await waitForTailscaleIp();
  if (ip) {
    spinner.stop('Tailscale is connected');
    return ip;
  }

  spinner.stop(chalk.yellow('Tailscale is not connected yet'));
  console.log(chalk.dim('  Sign in to Tailscale on this computer and your phone, then re-run setup.\n'));
  return null;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function run(): Promise<void> {
  console.clear();
  p.intro(chalk.bold('  Whalecap'));
  console.log(chalk.dim('  Buy DeepSeek credits once. Code safely all month.\n'));

  const workspaceDir = resolveWorkspaceDir();
  const existing     = getConfig();

  if (existing) {
    const proceed = await p.confirm({
      message: 'Whalecap is already configured. Reconfigure?',
      initialValue: false,
    });
    if (p.isCancel(proceed) || !proceed) {
      if (existing.local_api_key) {
        try { writeOpencodeConfig(existing.local_api_key); } catch { /* best-effort */ }
      }
      p.outro(chalk.dim('Settings refreshed. No budget changes made.'));
      process.exit(0);
    }
  }

  // ── Question 1: DeepSeek API key ───────────────────────────────────────────
  const apiKey = await p.text({
    message: 'Your DeepSeek API key  (platform.deepseek.com → API Keys)',
    placeholder: 'sk-...',
    validate: v => (!v || v.trim().length < 10) ? 'Paste your full API key' : undefined,
  });
  if (p.isCancel(apiKey)) { p.cancel('Cancelled'); process.exit(0); }

  // ── Question 2: Monthly budget ─────────────────────────────────────────────
  const budgetStr = await p.text({
    message: 'How much did you load on DeepSeek? (USD)  — Whalecap spreads it safely across the month',
    placeholder: '10',
    initialValue: '10',
    validate: v => {
      const n = parseFloat(v ?? '');
      if (isNaN(n) || n <= 0) return 'Enter a number, e.g. 10';
    },
  });
  if (p.isCancel(budgetStr)) { p.cancel('Cancelled'); process.exit(0); }
  const budgetUsd = parseFloat(budgetStr as string);

  // ── Question 3: Coding agent ───────────────────────────────────────────────
  const wantChat = await p.confirm({
    message: 'Install coding agent? (opencode — desktop/terminal AI coding agent)',
    initialValue: true,
  });
  if (p.isCancel(wantChat)) { p.cancel('Cancelled'); process.exit(0); }

  // ── Question 4: Remote phone access ───────────────────────────────────────
  const tailscaleIp = await setupRemotePhoneAccess();

  // ── Install opencode ──────────────────────────────────────────────────────
  let chatInstalled = false;
  if (wantChat) {
    chatInstalled = await installOpencode();
  }

  // ── Save config ────────────────────────────────────────────────────────────
  const localApiKey  = existing?.local_api_key ?? `sk-ag-${nanoid(32)}`;
  const installEpoch = existing?.install_epoch ?? Date.now();

  const saveSpinner = p.spinner();
  saveSpinner.start('Saving configuration');
  getDb();
  setConfig('deepseek_api_key',            apiKey as string);
  setConfig('monthly_budget_microdollars', budgetUsd * 1_000_000);
  setConfig('window_size_hours',           '5');
  setConfig('default_model',              'deepseek-v4-pro');
  setConfig('session_input_tokens',        30_000);
  setConfig('session_output_tokens',       8_000);
  setConfig('local_api_key',              localApiKey);
  setConfig('install_epoch',              installEpoch);
  saveSpinner.stop('Configuration saved');

  // ── Write opencode config ─────────────────────────────────────────────────
  if (chatInstalled) {
    try { writeOpencodeConfig(localApiKey); } catch { /* non-fatal */ }
  }

  // ── Start Whalecap runtime ──────────────────────────────────────────────
  // Gracefully handle the case where the runtime is already running (e.g. npm start
  // was left open in another terminal). EADDRINUSE is not fatal during setup.
  const startSpinner = p.spinner();
  startSpinner.start('Starting Whalecap runtime');
  try {
    await Promise.all([startProxyServer(), startDashboardServer()]);
    startSpinner.stop('Runtime started');
  } catch (err: any) {
    if (err?.code === 'EADDRINUSE') {
      startSpinner.stop('Runtime already running — using existing process');
    } else {
      throw err;
    }
  }

  const agentUp   = wantChat && chatInstalled;
  const localIp   = getLocalIp();
  const opencodeLocalUrl    = `http://localhost:${OPENCODE_WEB_PORT}`;
  const opencodeWifiUrl     = `http://${localIp}:${OPENCODE_WEB_PORT}`;
  const opencodeTailscaleUrl = tailscaleIp ? `http://${tailscaleIp}:${OPENCODE_WEB_PORT}` : null;

  // ── Start opencode web + open browser ─────────────────────────────────────
  if (agentUp) {
    startOpencodeWeb();
    const pingSpinner = p.spinner();
    pingSpinner.start('Starting opencode web');
    const ready = await waitForHttp(opencodeLocalUrl);
    pingSpinner.stop(ready ? `opencode web ready` : chalk.yellow('opencode web still starting — check the URL in a moment'));
    openBrowser(opencodeLocalUrl);
  } else {
    openBrowser(`http://localhost:${DASHBOARD_PORT}`);
  }

  // ── Summary ────────────────────────────────────────────────────────────────
  console.log('');
  console.log(chalk.green('  ✓ Whalecap is running\n'));
  console.log(`  Budget    : ${chalk.bold(`$${budgetUsd.toFixed(2)}/month`)}`);
  if (agentUp) {
    console.log(`  opencode  : ${chalk.cyan(opencodeLocalUrl)}  ← opening now`);
    console.log(`              ${chalk.cyan(opencodeWifiUrl)}  (same Wi-Fi)`);
    if (opencodeTailscaleUrl) {
      console.log(`              ${chalk.cyan(opencodeTailscaleUrl)}  (away from home, via Tailscale)`);
    }
    console.log(chalk.dim(`              Config: ~/.config/opencode/opencode.json`));
  }
  console.log(`  Monitor   : ${chalk.cyan(`http://localhost:${DASHBOARD_PORT}`)}`);
  console.log('');
  console.log(chalk.bold('  For Cline / Cursor / Aider (any OpenAI-compatible tool):'));
  console.log(`  Base URL  : ${chalk.cyan(`http://localhost:${PROXY_PORT}/v1`)}`);
  console.log(`  API Key   : ${chalk.cyan(localApiKey)}`);
  console.log(`  Model     : ${chalk.cyan('deepseek-v4-pro')}`);
  console.log('');
  if (!agentUp && tailscaleIp) {
    console.log(chalk.dim('  Away from home: install Tailscale on this computer and phone, then re-run setup.'));
  }

  console.log(chalk.dim('  Whalecap is running. Press Ctrl+C to stop.\n'));
}

run().catch(err => {
  console.error(chalk.red('\nSetup failed:'), err.message);
  process.exit(1);
});
