import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { listServices, registerService, unregisterService, getService } from '../registry';

function tempConfigPath(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'remote-runner-test-')), 'services.json');
}

test('listServices: empty when no file exists', () => {
  const p = tempConfigPath();
  assert.deepEqual(listServices(p), []);
});

test('registerService: round-trips through disk', () => {
  const p = tempConfigPath();
  registerService({ name: 'dashboard', port: 3080, description: 'spend dashboard' }, p);
  const services = listServices(p);
  assert.equal(services.length, 1);
  assert.equal(services[0]!.name, 'dashboard');
  assert.equal(services[0]!.port, 3080);
});

test('registerService: upserts by name instead of duplicating', () => {
  const p = tempConfigPath();
  registerService({ name: 'proxy', port: 4000 }, p);
  registerService({ name: 'proxy', port: 4001 }, p);
  const services = listServices(p);
  assert.equal(services.length, 1);
  assert.equal(services[0]!.port, 4001);
});

test('getService: finds a registered service by name', () => {
  const p = tempConfigPath();
  registerService({ name: 'opencode', port: 7878 }, p);
  const found = getService('opencode', p);
  assert.equal(found?.port, 7878);
});

test('getService: undefined for unknown name', () => {
  const p = tempConfigPath();
  assert.equal(getService('nope', p), undefined);
});

test('unregisterService: removes a registered service, returns true', () => {
  const p = tempConfigPath();
  registerService({ name: 'proxy', port: 4000 }, p);
  const removed = unregisterService('proxy', p);
  assert.equal(removed, true);
  assert.deepEqual(listServices(p), []);
});

test('unregisterService: returns false for a name that was never registered', () => {
  const p = tempConfigPath();
  const removed = unregisterService('ghost', p);
  assert.equal(removed, false);
});

test('registerService: multiple distinct services coexist', () => {
  const p = tempConfigPath();
  registerService({ name: 'a', port: 1 }, p);
  registerService({ name: 'b', port: 2 }, p);
  const names = listServices(p).map(s => s.name).sort();
  assert.deepEqual(names, ['a', 'b']);
});
