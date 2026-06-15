import { startProxyServer } from './proxy/server';
import { startDashboardServer } from './dashboard/server';
import chalk from 'chalk';
import { getConfig } from './db/ledger';

async function main(): Promise<void> {
  console.log(chalk.bold('\n  AI Governor'));
  console.log(chalk.dim('  DeepSeek pacing runtime\n'));

  const config = getConfig();
  if (!config) {
    console.log(chalk.yellow('  Not configured. Run setup first:'));
    console.log(chalk.cyan('  npm run setup\n'));
    process.exit(1);
  }

  console.log(chalk.dim(`  Budget : $${(config.monthly_budget_microdollars / 1_000_000).toFixed(2)}/month`));
  console.log(chalk.dim(`  Windows: ${config.window_size_hours}h each`));
  console.log(chalk.dim(`  Model  : ${config.default_model}\n`));

  await Promise.all([
    startProxyServer(),
    startDashboardServer(),
  ]);

  console.log(chalk.green('\n  Runtime started.\n'));
  console.log(chalk.dim('  API key for clients:'));
  console.log(chalk.cyan(`  ${config.local_api_key}\n`));
}

main().catch(err => {
  console.error(chalk.red('Fatal error:'), err.message);
  process.exit(1);
});
