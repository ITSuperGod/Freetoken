import { describe, expect, it } from 'vitest';
import { fetchModelIds, mergeModelIds, modelListUrls, parseModelIds } from '../src/main/model-catalog';
import { jsonResponse } from './helpers';

describe('model-catalog', () => {
  it('parses common model list response formats', () => {
    expect(parseModelIds({ object: 'list', data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] })).toEqual([
      'deepseek-chat',
      'deepseek-reasoner',
    ]);
    expect(parseModelIds({ data: [{ id: 'claude-sonnet-4', display_name: 'Claude' }] })).toEqual(['claude-sonnet-4']);
    expect(parseModelIds({ models: [{ name: 'models/gemini-2.5-flash' }, { name: 'models/gemini-2.5-pro' }] })).toEqual([
      'gemini-2.5-flash',
      'gemini-2.5-pro',
    ]);
    expect(parseModelIds({ models: [{ model: 'qwen2.5:7b' }] })).toEqual(['qwen2.5:7b']);
    expect(parseModelIds({ data: { models: [{ model_id: 'glm-4-flash' }] } })).toEqual(['glm-4-flash']);
    expect(parseModelIds(['free-a', ' free-a ', 'free-b'])).toEqual(['free-a', 'free-b']);
    expect(parseModelIds({ data: [{ id: '' }, { id: 123 }, null] })).toEqual([]);
    expect(parseModelIds(null)).toEqual([]);
    expect(parseModelIds('<html>')).toEqual([]);
  });

  it('builds candidate endpoints and merges IDs without duplicates', () => {
    expect(modelListUrls('https://api.example.com/v1/')).toEqual([
      'https://api.example.com/v1/models',
      'https://api.example.com/models',
    ]);
    expect(modelListUrls('https://api.anthropic.com')).toEqual([
      'https://api.anthropic.com/models',
      'https://api.anthropic.com/v1/models',
    ]);
    expect(mergeModelIds(['a', 'b'], ['b', 'c'], ['models/d'])).toEqual(['a', 'b', 'c', 'd']);
  });

  it('falls back from /models to /v1/models and sends bearer key', async () => {
    const seen: Array<{ url: string; auth?: string }> = [];
    const res = await fetchModelIds({
      baseUrl: 'https://api.example.com',
      apiKey: 'sk-test-123456',
      fetchImpl: async (url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seen.push({ url, auth: headers.Authorization });
        if (url.endsWith('/models') && !url.includes('/v1/')) return jsonResponse({ error: 'not found' }, 404);
        return jsonResponse({ data: [{ id: 'free-model' }, { id: 'smart-model' }] });
      },
    });
    expect(res.ok).toBe(true);
    expect(res.models).toEqual(['free-model', 'smart-model']);
    expect(res.endpoint).toBe('https://api.example.com/v1/models');
    expect(res.authFailed).toBe(false);
    expect(seen[0]).toEqual({ url: 'https://api.example.com/models', auth: 'Bearer sk-test-123456' });
  });

  it('reports auth failures without throwing', async () => {
    const res = await fetchModelIds({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-bad-key-000000',
      fetchImpl: async () => jsonResponse({ error: { message: 'invalid api key' } }, 401),
    });
    expect(res.ok).toBe(false);
    expect(res.authFailed).toBe(true);
    expect(res.status).toBe(401);
    expect(res.models).toEqual([]);
    expect(res.message).toContain('HTTP 401');
  });

  it('adds protocol-specific headers and custom headers', async () => {
    const seenHeaders: Record<string, string>[] = [];
    const res = await fetchModelIds({
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-123456',
      protocol: 'anthropic',
      headers: { 'X-Custom': 'yes' },
      fetchImpl: async (url, init) => {
        seenHeaders.push({ ...((init?.headers ?? {}) as Record<string, string>) });
        if (url === 'https://api.anthropic.com/models') return jsonResponse({ error: 'not found' }, 404);
        return jsonResponse({ data: [{ id: 'claude-sonnet-4' }] });
      },
    });
    expect(res.ok).toBe(true);
    expect(res.models).toEqual(['claude-sonnet-4']);
    const headers = seenHeaders[0]!;
    expect(headers['x-api-key']).toBe('sk-ant-123456');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['X-Custom']).toBe('yes');
  });

  it('handles empty model lists, network errors and bad URLs', async () => {
    const empty = await fetchModelIds({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test-123456',
      fetchImpl: async () => jsonResponse({ data: [] }),
    });
    expect(empty.ok).toBe(false);
    expect(empty.message).toContain('未解析到模型 ID');

    const net = await fetchModelIds({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test-123456',
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    expect(net.ok).toBe(false);
    expect(net.message).toContain('ECONNREFUSED');

    const bad = await fetchModelIds({
      baseUrl: 'ftp://example.com',
      apiKey: 'sk-test-123456',
      fetchImpl: async () => jsonResponse({}),
    });
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain('Base URL');
  });
});
