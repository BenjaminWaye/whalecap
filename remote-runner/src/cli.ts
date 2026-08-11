import chalk from 'chalk';
import { listServices, registerService, unregisterService } from './registry';
import { getLocalIp, waitForHttp } from './network';
import { tailscaleAvailable, getTailscaleIp } from './tailscale';
import type { ServiceDef } from './types';

function usage(): void {
  console.log(`
  remote-runner — expose local services over Tailscale

  Usage:
    remote-runner add <name> --port <port> [--host <host>] [--health <path>] [--description <text>]
    remote-runner remove <name>
    remote-runner list
    remote-runner up       Wait for each registered service to come up, print reachable URLs
    remote-runner status   Snapshot current reachability, don't wait
`);
}

function parseFlags(args: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('--')) {
      flags[a.slice(2)] = args[i + 1] ?? '';
      i++;
    }
  }
  return flags;
}

async function printReachability(services: ServiceDef[], waitMs: number): Promise<void> {
  const localIp = getLocalIp();
  const tsAvailable = tailscaleAvailable();
  const tsIp = tsAvailable ? getTailscaleIp() : null;

  if (!tsAvailable) {
    console.log(chalk.yellow('  Tailscale not detected — install it for away-from-home access: https://tailscale.com/download'));
  } else if (!tsIp) {
    console.log(chalk.yellow('  Tailscale installed but not connected — sign in, then re-run.'));
  }

  for (const s of services) {
    const url = `http://localhost:${s.port}${s.healthPath ?? ''}`;
    const reachable = await waitForHttp(url, waitMs);
    console.log(`\n  ${chalk.bold(s.name)}  ${reachable ? chalk.green('● up') : chalk.red('● not reachable')}`);
    console.log(`    ${chalk.cyan(`http://localhost:${s.port}`)}`);
    console.log(`    ${chalk.cyan(`http://${localIp}:${s.port}`)}  (same Wi-Fi)`);
    if (tsIp) console.log(`    ${chalk.cyan(`http://${tsIp}:${s.port}`)}  (away from home, via Tailscale)`);
  }
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);

  if (cmd === 'add') {
    const name = rest[0];
    const flags = parseFlags(rest.slice(1));
    if (!name || !flags.port) { usage(); process.exit(1); }
    const def: ServiceDef = {
      name,
      port: parseInt(flags.port, 10),
      ...(flags.host ? { host: flags.host } : {}),
      ...(flags.health ? { healthPath: flags.health } : {}),
      ...(flags.description ? { description: flags.description } : {}),
    };
    registerService(def);
    console.log(chalk.green(`✓ Registered "${name}" on port ${def.port}`));
    return;
  }

  if (cmd === 'remove') {
    const name = rest[0];
    if (!name) { usage(); process.exit(1); }
    const removed = unregisterService(name);
    console.log(removed ? chalk.green(`✓ Removed "${name}"`) : chalk.yellow(`"${name}" was not registered`));
    return;
  }

  if (cmd === 'list') {
    const services = listServices();
    if (services.length === 0) { console.log(chalk.dim('No services registered. Use "remote-runner add" first.')); return; }
    for (const s of services) {
      console.log(`  ${chalk.bold(s.name)}  :${s.port}${s.description ? chalk.dim('  — ' + s.description) : ''}`);
    }
    return;
  }

  if (cmd === 'up' || cmd === 'status') {
    const services = listServices();
    if (services.length === 0) { console.log(chalk.dim('No services registered. Use "remote-runner add" first.')); return; }
    await printReachability(services, cmd === 'up' ? 30_000 : 3_000);
    return;
  }

  usage();
  process.exit(cmd ? 1 : 0);
}

main().catch(err => {
  console.error(chalk.red('remote-runner failed:'), err.message);
  process.exit(1);
});
