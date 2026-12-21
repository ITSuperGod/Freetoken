import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderSaveInput } from '@shared/api';
import { ProviderService } from '../src/main/providers';
import { SecretStore } from '../src/main/secrets';
import { openTestDb, type TestDb } from './helpers';

describe('ProviderService', () => {
  let ctx: TestDb;
  let providers: ProviderService;

  beforeEach(async () => {
    ctx = await openTestDb();
    providers = new ProviderService(ctx.db, new SecretStore(ctx.db));
  });

  afterEach(() => ctx.cleanup());

  const baseInput: ProviderSaveInput = {
    id: '',
    name: 'DeepSeek',
    slug: 'deepseek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com///',
    apiKey: 'sk-secret-1234',
    models: [
      { id: 'deepseek-chat', free: false, tags: ['chat'], quota: null },
      { id: 'deepseek-chat', label: 'dup' },
      { id: ' deepseek-reasoner ', free: true, tags: [' free ', ''], quota: { value: 1000, unit: 'tokens', resetPeriod: 'daily', resetTz: 'Asia/Shanghai', softLimitRatio: 0.95 } },
    ],
    priority: 10,
    enabled: true,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };

  it('persists, validates and resets routing order without modifying provider model order', () => {
    providers.save(baseInput);
    const [p] = providers.list();
    const keys = p!.models.map((m) => `${p!.id}:${m.id}`).reverse();
    providers.saveRouteOrder('auto', 'normal', keys);
    const reopened = new ProviderService(ctx.db, new SecretStore(ctx.db));
    expect(reopened.gatewaySnapshot('normal').routeOrders['normal:ft-auto']).toEqual(keys);
    expect(reopened.list()[0]!.models[0]!.id).toBe('deepseek-chat');
    expect(() => reopened.saveRouteOrder('auto', 'normal', [keys[0]!, keys[0]!])).toThrow();
    reopened.saveRouteOrder('ft-auto', 'normal', null);
    expect(reopened.gatewaySnapshot('normal').routeOrders).toEqual({});
  });

  it('persists upstream limits through gateway snapshots and rejects invalid limits', () => {
    const limits = { account: 'shared', concurrency: 1, rpm: 12, tpm: 3000, plan: 'free' as const };
    const [p] = providers.save({ ...baseInput, limits });
    providers.save({ ...baseInput, id: p!.id });
    expect(providers.gatewaySnapshot('normal').providers[0]?.limits).toEqual(limits);
    expect(() => providers.save({ ...baseInput, limits: { rpm: -1 } })).toThrow(/正整数/);
  });

  it('validates base URL and API key on create', () => {
    expect(() => providers.save({ ...baseInput, baseUrl: '' })).toThrow(/Base URL/);
    expect(() => providers.save({ ...baseInput, baseUrl: 'not-a-url' })).toThrow(/Base URL/);
    expect(() => providers.save({ ...baseInput, apiKey: '' })).toThrow(/API Key/);
    expect(providers.list()).toHaveLength(0);
  });

  it('saves a provider, stores the key in secrets, and hides it from list()', () => {
    const list = providers.save(baseInput as never);
    expect(list).toHaveLength(1);
    const p = list[0]!;
    expect(p.id).toMatch(/^p_[a-f0-9]{8}$/);
    expect(p.baseUrl).toBe('https://api.deepseek.com');
    expect(p.apiKey).toBe('');
    expect(p.hasApiKey).toBe(true);
    expect(p.apiKeyLast4).toBe('1234');
    expect(p.models.map((m) => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner']);
    const reasoner = p.models[1]!;
    expect(reasoner.free).toBe(true);
    expect(reasoner.tags).toEqual(['free']);
    expect(reasoner.quota?.value).toBe(1000);

    const secret = ctx.db.get<{ value: string }>('SELECT value FROM secrets WHERE name = ?', [`provider:${p.id}:apiKey`]);
    expect(secret?.value).toBeTruthy();
    expect(secret?.value).not.toContain('sk-secret-1234');
    expect(providers.get(p.id)?.apiKey).toBe('sk-secret-1234');
    // 持久化数据中不包含明文 key
    const row = ctx.db.get<{ data: string }>('SELECT data FROM providers WHERE id = ?', [p.id]);
    expect(row?.data).not.toContain('sk-secret-1234');
  });

  it('keeps, replaces, and clears the API key on update', () => {
    const created = providers.save(baseInput as never)[0]!;
    // undefined 保留旧 key
    providers.save({ ...created, name: 'Renamed', apiKey: undefined } as never);
    expect(providers.get(created.id)?.apiKey).toBe('sk-secret-1234');
    expect(providers.get(created.id)?.name).toBe('Renamed');

    // 新 key 覆盖
    providers.save({ ...created, apiKey: 'sk-new-9999' } as never);
    expect(providers.get(created.id)?.apiKey).toBe('sk-new-9999');
    expect(providers.get(created.id)?.apiKeyLast4).toBe('9999');

    // null 清除
    providers.save({ ...created, apiKey: null } as never);
    expect(providers.get(created.id)?.apiKey).toBe('');
    expect(providers.get(created.id)?.hasApiKey).toBe(false);
  });

  it('persists updated free flags and tags when editing an existing provider', () => {
    const created = providers.save(baseInput as never)[0]!;
    const updatedModels = created.models.map((m) =>
      m.id === 'deepseek-reasoner'
        ? { ...m, free: false, tags: ['fast', 'free'] }
        : { ...m, free: true, tags: ['smart'] },
    );
    const list = providers.save({ ...created, id: created.id, name: 'DeepSeek 2', models: updatedModels, apiKey: undefined } as never);
    const updated = list.find((p) => p.id === created.id)!;
    expect(updated.name).toBe('DeepSeek 2');
    expect(updated.models.find((m) => m.id === 'deepseek-reasoner')?.free).toBe(false);
    expect(updated.models.find((m) => m.id === 'deepseek-reasoner')?.tags).toEqual(['fast']);
    expect(updated.models.find((m) => m.id === 'deepseek-chat')?.free).toBe(true);
    expect(updated.models.find((m) => m.id === 'deepseek-chat')?.tags).toEqual(['smart', 'free']);
    expect(providers.get(created.id)?.models.find((m) => m.id === 'deepseek-chat')?.free).toBe(true);
    expect(providers.get(created.id)?.models.find((m) => m.id === 'deepseek-reasoner')?.tags).toEqual(['fast']);
  });

  it('normalizes stale free tags so unchecking free survives any save path', () => {
    const created = providers.save(baseInput as never)[0]!;
    const stale = created.models.map((m) =>
      m.id === 'deepseek-reasoner'
        ? { ...m, free: false, tags: ['free', 'reasoning'] }
        : { ...m, free: true, tags: ['chat'] },
    );
    const saved = providers.save({ ...created, models: stale, apiKey: undefined } as never)[0]!;
    const reasoner = saved.models.find((m) => m.id === 'deepseek-reasoner')!;
    expect(reasoner.free).toBe(false);
    expect(reasoner.tags).toEqual(['reasoning']);
    expect(saved.models.filter((m) => m.free === true).map((m) => m.id)).toEqual(['deepseek-chat']);
  });

  it('removes provider secrets and runtime states', () => {
    const p = providers.save(baseInput as never)[0]!;
    ctx.db.run('INSERT INTO runtime_states (key, data, updated_at) VALUES (?, ?, ?)', [`${p.id}:m`, '{}', Date.now()]);
    providers.remove(p.id);
    expect(providers.list()).toHaveLength(0);
    expect(ctx.db.get('SELECT value FROM secrets WHERE name = ?', [`provider:${p.id}:apiKey`])).toBeUndefined();
    expect(ctx.db.all('SELECT key FROM runtime_states')).toHaveLength(0);
  });

  it('reorders providers by priority and updates gatewaySnapshot', () => {
    const a = providers.save({ ...baseInput, id: '', name: 'A', priority: 5, apiKey: 'k-a' } as never)[0]!;
    const b = providers.save({ ...baseInput, id: '', name: 'B', priority: 1, apiKey: 'k-b' } as never)[0]!;
    expect(providers.list().map((p) => p.name)).toEqual(['B', 'A']);

    const reordered = providers.reorder([a.id, b.id]);
    expect(reordered.map((p) => p.name)).toEqual(['A', 'B']);
    expect(reordered.map((p) => p.priority)).toEqual([1, 2]);

    const snap = providers.gatewaySnapshot('free');
    expect(snap.mode).toBe('free');
    expect(snap.providers.map((p) => p.name)).toEqual(['A', 'B']);
    expect(snap.providers[0]!.apiKey).toBe('k-a');
  });

  it('creates, updates, lists and removes custom aliases', () => {
    expect(() => providers.aliasSave({ id: 'bad', label: '', targets: ['p:m'] })).toThrow(/ft-x-/);
    expect(() => providers.aliasSave({ id: 'ft-x-coding', label: '', targets: [] })).toThrow(/至少/);
    const list = providers.aliasSave({ id: 'FT-X-Coding', label: ' 代码 ', targets: ['p1:m1', ' p2:m2 '] });
    expect(list).toEqual([{ id: 'ft-x-coding', label: '代码', targets: ['p1:m1', 'p2:m2'] }]);
    const updated = providers.aliasSave({ id: 'ft-x-coding', label: '', targets: ['p1:m1'] });
    expect(updated[0]!.label).toBe('ft-x-coding');
    expect(providers.aliasRemove('ft-x-coding')).toEqual([]);
  });
});
