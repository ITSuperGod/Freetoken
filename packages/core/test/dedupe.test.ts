import { describe, expect, it } from 'vitest';
import { dedupeIntelEvents, dedupeIntelSnapshot, isDuplicateIntelOffer } from '../src';
import type { IntelEvent, IntelSnapshot, Offer } from '../src';

function makeOffer(overrides: Partial<Offer> & Pick<Offer, 'id' | 'title'>): Offer {
  return {
    provider_slug: 'aliyun-bailian',
    provider_name: '阿里云百炼',
    kind: 'signup_credit',
    summary: null,
    quota: { value: 70000000, unit: 'tokens', reset_period: 'one_time', reset_tz: 'Asia/Shanghai' },
    free_models: [],
    eligibility: {},
    rate_limits: {},
    api_base_url: null,
    protocol: 'openai',
    starts_at: null,
    ends_at: null,
    status: 'verified',
    confidence: 0.9,
    last_verified_at: '2026-12-18T10:00:00+08:00',
    source_url: 'https://example.com/offer',
    evidence: [],
    claim_playbooks: [],
    ...overrides,
  };
}

function makeSnapshot(offers: Offer[]): IntelSnapshot {
  return {
    version: 'test-version',
    generated_at: '2026-12-18T10:00:00+08:00',
    events_cursor: 0,
    providers: [
      {
        id: 1,
        slug: 'aliyun-bailian',
        name: '阿里云百炼',
        name_en: null,
        website: null,
        docs_url: null,
        console_url: null,
        api_base_url: null,
        protocol: 'openai',
        status: 'active',
        regions: [],
        tags: [],
        domains: [],
        aliases: [],
      },
      {
        id: 2,
        slug: 'baidu-qianfan',
        name: '百度千帆',
        name_en: null,
        website: null,
        docs_url: null,
        console_url: null,
        api_base_url: null,
        protocol: 'openai',
        status: 'active',
        regions: [],
        tags: [],
        domains: [],
        aliases: [],
      },
    ],
    offers,
    prices: [],
  };
}

function makeEvent(overrides: Partial<IntelEvent> & Pick<IntelEvent, 'id' | 'title'>): IntelEvent {
  return {
    type: 'offer_created',
    provider_id: 1,
    offer_id: null,
    payload: {},
    created_at: '2026-12-18T10:00:00+08:00',
    ...overrides,
  };
}

describe('intel deduplication', () => {
  it('merges duplicate offers with same provider/kind/quota and merges evidence, models and playbooks', () => {
    const offers = [
      makeOffer({
        id: 1,
        provider_slug: 'baidu-qianfan',
        provider_name: '百度千帆',
        title: '千帆大模型平台新用户免费Tokens额度',
        quota: { value: 1000000, unit: 'tokens', reset_period: 'one_time', reset_tz: 'Asia/Shanghai' },
        confidence: 0.92,
        evidence: [{ url: 'https://cloud.baidu.cn/doc/a', quote: '新用户免费100万', fetched_at: null }],
        free_models: ['ernie-4.0'],
        source_url: 'https://cloud.baidu.cn/doc/a',
      }),
      makeOffer({
        id: 2,
        provider_slug: 'baidu-qianfan',
        provider_name: '百度千帆',
        title: '千帆新用户免费Tokens额度（每模型100万）',
        quota: { value: 1000000, unit: 'tokens', reset_period: 'one_time', reset_tz: null },
        confidence: 0.95,
        evidence: [{ url: 'https://cloud.baidu.com/doc/b', quote: '每模型100万免费Tokens', fetched_at: null }],
        free_models: ['ernie-4.0', 'ernie-speed'],
        claim_playbooks: [
          {
            id: 1,
            platform: 'baidu-qianfan',
            kind: 'manual',
            steps: [],
            guide: ['注册并领取'],
            adapter_version: '1',
            last_tested_at: null,
            success_rate: null,
          },
        ],
        source_url: 'https://cloud.baidu.com/doc/b',
      }),
      makeOffer({
        id: 3,
        provider_slug: 'baidu-qianfan',
        provider_name: '百度千帆',
        title: '千帆新用户免费Tokens额度（每模型100万）',
        quota: { value: 1000000, unit: 'tokens', reset_period: 'one_time', reset_tz: null },
        confidence: 0.8,
        evidence: [{ url: 'https://cloud.baidu.com/doc/b#1', quote: '每模型100万免费Tokens', fetched_at: null }],
        source_url: 'https://cloud.baidu.com/doc/b',
      }),
    ];

    const deduped = dedupeIntelSnapshot(makeSnapshot(offers));
    expect(deduped.snapshot.offers).toHaveLength(1);
    const offer = deduped.snapshot.offers[0]!;
    expect(offer.id).toBe(2);
    expect(offer.evidence).toHaveLength(2);
    expect(offer.free_models).toEqual(['ernie-4.0', 'ernie-speed']);
    expect(offer.claim_playbooks).toHaveLength(1);
    expect(deduped.offerIdMap.get(1)).toBe(2);
    expect(deduped.offerIdMap.get(2)).toBe(2);
    expect(deduped.offerIdMap.get(3)).toBe(2);
  });

  it('keeps distinct campaigns separate even with same provider, kind and quota', () => {
    const numberedA = makeOffer({ id: 1, title: '新人礼01：注册送 100 万 Tokens', source_url: 'https://example.com/1' });
    const numberedB = makeOffer({ id: 2, title: '新人礼02：注册送 100 万 Tokens', source_url: 'https://example.com/2' });
    expect(isDuplicateIntelOffer(numberedA, numberedB)).toBe(false);

    const register = makeOffer({ id: 3, title: '校园开发者认证计划 100 万 Tokens', source_url: 'https://example.com/3' });
    const invite = makeOffer({ id: 4, title: '邀请好友奖励 100 万 Tokens', source_url: 'https://example.com/4' });
    expect(isDuplicateIntelOffer(register, invite)).toBe(false);

    const deduped = dedupeIntelSnapshot(makeSnapshot([numberedA, numberedB, register, invite]));
    expect(deduped.snapshot.offers).toHaveLength(4);
  });

  it('does not merge across providers or conflicting quotas', () => {
    const cerebras = makeOffer({
      id: 1,
      provider_slug: 'cerebras',
      title: 'Cerebras 新账号赠送额度',
      quota: { value: 5, unit: 'USD', reset_period: 'one_time', reset_tz: null },
      source_url: 'https://www.cerebras.ai/pricing',
    });
    const openai = makeOffer({
      id: 2,
      provider_slug: 'openai',
      title: 'Cerebras 新账号赠送额度',
      quota: { value: 5, unit: 'USD', reset_period: 'one_time', reset_tz: null },
      source_url: 'https://openai.com/api-pricing',
    });
    expect(isDuplicateIntelOffer(cerebras, openai)).toBe(false);

    const small = makeOffer({ id: 3, title: '新用户 2500 万 Tokens 免费试用', source_url: 'https://example.com/a' });
    const large = makeOffer({
      id: 4,
      title: '新用户 7000 万 Tokens 免费试用',
      quota: { value: 70000000, unit: 'tokens', reset_period: 'one_time', reset_tz: null },
      source_url: 'https://example.com/b',
    });
    expect(isDuplicateIntelOffer(small, large)).toBe(false);

    const sg = makeOffer({
      id: 5,
      title: '百炼新人免费额度（新加坡地域）',
      quota: { value: 1000000, unit: 'tokens', reset_period: 'one_time', reset_tz: null },
      source_url: 'https://example.com/sg',
    });
    const cn = makeOffer({
      id: 6,
      title: '百炼新人专属免费额度',
      quota: { value: 1000000, unit: 'tokens', reset_period: 'one_time', reset_tz: null },
      source_url: 'https://example.com/cn',
    });
    expect(isDuplicateIntelOffer(sg, cn)).toBe(false);
  });

  it('merges cross-provider duplicate extraction only when source url, kind and title all match', () => {
    const a = makeOffer({
      id: 1,
      provider_slug: 'deepseek',
      title: '某平台新用户赠送 500 万 Tokens',
      source_url: 'https://news.example.com/post?utm_source=a',
    });
    const b = makeOffer({
      id: 2,
      provider_slug: 'aliyun-bailian',
      title: '某平台新用户赠送 500 万 Tokens',
      source_url: 'https://news.example.com/post?utm_source=b',
    });
    expect(isDuplicateIntelOffer(a, b)).toBe(true);

    const differentTitle = { ...b, title: '另一个活动' };
    expect(isDuplicateIntelOffer(a, differentTitle)).toBe(false);
  });

  it('collapses duplicate events using offer id map, quota signature and title fallback', () => {
    const canonical = makeOffer({
      id: 3,
      title: '百炼新用户 7000万 Token 免费额度',
      quota: { value: 70000000, unit: 'tokens', reset_period: 'one_time', reset_tz: 'Asia/Shanghai' },
    });
    const zhipuA = makeOffer({
      id: 20,
      provider_slug: 'zhipu',
      kind: 'permanent_free',
      title: '免费图像生成模型',
      quota: { value: null, unit: null, reset_period: 'unknown', reset_tz: null },
    });
    const zhipuB = makeOffer({
      id: 21,
      provider_slug: 'zhipu',
      kind: 'permanent_free',
      title: '免费文本模型',
      quota: { value: null, unit: null, reset_period: 'unknown', reset_tz: null },
    });
    const snapshot = makeSnapshot([canonical, zhipuA, zhipuB]);
    const offerIdMap = new Map<number, number>([
      [3, 3],
      [11, 3],
      [42, 3],
    ]);
    const payload = {
      provider_slug: 'aliyun-bailian',
      kind: 'signup_credit',
      quota: { value: 70000000, unit: 'tokens', reset_period: 'one_time' },
    };
    const events: IntelEvent[] = [
      makeEvent({ id: 42, type: 'offer_created', offer_id: 42, title: '百炼新人免费额度（7000万 Token）', payload }),
      makeEvent({ id: 41, type: 'offer_created', offer_id: 3, title: '百炼新用户 7000万 Token 免费额度', payload }),
      // 快照里已经去掉的旧 id，但额度签名能映射到保留活动
      makeEvent({ id: 40, type: 'offer_created', offer_id: 99, title: '新用户超7000万免费Tokens', payload }),
      makeEvent({ id: 43, type: 'offer_updated', offer_id: 3, title: '百炼新用户 7000万 Token 免费额度', payload }),
      makeEvent({ id: 44, type: 'offer_flagged', offer_id: 3, title: '活动已过期：百炼', payload: { reason: 'expired' } }),
      makeEvent({ id: 30, type: 'offer_created', offer_id: 20, title: '智谱：免费图像生成模型', payload: {} }),
      makeEvent({ id: 29, type: 'offer_created', offer_id: 21, title: '智谱：免费文本模型', payload: {} }),
    ];

    const deduped = dedupeIntelEvents(events, snapshot, offerIdMap);
    expect(deduped.map((event) => event.id)).toEqual([42, 43, 44, 30, 29]);
  });
});
