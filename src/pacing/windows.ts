import {
  getConfig,
  getWindowByIndex,
  getWindowById,
  insertWindow,
  addWindowUsage,
  setWindowRolloverAfter,
} from '../db/ledger';
import type { Config, WindowRow } from '../types';

export interface WindowState {
  window:       WindowRow;
  available:    number;   // microdollars spendable right now
  nextRefillAt: number;   // unix ms when current window ends / next opens
}

// ── Pure helpers (no DB) ─────────────────────────────────────────────────────

export function windowSizeMs(config: Config): number {
  return config.window_size_hours * 3_600_000;
}

export function currentWindowIndex(config: Config, now = Date.now()): number {
  return Math.floor((now - config.install_epoch) / windowSizeMs(config));
}

export function windowBoundaries(config: Config, idx: number): [start: number, end: number] {
  const sizeMs = windowSizeMs(config);
  return [
    config.install_epoch + idx * sizeMs,
    config.install_epoch + (idx + 1) * sizeMs,
  ];
}

export function perWindowAllocation(config: Config): number {
  const windowsPerMonth = (30 * 24) / config.window_size_hours;
  return config.monthly_budget_microdollars / windowsPerMonth;
}

export function availableMicrodollars(win: WindowRow): number {
  return win.allocation_microdollars + win.rollover_before - win.used_microdollars;
}

export function catastrophicCap(win: WindowRow): number {
  return Math.min(3 * win.allocation_microdollars, 1_000_000); // max $1
}

// ── DB-backed operations ─────────────────────────────────────────────────────

export function getCurrentWindow(): WindowState | null {
  const config = getConfig();
  if (!config?.deepseek_api_key) return null;

  const now = Date.now();
  const idx  = currentWindowIndex(config, now);
  const [start, end] = windowBoundaries(config, idx);
  const allocation = perWindowAllocation(config);

  // Inherit leftover balance from previous window.
  // Compute directly from usage rather than relying on rollover_after being written,
  // since windows aren't explicitly "closed" — they just expire.
  const prev = getWindowByIndex(idx - 1);
  const rollover = prev
    ? Math.max(0, prev.allocation_microdollars + prev.rollover_before - prev.used_microdollars)
    : 0;

  let win = getWindowByIndex(idx);
  if (!win) {
    win = insertWindow(idx, start, end, allocation, rollover);
  }

  return { window: win, available: availableMicrodollars(win), nextRefillAt: end };
}

export function deductUsage(windowId: number, costMicrodollars: number): void {
  addWindowUsage(windowId, costMicrodollars);
}

// Call this after a window's requests are done to lock in the rollover balance.
// In practice this is called lazily when a new window is first created.
export function closeWindow(windowId: number): void {
  const win = getWindowById(windowId);
  if (!win) return;
  const leftover = Math.max(0, availableMicrodollars(win));
  setWindowRolloverAfter(windowId, leftover);
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.ceil(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
