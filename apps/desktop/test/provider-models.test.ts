import { describe, expect, it } from 'vitest';
import {
  defaultProviderExpanded,
  filterModels,
  matchesModelQuery,
  providerMatchesQuery,
  serializeModelTags,
  tagsEditPatch,
  withFreeFlag,
} from '../src/renderer/src/lib/provider-models';

const models = [
  { id: 'deepseek-v4.1-flash', free: true, enabled: true, tags: ['free', 'fast'], label: 'DeepSeek Flash' },
  { id: 'qwen3.8-max', free: false, enabled: true, tags: ['smart'] },
  { id: 'old-model', free: false, enabled: false, tags: [] },
];

describe('provider model helpers', () => {
  it('keeps the free checkbox and free tag in sync when toggled', () => {
    expect(withFreeFlag(false, 'fast, free')).toEqual({ free: false, tags: 'fast' });
    expect(withFreeFlag(true, 'fast, smart')).toEqual({ free: true, tags: 'fast, smart, free' });
    expect(withFreeFlag(false, 'free')).toEqual({ free: false, tags: '' });
  });

  it('only changes the free flag when the free tag itself is added or removed', () => {
    expect(tagsEditPatch('fast, free', 'fast')).toEqual({ tags: 'fast, free', free: true });
    expect(tagsEditPatch('fast', 'fast, free')).toEqual({ tags: 'fast', free: false });
    expect(tagsEditPatch('fast, smart', 'fast')).toEqual({ tags: 'fast, smart' });
  });

  it('serializes tags with the checkbox as the source of truth', () => {
    expect(serializeModelTags('free, fast', false)).toEqual(['fast']);
    expect(serializeModelTags('fast', true)).toEqual(['fast', 'free']);
    expect(serializeModelTags('fast, free, free', true)).toEqual(['fast', 'free']);
  });

  it('searches model ids, labels and tags with multi-term queries', () => {
    expect(matchesModelQuery(models[0]!, 'deepseek flash')).toBe(true);
    expect(matchesModelQuery(models[0]!, 'fast')).toBe(true);
    expect(matchesModelQuery(models[0]!, 'qwen')).toBe(false);
    expect(filterModels(models, { query: 'qwen' }).map((m) => m.id)).toEqual(['qwen3.8-max']);
    expect(filterModels(models, { filter: 'free' }).map((m) => m.id)).toEqual(['deepseek-v4.1-flash']);
    expect(filterModels(models, { filter: 'disabled' }).map((m) => m.id)).toEqual(['old-model']);
    expect(filterModels(models, { query: 'qwen', filter: 'enabled' }).map((m) => m.id)).toEqual(['qwen3.8-max']);
  });

  it('filters providers by metadata and collapses large model lists by default', () => {
    const provider = { name: '阿里云百炼', slug: 'aliyun-bailian', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', notes: '注册送额度' };
    expect(providerMatchesQuery(provider, '阿里云')).toBe(true);
    expect(providerMatchesQuery(provider, 'dashscope')).toBe(true);
    expect(providerMatchesQuery(provider, 'aliyun 额度')).toBe(true);
    expect(providerMatchesQuery(provider, 'deepseek')).toBe(false);
    expect(defaultProviderExpanded(1)).toBe(true);
    expect(defaultProviderExpanded(197)).toBe(false);
  });
});
