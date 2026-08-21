import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';

// Each test gets its own $HOME so Whalecap's old ~/.whalecap/ledger.db and
// Cappy's ~/.cappy/ledger.db never collide with each other or the real ones.
// Both migrate.ts and cappy's db/ledger.ts compute their db paths from
// os.homedir() once, at module load — so switching $HOME requires busting
// the require cache for both before re-requiring them.
function freshHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'whalecap-migrate-test-'));
}

function loadFreshModules(home: string) {
  process.env['HOME'] = home;
  for (const key of Object.keys(require.cache)) {
    if (key.includes(`${path.sep}cappy${path.sep}`) || key.includes(`${path.sep}migrate.`)) {
      delete require.cache[key];
    }
  }
  const cappy = require('cappy');
  const { migrateToCappyIfNeeded } = require('../migrate');
  return { cappy, migrateToCappyIfNeeded };
}

const OLD_SCHEMA = `
CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE windows (
  id INTEGER PRIMARY KEY AUTOINCREMENT, window_index INTEGER NOT NULL UNIQUE,
  start_time INTEGER NOT NULL, end_time INTEGER NOT NULL,
  allocation_microdollars REAL NOT NULL, used_microdollars REAL NOT NULL DEFAULT 0,
  rollover_before REAL NOT NULL DEFAULT 0, rollover_after REAL NOT NULL DEFAULT 0
);
CREATE TABLE requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp INTEGER NOT NULL, model TEXT NOT NULL,
  estimated_cost REAL NOT NULL, actual_cost REAL NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_hit_tokens INTEGER NOT NULL DEFAULT 0, cache_miss_tokens INTEGER NOT NULL DEFAULT 0,
  compression_applied INTEGER NOT NULL DEFAULT 0, compression_ratio REAL NOT NULL DEFAULT 1.0,
  window_id INTEGER NOT NULL, balance_before REAL NOT NULL, balance_after REAL NOT NULL,
  catastrophic_cap_triggered INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, revoked_at INTEGER
);
`;

function createOldDb(
  home: string,
  config: Record<string, string>,
  windows: Record<string, unknown>[] = [],
  requests: Record<string, unknown>[] = [],
  devices: Record<string, unknown>[] = [],
): void {
  const dir = path.join(home, '.whalecap');
  fs.mkdirSync(dir, { recursive: true });
  const db = new Database(path.join(dir, 'ledger.db'));
  db.exec(OLD_SCHEMA);

  const insertConfig = db.prepare('INSERT INTO config (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(config)) insertConfig.run(k, v);

  const insertWindow = db.prepare(`
    INSERT INTO windows (window_index, start_time, end_time, allocation_microdollars, used_microdollars, rollover_before, rollover_after)
    VALUES (@window_index, @start_time, @end_time, @allocation_microdollars, @used_microdollars, @rollover_before, @rollover_after)
  `);
  for (const w of windows) insertWindow.run(w);

  const insertRequest = db.prepare(`
    INSERT INTO requests (
      timestamp, model, estimated_cost, actual_cost, input_tokens, output_tokens,
      cache_hit_tokens, cache_miss_tokens, compression_applied, compression_ratio,
      window_id, balance_before, balance_after, catastrophic_cap_triggered
    ) VALUES (
      @timestamp, @model, @estimated_cost, @actual_cost, @input_tokens, @output_tokens,
      @cache_hit_tokens, @cache_miss_tokens, @compression_applied, @compression_ratio,
      @window_id, @balance_before, @balance_after, @catastrophic_cap_triggered
    )
  `);
  for (const r of requests) insertRequest.run(r);

  const insertDevice = db.prepare(`
    INSERT INTO devices (name, token_hash, created_at, last_seen_at, revoked_at)
    VALUES (@name, @token_hash, @created_at, @last_seen_at, @revoked_at)
  `);
  for (const d of devices) insertDevice.run(d);

  db.close();
}

test('migrateToCappyIfNeeded: no old db at all -> no-op, cappy stays unconfigured', () => {
  const home = freshHome();
  const { cappy, migrateToCappyIfNeeded } = loadFreshModules(home);
  migrateToCappyIfNeeded();
  assert.equal(cappy.getConfig(), null);
});

test('migrateToCappyIfNeeded: old db exists but was never configured -> no-op', () => {
  const home = freshHome();
  createOldDb(home, {}); // table exists, empty — matches an old db created but setup never completed
  const { cappy, migrateToCappyIfNeeded } = loadFreshModules(home);
  migrateToCappyIfNeeded();
  assert.equal(cappy.getConfig(), null);
});

test('migrateToCappyIfNeeded: migrates config, windows, requests, and devices', () => {
  const home = freshHome();
  const installEpoch = Date.now() - 86_400_000;
  createOldDb(
    home,
    {
      deepseek_api_key: 'sk-old-key',
      monthly_budget_microdollars: '20000000',
      window_size_hours: '5',
      default_model: 'deepseek-v4-pro',
      session_input_tokens: '30000',
      session_output_tokens: '8000',
      local_api_key: 'sk-ag-existing',
      install_epoch: String(installEpoch),
    },
    [
      { window_index: 0, start_time: installEpoch, end_time: installEpoch + 18_000_000, allocation_microdollars: 500_000, used_microdollars: 120_000, rollover_before: 0, rollover_after: 0 },
    ],
    [
      { timestamp: Date.now(), model: 'deepseek-v4-pro', estimated_cost: 1000, actual_cost: 900, input_tokens: 1000, output_tokens: 200, cache_hit_tokens: 0, cache_miss_tokens: 1000, compression_applied: 0, compression_ratio: 1, window_id: 1, balance_before: 500_000, balance_after: 499_100, catastrophic_cap_triggered: 0 },
    ],
    [
      { name: 'My Phone', token_hash: 'abc123', created_at: Date.now(), last_seen_at: Date.now(), revoked_at: null },
    ],
  );

  const { cappy, migrateToCappyIfNeeded } = loadFreshModules(home);
  migrateToCappyIfNeeded();

  const config = cappy.getConfig();
  assert.ok(config, 'expected config to be migrated');
  assert.equal(config.provider, 'deepseek');
  assert.equal(config.api_key, 'sk-old-key');
  assert.equal(config.local_api_key, 'sk-ag-existing');
  assert.equal(config.install_epoch, installEpoch, 'install_epoch must be preserved exactly for window-index continuity');
  assert.equal(config.monthly_budget_microdollars, 20_000_000);

  const db = cappy.getDb();
  const windows = db.prepare('SELECT * FROM windows').all() as any[];
  assert.equal(windows.length, 1);
  assert.equal(windows[0].used_microdollars, 120_000);

  const requests = db.prepare('SELECT * FROM requests').all() as any[];
  assert.equal(requests.length, 1);
  assert.equal(requests[0].provider, 'deepseek');
  assert.equal(requests[0].window_id, windows[0].id);

  const devices = db.prepare('SELECT * FROM devices').all() as any[];
  assert.equal(devices.length, 1);
  assert.equal(devices[0].token_hash, 'abc123');

  assert.ok(fs.existsSync(path.join(home, '.whalecap', 'ledger.db.pre-cappy-backup')), 'old db should be backed up, not deleted');
});

test('migrateToCappyIfNeeded: idempotent — a second call does not duplicate rows or throw', () => {
  const home = freshHome();
  createOldDb(home, { deepseek_api_key: 'sk-old-key', install_epoch: String(Date.now()), local_api_key: 'sk-ag-x' });
  const { cappy, migrateToCappyIfNeeded } = loadFreshModules(home);

  migrateToCappyIfNeeded();
  const configAfterFirst = cappy.getConfig();
  migrateToCappyIfNeeded(); // cappy is now configured — should be a pure no-op
  const configAfterSecond = cappy.getConfig();

  assert.deepEqual(configAfterFirst, configAfterSecond);
});

test('migrateToCappyIfNeeded: never overwrites an already-configured Cappy install', () => {
  const home = freshHome();
  createOldDb(home, { deepseek_api_key: 'sk-old-key', install_epoch: String(Date.now()), local_api_key: 'sk-ag-x' });
  const { cappy, migrateToCappyIfNeeded } = loadFreshModules(home);

  cappy.getDb();
  cappy.setConfig('provider', 'openai');
  cappy.setConfig('api_key', 'sk-independent-openai-key');
  cappy.setConfig('install_epoch', Date.now());

  migrateToCappyIfNeeded();

  assert.equal(cappy.getConfig()?.provider, 'openai');
  assert.equal(cappy.getConfig()?.api_key, 'sk-independent-openai-key');
});
