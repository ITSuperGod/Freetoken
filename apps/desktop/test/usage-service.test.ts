import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UsageRecord } from '@freetoken/core';
import { UsageService, rangeStart } from '../src/main/usage-service';
import { openTestDb, type TestDb } from './helpers';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function record(overrides: Partial<UsageRecord> & { id: string; timestamp: number }): UsageRecord {
  return {
    requestedModel: 'ft-auto',
    canonicalModel: 'ft-auto',
    mode: 'normal',
    endpoint: '/v1/chat/completions',
    providerId: 'p1',
    providerName: 'Provider 1',
    modelId: 'm1',
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
    cachedTokens: 0,
    cost: null,
    currency: 'CNY',
    latencyMs: 500,
    stream: false,
    attempts: 1,
    status: 'ok',
    ...overrides,
  };
}

describe('UsageService', () => {
  let ctx: TestDb;
  let usage: UsageService;
  const now = new Date(2026, 11, 18, 15, 30, 0).getTime();

  beforeEach(async () => {
    ctx = await openTestDb();
    usage = new UsageService(ctx.db);
  });

  afterEach(() => ctx.cleanup());

  it('computes range starts', () => {
    expect(rangeStart('24h', now)).toBe(now - DAY);
    expect(rangeStart('7d', now)).toBe(now - 7 * DAY);
    expect(rangeStart('30d', now)).toBe(now - 30 * DAY);
    expect(rangeStart('all', now)).toBeNull();
  });

  it('aggregates 24h buckets, breakdowns, costs and summary', () => {
    usage.insert(record({ id: 'r1', timestamp: now - 2 * HOUR, promptTokens: 1000, completionTokens: 500, totalTokens: 1500, cachedTokens: 200, cost: 0.0123, currency: 'CNY' }));
    usage.insert(record({ id: 'r2', timestamp: now - 2 * HOUR - 60_000, mode: 'free', requestedModel: 'ft-free', providerId: 'p2', providerName: 'Provider 2', modelId: 'm2', promptTokens: 200, completionTokens: 100, totalTokens: 300, cost: 0, currency: 'CNY' }));
    usage.insert(record({ id: 'r3', timestamp: now - 30 * HOUR, promptTokens: 10, completionTokens: 5, totalTokens: 15, cost: 1.5, currency: 'USD' }));
    usage.insert(record({ id: 'r4', timestamp: now - 5 * HOUR, status: 'error', errorCode: 'rate_limited', promptTokens: 0, completionTokens: 0, totalTokens: 0 }));

    const result = usage.query('24h', now);
    expect(result.range).toBe('24h');
    expect(result.from).toBe(now - DAY);
    expect(result.buckets).toHaveLength(24);
    expect(result.buckets.every((b) => !Number.isNaN(new Date(Number(b.key)).getTime()))).toBe(true);
    const active = result.buckets.reduce((acc, b) => acc + b.requests, 0);
    expect(active).toBe(3);
    const totalTokensInBuckets = result.buckets.reduce((acc, b) => acc + b.totalTokens, 0);
    expect(totalTokensInBuckets).toBe(1500 + 300);

    expect(result.summary).toMatchObject({
      totalRequests: 3,
      successRequests: 2,
      promptTokens: 1200,
      completionTokens: 600,
      totalTokens: 1800,
      cachedTokens: 200,
      costCny: 0.0123,
      costUsd: 0,
    });
    expect(result.byProvider.map((r) => r.key)).toEqual(['p1', 'p2']);
    expect(result.byProvider[0]!.totalTokens).toBe(1500);
    expect(result.byModel.map((r) => r.name)).toContain('Provider 1 / m1');
    expect(result.byMode.map((r) => [r.key, r.name, r.requests])).toEqual([
      ['normal', '普通模式', 2],
      ['free', '免费模式', 1],
    ]);
    // recent 按时间倒序
    expect(result.recent.map((r) => r.id)).toEqual(['r1', 'r2', 'r4']);
    expect(result.recent.find((r) => r.id === 'r4')?.errorCode).toBe('rate_limited');
  });

  it('aggregates 7d buckets by local day', () => {
    usage.insert(record({ id: 'd1', timestamp: now, totalTokens: 100, promptTokens: 60, completionTokens: 40 }));
    usage.insert(record({ id: 'd2', timestamp: now - 2 * DAY, totalTokens: 50, promptTokens: 20, completionTokens: 30 }));
    usage.insert(record({ id: 'old', timestamp: now - 10 * DAY, totalTokens: 999 }));
    const result = usage.query('7d', now);
    expect(result.buckets).toHaveLength(7);
    expect(result.buckets.at(-1)!.totalTokens).toBe(100);
    expect(result.buckets.at(-3)!.totalTokens).toBe(50);
    expect(result.summary.totalRequests).toBe(2);
    expect(result.summary.totalTokens).toBe(150);
    expect(result.buckets.at(-2)!.requests).toBe(0);
  });

  it('uses monthly buckets for long spans in all mode and daily otherwise', () => {
    usage.insert(record({ id: 'a1', timestamp: now - 100 * DAY, totalTokens: 10 }));
    usage.insert(record({ id: 'a2', timestamp: now, totalTokens: 20 }));
    const all = usage.query('all', now);
    expect(all.from).toBeNull();
    expect(all.buckets.some((b) => /^\d{4}-\d{2}$/.test(b.label))).toBe(true);
    expect(all.summary.totalRequests).toBe(2);

    usage.clear();
    expect(usage.query('all', now).buckets).toEqual([expect.objectContaining({ key: 'empty', requests: 0 })]);

    usage.insert(record({ id: 'b1', timestamp: now - 3 * DAY, totalTokens: 5 }));
    usage.insert(record({ id: 'b2', timestamp: now, totalTokens: 6 }));
    const short = usage.query('all', now);
    expect(short.buckets).toHaveLength(4);
    expect(short.buckets.at(-1)!.totalTokens).toBe(6);
  });

  it('preserves records across database re-open and can clear them', async () => {
    usage.insert(record({ id: 'persist', timestamp: now, totalTokens: 42 }));
    ctx.db.flush();
    const reopened = await import('../src/main/db').then((m) => m.AppDatabase.open(path.join(ctx.dir, 'data')));
    const service2 = new UsageService(reopened);
    expect(service2.recent(10).map((r) => r.id)).toEqual(['persist']);
    service2.clear();
    expect(service2.recent(10)).toEqual([]);
    reopened.close();
  });
});
