import { describe, expect, it } from 'vitest';
import {
  getPlatformClaimGuide,
  recommendedModelsForPlatform,
  SIGNUP_FREE_PLATFORM_SLUGS,
} from '../src/shared/claim-guides';

describe('platform claim guides', () => {
  it('provides signup free-quota guidance for Aliyun Bailian', () => {
    const guide = getPlatformClaimGuide({
      slug: 'aliyun-bailian',
      name: '阿里云百炼',
      console_url: 'https://bailian.console.aliyun.com',
      website: 'https://www.aliyun.com/product/bailian',
      api_base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      protocol: 'openai',
    });
    expect(guide.featured).toBe(true);
    expect(guide.badge).toContain('免费额度');
    expect(guide.summary).toContain('新人免费额度');
    expect(guide.keyPageUrl).toContain('bailian.console.aliyun.com');
    expect(guide.steps.some((s) => s.includes('API Key'))).toBe(true);
    expect(guide.suggestedModels).toContain('qwen-plus');
    expect(guide.tip).toContain('dashscope.aliyuncs.com/compatible-mode/v1');
    expect(SIGNUP_FREE_PLATFORM_SLUGS[0]).toBe('aliyun-bailian');
  });

  it('falls back to provider console/base URL for platforms without overrides', () => {
    const guide = getPlatformClaimGuide({
      slug: 'custom-free',
      name: 'Custom Free',
      console_url: null,
      website: 'https://console.custom-free.example',
      api_base_url: 'https://api.custom-free.example/v1',
      protocol: 'openai',
    });
    expect(guide.featured).toBe(false);
    expect(guide.summary).toContain('Custom Free');
    expect(guide.steps.length).toBeGreaterThanOrEqual(4);
    expect(guide.keyPageUrl).toBe('https://console.custom-free.example');
    expect(guide.tip).toContain('https://api.custom-free.example/v1');
    expect(recommendedModelsForPlatform('custom-free')).toEqual([]);
  });

  it('returns defensive copies of recommended model IDs', () => {
    const models = recommendedModelsForPlatform('aliyun-bailian');
    expect(models).toEqual(expect.arrayContaining(['qwen-plus', 'qwen-turbo']));
    models.push('mutated');
    expect(recommendedModelsForPlatform('aliyun-bailian')).not.toContain('mutated');
    expect(recommendedModelsForPlatform('unknown-platform')).toEqual([]);
    expect(recommendedModelsForPlatform(null)).toEqual([]);
  });
});
