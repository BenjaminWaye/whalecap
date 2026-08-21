// One-time migration for existing Whalecap installs: Whalecap used to run its
// own copy of the pacing/proxy/dashboard/db code (DeepSeek-only, schema keyed
// on `deepseek_api_key`). It now delegates that entirely to Cappy — the
// generalized version of the same idea — configured to just the 'deepseek'
// provider. This carries an existing user's budget/window state and spend
// history over to Cappy's database rather than silently resetting them.
import path from 'path';
import os from 'os';
import fs from 'fs';
import Database from 'better-sqlite3';
import { getDb, getConfig, setConfig } from 'cappy';

const OLD_DB_PATH = path.join(os.homedir(), '.whalecap', 'ledger.db');

interface OldWindowRow {
  id: number;
  window_index: number;
  start_time: number;
  end_time: number;
  allocation_microdollars: number;
  used_microdollars: number;
  rollover_before: number;
  rollover_after: number;
}

interface OldRequestRow {
  timestamp: number;
  model: string;
  estimated_cost: number;
  actual_cost: number;
  input_tokens: number;
  output_tokens: number;
  cache_hit_tokens: number;
  cache_miss_tokens: number;
  compression_applied: number;
  compression_ratio: number;
  window_id: number;
  balance_before: number;
  balance_after: number;
  catastrophic_cap_triggered: number;
}

interface OldDeviceRow {
  name: string;
  token_hash: string;
  created_at: number;
  last_seen_at: number;
  revoked_at: number | null;
}

export function migrateToCappyIfNeeded(): void {
  if (!fs.existsSync(OLD_DB_PATH)) return; // fresh install, nothing to carry over

  // Idempotent: never touch an already-configured Cappy install — either this
  // migration already ran, or the user configured Cappy directly.
  if (getConfig()) return;

  let oldDb: Database.Database;
  try {
    oldDb = new Database(OLD_DB_PATH, { readonly: true, fileMustExist: true });
  } catch {
    return; // unreadable/corrupt old db — nothing safe to do; let setup run fresh
  }

  try {
    const configRows = oldDb.prepare('SELECT key, value FROM config').all() as { key: string; value: string }[];
    const old = Object.fromEntries(configRows.map(r => [r.key, r.value]));
    if (!old['deepseek_api_key'] || !old['install_epoch']) return; // old db exists but was never configured

    console.log('  Migrating existing Whalecap data to Cappy...');

    // ── Config ────────────────────────────────────────────────────────────
    // install_epoch is preserved exactly — window/week index math is derived
    // from it, so changing it would misalign or duplicate the current window.
    // local_api_key is preserved so an existing opencode.json config keeps working.
    setConfig('provider', 'deepseek');
    setConfig('api_key', old['deepseek_api_key']);
    setConfig('monthly_budget_microdollars', old['monthly_budget_microdollars'] ?? '10000000');
    setConfig('window_size_hours', old['window_size_hours'] ?? '5');
    setConfig('default_model', old['default_model'] ?? 'deepseek-v4-pro');
    setConfig('session_input_tokens', old['session_input_tokens'] ?? '30000');
    setConfig('session_output_tokens', old['session_output_tokens'] ?? '8000');
    setConfig('local_api_key', old['local_api_key'] ?? '');
    setConfig('install_epoch', old['install_epoch']);

    const db = getDb();

    // ── Windows (in-progress budget state) ─────────────────────────────────
    const oldWindows = oldDb.prepare('SELECT * FROM windows').all() as OldWindowRow[];
    const insertWindow = db.prepare(`
      INSERT OR IGNORE INTO windows
        (window_index, start_time, end_time, allocation_microdollars, used_microdollars, rollover_before, rollover_after)
      VALUES (@window_index, @start_time, @end_time, @allocation_microdollars, @used_microdollars, @rollover_before, @rollover_after)
    `);
    const getNewWindowId = db.prepare('SELECT id FROM windows WHERE window_index = ?');
    const windowIdMap = new Map<number, number>(); // old window.id -> new window id, for requests.window_id remap
    for (const w of oldWindows) {
      insertWindow.run(w);
      const newRow = getNewWindowId.get(w.window_index) as { id: number };
      windowIdMap.set(w.id, newRow.id);
    }

    // ── Requests (spend history) ───────────────────────────────────────────
    const oldRequests = oldDb.prepare('SELECT * FROM requests').all() as (OldRequestRow & { window_id: number })[];
    const insertRequest = db.prepare(`
      INSERT INTO requests (
        timestamp, provider, model, estimated_cost, actual_cost,
        input_tokens, output_tokens, cache_hit_tokens, cache_miss_tokens,
        compression_applied, compression_ratio,
        window_id, balance_before, balance_after, catastrophic_cap_triggered
      ) VALUES (
        @timestamp, 'deepseek', @model, @estimated_cost, @actual_cost,
        @input_tokens, @output_tokens, @cache_hit_tokens, @cache_miss_tokens,
        @compression_applied, @compression_ratio,
        @window_id, @balance_before, @balance_after, @catastrophic_cap_triggered
      )
    `);
    let migratedRequests = 0;
    for (const r of oldRequests) {
      const mappedWindowId = windowIdMap.get(r.window_id);
      if (mappedWindowId === undefined) continue; // orphaned row (shouldn't happen) — skip rather than guess
      insertRequest.run({ ...r, window_id: mappedWindowId });
      migratedRequests++;
    }

    // ── Devices (paired phones) ─────────────────────────────────────────────
    const oldDevices = oldDb.prepare('SELECT * FROM devices').all() as OldDeviceRow[];
    const insertDevice = db.prepare(`
      INSERT INTO devices (name, token_hash, created_at, last_seen_at, revoked_at)
      VALUES (@name, @token_hash, @created_at, @last_seen_at, @revoked_at)
    `);
    for (const d of oldDevices) {
      try { insertDevice.run(d); } catch { /* duplicate token_hash — skip */ }
    }

    console.log(`  Migrated ${oldWindows.length} window(s), ${migratedRequests} request(s), ${oldDevices.length} device(s).`);

    // Keep the old db as a backup rather than deleting it — cheap insurance,
    // and lets a user roll back to the pre-Cappy version of Whalecap if needed.
    const backupPath = `${OLD_DB_PATH}.pre-cappy-backup`;
    if (!fs.existsSync(backupPath)) fs.copyFileSync(OLD_DB_PATH, backupPath);
  } finally {
    oldDb.close();
  }
}
