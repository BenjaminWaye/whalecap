import type { Message } from '../types';

const PRO_MODEL   = 'deepseek-v4-pro';
const FLASH_MODEL = 'deepseek-v4-flash';

// Signals that a message contains a runtime error or stack trace
const ERROR_SIGNALS = [
  /traceback \(most recent call last\)/i,
  /\bexception:/i,
  /\berror:/i,
  /\bstderr\b/i,
  /command (failed|not found)/i,
  /exit code [^0\s]/i,
  /✗\s/,
  /\bFAILED\b/,
  /\bTypeError\b|\bReferenceError\b|\bSyntaxError\b|\bRuntimeError\b/,
  /cannot find module/i,
  /no such file or directory/i,
  /assertion (failed|error)/i,
  /\bpanic\b.*\n.*at /i,
];

function lastUserContent(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      return (m.content as { type: string; text?: string }[])
        .map(c => c.text ?? '')
        .join(' ');
    }
  }
  return '';
}

/**
 * Route a request to Pro or Flash based on conversation signals.
 *
 * Pro signals (need reasoning):
 *   1. Early turns (≤2 user messages) — likely planning / first analysis
 *   2. Error/traceback in last user message — debugging
 *
 * Everything else → Flash (execution steps, file reads, straightforward edits).
 */
export function routeModel(messages: Message[]): string {
  const userCount = messages.filter(m => m.role === 'user').length;

  if (userCount <= 2) return PRO_MODEL;

  const content = lastUserContent(messages);
  if (ERROR_SIGNALS.some(p => p.test(content))) return PRO_MODEL;

  return FLASH_MODEL;
}

export { PRO_MODEL, FLASH_MODEL };
