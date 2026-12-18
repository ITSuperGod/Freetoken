import { describe, expect, it } from 'vitest';
import { normalizeModelId } from '../src/models/aliases';

const providers = [
  { id: 'p1', slug: 'siliconflow', name: '硅基流动' },
  { id: 'p2', slug: 'deepseek', name: 'DeepSeek' },
];

describe('normalizeModelId', () => {
  it.each([
    ['auto', 'ft-auto'],
    ['AUTO', 'ft-auto'],
    ['ft-auto', 'ft-auto'],
    ['freetoken/auto', 'ft-auto'],
    ['ft/auto', 'ft-auto'],
    ['free', 'ft-free'],
    ['ft/smart', 'ft-smart'],
    ['freetoken/reasoning', 'ft-reasoning'],
    ['x-coding', 'ft-x-coding'],
    ['ft-x-coding', 'ft-x-coding'],
    ['freetoken/x-coding-2', 'ft-x-coding-2'],
  ])('maps %s → %s as virtual', (input, canonical) => {
    const res = normalizeModelId(input, providers);
    expect(res.kind).toBe('virtual');
    expect(res.canonical).toBe(canonical);
  });

  it('maps provider prefixed requests to forced provider', () => {
    expect(normalizeModelId('siliconflow/Qwen/Qwen3-8B', providers)).toMatchObject({
      kind: 'provider',
      providerId: 'p1',
      modelId: 'Qwen/Qwen3-8B',
    });
    expect(normalizeModelId('DeepSeek/deepseek-flash', providers)).toMatchObject({
      kind: 'provider',
      providerId: 'p2',
      modelId: 'deepseek-flash',
    });
  });

  it('treats unknown models as passthrough', () => {
    expect(normalizeModelId('gpt-4o-mini', providers)).toMatchObject({
      kind: 'passthrough',
      modelId: 'gpt-4o-mini',
    });
    expect(normalizeModelId('openai/gpt-4o-mini', providers)).toMatchObject({
      kind: 'passthrough',
      modelId: 'openai/gpt-4o-mini',
    });
  });

  it('strips gateway prefix for non-virtual model keys', () => {
    expect(normalizeModelId('freetoken/deepseek-chat', providers)).toMatchObject({
      kind: 'passthrough',
      modelId: 'deepseek-chat',
    });
  });
});
