import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntelState } from '@shared/api';
import { IntelService } from '../src/main/intel-service';
import { SettingsService } from '../src/main/settings';
import { jsonResponse, openTestDb, type TestDb } from './helpers';

const BUNDLED = path.resolve(__dirname, '..', 'resources', 'intel-snapshot.json');

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function makeService(ctx: TestDb, settings: SettingsService, updates: IntelState[] = []): IntelService {
  return new IntelService({
    db: ctx.db,
    settings,
    bundledSnapshotPath: BUNDLED,
    appVersion: '0.1.0-test',
    // 生产环境使用 @shared/config 内置地址；测试通过构造参数覆盖
    baseUrl: 'https://intel.test',
    apiKey: 'intel-key',
    onUpdate: (state) => updates.push(state),
  });
}

const remoteSnapshot = {
  version: '2026-12-18T00:00:00Z-test',
  generated_at: '2026-12-18T00:00:00Z',
  events_cursor: 10,
  providers: [],
  offers: [],
  prices: [],
};

const analyzePayload = {
  submission: {
    id: 7,
    url: 'https://example.com/promo',
    source: 'link',
    note: null,
    status: 'completed',
    error: null,
    result: null,
    created_at: '2026-12-18T00:00:00Z',
  },
  candidates: [],
  review_url: 'https://backend.test/admin/submissions/7',
};

describe('IntelService', () => {
  let ctx: TestDb;
  let settings: SettingsService;

  beforeEach(async () => {
    ctx = await openTestDb();
    settings = new SettingsService(ctx.db);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    ctx.cleanup();
  });

  it('loads the bundled snapshot on first start', () => {
    const intel = makeService(ctx, settings);
    const state = intel.getState();
    expect(state.source).toBe('bundled');
    expect(state.snapshot).not.toBeNull();
    expect(state.snapshot!.providers.length).toBeGreaterThan(0);
    expect(state.error).toBeNull();
    expect(settings.getRaw('intel.cursor')).toBe(String(state.snapshot!.events_cursor));
    intel.dispose();
  });

  it('syncs snapshot conditionally and collects incremental events', async () => {
    const intel = makeService(ctx, settings);
    const bundledVersion = intel.getState().snapshot!.version;
    const calls: Array<{ url: string; headers: Record<string, string>; method: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      if (url.includes('/api/v1/intel/snapshot')) return new Response(null, { status: 304 });
      if (url.endsWith('/api/v1/intel/events?after=0&limit=200')) {
        return jsonResponse({
          cursor: 12,
          events: [
            { id: 11, type: 'offer_updated', title: '活动更新', provider_id: 1, offer_id: 2, payload: { a: 1 }, created_at: null },
            { id: 12, type: 'offer_created', title: '新活动', provider_id: null, offer_id: 3, payload: {}, created_at: null },
          ],
        });
      }
      if (url.includes('/api/v1/intel/events')) return jsonResponse({ cursor: 12, events: [] });
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const state = await intel.syncNow(false);
    expect(state.error).toBeNull();
    expect(state.source).toBe('bundled');
    expect(state.lastSyncAt).toBeGreaterThan(0);
    expect(state.cursor).toBe(12);
    expect(state.events.map((e) => e.id)).toEqual([12, 11]);
    expect(Number(settings.getRaw('intel.cursor'))).toBe(12);

    const snapCall = calls.find((c) => c.url.includes('/snapshot'))!;
    expect(snapCall.url).toBe(`https://intel.test/api/v1/intel/snapshot?version=${encodeURIComponent(bundledVersion)}`);
    // 快照与事件是公开读接口，不带写密钥
    expect(snapCall.headers['x-api-key']).toBeUndefined();
    const evCall = calls.find((c) => c.url.includes('/events'))!;
    expect(evCall.url).toBe('https://intel.test/api/v1/intel/events?after=0&limit=200');
    // 第一页返回 2 个事件 (< 200)，只请求一次事件
    expect(calls.filter((c) => c.url.includes('/events'))).toHaveLength(1);

    // 第二次同步使用远程快照版本
    calls.length = 0;
    fetchMock.mockImplementationOnce(async (input: string | URL | Request) => {
      calls.push({ url: String(input), method: 'GET', headers: {} });
      return jsonResponse(remoteSnapshot);
    });
    fetchMock.mockImplementationOnce(async (input: string | URL | Request) => {
      calls.push({ url: String(input), method: 'GET', headers: {} });
      return jsonResponse({ cursor: 12, events: [] });
    });
    const second = await intel.syncNow(true);
    expect(second.source).toBe('remote');
    expect(second.snapshot!.version).toBe(remoteSnapshot.version);
    expect(calls[0]!.url).toBe('https://intel.test/api/v1/intel/snapshot');
    intel.dispose();
  });

  it('deduplicates offers in remote snapshots and collapses their duplicate events', async () => {
    const intel = makeService(ctx, settings);
    const duplicateSnapshot = {
      ...remoteSnapshot,
      version: 'dedupe-test',
      events_cursor: 0,
      offers: [
        {
          id: 3,
          provider_slug: 'aliyun-bailian',
          provider_name: '阿里云百炼',
          kind: 'signup_credit',
          title: '百炼新用户 7000万 Token 免费额度',
          quota: { value: 70000000, unit: 'tokens', reset_period: 'one_time' },
          status: 'verified',
          confidence: 0.9,
          source_url: 'https://example.com/a',
          evidence: [{ url: 'https://example.com/a', quote: '新用户赠送 7000 万 Token' }],
        },
        {
          id: 11,
          provider_slug: 'aliyun-bailian',
          provider_name: '阿里云百炼',
          kind: 'signup_credit',
          title: '新用户超7000万免费Tokens',
          quota: { value: 70000000, unit: 'tokens', reset_period: 'one_time' },
          status: 'verified',
          confidence: 0.95,
          source_url: 'https://example.com/b',
          free_models: ['qwen-plus'],
          evidence: [{ url: 'https://example.com/b', quote: '开通百炼即送超 7000 万 Tokens' }],
        },
      ],
    };
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/snapshot')) return jsonResponse(duplicateSnapshot);
      if (url.includes('/events')) {
        return jsonResponse({
          cursor: 0,
          events: [
            {
              id: 21,
              type: 'offer_created',
              title: '百炼新人免费额度',
              provider_id: 1,
              offer_id: 11,
              payload: { provider_slug: 'aliyun-bailian', kind: 'signup_credit', quota: { value: 70000000, unit: 'tokens', reset_period: 'one_time' } },
              created_at: '2026-12-18T00:00:00Z',
            },
            {
              id: 20,
              type: 'offer_created',
              title: '百炼新用户免费额度',
              provider_id: 1,
              offer_id: 3,
              payload: { provider_slug: 'aliyun-bailian', kind: 'signup_credit', quota: { value: 70000000, unit: 'tokens', reset_period: 'one_time' } },
              created_at: '2026-12-17T00:00:00Z',
            },
          ],
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const state = await intel.syncNow(true);
    expect(state.snapshot!.offers).toHaveLength(1);
    const merged = state.snapshot!.offers[0]!;
    expect(merged.id).toBe(11);
    expect(merged.evidence).toHaveLength(2);
    expect(merged.free_models).toEqual(['qwen-plus']);
    expect(state.events.map((event) => event.id)).toEqual([21]);
    // 去重后的快照与映射写入本地缓存，重启后直接复用去重结果
    expect(JSON.parse(settings.getRaw('intel.snapshot')!).offers).toHaveLength(1);
    const restarted = makeService(ctx, settings);
    expect(restarted.getState().snapshot!.offers).toHaveLength(1);
    expect(restarted.getState().events.map((event) => event.id)).toEqual([21]);
    restarted.dispose();
    intel.dispose();
  });

  it('keeps cached data and records error state when backend is unreachable', async () => {
    const intel = makeService(ctx, settings);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('ECONNREFUSED'))));
    const state = await intel.syncNow(true);
    expect(state.error).toMatch(/无法连接情报服务/);
    expect(state.snapshot).not.toBeNull();
    expect(state.source).toBe('bundled');
    expect(state.lastSyncAt).toBeNull();
    expect(state.syncing).toBe(false);
    intel.dispose();
  });

  it('analyzes links with auth header, caches submissions, and falls back to cache offline', async () => {
    const intel = makeService(ctx, settings);
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://intel.test/api/v1/intel/analyze') {
        const body = JSON.parse(String(init?.body));
        expect(body).toEqual({ url: 'https://example.com/promo', note: '备注', sync: true });
        expect((init?.headers as Record<string, string>)['x-api-key']).toBe('intel-key');
        return jsonResponse(analyzePayload, 200);
      }
      if (url === 'https://intel.test/api/v1/intel/submissions/7') {
        return jsonResponse({ ...analyzePayload, submission: { ...analyzePayload.submission, status: 'completed' } });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(intel.analyze({ url: 'ftp://bad' })).rejects.toThrow(/http/);
    const result = await intel.analyze({ url: 'https://example.com/promo', note: '备注' });
    expect(result.submission.id).toBe(7);

    const online = await intel.submission(7);
    expect(online.submission.status).toBe('completed');

    // 离线时回退到本地缓存
    fetchMock.mockRejectedValue(new Error('offline'));
    const cached = await intel.submission(7);
    expect(cached.submission.url).toBe('https://example.com/promo');
    await expect(intel.submission(999)).rejects.toThrow(/无法连接/);
    intel.dispose();
  });

  it('keeps only the latest offline rating per offer and assigns separate anonymous vote ids', async () => {
    const intel = makeService(ctx, settings);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    for (const [offerId, rating] of [[1, 2], [1, 4], [2, 5]] as const) {
      await intel.report({ offerId, platform: 'acme', kind: 'claim', ok: rating > 2, meta: { source: 'intel_detail', rating } });
    }
    const list = JSON.parse(settings.getRaw('intel.pendingReports')!);
    expect(list).toHaveLength(2);
    expect(list[0].payload.meta.rating).toBe(4);
    expect(list[0].payload.meta.vote).toMatch(/^[a-f0-9]{32}$/);
    expect(list[0].payload.meta.vote).not.toBe(list[1].payload.meta.vote);
    intel.dispose();
  });

  it('reports results online, queues offline reports and flushes them on next sync', async () => {
    const intel = makeService(ctx, settings);
    const fetchMock = vi.fn<FetchLike>(async () => Promise.reject(new Error('offline')));
    vi.stubGlobal('fetch', fetchMock);
    const logout = vi.fn();

    const first = await intel.report(
      { offerId: 3, providerId: 2, platform: 'acme', kind: 'claim', ok: true, note: 'ok', meta: { a: 1 } },
      logout,
    );
    expect(first.localOnly).toBe(true);
    expect(first.id).toBe(0);
    expect(logout).toHaveBeenCalledTimes(1);
    const queued = JSON.parse(settings.getRaw('intel.pendingReports') ?? '[]');
    expect(queued).toHaveLength(1);
    expect(queued[0].payload).toMatchObject({
      kind: 'claim',
      ok: true,
      offer_id: 3,
      provider_id: 2,
      app_version: '0.1.0-test',
      meta: { platform: 'acme', note: 'ok', a: 1 },
    });

    // 恢复联网：sync 时补报
    const seen: Array<{ url: string; body: unknown; key: string | undefined }> = [];
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/snapshot')) return new Response(null, { status: 304 });
      if (url.includes('/events')) return jsonResponse({ cursor: Number(settings.getRaw('intel.cursor') ?? '0'), events: [] });
      if (url.endsWith('/reports')) {
        seen.push({
          url,
          body: JSON.parse(String(init?.body)),
          key: (init?.headers as Record<string, string>)['x-api-key'],
        });
        return jsonResponse({ id: 55 }, 201);
      }
      return jsonResponse({}, 404);
    });
    const state = await intel.syncNow(false);
    expect(state.error).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.key).toBe('intel-key');
    expect(JSON.parse(settings.getRaw('intel.pendingReports') ?? '[]')).toEqual([]);

    // 直接在线上报返回服务端 id
    fetchMock.mockImplementation(async (input: string | URL | Request) => {
      if (String(input).endsWith('/reports')) return jsonResponse({ id: 56 }, 201);
      return jsonResponse({}, 404);
    });
    const second = await intel.report(
      { offerId: null, platform: 'acme', kind: 'probe', ok: false, errorCode: 'claim_failed' },
      logout,
    );
    expect(second).toEqual({ id: 56 });
    expect(logout).toHaveBeenCalledTimes(2);
    intel.dispose();
  });
});
