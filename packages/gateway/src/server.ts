import { estimateTextTokens } from '@freetoken/core';
import { Hono, type Context } from 'hono';
import {
  anthropicToOpenAI,
  openAIToAnthropicResponse,
  type AnthropicRequest,
} from './translate/anthropic';
import {
  anthropicErrorEvent,
  createAnthropicStreamTranslator,
} from './translate/anthropicStream';
import {
  createResponsesStreamTranslator,
  openAIToResponsesResponse,
  responsesRequestToOpenAI,
  type ResponsesRequest,
} from './translate/responses';
import type { ChatErr, ChatOutcome, GatewayRuntime } from './runtime';

export const GATEWAY_VERSION = '0.1.0';

const BASE_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, x-api-key, anthropic-version, x-session-id',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function openaiError(status: number, message: string, code?: string, headers: Record<string, string> = {}): Response {
  const type =
    status === 401
      ? 'authentication_error'
      : status === 429
        ? 'rate_limit_error'
        : status >= 500
          ? 'server_error'
          : 'invalid_request_error';
  return jsonResponse({ error: { message, type, code: code ?? null, param: null } }, status, headers);
}

function anthropicError(
  status: number,
  message: string,
  headers: Record<string, string> = {},
  overrideType?: string,
): Response {
  const type =
    overrideType ??
    (status === 401
      ? 'authentication_error'
      : status === 429
        ? 'rate_limit_error'
        : status >= 500
          ? 'api_error'
          : 'invalid_request_error');
  return jsonResponse({ type: 'error', error: { type, message } }, status, headers);
}

function authCheck(runtime: GatewayRuntime, c: Context): boolean {
  return runtime.checkAuth({
    authorization: c.req.header('authorization') ?? null,
    apiKey: c.req.header('x-api-key') ?? null,
  });
}

async function readJsonBody(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function chatErrorToResponse(err: ChatErr, inbound: 'openai' | 'anthropic' | 'responses'): Response {
  if (inbound === 'anthropic') {
    return anthropicError(err.status, err.message, err.headers, err.status === 401 ? 'authentication_error' : undefined);
  }
  return openaiError(err.status, err.message, err.code, err.headers);
}

function streamHeaders(extra: Record<string, string>): Record<string, string> {
  return {
    ...BASE_HEADERS,
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    ...extra,
  };
}

/** 把 OpenAI chunk 生成器封装为 SSE ReadableStream（OpenAI 透传格式）。 */
function openaiStreamResponse(result: Extract<ChatOutcome, { ok: true }>): Response {
  const encoder = new TextEncoder();
  const chunks = result.chunks!;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const chunk of chunks) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      } catch {
        // 上游流中断或客户端断开：结束响应
      } finally {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
    async cancel() {
      try {
        await chunks.return(undefined);
      } catch {
        // ignore
      }
    },
  });
  return new Response(stream, { status: 200, headers: streamHeaders(result.headers) });
}

export function createGatewayApp(runtime: GatewayRuntime): Hono {
  const app = new Hono();

  app.options('*', () => new Response(null, { status: 204, headers: BASE_HEADERS }));

  app.get('/healthz', () =>
    jsonResponse({
      ok: true,
      name: 'freetoken-gateway',
      version: GATEWAY_VERSION,
      mode: runtime.config().mode,
      started_at: runtime.startedAt,
    }),
  );

  app.get('/', () =>
    jsonResponse({
      name: 'FreeToken Local Gateway',
      version: GATEWAY_VERSION,
      endpoints: [
        'GET /v1/models',
        'POST /v1/chat/completions',
        'POST /v1/messages',
        'POST /v1/messages/count_tokens',
        'POST /v1/responses',
      ],
    }),
  );

  app.get('/v1/models', (c) => {
    if (!authCheck(runtime, c)) return openaiError(401, '无效的 API Key：请使用 FreeToken 本地网关 Token');
    const models = runtime.listModels();
    return jsonResponse({ object: 'list', data: models });
  });

  app.post('/v1/chat/completions', async (c) => {
    if (!authCheck(runtime, c)) return openaiError(401, '无效的 API Key：请使用 FreeToken 本地网关 Token');
    const body = await readJsonBody(c);
    if (!body) return openaiError(400, '请求体必须是 JSON 对象', 'invalid_json');
    const sessionKey = c.req.header('x-session-id') ?? undefined;
    const result = await runtime.chatCompletion(body, {
      inbound: 'openai',
      endpoint: '/v1/chat/completions',
      sessionKey,
      signal: c.req.raw.signal,
    });
    if (!result.ok) return chatErrorToResponse(result, 'openai');
    if (!result.stream) {
      return jsonResponse(result.body, 200, result.headers);
    }
    return openaiStreamResponse(result);
  });

  app.post('/v1/messages/count_tokens', async (c) => {
    if (!authCheck(runtime, c)) return anthropicError(401, '无效的 API Key：请使用 FreeToken 本地网关 Token');
    const body = await readJsonBody(c);
    if (!body) return anthropicError(400, '请求体必须是 JSON 对象');
    const tokens = estimateTextTokens(JSON.stringify({ system: body.system, messages: body.messages, tools: body.tools }));
    return jsonResponse({ input_tokens: tokens });
  });

  app.post('/v1/messages', async (c) => {
    if (!authCheck(runtime, c)) return anthropicError(401, '无效的 API Key：请使用 FreeToken 本地网关 Token');
    const raw = await readJsonBody(c);
    if (!raw) return anthropicError(400, '请求体必须是 JSON 对象');
    const req = raw as AnthropicRequest;
    const requestedModel = typeof req.model === 'string' ? req.model : '';
    const openaiBody = anthropicToOpenAI(req);
    openaiBody.model = requestedModel;
    openaiBody.stream = req.stream === true;
    const sessionKey = c.req.header('x-session-id') ?? req.metadata?.user_id ?? undefined;

    const result = await runtime.chatCompletion(openaiBody, {
      inbound: 'anthropic',
      endpoint: '/v1/messages',
      sessionKey,
      signal: c.req.raw.signal,
    });
    if (!result.ok) return chatErrorToResponse(result, 'anthropic');

    if (!result.stream) {
      const { response } = openAIToAnthropicResponse(result.body ?? {}, result.canonicalModel);
      return jsonResponse(response, 200, result.headers);
    }

    const translator = createAnthropicStreamTranslator(result.canonicalModel);
    const chunks = result.chunks!;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let finishReason: string | null = null;
        const send = (events: string[]) => {
          for (const e of events) controller.enqueue(encoder.encode(e));
        };
        try {
          for await (const chunk of chunks) {
            const choices = Array.isArray(chunk.choices) ? (chunk.choices as Array<Record<string, unknown>>) : [];
            const fr = choices[0]?.finish_reason;
            if (typeof fr === 'string' && fr) finishReason = fr;
            send(translator.push(chunk));
          }
          const usage = result.usageBox.usage ?? {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            cachedTokens: 0,
          };
          send(translator.finish(usage, finishReason));
        } catch (err) {
          try {
            send([anthropicErrorEvent('api_error', err instanceof Error ? err.message : 'stream error')]);
          } catch {
            // controller 已关闭
          }
        } finally {
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      },
      async cancel() {
        try {
          await chunks.return(undefined);
        } catch {
          // ignore
        }
      },
    });
    return new Response(stream, { status: 200, headers: streamHeaders(result.headers) });
  });

  app.post('/v1/responses', async (c) => {
    if (!authCheck(runtime, c)) return openaiError(401, '无效的 API Key：请使用 FreeToken 本地网关 Token');
    const raw = await readJsonBody(c);
    if (!raw) return openaiError(400, '请求体必须是 JSON 对象', 'invalid_json');
    const req = raw as ResponsesRequest;
    const openaiBody = responsesRequestToOpenAI(req);
    const sessionKey =
      c.req.header('x-session-id') ??
      (typeof req.metadata?.session_id === 'string' ? req.metadata.session_id : undefined) ??
      req.user;

    const result = await runtime.chatCompletion(openaiBody, {
      inbound: 'responses',
      endpoint: '/v1/responses',
      sessionKey,
      signal: c.req.raw.signal,
    });
    if (!result.ok) return chatErrorToResponse(result, 'responses');

    if (!result.stream) {
      const { response } = openAIToResponsesResponse(result.body ?? {}, result.canonicalModel);
      return jsonResponse(response, 200, result.headers);
    }

    const translator = createResponsesStreamTranslator(result.canonicalModel);
    const chunks = result.chunks!;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let finishReason: string | null = null;
        const send = (events: string[]) => {
          for (const e of events) controller.enqueue(encoder.encode(e));
        };
        try {
          for await (const chunk of chunks) {
            const choices = Array.isArray(chunk.choices) ? (chunk.choices as Array<Record<string, unknown>>) : [];
            const fr = choices[0]?.finish_reason;
            if (typeof fr === 'string' && fr) finishReason = fr;
            send(translator.push(chunk));
          }
          const usage = result.usageBox.usage ?? {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            cachedTokens: 0,
          };
          send(translator.finish(usage, finishReason));
        } catch {
          // 流中断：仍然发送 completed 以便客户端收尾
          const usage = result.usageBox.usage ?? {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            cachedTokens: 0,
          };
          try {
            send(translator.finish(usage, finishReason));
          } catch {
            // ignore
          }
        } finally {
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      },
      async cancel() {
        try {
          await chunks.return(undefined);
        } catch {
          // ignore
        }
      },
    });
    return new Response(stream, { status: 200, headers: streamHeaders(result.headers) });
  });

  app.notFound((c) => openaiError(404, `未知的接口：${c.req.method} ${new URL(c.req.url).pathname}`, 'not_found'));

  app.onError((err, c) => {
    const path = new URL(c.req.url).pathname;
    if (path.startsWith('/v1/messages')) return anthropicError(500, err.message || '内部错误');
    return openaiError(500, err.message || '内部错误');
  });

  return app;
}
