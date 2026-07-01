import { startProxyServer, PROXY_PORT } from './proxy/server';
import { startDashboardServer, DASHBOARD_PORT } from './dashboard/server';
import chalk from 'chalk';
import { getConfig } from './db/ledger';
import { networkInterfaces, homedir } from 'os';
import { execSync, spawn } from 'child_process';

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

const OPENCODE_WEB_PORT = 7878;

function opencodeAvailable(): boolean {
  try { execSync('opencode --version', { stdio: 'pipe' }); return true; }
  catch { return false; }
}

function startOpencodeWeb(): void {
  const child = spawn('opencode', ['web', '--hostname', '0.0.0.0', '--port', String(OPENCODE_WEB_PORT)], {
    stdio: 'ignore',
    detached: false,
  });
  child.on('error', () => { /* opencode not in PATH */ });
}

async function main(): Promise<void> {
  console.log(chalk.bold('\n  Whalecap'));
  console.log(chalk.dim('  DeepSeek pacing runtime\n'));

  const config = getConfig();
  if (!config) {
    console.log(chalk.yellow('  Not configured. Run setup first:'));
    console.log(chalk.cyan('  npm run setup\n'));
    process.exit(1);
  }

  await Promise.all([startProxyServer(), startDashboardServer()]);

  const agentInstalled = opencodeAvailable();
  const localIp        = getLocalIp();
  const tailscaleIp    = getTailscaleIp();

  if (agentInstalled) startOpencodeWeb();

  console.log(chalk.green('  ✓ Running\n'));
  console.log(`  Budget   : ${chalk.bold(`$${(config.monthly_budget_microdollars / 1_000_000).toFixed(2)}/month`)}`);
  if (agentInstalled) {
    console.log(`  opencode : ${chalk.cyan(`http://localhost:${OPENCODE_WEB_PORT}`)}`);
    console.log(`             ${chalk.cyan(`http://${localIp}:${OPENCODE_WEB_PORT}`)}  (same Wi-Fi)`);
    if (tailscaleIp) {
      console.log(`             ${chalk.cyan(`http://${tailscaleIp}:${OPENCODE_WEB_PORT}`)}  (away from home, via Tailscale)`);
    }
  } else {
    console.log(chalk.dim('  (opencode not installed — run: npm run setup)'));
  }
  console.log(`  Monitor  : ${chalk.cyan(`http://localhost:${DASHBOARD_PORT}`)}`);
  console.log('');
  console.log(chalk.bold('  For Cline / Cursor / Aider:'));
  console.log(`  Base URL : ${chalk.cyan(`http://localhost:${PROXY_PORT}/v1`)}`);
  console.log(`  API Key  : ${chalk.cyan(config.local_api_key)}`);
  console.log(`  Model    : ${chalk.cyan(config.default_model)}`);
  console.log('');

  console.log(chalk.dim('  Press Ctrl+C to stop.\n'));
}

main().catch(err => {
  console.error(chalk.red('Fatal error:'), err.message);
  process.exit(1);
});
