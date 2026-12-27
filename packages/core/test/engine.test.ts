import { describe, expect, it } from 'vitest';
import { resolveCandidates, targetKey } from '../src/models/policy';
import type { ProviderConfig } from '../src/providers/types';
import { RoutingEngine } from '../src/routing/engine';
import { nextResetAt } from '../src/routing/time';

const providers: ProviderConfig[] = [
  {
    id: 'p-paid',
    name: 'Paid',
    protocol: 'openai',
    baseUrl: 'https://paid.example/v1',
    apiKey: 'k',
    priority: 1,
    enabled: true,
    models: [{ id: 'paid-model' }],
  },
  {
    id: 'p-free',
    name: 'Free',
    protocol: 'openai',
    baseUrl: 'https://free.example/v1',
    apiKey: 'k',
    priority: 2,
    enabled: true,
    models: [
      {
        id: 'free-a',
        free: true,
        quota: { value: 1_000_000, unit: 'tokens', resetPeriod: 'daily', resetTz: 'Asia/Shanghai', softLimitRatio: 0.98 },
      },
      { id: 'free-b', free: true },
    ],
  },
];

function candidates(model: string, mode: 'normal' | 'free' = 'free') {
  const res = resolveCandidates({ requestedModel: model, providers, mode });
  if (res.error) throw new Error(res.error.message);
  return res.candidates;
}

describe('RoutingEngine', () => {
  it('applies 429 cooldown with Retry-After and recovers after expiry', () => {
    let now = 1_700_000_000_000;
    const engine = new RoutingEngine({ now: () => now });
    const [freeA, freeB] = candidates('ft-free');
    engine.recordFailure(freeA!, { status: 429, retryAfterMs: 120_000, message: 'rate limited' });

    const before = engine.evaluateCandidates([freeA!, freeB!]);
    expect(before[0]).toMatchObject({ available: false, reason: 'cooldown', until: now + 120_000 });
    expect(before[1]!.available).toBe(true);

    now += 119_000;
    expect(engine.evaluate(freeA!).available).toBe(false);
    now += 2_000;
    expect(engine.evaluate(freeA!).available).toBe(true);
    expect(engine.getState(targetKey(freeA!))?.cooldownUntil).toBeNull();
  });

  it('marks 401/403 as credential invalid until reset', () => {
    let now = 1_700_000_000_000;
    const engine = new RoutingEngine({ now: () => now });
    const [freeA] = candidates('ft-free');
    engine.recordFailure(freeA!, { status: 401, message: 'invalid api key' });
    now += 10 * 24 * 3600_000;
    const ev = engine.evaluate(freeA!);
    expect(ev).toMatchObject({ available: false, reason: 'credential', until: null });
    engine.reset(targetKey(freeA!));
    expect(engine.evaluate(freeA!).available).toBe(true);
  });

  it('parks quota-like 402 failures until reset', () => {
    let now = 1_700_000_000_000;
    const engine = new RoutingEngine({ now: () => now });
    const target = candidates('ft-free')[1]!; // free-b without documented reset
    engine.recordFailure(target, { status: 402, message: 'Insufficient balance' });
    const state = engine.getState(targetKey(target))!;
    expect(state.quota?.exhausted).toBe(true);
    expect(state.cooldownReason).toBe('quota');
    expect(state.cooldownUntil).toBeGreaterThan(now);
    expect(engine.evaluate(target)).toMatchObject({ available: false, reason: 'quota' });

    // 默认 24h 后恢复
    now += 24 * 3600_000 + 1000;
    expect(engine.evaluate(target).available).toBe(true);
    expect(engine.getState(targetKey(target))!.quota?.exhausted).toBe(false);
  });

  it('tracks observed token usage against documented quota and exhausts before the hard limit', () => {
    let now = new Date('2026-06-01T02:00:00+08:00').getTime();
    const engine = new RoutingEngine({ now: () => now });
    const [freeA] = candidates('ft-free');
    expect(engine.evaluate(freeA!).available).toBe(true);

    engine.recordSuccess(freeA!, { usageTokens: 600_000 });
    let state = engine.getState(targetKey(freeA!))!;
    expect(state.quota).toMatchObject({ limit: 1_000_000, used: 600_000, source: 'docs', exhausted: false });
    expect(state.quota?.resetAt).toBe(new Date('2026-06-02T00:00:00+08:00').getTime());

    engine.recordSuccess(freeA!, { usageTokens: 400_000 });
    state = engine.getState(targetKey(freeA!))!;
    expect(state.quota?.exhausted).toBe(true);
    expect(engine.evaluate(freeA!)).toMatchObject({
      available: false,
      reason: 'quota',
      until: new Date('2026-06-02T00:00:00+08:00').getTime(),
    });

    // 次日 0 点（Asia/Shanghai）窗口重置
    now = new Date('2026-06-02T00:00:01+08:00').getTime();
    expect(engine.evaluate(freeA!).available).toBe(true);
    expect(engine.getState(targetKey(freeA!))!.quota).toMatchObject({ used: 0, exhausted: false });
  });

  it('returns all free targets unavailable once quota is exhausted (no silent paid fallback)', () => {
    const now = 1_700_000_000_000;
    const engine = new RoutingEngine({ now: () => now });
    const [freeA, freeB] = candidates('ft-free');
    engine.recordFailure(freeA!, { status: 429, retryAfterMs: 60_000 });
    engine.recordFailure(freeB!, { status: 429, retryAfterMs: 90_000 });
    const evaluated = engine.evaluateCandidates([freeA!, freeB!]);
    expect(evaluated.every((e) => !e.available)).toBe(true);
    expect(evaluated.map((e) => e.key)).toEqual(['p-free:free-a', 'p-free:free-b']);
  });

  it('prefers sticky target for a session and switches after failover', () => {
    let now = 1_700_000_000_000;
    const engine = new RoutingEngine({ now: () => now, stickyTtlMs: 60_000 });
    const [freeA, freeB] = candidates('ft-free');

    engine.recordSuccess(freeB!, { sessionKey: 'conv-1', usageTokens: 100 });
    const order = engine.evaluateCandidates([freeA!, freeB!], 'conv-1').map((e) => e.key);
    expect(order).toEqual(['p-free:free-b', 'p-free:free-a']);

    // 另一个会话不粘
    expect(engine.evaluateCandidates([freeA!, freeB!], 'conv-2').map((e) => e.key)).toEqual([
      'p-free:free-a',
      'p-free:free-b',
    ]);

    // 粘性目标被限流后，自动落到下一个可用目标并在成功后重新绑定
    engine.recordFailure(freeB!, { status: 429, retryAfterMs: 60_000, sessionKey: 'conv-1' });
    const afterFail = engine.evaluateCandidates([freeA!, freeB!], 'conv-1');
    expect(afterFail[0]!.key).toBe('p-free:free-a');
    expect(afterFail[0]!.available).toBe(true);
    engine.recordSuccess(freeA!, { sessionKey: 'conv-1', usageTokens: 100 });
    expect(engine.evaluateCandidates([freeA!, freeB!], 'conv-1').map((e) => e.key)).toEqual([
      'p-free:free-a',
      'p-free:free-b',
    ]);

    // sticky 过期后恢复原顺序（free-b 冷却已过）
    now += 61_000;
    expect(engine.evaluateCandidates([freeA!, freeB!]).map((e) => e.key)).toEqual([
      'p-free:free-a',
      'p-free:free-b',
    ]);
  });

  it('backs off on 5xx and network errors with increasing server error cooldown', () => {
    let now = 1_700_000_000_000;
    const engine = new RoutingEngine({ now: () => now });
    const [freeA] = candidates('ft-free');
    for (const status of [null, 502]) {
      engine.recordFailure(freeA!, { status });
      expect(engine.evaluate(freeA!).available).toBe(true);
    }
    engine.recordFailure(freeA!, { status: 503, message: 'unavailable' });
    expect(engine.getState(targetKey(freeA!))!.cooldownUntil).toBe(now + 30_000);
    now += 31_000;
    engine.recordFailure(freeA!, { status: 502, message: 'bad gateway' });
    expect(engine.getState(targetKey(freeA!))!.cooldownUntil).toBe(now + 60_000);
    now += 61_000;
    engine.recordFailure(freeA!, { status: null, message: 'ECONNRESET' });
    expect(engine.getState(targetKey(freeA!))!.cooldownReason).toBe('network');
    expect(engine.getState(targetKey(freeA!))!.cooldownUntil).toBe(now + 5_000);
  });

  it('resets the streak on success and preserves upstream limits when disabled', () => {
    const policy = { enabled: true, networkSeconds: 9, serverSeconds: 10 };
    const engine = new RoutingEngine({ now: () => 100, transientCooldown: () => policy });
    const target = candidates('ft-free')[0]!;
    const fail = () => engine.recordFailure(target, { status: null });
    fail(); fail();
    engine.recordSuccess(target);
    fail();
    expect(fail().cooldownUntil).toBeNull();
    expect(fail().cooldownUntil).toBe(9100);
    policy.enabled = false;
    expect(engine.evaluate(target).available).toBe(true);
    fail(); fail();
    expect(fail().cooldownUntil).toBeNull();
    engine.recordFailure(target, { status: 429, retryAfterMs: 6000 });
    expect(engine.evaluate(target)).toMatchObject({ available: false, until: 6100 });
  });

  it('does not cool down on ordinary 400 client errors', () => {
    const engine = new RoutingEngine();
    const [freeA] = candidates('ft-free');
    engine.recordFailure(freeA!, { status: 400, message: 'invalid request' });
    expect(engine.evaluate(freeA!).available).toBe(true);
  });

  it('setQuota lets user override ledger from UI', () => {
    const now = 1_700_000_000_000;
    const engine = new RoutingEngine({ now: () => now });
    const [freeA] = candidates('ft-free');
    engine.setQuota(freeA!, { limit: 5000, used: 4900, resetPeriod: 'daily', resetTz: 'UTC' });
    expect(engine.evaluate(freeA!)).toMatchObject({ available: false, reason: 'quota' });
    engine.setQuota(freeA!, { used: 100 });
    expect(engine.evaluate(freeA!).available).toBe(true);
  });

  it('hydrate/snapshotState round-trips', () => {
    const now = 1_700_000_000_000;
    const a = new RoutingEngine({ now: () => now });
    const [freeA] = candidates('ft-free');
    a.recordFailure(freeA!, { status: 429, retryAfterMs: 5000 });
    const b = new RoutingEngine({ now: () => now });
    b.hydrate(a.snapshotState());
    expect(b.getState('p-free:free-a')).toMatchObject({ cooldownReason: 'rate_limit', cooldownUntil: now + 5000 });
  });
});

describe('nextResetAt', () => {
  it('computes next midnight in Asia/Shanghai', () => {
    const now = new Date('2026-06-01T23:30:00+08:00').getTime();
    expect(nextResetAt('daily', 'Asia/Shanghai', now)).toBe(new Date('2026-06-02T00:00:00+08:00').getTime());
  });

  it('computes next month start in UTC', () => {
    const now = new Date('2026-06-15T10:00:00Z').getTime();
    expect(nextResetAt('monthly', 'UTC', now)).toBe(new Date('2026-07-01T00:00:00Z').getTime());
  });

  it('returns null for one_time / permanent', () => {
    expect(nextResetAt('one_time', 'UTC', Date.now())).toBeNull();
    expect(nextResetAt('permanent', 'UTC', Date.now())).toBeNull();
  });
});
