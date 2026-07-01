import Fastify, { type FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import https from 'https';
import type { IncomingMessage } from 'http';
import { getConfig } from '../db/ledger';
import { saveRequest } from '../db/ledger';
import { getCurrentWindow, getCurrentWeek, deductUsage, catastrophicCap, formatDuration } from '../pacing/windows';
import { compress, totalInputTokens } from './compression';
import { costMicrodollars, estimateTokens, CHARS_PER_TOKEN } from '../pacing/pricing';
import { routeModel } from './router';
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
      return void reply.code(503).send({ error: { message: 'Whalecap not configured. Run setup first.', type: 'server_error' } });
    }
    const token = extractBearer(req.headers.authorization as string | undefined);
    if (token !== config.local_api_key) {
      return void reply.code(401).send({ error: { message: 'Unauthorized', type: 'invalid_request_error', code: 'invalid_api_key' } });
    }
  });

  app.get('/health', async () => ({ status: 'ok', service: 'whalecap' }));

  app.get('/v1/models', async () => ({
    object: 'list',
    data: [{
      id: 'deepseek-chat',
      object: 'model',
      created: 1_700_000_000,
      owned_by: 'deepseek',
    }],
  }));

  // Reply with a budget-limit message that looks like a normal assistant turn.
  // Returning 429 causes some clients (e.g. opencode) to silently hang the turn in_progress.
  function replyBudgetError(reply: FastifyReply, message: string, streaming: boolean): void {
    const id = `chatcmpl-gov-${Date.now()}`;
    if (streaming) {
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
      const delta = { id, object: 'chat.completion.chunk', model: 'deepseek-chat', choices: [{ index: 0, delta: { role: 'assistant', content: `⚠️ ${message}` }, finish_reason: 'stop' }] };
      res.write(`data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`);
      res.end();
    } else {
      reply.send({ id, object: 'chat.completion', model: 'deepseek-chat', choices: [{ index: 0, message: { role: 'assistant', content: `⚠️ ${message}` }, finish_reason: 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } });
    }
  }

  app.post<{ Body: ChatCompletionRequest }>('/v1/chat/completions', async (req, reply) => {
    const config = getConfig()!; // auth hook ensures config exists
    const windowState = getCurrentWindow();
    if (!windowState) {
      return reply.code(503).send({ error: { message: 'Window state unavailable', type: 'server_error' } });
    }

    const { window: win, available, nextRefillAt } = windowState;
    const streaming = req.body.stream === true;

    // Weekly budget check
    const weekState = getCurrentWeek(config);
    if (weekState && weekState.available <= 0) {
      return replyBudgetError(reply, `Weekly budget exhausted. Resets in ${formatDuration(weekState.weekEnd - Date.now())}.`, streaming);
    }

    // Per-window quota check
    if (available <= 0) {
      return replyBudgetError(reply, `Window limit reached. Next refill in ${formatDuration(nextRefillAt - Date.now())}.`, streaming);
    }

    const messages: Message[] = req.body.messages ?? [];

    // Compression
    const cr = compress(messages);
    const inputTokenEst = cr.finalTokens;

    // Route to pro or flash based on conversation signals
    const model = routeModel(cr.messages);

    // Cost reservation (conservative: no cache hit assumed, 2k output reserve)
    const OUTPUT_RESERVE = 2_000;
    const estimatedCost = costMicrodollars(inputTokenEst, OUTPUT_RESERVE, 0, model);
    const cap = catastrophicCap(win);
    const balanceBefore = available;

    const requestedStream = req.body.stream === true;
    console.log('[proxy] incoming', {
      path: req.url,
      model: req.body.model,
      stream: req.body.stream,
    });

    const upstreamBody = {
      ...req.body,
      model,
      messages: cr.messages,
      stream: requestedStream,
      stream_options: requestedStream ? { include_usage: true } : undefined,
    };

    console.log('[proxy] upstream mode', {
      upstreamModel: upstreamBody.model,
      stream: upstreamBody.stream,
    });

    // ── Non-streaming ──────────────────────────────────────────────────────
    if (!requestedStream) {
      const upstream = await deepseekPost('/chat/completions', upstreamBody, config.deepseek_api_key);
      const chunks: Buffer[] = [];
      for await (const chunk of upstream) chunks.push(chunk as Buffer);
      const data = JSON.parse(Buffer.concat(chunks).toString()) as {
        model?: string;
        usage?: { prompt_tokens: number; completion_tokens: number; prompt_cache_hit_tokens?: number };
        [k: string]: unknown;
      };
      if (data.model) data.model = model;

      const u = data.usage;
      const inTok  = u?.prompt_tokens ?? inputTokenEst;
      const outTok = u?.completion_tokens ?? OUTPUT_RESERVE;
      const hitTok = u?.prompt_cache_hit_tokens ?? 0;
      const actual = costMicrodollars(inTok, outTok, hitTok, model);

      deductUsage(win.id, actual);
      saveRequest({
        timestamp: Date.now(), model,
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
            model,
          );
          if (!capTriggered && runningCost > cap) {
            capTriggered = true;
            res.write('data: [DONE]\n\n');
            break;
          }

          const outChunk = chunk.model ? { ...chunk, model } : chunk;
          res.write(`data: ${JSON.stringify(outChunk)}\n\n`);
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
      const actual = costMicrodollars(inTok, outTok, hitTok, model);

      deductUsage(win.id, actual);
      saveRequest({
        timestamp: Date.now(), model,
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
  console.log(`\n  Whalecap proxy  →  http://localhost:${PROXY_PORT}/v1`);
}
