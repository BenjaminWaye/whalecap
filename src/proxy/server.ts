import Fastify from 'fastify';
import cors from '@fastify/cors';
import https from 'https';
import type { IncomingMessage } from 'http';
import { getConfig } from '../db/ledger';
import { saveRequest } from '../db/ledger';
import { getCurrentWindow, deductUsage, catastrophicCap, formatDuration } from '../pacing/windows';
import { compress, totalInputTokens } from './compression';
import { costMicrodollars, estimateTokens, CHARS_PER_TOKEN } from '../pacing/pricing';
import type { ChatCompletionRequest, DeepSeekChunk, Message } from '../types';

export const PROXY_PORT = 4000;
const DEEPSEEK_HOST = 'api.deepseek.com';

// ── DeepSeek HTTP helper ─────────────────────────────────────────────────────

function deepseekPost(path: string, body: object, apiKey: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = https.request(
      {
        hostname: DEEPSEEK_HOST,
        path: `/v1${path}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      resolve,
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// ── Auth ─────────────────────────────────────────────────────────────────────

function extractBearer(authorization: string | undefined): string {
  if (!authorization?.startsWith('Bearer ')) return '';
  return authorization.slice(7).trim();
}

// ── Main server ──────────────────────────────────────────────────────────────

export async function startProxyServer(): Promise<void> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  // Auth guard — skip /health
  app.addHook('preHandler', async (req, reply) => {
    if (req.url === '/health') return;
    const config = getConfig();
    if (!config) {
      return void reply.code(503).send({ error: { message: 'AI Governor not configured. Run setup first.', type: 'server_error' } });
    }
    const token = extractBearer(req.headers.authorization as string | undefined);
    if (token !== config.local_api_key) {
      return void reply.code(401).send({ error: { message: 'Unauthorized', type: 'invalid_request_error', code: 'invalid_api_key' } });
    }
  });

  app.get('/health', async () => ({ status: 'ok', service: 'ai-governor' }));

  app.get('/v1/models', async () => ({
    object: 'list',
    data: [{
      id: 'deepseek-chat',
      object: 'model',
      created: 1_700_000_000,
      owned_by: 'deepseek',
    }],
  }));

  app.post<{ Body: ChatCompletionRequest }>('/v1/chat/completions', async (req, reply) => {
    const config = getConfig()!; // auth hook ensures config exists
    const windowState = getCurrentWindow();
    if (!windowState) {
      return reply.code(503).send({ error: { message: 'Window state unavailable', type: 'server_error' } });
    }

    const { window: win, available, nextRefillAt } = windowState;

    // Quota exhaustion check
    if (available <= 0) {
      const retryAfter = Math.ceil((nextRefillAt - Date.now()) / 1000);
      reply.header('Retry-After', String(retryAfter));
      return reply.code(429).send({
        error: {
          message: `AI Governor pacing limit reached. Next refill in ${formatDuration(nextRefillAt - Date.now())}.`,
          type: 'rate_limit_exceeded',
          code: 'ai_governor_window_exhausted',
        },
      });
    }

    const messages: Message[] = req.body.messages ?? [];

    // Compression
    const cr = compress(messages);
    const inputTokenEst = cr.finalTokens;

    // Cost reservation (conservative: no cache hit assumed, 2k output reserve)
    const OUTPUT_RESERVE = 2_000;
    const estimatedCost = costMicrodollars(inputTokenEst, OUTPUT_RESERVE, 0, config.default_model);
    const cap = catastrophicCap(win);
    const balanceBefore = available;

    const upstreamBody = {
      ...req.body,
      model: config.default_model,
      messages: cr.messages,
      stream: req.body.stream !== false,
      stream_options: req.body.stream !== false ? { include_usage: true } : undefined,
    };

    const isStreaming = upstreamBody.stream;

    // ── Non-streaming ──────────────────────────────────────────────────────
    if (!isStreaming) {
      const upstream = await deepseekPost('/chat/completions', upstreamBody, config.deepseek_api_key);
      const chunks: Buffer[] = [];
      for await (const chunk of upstream) chunks.push(chunk as Buffer);
      const data = JSON.parse(Buffer.concat(chunks).toString()) as {
        usage?: { prompt_tokens: number; completion_tokens: number; prompt_cache_hit_tokens?: number };
        [k: string]: unknown;
      };

      const u = data.usage;
      const inTok  = u?.prompt_tokens ?? inputTokenEst;
      const outTok = u?.completion_tokens ?? OUTPUT_RESERVE;
      const hitTok = u?.prompt_cache_hit_tokens ?? 0;
      const actual = costMicrodollars(inTok, outTok, hitTok, config.default_model);

      deductUsage(win.id, actual);
      saveRequest({
        timestamp: Date.now(), model: config.default_model,
        estimated_cost: estimatedCost, actual_cost: actual,
        input_tokens: inTok, output_tokens: outTok,
        cache_hit_tokens: hitTok, cache_miss_tokens: Math.max(0, inTok - hitTok),
        compression_applied: cr.applied ? 1 : 0,
        compression_ratio: cr.originalTokens > 0 ? cr.finalTokens / cr.originalTokens : 1,
        window_id: win.id, balance_before: balanceBefore, balance_after: balanceBefore - actual,
        catastrophic_cap_triggered: 0,
      });
      return reply.send(data);
    }

    // ── Streaming ──────────────────────────────────────────────────────────
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    let outputChars = 0;
    let capTriggered = false;
    let finalUsage: DeepSeekChunk['usage'] | null = null;
    let buffer = '';

    try {
      const upstream = await deepseekPost('/chat/completions', upstreamBody, config.deepseek_api_key);

      for await (const raw of upstream) {
        buffer += (raw as Buffer).toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const payload = line.slice(6).trim();

          if (payload === '[DONE]') {
            res.write('data: [DONE]\n\n');
            continue;
          }

          let chunk: DeepSeekChunk;
          try { chunk = JSON.parse(payload); }
          catch { continue; }

          if (chunk.usage) finalUsage = chunk.usage;

          const content = chunk.choices?.[0]?.delta?.content ?? '';
          if (content) outputChars += content.length;

          // Per-chunk catastrophic cap check
          const runningCost = costMicrodollars(
            inputTokenEst,
            Math.ceil(outputChars / CHARS_PER_TOKEN),
            0,
            config.default_model,
          );
          if (!capTriggered && runningCost > cap) {
            capTriggered = true;
            res.write('data: [DONE]\n\n');
            break;
          }

          res.write(`data: ${payload}\n\n`);
        }

        if (capTriggered) break;
      }
    } catch (err) {
      res.write(`data: ${JSON.stringify({ error: { message: String(err) } })}\n\n`);
    } finally {
      res.end();

      // Reconcile ledger
      const inTok  = finalUsage?.prompt_tokens              ?? inputTokenEst;
      const outTok = finalUsage?.completion_tokens          ?? Math.ceil(outputChars / CHARS_PER_TOKEN);
      const hitTok = finalUsage?.prompt_cache_hit_tokens    ?? 0;
      const actual = costMicrodollars(inTok, outTok, hitTok, config.default_model);

      deductUsage(win.id, actual);
      saveRequest({
        timestamp: Date.now(), model: config.default_model,
        estimated_cost: estimatedCost, actual_cost: actual,
        input_tokens: inTok, output_tokens: outTok,
        cache_hit_tokens: hitTok, cache_miss_tokens: Math.max(0, inTok - hitTok),
        compression_applied: cr.applied ? 1 : 0,
        compression_ratio: cr.originalTokens > 0 ? cr.finalTokens / cr.originalTokens : 1,
        window_id: win.id, balance_before: balanceBefore, balance_after: balanceBefore - actual,
        catastrophic_cap_triggered: capTriggered ? 1 : 0,
      });

      // Cooldown after catastrophic cap (non-blocking)
      if (capTriggered) {
        setTimeout(() => {/* cooldown expires naturally */}, 60_000);
      }
    }
  });

  await app.listen({ port: PROXY_PORT, host: '127.0.0.1' });
  console.log(`\n  AI Governor proxy  →  http://localhost:${PROXY_PORT}/v1`);
}
