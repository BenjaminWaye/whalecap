import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tailscaleAvailable, getTailscaleIp, brewAvailable, installTailscaleViaBrew, waitForTailscaleIp } from '../tailscale';

function stubExec(responses: Record<string, string | Error>): (cmd: string) => string {
  return (cmd: string) => {
    for (const [prefix, result] of Object.entries(responses)) {
      if (cmd.startsWith(prefix)) {
        if (result instanceof Error) throw result;
        return result;
      }
    }
    throw new Error(`no stub for command: ${cmd}`);
  };
}

test('tailscaleAvailable: true when the CLI responds', () => {
  const exec = stubExec({ 'tailscale version': '1.2.3\n' });
  assert.equal(tailscaleAvailable(exec), true);
});

test('tailscaleAvailable: false when the CLI is missing', () => {
  const exec = stubExec({ 'tailscale version': new Error('command not found') });
  assert.equal(tailscaleAvailable(exec), false);
});

test('getTailscaleIp: parses the IPv4 address out of CLI output', () => {
  const exec = stubExec({ 'tailscale ip -4': '100.64.1.2\n' });
  assert.equal(getTailscaleIp(exec), '100.64.1.2');
});

test('getTailscaleIp: null when output has no IPv4-looking token', () => {
  const exec = stubExec({ 'tailscale ip -4': 'no address assigned\n' });
  assert.equal(getTailscaleIp(exec), null);
});

test('getTailscaleIp: null when the command fails (not logged in)', () => {
  const exec = stubExec({ 'tailscale ip -4': new Error('not logged in') });
  assert.equal(getTailscaleIp(exec), null);
});

test('brewAvailable: true/false mirrors `which brew` success', () => {
  assert.equal(brewAvailable(stubExec({ 'which brew': '/opt/homebrew/bin/brew\n' })), true);
  assert.equal(brewAvailable(stubExec({ 'which brew': new Error('not found') })), false);
});

test('installTailscaleViaBrew: true when brew install succeeds', () => {
  const exec = stubExec({ 'brew install --cask tailscale': '' });
  assert.equal(installTailscaleViaBrew(exec), true);
});

test('installTailscaleViaBrew: false when brew install fails', () => {
  const exec = stubExec({ 'brew install --cask tailscale': new Error('install failed') });
  assert.equal(installTailscaleViaBrew(exec), false);
});

test('waitForTailscaleIp: resolves immediately once an IP is available', async () => {
  const exec = stubExec({ 'tailscale ip -4': '100.64.1.2\n' });
  const ip = await waitForTailscaleIp(5_000, exec);
  assert.equal(ip, '100.64.1.2');
});

test('waitForTailscaleIp: resolves null after timing out with no IP', async () => {
  const exec = stubExec({ 'tailscale ip -4': new Error('not logged in') });
  const ip = await waitForTailscaleIp(50, exec);
  assert.equal(ip, null);
});
