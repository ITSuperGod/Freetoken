import { describe, expect, it } from 'vitest';
import { resolveCandidates, targetKey } from '../src/models/policy';
import type { CustomAlias, ProviderConfig } from '../src/providers/types';

function provider(partial: Partial<ProviderConfig> & Pick<ProviderConfig, 'id' | 'name'>): ProviderConfig {
  return {
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-x',
    priority: 100,
    enabled: true,
    models: [],
    ...partial,
  };
}

const paidFirst = provider({
  id: 'paid',
  name: 'PaidProvider',
  priority: 1,
  models: [
    { id: 'gpt-big', tags: ['smart', 'reasoning'], inputPer1m: 10, outputPer1m: 20 },
    { id: 'gpt-fast', tags: ['fast'] },
  ],
});

const freeSecond = provider({
  id: 'free',
  name: 'FreeProvider',
  priority: 2,
  models: [
    { id: 'free-fast', free: true, tags: ['fast', 'smart'] },
    { id: 'free-slow', free: true, quota: { value: 1_000_000, unit: 'tokens', resetPeriod: 'daily' } },
  ],
});

const disabled = provider({
  id: 'off',
  name: 'Disabled',
  priority: 0,
  enabled: false,
  models: [{ id: 'free-x', free: true, tags: ['fast'] }],
});

const providers = [freeSecond, paidFirst, disabled];

const customAliases: CustomAlias[] = [
  { id: 'ft-x-coding', label: 'Coding', targets: ['free:free-fast', 'paid:gpt-big', 'off:free-x'] },
];

describe('resolveCandidates', () => {
  it('applies canonical per-mode order only after filtering and appends new candidates', () => {
    const routeOrders = { 'free:ft-auto': ['paid:gpt-big', 'gone:x', 'free:free-slow'] };
    const input = { providers, requestedModel: 'auto', routeOrders };
    expect(resolveCandidates({ ...input, mode: 'free' }).candidates.map(targetKey)).toEqual(['free:free-slow', 'free:free-fast']);
    expect(resolveCandidates({ ...input, mode: 'normal' }).candidates.map(targetKey)[0]).toBe('paid:gpt-big');
    expect(resolveCandidates({ ...input, requestedModel: 'ft-free', mode: 'normal' }).candidates.map(targetKey)[0]).toBe('free:free-fast');
  });
  it('normal mode follows provider priority and includes all models', () => {
    const res = resolveCandidates({ requestedModel: 'ft-auto', providers, mode: 'normal' });
    expect(res.error).toBeUndefined();
    expect(res.effectiveMode).toBe('normal');
    expect(res.candidates.map(targetKey)).toEqual([
      'paid:gpt-big',
      'paid:gpt-fast',
      'free:free-fast',
      'free:free-slow',
    ]);
  });

  it('free mode only includes models marked free, ordered by priority', () => {
    const res = resolveCandidates({ requestedModel: 'auto', providers, mode: 'free' });
    expect(res.canonicalModel).toBe('ft-auto');
    expect(res.effectiveMode).toBe('free');
    expect(res.candidates.map(targetKey)).toEqual(['free:free-fast', 'free:free-slow']);
    expect(res.candidates.every((c) => c.isFree)).toBe(true);
  });

  it('ft-free is always free even in normal mode, and never falls back to paid', () => {
    const res = resolveCandidates({ requestedModel: 'ft-free', providers, mode: 'normal' });
    expect(res.effectiveMode).toBe('free');
    expect(res.candidates.map(targetKey)).toEqual(['free:free-fast', 'free:free-slow']);
  });

  it('ft-normal is always normal even in free mode', () => {
    const res = resolveCandidates({ requestedModel: 'freetoken/normal', providers, mode: 'free' });
    expect(res.effectiveMode).toBe('normal');
    expect(res.candidates).toHaveLength(4);
  });

  it('filters by tags for fast/smart/reasoning', () => {
    const fast = resolveCandidates({ requestedModel: 'ft-fast', providers, mode: 'normal' });
    expect(fast.candidates.map(targetKey)).toEqual(['paid:gpt-fast', 'free:free-fast']);
    const smart = resolveCandidates({ requestedModel: 'smart', providers, mode: 'normal' });
    expect(smart.candidates.map(targetKey)).toEqual(['paid:gpt-big', 'free:free-fast']);
    const reasoning = resolveCandidates({ requestedModel: 'ft-reasoning', providers, mode: 'free' });
    expect(reasoning.candidates.map(targetKey)).toEqual(['paid:gpt-big']);
  });

  it('returns a clear error when no free models exist', () => {
    const res = resolveCandidates({ requestedModel: 'ft-free', providers: [paidFirst], mode: 'free' });
    expect(res.candidates).toEqual([]);
    expect(res.error?.code).toBe('no_free_models');
  });

  it('resolves custom aliases in listed order and drops disabled targets', () => {
    const res = resolveCandidates({
      requestedModel: 'freetoken/x-coding',
      providers,
      mode: 'free',
      customAliases,
    });
    expect(res.candidates.map(targetKey)).toEqual(['free:free-fast', 'paid:gpt-big']);
    const missing = resolveCandidates({ requestedModel: 'ft-x-unknown', providers, mode: 'normal', customAliases });
    expect(missing.error?.code).toBe('unknown_custom_alias');
  });

  it('supports provider-forced and passthrough models', () => {
    const forced = resolveCandidates({ requestedModel: 'FreeProvider/free-slow', providers, mode: 'normal' });
    expect(forced.candidates.map(targetKey)).toEqual(['free:free-slow']);

    const sharedProviders = [
      provider({ id: 'a', name: 'A', priority: 2, models: [{ id: 'm1' }] }),
      provider({ id: 'b', name: 'B', priority: 1, models: [{ id: 'm1' }, { id: 'm2' }] }),
    ];
    const pass = resolveCandidates({ requestedModel: 'm1', providers: sharedProviders, mode: 'normal' });
    expect(pass.kind).toBe('passthrough');
    expect(pass.candidates.map(targetKey)).toEqual(['b:m1', 'a:m1']);
    expect(resolveCandidates({ requestedModel: 'nope', providers: sharedProviders, mode: 'normal' }).error?.code).toBe(
      'no_matching_model',
    );
  });
});
