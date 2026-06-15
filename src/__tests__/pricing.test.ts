import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costMicrodollars, estimatedSessions, estimateTokens, formatUsd } from '../pacing/pricing';

// ── Token estimation ─────────────────────────────────────────────────────────

test('estimateTokens: empty string', () => {
  assert.equal(estimateTokens(''), 0);
});

test('estimateTokens: null/undefined', () => {
  assert.equal(estimateTokens(null), 0);
  assert.equal(estimateTokens(undefined), 0);
});

test('estimateTokens: 4 chars per token', () => {
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2); // ceil(5/4) = 2
  assert.equal(estimateTokens('a'.repeat(400)), 100);
});

// ── Cost calculation ─────────────────────────────────────────────────────────

test('costMicrodollars: zero tokens = zero cost', () => {
  assert.equal(costMicrodollars(0, 0, 0), 0);
});

test('costMicrodollars: cache-miss input pricing', () => {
  // 1M cache-miss input tokens at $0.27/1M = $0.27 = 270,000 microdollars
  const cost = costMicrodollars(1_000_000, 0, 0);
  assert.ok(Math.abs(cost - 270_000) < 1, `expected ~270000, got ${cost}`);
});

test('costMicrodollars: output pricing', () => {
  // 1M output tokens at $1.10/1M = $1.10 = 1,100,000 microdollars
  const cost = costMicrodollars(0, 1_000_000, 0);
  assert.ok(Math.abs(cost - 1_100_000) < 1, `expected ~1100000, got ${cost}`);
});

test('costMicrodollars: cache-hit input is cheaper than cache-miss', () => {
  const hitCost  = costMicrodollars(100_000, 0, 100_000); // all cache hit
  const missCost = costMicrodollars(100_000, 0, 0);       // all cache miss
  assert.ok(hitCost < missCost, 'cache hit should cost less than cache miss');
  // hit: 100k * $0.07/1M = $0.007 = 7,000 microdollars
  assert.ok(Math.abs(hitCost - 7_000) < 1, `expected ~7000, got ${hitCost}`);
  // miss: 100k * $0.27/1M = $0.027 = 27,000 microdollars
  assert.ok(Math.abs(missCost - 27_000) < 1, `expected ~27000, got ${missCost}`);
});

test('costMicrodollars: typical coding session (30k in, 8k out, 0 cache)', () => {
  // 30k * $0.27/1M + 8k * $1.10/1M
  // = $0.0081 + $0.0088 = $0.0169 = 16,900 microdollars
  const cost = costMicrodollars(30_000, 8_000, 0);
  assert.ok(Math.abs(cost - 16_900) < 1, `expected ~16900, got ${cost}`);
});

test('costMicrodollars: partial cache hit', () => {
  // 30k input, 20k cache hit → 10k miss
  // 20k * $0.07/1M + 10k * $0.27/1M + 8k * $1.10/1M
  // = $0.0014 + $0.0027 + $0.0088 = $0.0129 = 12,900 microdollars
  const cost = costMicrodollars(30_000, 8_000, 20_000);
  assert.ok(Math.abs(cost - 12_900) < 1, `expected ~12900, got ${cost}`);
});

// ── Sessions estimate ────────────────────────────────────────────────────────

test('estimatedSessions: $10 budget', () => {
  // ~16,900 microdollars/session → floor(10,000,000 / 16,900) ≈ 591
  const sessions = estimatedSessions(10_000_000, 30_000, 8_000);
  assert.ok(sessions > 500 && sessions < 700, `expected ~591, got ${sessions}`);
});

test('estimatedSessions: zero budget = zero sessions', () => {
  assert.equal(estimatedSessions(0, 30_000, 8_000), 0);
});

// ── Formatting ───────────────────────────────────────────────────────────────

test('formatUsd: converts microdollars to dollar string', () => {
  assert.equal(formatUsd(10_000_000), '$10.00');
  assert.equal(formatUsd(16_900), '$0.02');
  assert.equal(formatUsd(0), '$0.00');
});
