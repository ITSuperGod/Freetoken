import { expect, it } from 'vitest';
import { offerSchema, providerSchema } from '@freetoken/core';
import { claimList } from '../src/renderer/src/lib/claim-list';
import { claimUrl } from '../src/main/claim-helpers';

const p = providerSchema.parse({ id: 1, name: '示例', slug: 'example', aliases: ['别名'], domains: ['demo.test'] });
const offer = offerSchema.parse({ id: 1, provider_slug: 'example', title: '注册', free_models: ['Qwen3'] });
const expired = { ...offer, id: 3, status: 'expired' };
const soon = { ...offer, id: 2, ends_at: '2099-01-01', confidence: 1 };
it('searches combined aliases, domains, model and activity id', () => {
  expect(claimList([offer], [p], '别名 DEMO.TEST qwen #1 国模', 'name')).toEqual([offer]);
  expect(claimList([offer], [p], '不存在', 'name')).toEqual([]);
});
it('orders active offers ahead of expired offers unless latest requested', () => {
  const list = [expired, offer, soon];
  for (const sort of ['recommended','score','deadline'] as const) expect(claimList(list, [p], '', sort)[0]).toBe(soon);
  expect(claimList(list, [p], '', 'newest')[0]).toBe(expired);
});
it('normalizes first open and subsequent browser navigation alike', () => {
  expect(claimUrl('demo.test:8080/a?b=1#ok')).toBe('https://demo.test:8080/a?b=1#ok');
  expect(claimUrl(' http://demo.test ')).toBe('http://demo.test/');
  for (const bad of ['file:///demo','javascript:alert(1)','', 'https://bad address']) expect(() => claimUrl(bad)).toThrow();
});
