import { execSync, exec } from 'child_process';

// Lifted from Whalecap's src/installer/index.ts (tailscaleAvailable,
// installTailscaleViaBrew, getTailscaleIp, waitForTailscaleIp, openTailscale) —
// generalized only by making the shell-exec call injectable, so tests can stub
// tailscale CLI output without a real daemon/install.

export type ExecFn = (cmd: string) => string;

const defaultExec: ExecFn = (cmd) => execSync(cmd, { stdio: 'pipe' }).toString();

export function tailscaleAvailable(execFn: ExecFn = defaultExec): boolean {
  try { execFn('tailscale version'); return true; }
  catch { return false; }
}

export function getTailscaleIp(execFn: ExecFn = defaultExec): string | null {
  try {
    const out = execFn('tailscale ip -4').trim();
    const ip = out.split(/\s+/).find(v => /^\d+\.\d+\.\d+\.\d+$/.test(v));
    return ip ?? null;
  } catch { return null; }
}

export function brewAvailable(execFn: ExecFn = defaultExec): boolean {
  try { execFn('which brew'); return true; }
  catch { return false; }
}

export function openTailscale(): void {
  if (process.platform === 'darwin') {
    try { exec('open -a Tailscale'); } catch { /* optional */ }
  }
}

export function installTailscaleViaBrew(execFn: ExecFn = defaultExec): boolean {
  try {
    execFn('brew install --cask tailscale');
    openTailscale();
    return true;
  } catch {
    return false;
  }
}

export async function waitForTailscaleIp(timeoutMs = 120_000, execFn: ExecFn = defaultExec): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ip = getTailscaleIp(execFn);
    if (ip) return ip;
    await new Promise(r => setTimeout(r, 3_000));
  }
  return null;
}
