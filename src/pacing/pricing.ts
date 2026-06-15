// DeepSeek pricing in USD per token.
// Version: 2025-06 — update this table when DeepSeek changes pricing.
// Source: api-docs.deepseek.com/quick_start/pricing
export const MODELS: Record<string, { input_hit: number; input_miss: number; output: number }> = {
  'deepseek-chat': {
    input_hit:  0.07  / 1_000_000,   // $0.07 / 1M cache-hit input tokens
    input_miss: 0.27  / 1_000_000,   // $0.27 / 1M cache-miss input tokens
    output:     1.10  / 1_000_000,   // $1.10 / 1M output tokens
  },
};

export const DEFAULT_MODEL = 'deepseek-chat';

// Conservative estimate: 4 chars per token works well for mixed code/prose.
export const CHARS_PER_TOKEN = 4;

export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function costMicrodollars(
  inputTokens: number,
  outputTokens: number,
  cacheHitTokens: number,
  model = DEFAULT_MODEL,
): number {
  const p = MODELS[model] ?? MODELS[DEFAULT_MODEL]!;
  const cacheMiss = Math.max(0, inputTokens - cacheHitTokens);
  const usd = cacheHitTokens * p.input_hit + cacheMiss * p.input_miss + outputTokens * p.output;
  return usd * 1_000_000; // → microdollars
}

export function estimatedSessions(
  remainingMicrodollars: number,
  sessionInputTokens: number,
  sessionOutputTokens: number,
  model = DEFAULT_MODEL,
): number {
  const perSession = costMicrodollars(sessionInputTokens, sessionOutputTokens, 0, model);
  if (perSession <= 0) return 0;
  return Math.floor(remainingMicrodollars / perSession);
}

export function formatMicrodollars(microdollars: number): string {
  return `$${(microdollars / 1_000_000).toFixed(4)}`;
}

export function formatUsd(microdollars: number): string {
  return `$${(microdollars / 1_000_000).toFixed(2)}`;
}
