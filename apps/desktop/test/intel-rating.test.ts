import { describe, expect, it } from 'vitest';
import { offerSchema } from '@freetoken/core';
import { filterAndSortOffers, intelScore, offerOrigins } from '../src/renderer/src/lib/intel';
import { filterModels, modelOrigin } from '../src/renderer/src/lib/provider-models';

describe('intel model families and scores', () => {
  const offer = offerSchema.parse({ id: 1, title: '多模型', kind: 'event', free_models: ['Qwen/Qwen3', 'google/gemini-3'], confidence: 1, evidence: [{ quote: 'free' }] });
  const filter = { provider: '', search: '', status: '', kind: '', onlyPlayable: false, sort: 'score' as const };
  it('supports mixed offers and combines model origin with free status', () => {
    expect(offerOrigins(offer)).toEqual(['国模', '海外模型']);
    expect(modelOrigin('vendor/private')).toBe('未识别');
    expect(filterAndSortOffers([offer], [], { ...filter, origin: '海外模型' })).toHaveLength(1);
    expect(filterModels([{ id: 'deepseek-r1', free: true }, { id: 'glm-4' }, { id: 'gpt-5', free: true }], { filter: 'free', origin: '国模' })).toEqual([{ id: 'deepseek-r1', free: true }]);
  });
  it('supports older snapshots and ranks community feedback, stale and expired offers', () => {
    const bad = { ...offer, id: 2, feedback: { ok: 0, failed: 5, ratings: 2, stars: 1 } };
    expect(intelScore(offer).score).toBe(81);
    expect(intelScore(bad).score).toBeLessThan(intelScore(offer).score);
    expect(intelScore({ ...offer, status: 'stale' }).score).toBe(51);
    expect(intelScore({ ...offer, ends_at: '2020-01-01' }).score).toBe(0);
    expect(filterAndSortOffers([bad, offer], [], filter)[0]).toBe(offer);
    expect(filterAndSortOffers([bad, offer], [], { ...filter, status: 'reported' })).toEqual([bad]);
  });
});
