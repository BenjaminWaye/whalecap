import * as p from '@clack/prompts';
import chalk from 'chalk';
import { nanoid } from 'nanoid';
import { networkInterfaces, homedir } from 'os';
import { exec, execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import QRCode from 'qrcode';
import { getDb, setConfig, getConfig } from '../db/ledger';
import { startProxyServer, PROXY_PORT } from '../proxy/server';
import { startDashboardServer, DASHBOARD_PORT } from '../dashboard/server';

const CHAT_PORT = 3000;
const CHAT_DIR  = path.join(homedir(), '.ai-governor', 'chat');

function getLocalIp(): string {
  const nets = networkInterfaces();
  for (const ifaces of Object.values(nets)) {
    for (const iface of ifaces ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'start ""'
    : 'xdg-open';
  exec(`${cmd} "${url}"`);
}

function dockerAvailable(): boolean {
  try { execSync('docker info --format json', { stdio: 'pipe' }); return true; }
  catch { return false; }
}

function brewAvailable(): boolean {
  try { execSync('which brew', { stdio: 'pipe' }); return true; }
  catch { return false; }
}

async function waitForDocker(timeoutMs = 120_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { execSync('docker info', { stdio: 'pipe' }); return true; }
    catch { await new Promise(r => setTimeout(r, 3_000)); }
  }
  return false;
}

async function installDockerViaBrew(): Promise<boolean> {
  console.log('');
  console.log('  ' + chalk.bold('Installing Docker Desktop via Homebrew'));
  console.log(chalk.dim('  Downloading ~600MB — this takes a few minutes.\n'));

  try {
    // stdio: 'inherit' streams brew's own output (download bar, cask steps) directly
    execSync('brew install --cask docker', { stdio: 'inherit' });
  } catch {
    console.log('\n' + chalk.red('  Homebrew install failed.'));
    console.log(chalk.dim('  Try manually: brew install --cask docker\n'));
    return false;
  }

  console.log('');
  exec('open -a Docker'); // launch Docker Desktop

  const daemonSpinner = p.spinner();
  daemonSpinner.start('Starting Docker Desktop — accept any prompts that appear in the app');
  const ready = await waitForDocker();
  if (ready) {
    daemonSpinner.stop('Docker is running');
    return true;
  }
  daemonSpinner.stop(chalk.yellow('Docker is taking longer than expected'));
  console.log(chalk.dim('\n  Open Docker Desktop, wait for the whale icon to stop animating, then re-run:\n  npm run setup\n'));
  return false;
}

function writeChatCompose(apiKey: string): void {
  fs.mkdirSync(CHAT_DIR, { recursive: true });

  const compose = `services:
  open-webui:
    image: ghcr.io/open-webui/open-webui:main
    container_name: ai-governor-chat
    restart: unless-stopped
    ports:
      - "${CHAT_PORT}:8080"
    environment:
      - OPENAI_API_BASE_URL=http://host.docker.internal:${PROXY_PORT}/v1
      - OPENAI_API_KEY=${apiKey}
      - WEBUI_SECRET_KEY=${nanoid(32)}
      - WEBUI_NAME=AI Governor
      - DEFAULT_MODELS=deepseek-chat
      - ENABLE_OLLAMA_API=false
    extra_hosts:
      - "host.docker.internal:host-gateway"
    volumes:
      - open-webui-data:/app/backend/data
volumes:
  open-webui-data:
`;
  fs.writeFileSync(path.join(CHAT_DIR, 'docker-compose.yml'), compose);
}

async function waitForHttp(url: string, timeoutMs = 90_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok || res.status === 401 || res.status === 302) return true;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 2000));
  }
  return false;
}

async function installChat(apiKey: string): Promise<boolean> {
  const spinner = p.spinner();
  spinner.start('Pulling Open WebUI image (this may take a minute)');
  try {
    writeChatCompose(apiKey);
    execSync(`docker compose -f "${path.join(CHAT_DIR, 'docker-compose.yml')}" up -d`, { stdio: 'pipe' });
    spinner.stop('Chat container started');
  } catch (err) {
    spinner.stop(chalk.red('Docker failed — skipping chat UI'));
    console.log(chalk.dim('  ' + String(err).split('\n')[0]));
    return false;
  }

  const pingSpinner = p.spinner();
  pingSpinner.start('Waiting for chat UI to be ready');
  const ready = await waitForHttp(`http://localhost:${CHAT_PORT}`);
  if (ready) {
    pingSpinner.stop(`Chat UI ready at http://localhost:${CHAT_PORT}`);
    return true;
  } else {
    pingSpinner.stop(chalk.yellow('Chat UI taking longer than expected — check http://localhost:3000 in a moment'));
    return true; // container started, just slow
  }
}

async function showQR(url: string): Promise<void> {
  try {
    const qr = await QRCode.toString(url, { type: 'terminal', small: true });
    console.log('\n' + chalk.bold('  Scan to open on your phone:'));
    console.log(qr);
    console.log(chalk.dim(`  ${url}\n`));
  } catch { /* QR display is optional */ }
}

async function run(): Promise<void> {
  console.clear();
  p.intro(chalk.bold('  AI Governor'));
  console.log(chalk.dim('  Buy DeepSeek credits once. Code safely all month.\n'));

  const existing = getConfig();
  if (existing) {
    const proceed = await p.confirm({
      message: 'AI Governor is already running. Reconfigure from scratch?',
      initialValue: false,
    });
    if (p.isCancel(proceed) || !proceed) {
      p.outro(chalk.dim('No changes made.'));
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
    message: 'How much did you load on DeepSeek? (USD)  — AI Governor spreads it safely across the month',
    placeholder: '10',
    initialValue: '10',
    validate: v => {
      const n = parseFloat(v ?? '');
      if (isNaN(n) || n <= 0) return 'Enter a number, e.g. 10';
    },
  });
  if (p.isCancel(budgetStr)) { p.cancel('Cancelled'); process.exit(0); }
  const budgetUsd = parseFloat(budgetStr as string);

  // ── Question 3: Chat UI ────────────────────────────────────────────────────
  let hasDocker = dockerAvailable();
  const isMac   = process.platform === 'darwin';
  const hasBrew  = !hasDocker && isMac && brewAvailable();

  const chatMessage = hasDocker
    ? 'Install chat UI? (opens in your browser + works on phone)'
    : hasBrew
      ? 'Install chat UI? (Docker Desktop will be installed automatically via Homebrew)'
      : 'Install chat UI? (requires Docker Desktop)';

  const wantChat = await p.confirm({ message: chatMessage, initialValue: true });
  if (p.isCancel(wantChat)) { p.cancel('Cancelled'); process.exit(0); }

  if (wantChat && !hasDocker) {
    if (hasBrew) {
      const ok = await installDockerViaBrew();
      if (!ok) process.exit(1);
      hasDocker = true;
    } else {
      // No auto-install path available — stop and give clear instructions.
      console.log('');
      if (isMac) {
        console.log(chalk.yellow('  Homebrew not found. Install Docker Desktop manually:'));
        console.log(chalk.cyan('\n  https://www.docker.com/products/docker-desktop/\n'));
        console.log('  Or install Homebrew first, then re-run setup:');
        console.log(chalk.cyan('  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'));
      } else {
        console.log(chalk.yellow('  Install Docker Desktop, then re-run setup:'));
        console.log(chalk.cyan('\n  https://www.docker.com/products/docker-desktop/'));
      }
      console.log(chalk.bold('\n  npm run setup\n'));
      process.exit(0);
    }
  }

  // ── Save config ────────────────────────────────────────────────────────────
  const localApiKey  = `sk-ag-${nanoid(32)}`;
  const installEpoch = Date.now();

  const saveSpinner = p.spinner();
  saveSpinner.start('Saving configuration');
  getDb();
  setConfig('deepseek_api_key',            apiKey as string);
  setConfig('monthly_budget_microdollars', budgetUsd * 1_000_000);
  setConfig('window_size_hours',           '5');
  setConfig('default_model',              'deepseek-chat');
  setConfig('session_input_tokens',        30_000);
  setConfig('session_output_tokens',       8_000);
  setConfig('local_api_key',              localApiKey);
  setConfig('install_epoch',              installEpoch);
  saveSpinner.stop('Configuration saved');

  // ── Install chat UI ────────────────────────────────────────────────────────
  // By the time we reach here, hasDocker is guaranteed true if wantChat is true.
  let chatInstalled = false;
  if (wantChat) chatInstalled = await installChat(localApiKey);

  // ── Start runtime ──────────────────────────────────────────────────────────
  const startSpinner = p.spinner();
  startSpinner.start('Starting AI Governor runtime');
  await Promise.all([startProxyServer(), startDashboardServer()]);
  startSpinner.stop('Runtime started');

  // ── Open browser ───────────────────────────────────────────────────────────
  const localIp = getLocalIp();
  const dashUrl  = `http://localhost:${DASHBOARD_PORT}`;
  const chatUrl  = `http://localhost:${CHAT_PORT}`;

  openBrowser(chatInstalled ? chatUrl : dashUrl);

  // ── Summary ────────────────────────────────────────────────────────────────
  console.log('');
  console.log(chalk.green('  ✓ AI Governor is running\n'));
  console.log(`  Budget : ${chalk.bold(`$${budgetUsd.toFixed(2)}/month`)}`);
  if (chatInstalled) {
    console.log(`  Chat   : ${chalk.cyan(chatUrl)}  ← opening now`);
  }
  console.log(`  Monitor: ${chalk.cyan(dashUrl)}`);
  console.log('');
  console.log(chalk.bold('  For Cline / Cursor / Aider:'));
  console.log(`  Base URL : ${chalk.cyan(`http://localhost:${PROXY_PORT}/v1`)}`);
  console.log(`  API Key  : ${chalk.cyan(localApiKey)}`);
  console.log(`  Model    : ${chalk.cyan('deepseek-chat')}`);

  // ── QR code for phone ──────────────────────────────────────────────────────
  const phoneUrl = chatInstalled
    ? `http://${localIp}:${CHAT_PORT}`
    : `http://${localIp}:${DASHBOARD_PORT}`;
  await showQR(phoneUrl);

  console.log(chalk.dim('  AI Governor is running. Press Ctrl+C to stop.\n'));
}

run().catch(err => {
  console.error(chalk.red('\nSetup failed:'), err.message);
  process.exit(1);
});
