import { estimateTokens, CHARS_PER_TOKEN } from '../pacing/pricing';
import type { Message } from '../types';

const TRIGGER_TOKENS = 32_000;
const TARGET_TOKENS  = 30_000;

export interface CompressionResult {
  messages:       Message[];
  originalTokens: number;
  finalTokens:    number;
  applied:        boolean;
}

function messageTokens(m: Message): number {
  return 4 + estimateTokens(m.content); // 4 tokens overhead per role
}

export function totalInputTokens(messages: Message[]): number {
  return messages.reduce((s, m) => s + messageTokens(m), 0);
}

// Build the set of indices that must never be trimmed.
function protectedSet(messages: Message[]): Set<number> {
  const s = new Set<number>();
  let lastUser = -1, lastAssistant = -1, lastTool = -1;
  messages.forEach((m, i) => {
    if (m.role === 'system')    s.add(i);
    if (m.role === 'user')      lastUser      = i;
    if (m.role === 'assistant') lastAssistant = i;
    if (m.role === 'tool')      lastTool      = i;
  });
  if (lastUser >= 0)      s.add(lastUser);
  if (lastAssistant >= 0) s.add(lastAssistant);
  if (lastTool >= 0)      s.add(lastTool);
  return s;
}

// Remove oldest matching messages (front-to-back) until target is reached.
function trimOldest(
  messages: Message[],
  protect: Set<number>,
  target: number,
  match: (m: Message) => boolean,
): Message[] {
  const out = [...messages];
  for (let i = 0; i < out.length && totalInputTokens(out) > target; i++) {
    if (!protect.has(i) && match(out[i]!)) {
      out.splice(i, 1);
      i--;
    }
  }
  return out;
}

// Collapse consecutive identical assistant-content prefixes (repeated file reads).
function deduplicateAssistant(messages: Message[], protect: Set<number>): Message[] {
  const seen = new Set<string>();
  return messages.filter((m, i) => {
    if (protect.has(i) || m.role !== 'assistant' || !m.content) return true;
    const key = m.content.slice(0, 150);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Hard-cap individual messages that are huge (terminal logs, etc.)
function capLargeMessages(messages: Message[], protect: Set<number>, maxTokens: number): Message[] {
  const maxChars = maxTokens * CHARS_PER_TOKEN;
  return messages.map((m, i) => {
    if (protect.has(i) || !m.content || m.content.length <= maxChars) return m;
    return { ...m, content: m.content.slice(0, maxChars) + '\n[…truncated for context efficiency]' };
  });
}

export function compress(messages: Message[]): CompressionResult {
  const originalTokens = totalInputTokens(messages);
  if (originalTokens <= TRIGGER_TOKENS) {
    return { messages, originalTokens, finalTokens: originalTokens, applied: false };
  }

  const protect = protectedSet(messages);
  let out = [...messages];

  // Pass 1 — oldest tool outputs
  out = trimOldest(out, protect, TARGET_TOKENS, m => m.role === 'tool');
  if (totalInputTokens(out) <= TARGET_TOKENS) return done(out, originalTokens);

  // Pass 2 — duplicate assistant content (repeated file reads)
  out = deduplicateAssistant(out, protect);
  if (totalInputTokens(out) <= TARGET_TOKENS) return done(out, originalTokens);

  // Pass 3 — cap very large messages (logs / terminal output)
  out = capLargeMessages(out, protect, 2_000);
  if (totalInputTokens(out) <= TARGET_TOKENS) return done(out, originalTokens);

  // Pass 4 — oldest assistant messages
  out = trimOldest(out, protect, TARGET_TOKENS, m => m.role === 'assistant');
  if (totalInputTokens(out) <= TARGET_TOKENS) return done(out, originalTokens);

  // Pass 5 — oldest user messages
  out = trimOldest(out, protect, TARGET_TOKENS, m => m.role === 'user');

  return done(out, originalTokens);
}

function done(messages: Message[], originalTokens: number): CompressionResult {
  return { messages, originalTokens, finalTokens: totalInputTokens(messages), applied: true };
}
