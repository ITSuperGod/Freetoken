import { describe, expect, it } from 'vitest';
import {
  buildClaudeSettings,
  buildCodexConfig,
  buildCodexModelCatalog,
  buildOpencodeConfig,
  buildOpencodeProvider,
  modelKeyForGateway,
  removeClaudeSettings,
  removeOpencodeConfig,
} from '../src/ccswitch/builders';
import { computeCost, estimateUsage, normalizeOpenAIUsage } from '../src/routing/pricing';

const base = 'http://127.0.0.1:18610';
const token = 'ft-local-abc';

describe('ccswitch builders', () => {
  it('builds OpenCode provider with models and baseURL /v1', () => {
    const provider = buildOpencodeProvider({ gatewayBaseUrl: base + '/', token });
    expect(provider).toMatchObject({
      npm: '@ai-sdk/openai-compatible',
      name: 'Ftoken',
      options: { baseURL: `${base}/v1`, apiKey: token },
    });
    expect(Object.keys(provider.models)).toEqual(['auto', 'free', 'normal', 'fast', 'smart', 'reasoning']);
  });

  it('merges OpenCode config without dropping existing providers/settings', () => {
    const existing = {
      $schema: 'https://opencode.ai/config.json',
      model: 'anthropic/claude',
      provider: { anthropic: { options: { apiKey: 'x' } } },
      theme: 'dark',
    };
    const patched = buildOpencodeConfig(existing, {
      gatewayBaseUrl: base,
      token,
      setDefaultModel: true,
      customAliases: [{ id: 'ft-x-coding', label: 'Coding', targets: [] }],
    });
    expect(patched.model).toBe('freetoken/auto');
    expect(patched.theme).toBe('dark');
    expect((patched.provider as any).anthropic).toEqual({ options: { apiKey: 'x' } });
    expect((patched.provider as any).freetoken.options.baseURL).toBe(`${base}/v1`);
    expect(Object.keys((patched.provider as any).freetoken.models)).toContain('x-coding');

    const withoutDefault = buildOpencodeConfig(existing, { gatewayBaseUrl: base, token });
    expect(withoutDefault.model).toBe('anthropic/claude');

    const removed = removeOpencodeConfig(patched);
    expect((removed.provider as any).freetoken).toBeUndefined();
    expect((removed.provider as any).anthropic).toBeDefined();
    expect(removed.model).toBeUndefined();
  });

  it('builds and removes Claude Code settings env', () => {
    const existing = { theme: 'dark', env: { FOO: 'bar', ANTHROPIC_MODEL: 'old' } };
    const patched = buildClaudeSettings(existing, { gatewayBaseUrl: base, token });
    expect(patched).toMatchObject({
      theme: 'dark',
      env: {
        FOO: 'bar',
        ANTHROPIC_BASE_URL: base,
        ANTHROPIC_AUTH_TOKEN: token,
        ANTHROPIC_MODEL: 'ft-auto',
        ANTHROPIC_SMALL_FAST_MODEL: 'ft-fast',
      },
    });
    const removed = removeClaudeSettings(patched);
    expect(removed).toMatchObject({ theme: 'dark', env: { FOO: 'bar' } });
    expect((removed.env as any).ANTHROPIC_BASE_URL).toBeUndefined();
  });

  it('builds Codex TOML-shaped config', () => {
    const cfg = buildCodexConfig({ approval_policy: 'on-request', model: 'gpt-5' }, { gatewayBaseUrl: base, token });
    expect(cfg).toMatchObject({
      approval_policy: 'on-request',
      model: 'ft-auto',
      model_provider: 'freetoken',
      model_providers: {
        freetoken: {
          name: 'Ftoken',
          base_url: `${base}/v1`,
          wire_api: 'responses',
          experimental_bearer_token: token,
        },
      },
    });
  });

  it('builds Codex catalog entries with reasoning metadata', () => {
    const catalog = buildCodexModelCatalog({
      customAliases: [{ id: 'ft-x-coding', label: 'Coding', targets: [] }],
    });
    for (const entry of catalog.models) {
      expect(entry).toMatchObject({
        shell_type: 'unified_exec',
        support_verbosity: false,
        truncation_policy: { mode: 'tokens', limit: 10000 },
        experimental_supported_tools: [],
        base_instructions: expect.any(String),
      });
    }
    const model = catalog.models.find((entry) => entry.slug === 'ft-auto');
    expect(model).toMatchObject({
      display_name: 'Ftoken Auto',
      description: expect.any(String),
      visibility: 'list',
      supported_in_api: true,
      default_reasoning_level: 'medium',
      supported_reasoning_levels: [
        { effort: 'low' },
        { effort: 'medium' },
        { effort: 'high' },
      ],
    });
    expect(catalog.models.find((entry) => entry.slug === 'ft-x-coding')).toMatchObject({
      display_name: 'Coding',
      supported_reasoning_levels: expect.any(Array),
    });
  });

  it('maps virtual ids to client model keys', () => {
    expect(modelKeyForGateway('ft-auto')).toBe('auto');
    expect(modelKeyForGateway('ft-x-coding')).toBe('x-coding');
  });
});

describe('pricing', () => {
  it('normalizes OpenAI usage including cached tokens', () => {
    expect(
      normalizeOpenAIUsage({
        prompt_tokens: 1000,
        completion_tokens: 200,
        total_tokens: 1200,
        prompt_tokens_details: { cached_tokens: 400 },
      }),
    ).toEqual({ promptTokens: 1000, completionTokens: 200, totalTokens: 1200, cachedTokens: 400 });
    expect(normalizeOpenAIUsage(null)).toBeNull();
    expect(normalizeOpenAIUsage({})).toBeNull();
  });

  it('computes cost with cache pricing', () => {
    const usage = { promptTokens: 1_000_000, completionTokens: 500_000, totalTokens: 1_500_000, cachedTokens: 400_000 };
    // 600k*2 + 400k*0.5 + 500k*8 = 1.2 + 0.2 + 4 = 5.4
    expect(computeCost(usage, { inputPer1m: 2, outputPer1m: 8, cacheReadPer1m: 0.5 }, false)).toBe(5.4);
    expect(computeCost(usage, { inputPer1m: 2, outputPer1m: 8 }, true)).toBe(0);
    expect(computeCost(usage, {}, false)).toBeNull();
    // 未配置缓存价格时按输入价计算
    expect(computeCost(usage, { inputPer1m: 2, outputPer1m: 8 }, false)).toBe(6);
  });

  it('estimates usage when upstream omits usage', () => {
    const est = estimateUsage([{ role: 'user', content: 'hello world' }], '你好，世界');
    expect(est.promptTokens).toBeGreaterThan(0);
    expect(est.completionTokens).toBeGreaterThan(0);
    expect(est.totalTokens).toBe(est.promptTokens + est.completionTokens);
  });
});
