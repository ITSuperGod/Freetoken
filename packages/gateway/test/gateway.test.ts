import { describe, expect, it, vi } from 'vitest';
import {
  createGatewayApp,
  GatewayRuntime,
  parseOpenAISSE,
  type GatewayConfigSnapshot,
  type GatewayOutboundEvent,
} from '../src';
import type { ProviderConfig, UsageRecord } from '@freetoken/core';

const TOKEN = 'ft-local-test-token';

function provider(partial: Partial<ProviderConfig> & Pick<ProviderConfig, 'id' | 'name'>): ProviderConfig {
  return {
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    priority: 100,
    enabled: true,
    models: [],
    ...partial,
  };
}

function sseStream(events: Array<unknown | '[DONE]'>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const ev of events) {
        const data = ev === '[DONE]' ? '[DONE]' : JSON.stringify(ev);
        // 故意拆成两段，验证分包解析
        const full = `data: ${data}\n\n`;
        controller.enqueue(encoder.encode(full.slice(0, 10)));
        controller.enqueue(encoder.encode(full.slice(10)));
      }
      controller.close();
    },
  });
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function chatOk(content: string, model: string, usage: Record<string, unknown> = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }) {
  return jsonResponse({
    id: 'chatcmpl-1',
    object: 'chat.completion',
    model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage,
  });
}

function streamChunk(delta: Record<string, unknown>, finish: string | null = null, extra: Record<string, unknown> = {}) {
  return {
    id: 'chatcmpl-s',
    object: 'chat.completion.chunk',
    model: 'upstream-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...extra,
  };
}

function setup(config: GatewayConfigSnapshot) {
  const events: GatewayOutboundEvent[] = [];
  const fetchMock = vi.fn();
  const ref = { ...config };
  const runtime = new GatewayRuntime({
    token: TOKEN,
    getConfig: () => ref,
    fetchImpl: fetchMock as unknown as typeof fetch,
    onEvent: (e) => events.push(e),
    stateFlushIntervalMs: 0,
  });
  const app = createGatewayApp(runtime);
  return { runtime, app, fetchMock, events, ref };
}

const authHeaders = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

async function readAll(res: Response): Promise<string> {
  const text = await res.text();
  return text;
}

describe('parseOpenAISSE', () => {
  it('parses split chunks, ignores comments and stops at [DONE]', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode(': keep-alive\n\ndata: {"a":1}\n\ndata: {"b":'));
        c.enqueue(encoder.encode('2}\n\ndata: [DONE]\n\ndata: {"after":true}\n\n'));
        c.close();
      },
    });
    const out: Record<string, unknown>[] = [];
    for await (const chunk of parseOpenAISSE(body)) out.push(chunk);
    expect(out).toEqual([{ a: 1 }, { b: 2 }]);
  });
});

describe('upstream protection', () => {
  const meta = { inbound: 'openai' as const, endpoint: '/v1/chat/completions' };
  const body = { model: 'auto', messages: [{ role: 'user', content: 'hello' }] };
  const make = (id: string, limits: ProviderConfig['limits'] = {}) => provider({ id, name: id, limits, models: [{ id }] });

  it.each([401, 403])('stops on HTTP %i without forwarding to another provider', async status => {
    const { runtime, fetchMock } = setup({ providers: [make('a'), make('b')], mode: 'normal', customAliases: [] });
    fetchMock.mockResolvedValueOnce(new Response('denied', { status }));
    expect(await runtime.chatCompletion(body, meta)).toMatchObject({ status, attempts: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    if (status === 401) {
      expect((await runtime.probe(make('a'), 'a')).status).toBe(401);
      runtime.protection.reset(make('a'));
      expect(runtime.runtimeSnapshot().protection[0]?.reason).toBe('');
    }
  });

  it('holds a shared slot through stream consumption, removes aborted waiters and resumes FIFO', async () => {
    const p = make('a', { concurrency: 1, account: 'group' });
    const { runtime, fetchMock } = setup({ providers: [p], mode: 'normal', customAliases: [] });
    fetchMock.mockResolvedValueOnce(new Response(sseStream(['[DONE]']))).mockResolvedValueOnce(chatOk('yes', 'a'));
    const result = await runtime.chatCompletion({ ...body, stream: true }, meta);
    if (!result.ok) throw new Error(result.message);
    const c = new AbortController();
    const cancelled = runtime.chatCompletion(body, { ...meta, signal: c.signal });
    const pending = runtime.chatCompletion(body, meta);
    expect(runtime.runtimeSnapshot().protection[0]).toMatchObject({ active: 1, queued: 2 });
    c.abort();
    expect((await cancelled).status).toBe(499);
    expect((await runtime.probe(make('b', { account: 'group' }), 'b')).status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await result.chunks!.next();
    expect((await pending).ok).toBe(true);
    expect(runtime.runtimeSnapshot().protection[0]).toMatchObject({ active: 0, queued: 0, rpm: 2 });
  });

  it('honors RPM and replaces token reservations with usage until the window expires', async () => {
    vi.useFakeTimers();
    try {
      const { runtime, fetchMock } = setup({ providers: [make('a', { rpm: 1, tpm: 500 })], mode: 'normal', customAliases: [] });
      fetchMock.mockImplementation(() => chatOk('yes', 'a', { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }));
      expect((await runtime.chatCompletion({ ...body, max_tokens: 600 }, meta)).status).toBe(400);
      await runtime.chatCompletion(body, meta);
      const next = runtime.chatCompletion(body, meta);
      expect(runtime.runtimeSnapshot().protection[0]).toMatchObject({ queued: 1, tpm: 15, waitSeconds: 60 });
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await next).ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('honors long Retry-After across providers in a group, including after manual reset', async () => {
    const providers = ['a', 'b'].map(id => make(id, { account: 'shared' }));
    const { runtime, fetchMock } = setup({ providers, mode: 'normal', customAliases: [] });
    fetchMock.mockResolvedValueOnce(new Response('slow down', { status: 429, headers: { 'retry-after': '7200' } }));
    expect((await runtime.chatCompletion(body, meta)).status).toBe(429);
    runtime.protection.reset();
    expect((await runtime.probe(providers[1]!, 'b')).status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('limits attempts, allows manual probes during local pauses and blocks restricted plans', async () => {
    const providers = ['a','b','c','d'].map(id => make(id, { account: 'group' }));
    const { runtime, fetchMock } = setup({ providers, mode: 'normal', customAliases: [] });
    fetchMock.mockImplementation(() => new Response('unavailable', { status: 503 }));
    expect(await runtime.chatCompletion(body, meta)).toMatchObject({ attempts: 3, status: 503 });
    expect((await runtime.chatCompletion(body, meta)).status).toBe(429);
    expect((await runtime.probe(providers[3]!, 'd')).status).toBe(503);
    expect((await runtime.probe(make('x', { plan: 'restricted' }), 'x')).status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe('gateway routing & failover', () => {
  it('rejects missing or wrong token with 401', async () => {
    const { app, fetchMock } = setup({ providers: [], customAliases: [], mode: 'normal' });
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'ft-auto', messages: [] }),
    });
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();

    const res2 = await app.request('/v1/models', { headers: { 'x-api-key': 'wrong' } });
    expect(res2.status).toBe(401);
    const ok = await app.request('/v1/models', { headers: { 'x-api-key': TOKEN } });
    expect(ok.status).toBe(200);
    const list = (await ok.json()) as { data: Array<{ id: string }> };
    expect(list.data.map((m) => m.id)).toEqual(['ft-auto', 'ft-free', 'ft-normal', 'ft-fast', 'ft-smart', 'ft-reasoning']);
  });

  it('uses preview priorities for real requests and still fails over on 429', async () => {
    const providers = [
      provider({ id: 'p', name: 'P', models: [{ id: 'a' }, { id: 'b' }] }),
      provider({ id: 'q', name: 'Q', models: [{ id: 'c' }] }),
    ];
    const { app, fetchMock } = setup({ providers, customAliases: [], mode: 'normal', routeOrders: { 'normal:ft-auto': ['p:b', 'q:c', 'p:a'] } });
    fetchMock.mockResolvedValueOnce(chatOk('ok', 'b')).mockResolvedValueOnce(jsonResponse({ error: { message: 'rate limited' } }, 429)).mockResolvedValueOnce(chatOk('ok', 'c'));
    const request = () => app.request('/v1/chat/completions', { method: 'POST', headers: authHeaders, body: JSON.stringify({ model: 'auto', messages: [] }) });
    expect((await request()).headers.get('x-freetoken-target')).toBe('p/b');
    const fallback = await request();
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get('x-freetoken-target')).toBe('q/c');
  });

  it('rewrites upstream model, restores virtual alias, records usage, and fails over on 429', async () => {
    const providers = [
      provider({
        id: 'p1',
        name: 'P1',
        priority: 1,
        models: [{ id: 'up-a', inputPer1m: 2, outputPer1m: 8 }],
      }),
      provider({ id: 'p2', name: 'P2', priority: 2, models: [{ id: 'up-b', free: true }] }),
    ];
    const { app, fetchMock, events } = setup({ providers, customAliases: [], mode: 'normal' });
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'rate limited, retry later' } }, 429, { 'retry-after': '30' }))
      .mockResolvedValueOnce(chatOk('hello', 'up-b', { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 }));

    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-freetoken-target')).toBe('p2/up-b');
    expect(res.headers.get('x-freetoken-mode')).toBe('normal');
    expect(res.headers.get('x-freetoken-attempts')).toBe('2');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.model).toBe('ft-auto');
    expect(body.choices).toBeTruthy();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as Record<string, unknown>;
    expect(firstBody.model).toBe('up-a');
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]![1].body)) as Record<string, unknown>;
    expect(secondBody.model).toBe('up-b');
    expect(String(fetchMock.mock.calls[0]![0])).toBe('https://api.example.com/v1/chat/completions');
    const firstHeaders = fetchMock.mock.calls[0]![1].headers as Record<string, string>;
    expect(firstHeaders.authorization).toBe('Bearer sk-test');

    const usage = events.filter((e): e is Extract<GatewayOutboundEvent, { type: 'usage' }> => e.type === 'usage');
    expect(usage).toHaveLength(1);
    const rec: UsageRecord = usage[0]!.record;
    expect(rec).toMatchObject({
      requestedModel: 'auto',
      canonicalModel: 'ft-auto',
      providerId: 'p2',
      modelId: 'up-b',
      promptTokens: 1000,
      completionTokens: 500,
      cost: 0,
      attempts: 2,
      stream: false,
      status: 'ok',
    });

    // 下一次请求 p1 仍在 30s 冷却中，直接被跳过
    fetchMock.mockResolvedValueOnce(chatOk('again', 'up-b'));
    const res2 = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'ft-auto', messages: [{ role: 'user', content: 'hi again' }] }),
    });
    expect(res2.status).toBe(200);
    expect(res2.headers.get('x-freetoken-attempts')).toBe('1');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('computes paid cost from configured prices', async () => {
    const providers = [
      provider({
        id: 'p1',
        name: 'P1',
        models: [{ id: 'm', inputPer1m: 2, outputPer1m: 8, cacheReadPer1m: 0.5, currency: 'CNY' }],
      }),
    ];
    const { app, fetchMock, events } = setup({ providers, customAliases: [], mode: 'normal' });
    fetchMock.mockResolvedValueOnce(
      chatOk('x', 'm', {
        prompt_tokens: 1_000_000,
        completion_tokens: 500_000,
        total_tokens: 1_500_000,
        prompt_tokens_details: { cached_tokens: 400_000 },
      }),
    );
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'p1/m', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(res.status).toBe(200);
    const usage = events.find((e) => e.type === 'usage') as Extract<GatewayOutboundEvent, { type: 'usage' }>;
    expect(usage.record.cost).toBe(5.4);
    expect(usage.record.currency).toBe('CNY');
    expect(usage.record.canonicalModel).toBe('m');
  });

  it('passes through client 400 errors without failover or cooldown', async () => {
    const providers = [
      provider({ id: 'p1', name: 'P1', priority: 1, models: [{ id: 'a' }] }),
      provider({ id: 'p2', name: 'P2', priority: 2, models: [{ id: 'b' }] }),
    ];
    const { app, fetchMock } = setup({ providers, customAliases: [], mode: 'normal' });
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { message: 'invalid temperature' } }, 400));
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'ft-auto', messages: [] }),
    });
    expect(res.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const err = (await res.json()) as { error: { message: string } };
    expect(err.error.message).toContain('invalid temperature');
  });

  it('returns clear 400 error for missing model or no providers', async () => {
    const { app } = setup({ providers: [], customAliases: [], mode: 'normal' });
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'ft-auto', messages: [] }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('no_providers');
  });

  it('free mode only uses free models and never falls back to paid; exhausts with 429', async () => {
    const providers = [
      provider({ id: 'paid', name: 'Paid', priority: 1, models: [{ id: 'paid-model' }] }),
      provider({ id: 'free1', name: 'Free1', priority: 2, models: [{ id: 'f1', free: true }] }),
      provider({ id: 'free2', name: 'Free2', priority: 3, models: [{ id: 'f2', free: true }] }),
    ];
    const { app, fetchMock, events } = setup({ providers, customAliases: [], mode: 'free' });
    // 免费模式下 ft-auto 只取免费目标：f1 返回 402 余额耗尽 → 切到 f2
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'Insufficient balance' } }, 402))
      .mockResolvedValueOnce(chatOk('from-free2', 'f2'));

    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hello' }] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-freetoken-target')).toBe('free2/f2');
    expect(res.headers.get('x-freetoken-mode')).toBe('free');
    expect(fetchMock.mock.calls.every((call) => !String(call[0]).includes('paid'))).toBe(true);

    // f2 也 402 后，两个免费目标都耗尽
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { message: 'quota exceeded' } }, 402));
    const res2 = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'ft-auto', messages: [{ role: 'user', content: 'next' }] }),
    });
    expect(res2.status).toBe(402);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // 现在所有免费模型均不可用 → 直接 429，不请求任何上游（尤其不落到付费）
    const res3 = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'ft-auto', messages: [{ role: 'user', content: 'again' }] }),
    });
    expect(res3.status).toBe(429);
    expect(res3.headers.get('retry-after')).toBeTruthy();
    const err = (await res3.json()) as { error: { code: string; message: string } };
    expect(err.error.code).toBe('free_exhausted');
    expect(err.error.message).toContain('不会回退到付费');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(events.some((e) => e.type === 'state' && e.snapshot.freeExhausted)).toBe(true);

    // 付费模型单独显式请求仍然可用（ft-normal / 直通）
    fetchMock.mockResolvedValueOnce(chatOk('paid-ok', 'paid-model'));
    const res4 = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'ft-normal', messages: [{ role: 'user', content: 'normal' }] }),
    });
    expect(res4.status).toBe(200);
    expect(res4.headers.get('x-freetoken-target')).toBe('paid/paid-model');
  });

  it('supports streaming passthrough with SSE and captured usage', async () => {
    const providers = [provider({ id: 'p1', name: 'P1', models: [{ id: 'm1', free: true }] })];
    const { app, fetchMock, events } = setup({ providers, customAliases: [], mode: 'free' });
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          streamChunk({ role: 'assistant', content: '你' }),
          streamChunk({ content: '好' }),
          streamChunk({}, 'stop'),
          { id: 'x', object: 'chat.completion.chunk', model: 'm1', choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } },
          '[DONE]',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'ft-auto', stream: true, messages: [{ role: 'user', content: '你好' }] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('x-freetoken-target')).toBe('p1/m1');
    const text = await readAll(res);
    expect(text).toContain('"content":"你"');
    expect(text).toContain('"content":"好"');
    expect(text).toContain('data: [DONE]');
    const chunks = text
      .split('\n\n')
      .filter((b) => b.startsWith('data: ') && b !== 'data: [DONE]')
      .map((b) => JSON.parse(b.slice(6)) as Record<string, unknown>);
    expect(chunks.every((c) => c.model === 'ft-auto')).toBe(true);

    const usage = events.filter((e): e is Extract<GatewayOutboundEvent, { type: 'usage' }> => e.type === 'usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]!.record).toMatchObject({ promptTokens: 7, completionTokens: 3, stream: true, status: 'ok' });

    // 上游请求体 stream=true
    const sent = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as Record<string, unknown>;
    expect(sent.stream).toBe(true);
  });

  it('retries next candidate when stream request fails before first byte', async () => {
    const providers = [
      provider({ id: 'p1', name: 'P1', priority: 1, models: [{ id: 'a' }] }),
      provider({ id: 'p2', name: 'P2', priority: 2, models: [{ id: 'b' }] }),
    ];
    const { app, fetchMock } = setup({ providers, customAliases: [], mode: 'normal' });
    fetchMock
      .mockResolvedValueOnce(new Response('upstream down', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(sseStream([streamChunk({ content: 'ok' }), streamChunk({}, 'stop'), '[DONE]']), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'ft-auto', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-freetoken-attempts')).toBe('2');
    const text = await res.text();
    expect(text).toContain('"content":"ok"');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('handles network errors with 502 after exhausting candidates', async () => {
    const providers = [provider({ id: 'p1', name: 'P1', models: [{ id: 'a' }] })];
    const { app, fetchMock } = setup({ providers, customAliases: [], mode: 'normal' });
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'ft-auto', messages: [] }),
    });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('all_targets_failed');
  });

  it('supports custom aliases and mode override virtual models', async () => {
    const providers = [
      provider({ id: 'p1', name: 'P1', priority: 1, models: [{ id: 'paid-a' }] }),
      provider({ id: 'p2', name: 'P2', priority: 2, models: [{ id: 'free-a', free: true }] }),
    ];
    const { app, fetchMock } = setup({
      providers,
      customAliases: [{ id: 'ft-x-coding', label: 'Coding', targets: ['p1:paid-a', 'p2:free-a'] }],
      mode: 'free',
    });
    fetchMock.mockResolvedValueOnce(chatOk('ok', 'paid-a'));
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'freetoken/x-coding', messages: [] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-freetoken-target')).toBe('p1/paid-a');
    const body = (await res.json()) as { model: string };
    expect(body.model).toBe('ft-x-coding');
  });

  it('routes provider-forced models and rejects unknown models with a helpful message', async () => {
    const providers = [
      provider({ id: 'p1', name: 'DeepSeek', slug: 'deepseek', priority: 1, models: [{ id: 'deepseek-flash' }] }),
    ];
    const { app, fetchMock } = setup({ providers, customAliases: [], mode: 'normal' });
    fetchMock.mockResolvedValueOnce(chatOk('ok', 'deepseek-flash'));
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'deepseek/deepseek-flash', messages: [] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-freetoken-target')).toBe('p1/deepseek-flash');

    const bad = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'does-not-exist', messages: [] }),
    });
    expect(bad.status).toBe(400);
    const err = (await bad.json()) as { error: { code: string; message: string } };
    expect(err.error.code).toBe('no_matching_model');
    expect(err.error.message).toContain('ft-smart');
  });
});

describe('Anthropic Messages compatibility', () => {
  const providers = [
    provider({ id: 'p1', name: 'P1', models: [{ id: 'up-model', free: true }] }),
  ];

  it('translates non-streaming request and response with tools', async () => {
    const { app, fetchMock } = setup({ providers, customAliases: [], mode: 'free' });
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        id: 'chatcmpl-t',
        model: 'up-model',
        choices: [
          {
            index: 0,
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: 'Let me check.',
              tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }],
            },
          },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
      }),
    );

    const res = await app.request('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'ft-auto',
        max_tokens: 1024,
        system: [{ type: 'text', text: 'You are helpful.' }],
        messages: [{ role: 'user', content: 'Read a.txt' }],
        tools: [{ name: 'read_file', description: 'Read file', input_schema: { type: 'object', properties: { path: { type: 'string' } } } }],
        tool_choice: { type: 'auto' },
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-freetoken-target')).toBe('p1/up-model');
    const body = (await res.json()) as Record<string, any>;
    expect(body).toMatchObject({
      type: 'message',
      role: 'assistant',
      model: 'ft-auto',
      stop_reason: 'tool_use',
      usage: { input_tokens: 20, output_tokens: 8 },
    });
    expect(body.content[0]).toEqual({ type: 'text', text: 'Let me check.' });
    expect(body.content[1]).toMatchObject({ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.txt' } });

    const sent = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as Record<string, any>;
    expect(sent.model).toBe('up-model');
    expect(sent.messages[0]).toEqual({ role: 'system', content: 'You are helpful.' });
    expect(sent.messages[1]).toEqual({ role: 'user', content: 'Read a.txt' });
    expect(sent.tools[0]).toMatchObject({ type: 'function', function: { name: 'read_file' } });
    expect(sent.max_tokens).toBe(1024);
  });

  it('translates streaming response into Anthropic SSE events including tool_use', async () => {
    const { app, fetchMock, events } = setup({ providers, customAliases: [], mode: 'free' });
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          streamChunk({ role: 'assistant', content: '' }),
          streamChunk({ content: 'Hello' }),
          streamChunk({ content: ' world' }),
          streamChunk({ tool_calls: [{ index: 0, id: 'call_abc', type: 'function', function: { name: 'get_weather', arguments: '{"city":' } }] }),
          streamChunk({ tool_calls: [{ index: 0, function: { arguments: '"Shanghai"}' } }] }),
          streamChunk({}, 'tool_calls'),
          { choices: [], usage: { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 } },
          '[DONE]',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    );

    const res = await app.request('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'auto',
        max_tokens: 100,
        stream: true,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Weather?' }] }],
        tools: [{ name: 'get_weather', input_schema: { type: 'object' } }],
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const text = await res.text();
    const eventsParsed = text
      .split('\n\n')
      .filter(Boolean)
      .map((block) => {
        const ev = /^event: (.+)$/m.exec(block)?.[1] ?? '';
        const data = JSON.parse(block.replace(/^event: .+\n/, '').replace(/^data: /, ''));
        return { event: ev, data };
      });
    const names = eventsParsed.map((e) => e.event);
    expect(names[0]).toBe('message_start');
    expect(names).toContain('content_block_start');
    expect(names).toContain('content_block_delta');
    expect(names[names.length - 1]).toBe('message_stop');
    expect(names).toContain('message_delta');

    const textDeltas = eventsParsed.filter((e) => e.data.delta?.type === 'text_delta').map((e) => e.data.delta.text);
    expect(textDeltas.join('')).toBe('Hello world');
    const toolStart = eventsParsed.find((e) => e.event === 'content_block_start' && e.data.content_block?.type === 'tool_use');
    expect(toolStart?.data.content_block).toMatchObject({ name: 'get_weather', id: 'call_abc' });
    const partialJson = eventsParsed
      .filter((e) => e.data.delta?.type === 'input_json_delta')
      .map((e) => e.data.delta.partial_json)
      .join('');
    expect(JSON.parse(partialJson)).toEqual({ city: 'Shanghai' });
    const delta = eventsParsed.find((e) => e.event === 'message_delta');
    expect(delta?.data.delta.stop_reason).toBe('tool_use');
    expect(delta?.data.usage).toMatchObject({ input_tokens: 12, output_tokens: 9 });
    expect(eventsParsed[0]!.data.message.model).toBe('ft-auto');

    // count_tokens
    const ct = await app.request('/v1/messages/count_tokens', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'ft-auto', messages: [{ role: 'user', content: 'hello' }] }),
    });
    expect(ct.status).toBe(200);
    const ctBody = (await ct.json()) as { input_tokens: number };
    expect(ctBody.input_tokens).toBeGreaterThan(0);

    await new Promise((r) => setTimeout(r, 10));
    const usage = events.filter((e): e is Extract<GatewayOutboundEvent, { type: 'usage' }> => e.type === 'usage');
    expect(usage[0]!.record).toMatchObject({ promptTokens: 12, completionTokens: 9, stream: true });
  });

  it('returns Anthropic-formatted errors for exhausted free mode and auth failure', async () => {
    const { app, fetchMock } = setup({ providers, customAliases: [], mode: 'free' });
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { message: 'quota exhausted' } }, 402));
    const res = await app.request('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'ft-free', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(res.status).toBe(402);
    const err = (await res.json()) as { type: string; error: { type: string } };
    expect(err.type).toBe('error');

    const res2 = await app.request('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'ft-free', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(res2.status).toBe(429);
    const err2 = (await res2.json()) as { type: string; error: { type: string; message: string } };
    expect(err2.type).toBe('error');
    expect(err2.error.type).toBe('rate_limit_error');
    expect(err2.error.message).toContain('免费模式');

    const res3 = await app.request('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': 'bad', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'ft-auto', messages: [] }),
    });
    expect(res3.status).toBe(401);
    const err3 = (await res3.json()) as { error: { type: string } };
    expect(err3.error.type).toBe('authentication_error');
  });
});

describe('OpenAI Responses API compatibility', () => {
  const providers = [provider({ id: 'p1', name: 'P1', models: [{ id: 'up', free: true }] })];

  it('translates non-streaming responses request/response', async () => {
    const { app, fetchMock } = setup({ providers, customAliases: [], mode: 'free' });
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        id: 'chatcmpl-r',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '42' } }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      }),
    );
    const res = await app.request('/v1/responses', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        model: 'ft-auto',
        instructions: 'Be brief',
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'answer?' }] }],
        tools: [{ type: 'function', name: 'calc', parameters: { type: 'object' } }],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body).toMatchObject({ object: 'response', status: 'completed', model: 'ft-auto' });
    expect(body.output[0]).toMatchObject({ type: 'message', role: 'assistant' });
    expect(body.output[0].content[0]).toMatchObject({ type: 'output_text', text: '42' });
    expect(body.usage).toMatchObject({ input_tokens: 5, output_tokens: 2, total_tokens: 7 });

    const sent = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as Record<string, any>;
    expect(sent.messages[0]).toEqual({ role: 'system', content: 'Be brief' });
    expect(sent.messages[1]).toEqual({ role: 'user', content: 'answer?' });
    expect(sent.tools[0].function.name).toBe('calc');
  });

  async function codexStream(parts: unknown[]) {
    const { app, fetchMock } = setup({ providers, customAliases: [], mode: 'free' });
    fetchMock.mockResolvedValueOnce(new Response(sseStream(parts), { headers: { 'content-type': 'text/event-stream' } }));
    const res = await app.request('/v1/responses', {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ model: 'ft-auto', input: 'hi', stream: true }),
    });
    return res.text();
  }

  it('never completes empty, broken or unusable Codex turns', async () => {
    for (const parts of [
      ['[DONE]'], [streamChunk({ reasoning_content: 'only' }, 'stop')],
      [streamChunk({ content: 'partial' })], [streamChunk({ content: 'partial' }), { error: { message: 'broken' } }],
      [streamChunk({ tool_calls: [{ function: { arguments: '{}' } }] }, 'tool_calls')],
      [streamChunk({ tool_calls: [{ function: { name: 'calc', arguments: '{' } }] }, 'tool_calls')],
    ]) {
      const text = await codexStream(parts);
      expect(text).toContain('event: response.failed');
      expect(text).not.toContain('event: response.completed');
      expect(text).not.toContain('event: response.output_item.done');
    }
  });

  it('reports truncated turns without dispatching partial calls', async () => {
    const text = await codexStream([streamChunk({ content: 'partial' }, 'length')]);
    expect(text).toContain('event: response.incomplete');
    expect(text).toContain('max_output_tokens');
    expect(text).not.toContain('event: response.completed');
  });

  it('restores fragmented names and arguments for tool-only turns', async () => {
    const text = await codexStream([
      streamChunk({ tool_calls: [{ index: 0, id: 'call_x', function: { name: 'ca', arguments: '{' } }] }),
      streamChunk({ tool_calls: [{ index: 0, function: { name: 'lc', arguments: '}' } }] }, 'tool_calls'), '[DONE]',
    ]);
    expect(text).toContain('event: response.completed');
    expect(text).toContain('"name":"calc"');
    expect(text).toContain('"call_id":"call_x"');
    expect(text).toContain('"arguments":"{}"');
  });

  it('translates streaming responses into response.* SSE events', async () => {
    const { app, fetchMock } = setup({ providers, customAliases: [], mode: 'free' });
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          streamChunk({ role: 'assistant', content: 'He' }),
          streamChunk({ content: 'llo' }),
          streamChunk({}, 'stop'),
          { choices: [], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
          '[DONE]',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    const res = await app.request('/v1/responses', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ model: 'ft-auto', input: 'hi', stream: true }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    const parsed = text
      .split('\n\n')
      .filter(Boolean)
      .map((block) => {
        const type = /^event: (.+)$/m.exec(block)?.[1] ?? '';
        const data = JSON.parse(block.replace(/^event: .+\n/, '').replace(/^data: /, '')) as Record<string, any>;
        return { type, data };
      });
    expect(parsed[0]!.type).toBe('response.created');
    expect(parsed[parsed.length - 1]!.type).toBe('response.completed');
    const deltas = parsed.filter((p) => p.type === 'response.output_text.delta').map((p) => p.data.delta);
    expect(deltas.join('')).toBe('Hello');
    const completed = parsed[parsed.length - 1]!.data.response;
    expect(completed.output[0].content[0].text).toBe('Hello');
    expect(completed.usage).toMatchObject({ input_tokens: 4, output_tokens: 2, total_tokens: 6 });
  });
});

describe('probe and health', () => {
  it('probe uses provider credentials and reports latency', async () => {
    const p = provider({ id: 'p1', name: 'P1', models: [{ id: 'm1' }] });
    const { runtime, fetchMock } = setup({ providers: [p], customAliases: [], mode: 'normal' });
    fetchMock.mockResolvedValueOnce(jsonResponse({ choices: [] }));
    const res = await runtime.probe(p, 'm1');
    expect(res).toMatchObject({ ok: true, status: 200 });
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
    const sent = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as Record<string, unknown>;
    expect(sent.model).toBe('m1');
    expect(sent.max_tokens).toBe(1);

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { message: 'bad key' } }, 401));
    const bad = await runtime.probe(p, 'm1');
    expect(bad).toMatchObject({ ok: false, status: 401, message: 'bad key' });
  });

  it('reports healthz without auth', async () => {
    const { app } = setup({ providers: [], customAliases: [], mode: 'free' });
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, name: 'ftoken-gateway', mode: 'free' });
  });
});
