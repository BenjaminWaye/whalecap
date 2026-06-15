import * as p from '@clack/prompts';
import chalk from 'chalk';
import crypto from 'crypto';
import { nanoid } from 'nanoid';
import os from 'os';
import { networkInterfaces } from 'os';
import { getDb, setConfig, getConfig } from '../db/ledger';
import { PROXY_PORT } from '../proxy/server';
import { DASHBOARD_PORT } from '../dashboard/server';

function getLocalIp(): string {
  const nets = networkInterfaces();
  for (const ifaces of Object.values(nets)) {
    for (const iface of ifaces ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
}

async function run(): Promise<void> {
  console.clear();
  p.intro(chalk.bold('  AI Governor Setup'));
  console.log(chalk.dim('  Local DeepSeek runtime for predictable monthly coding usage\n'));

  const existing = getConfig();
  if (existing) {
    const proceed = await p.confirm({
      message: 'AI Governor is already configured. Reconfigure?',
      initialValue: false,
    });
    if (p.isCancel(proceed) || !proceed) {
      p.outro('Setup cancelled. Run `npm run dev` to start.');
      return;
    }
  }

  // ── DeepSeek API key ───────────────────────────────────────────────────────
  const apiKey = await p.text({
    message: 'DeepSeek API key',
    placeholder: 'sk-...',
    validate: v => (!v || v.trim().length < 10) ? 'Please enter a valid API key' : undefined,
  });
  if (p.isCancel(apiKey)) { p.cancel('Setup cancelled'); process.exit(0); }

  // ── Monthly budget ─────────────────────────────────────────────────────────
  const budgetStr = await p.text({
    message: 'Monthly budget in USD (your DeepSeek credit amount)',
    placeholder: '10',
    initialValue: '10',
    validate: v => {
      const n = parseFloat(v ?? '');
      if (isNaN(n) || n <= 0) return 'Enter a positive number like 10 or 25';
    },
  });
  if (p.isCancel(budgetStr)) { p.cancel('Setup cancelled'); process.exit(0); }
  const budgetUsd = parseFloat(budgetStr as string);

  // ── Session definition ─────────────────────────────────────────────────────
  const customSession = await p.confirm({
    message: `Use default session size? (30k input + 8k output tokens — ~${estimatedSessions(budgetUsd)} sessions/month)`,
    initialValue: true,
  });
  if (p.isCancel(customSession)) { p.cancel('Setup cancelled'); process.exit(0); }

  let sessionInputTokens  = 30_000;
  let sessionOutputTokens = 8_000;

  if (!customSession) {
    const inStr = await p.text({
      message: 'Input tokens per session',
      placeholder: '30000',
      initialValue: '30000',
    });
    if (p.isCancel(inStr)) { p.cancel('Setup cancelled'); process.exit(0); }
    const outStr = await p.text({
      message: 'Output tokens per session',
      placeholder: '8000',
      initialValue: '8000',
    });
    if (p.isCancel(outStr)) { p.cancel('Setup cancelled'); process.exit(0); }
    sessionInputTokens  = parseInt(inStr as string) || 30_000;
    sessionOutputTokens = parseInt(outStr as string) || 8_000;
  }

  // ── Window size ────────────────────────────────────────────────────────────
  const windowSize = await p.select({
    message: 'Pacing window size',
    options: [
      { value: '5',  label: '5 hours  (recommended — 144 windows/month)' },
      { value: '3',  label: '3 hours  (tighter pacing — 240 windows/month)' },
      { value: '8',  label: '8 hours  (loose pacing — 90 windows/month)' },
      { value: '12', label: '12 hours (very loose — 60 windows/month)' },
    ],
  });
  if (p.isCancel(windowSize)) { p.cancel('Setup cancelled'); process.exit(0); }

  // ── LibreChat ──────────────────────────────────────────────────────────────
  await p.confirm({
    message: 'Install LibreChat for chat UI? (requires Docker — can skip for now)',
    initialValue: false,
  });
  // TODO: Phase 2 — add LibreChat Docker compose setup here

  // ── Save config ────────────────────────────────────────────────────────────
  const spinner = p.spinner();
  spinner.start('Saving configuration');

  const localApiKey  = `sk-ag-${nanoid(32)}`;
  const installEpoch = Date.now();

  getDb(); // ensure DB + schema exist
  setConfig('deepseek_api_key',            apiKey as string);
  setConfig('monthly_budget_microdollars', budgetUsd * 1_000_000);
  setConfig('window_size_hours',           windowSize as string);
  setConfig('default_model',              'deepseek-chat');
  setConfig('session_input_tokens',        sessionInputTokens);
  setConfig('session_output_tokens',       sessionOutputTokens);
  setConfig('local_api_key',              localApiKey);
  setConfig('install_epoch',              installEpoch);

  spinner.stop('Configuration saved');

  // ── Print connection info ──────────────────────────────────────────────────
  const localIp = getLocalIp();

  p.note(
    [
      chalk.bold('AI Proxy (OpenAI-compatible)'),
      `  Base URL : ${chalk.cyan(`http://localhost:${PROXY_PORT}/v1`)}`,
      `  API Key  : ${chalk.cyan(localApiKey)}`,
      `  Model    : ${chalk.cyan('deepseek-chat')}`,
      '',
      chalk.bold('Dashboard'),
      `  Laptop   : ${chalk.cyan(`http://localhost:${DASHBOARD_PORT}`)}`,
      `  Phone    : ${chalk.cyan(`http://${localIp}:${DASHBOARD_PORT}`)}`,
    ].join('\n'),
    'Connection details',
  );

  p.note(
    [
      chalk.bold('Cline / Cursor'),
      '  Provider : OpenAI Compatible',
      `  Base URL : http://localhost:${PROXY_PORT}/v1`,
      `  API Key  : ${localApiKey}`,
      `  Model    : deepseek-chat`,
      '',
      chalk.bold('Aider'),
      `  export OPENAI_API_BASE=http://localhost:${PROXY_PORT}/v1`,
      `  export OPENAI_API_KEY=${localApiKey}`,
      '  aider --model openai/deepseek-chat',
    ].join('\n'),
    'Client setup',
  );

  p.outro(`${chalk.green('✓')} Setup complete! Start the runtime with: ${chalk.bold('npm run dev')}`);
}

function estimatedSessions(budgetUsd: number): number {
  // 30k input cache-miss + 8k output at DeepSeek V3 pricing
  const perSession = (30_000 * 0.27 / 1_000_000) + (8_000 * 1.10 / 1_000_000);
  return Math.floor(budgetUsd / perSession);
}

run().catch(err => {
  console.error(chalk.red('Setup failed:'), err.message);
  process.exit(1);
});
