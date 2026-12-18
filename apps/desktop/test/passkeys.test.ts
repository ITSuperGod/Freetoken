import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PasskeyService } from '../src/main/passkeys';
import { ProviderService } from '../src/main/providers';
import { SecretStore } from '../src/main/secrets';
import { jsonResponse, openTestDb, type TestDb } from './helpers';

type FetchCall = { url: string; init?: RequestInit };

describe('PasskeyService', () => {
  let ctx: TestDb;
  let secrets: SecretStore;
  let providers: ProviderService;
  let calls: FetchCall[];
  let responder: (url: string, init?: RequestInit) => Response;
  let passkeys: PasskeyService;

  beforeEach(async () => {
    ctx = await openTestDb();
    secrets = new SecretStore(ctx.db);
    providers = new ProviderService(ctx.db, secrets);
    calls = [];
    responder = () => jsonResponse({ error: 'not found' }, 404);
    passkeys = new PasskeyService(ctx.db, secrets, async (url, init) => {
      calls.push({ url, init });
      return responder(url, init);
    });
  });

  afterEach(() => ctx.cleanup());

  it('saves keys encrypted and hides plaintext from metadata rows', () => {
    const record = passkeys.save({
      platformSlug: 'DeepSeek',
      platformName: 'DeepSeek',
      offerId: 7,
      baseUrl: 'https://api.deepseek.com///',
      models: ['deepseek-chat', 'deepseek-chat', ' deepseek-reasoner '],
      quota: { value: 1000000, unit: 'tokens', reset_period: 'daily' },
      apiKey: 'sk-secret-key-9876',
    });
    expect(record.platformSlug).toBe('deepseek');
    expect(record.hasKey).toBe(true);
    expect(record.keyLast4).toBe('9876');
    expect(record.baseUrl).toBe('https://api.deepseek.com');
    expect(record.models).toEqual(['deepseek-chat', 'deepseek-reasoner']);
    expect(record.quota).toEqual({ value: 1000000, unit: 'tokens', resetPeriod: 'daily' });
    expect(record.status).toBe('saved');

    const secret = ctx.db.get<{ value: string }>('SELECT value FROM secrets WHERE name = ?', ['platform:deepseek:passkey']);
    expect(secret?.value).toBeTruthy();
    expect(secret?.value).not.toContain('sk-secret-key-9876');
    const row = ctx.db.get<{ data: string }>('SELECT data FROM platform_keys WHERE platform_slug = ?', ['deepseek']);
    expect(row?.data).not.toContain('sk-secret-key-9876');

    const list = passkeys.list();
    expect(list).toHaveLength(1);
    expect(passkeys.getKey('deepseek')).toBe('sk-secret-key-9876');
    expect(passkeys.get('deepseek')?.keyLast4).toBe('9876');
  });

  it('auto-captures only credential-like extracted values with metadata', () => {
    expect(passkeys.capture({ providerSlug: 'zhipu', label: '备注', value: 'hello world', url: 'https://open.bigmodel.cn' })).toBeNull();
    const saved = passkeys.capture({
      providerSlug: 'zhipu',
      platformName: '智谱 AI',
      offerId: 3,
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      models: ['glm-4-flash'],
      quota: { value: 1000000, unit: 'tokens', reset_period: 'monthly' },
      label: 'api_key',
      value: 'sk-captured-key-4321',
      url: 'https://open.bigmodel.cn/usercenter/apikeys',
    });
    expect(saved?.platformSlug).toBe('zhipu');
    expect(saved?.keyLast4).toBe('4321');
    expect(saved?.baseUrl).toBe('https://open.bigmodel.cn/api/paas/v4');
    expect(saved?.models).toEqual(['glm-4-flash']);
    expect(saved?.platformName).toBe('智谱 AI');
    expect(saved?.offerId).toBe(3);
  });

  it('one-click imports a provider and updates it on re-import', () => {
    passkeys.capture({
      providerSlug: 'deepseek',
      platformName: 'DeepSeek',
      offerId: 1,
      baseUrl: 'https://api.deepseek.com',
      protocol: 'openai',
      models: ['deepseek-chat'],
      quota: { value: 500000, unit: 'tokens', reset_period: 'daily' },
      label: 'api_key',
      value: 'sk-import-key-1111',
      url: 'https://platform.deepseek.com/api_keys',
    });

    const first = passkeys.importToProvider(
      {
        platformSlug: 'deepseek',
        platformName: 'DeepSeek',
        offerId: 1,
        baseUrl: 'https://api.deepseek.com',
        protocol: 'openai',
        models: ['deepseek-chat', 'deepseek-reasoner'],
        quota: { value: 500000, unit: 'tokens', reset_period: 'daily' },
      },
      providers,
    );
    expect(first.created).toBe(true);
    expect(first.apiKeyLast4).toBe('1111');
    expect(first.provider.hasApiKey).toBe(true);
    expect(first.provider.models.map((m) => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner']);
    expect(first.provider.models[1]?.free).toBe(true);
    expect(first.record.providerId).toBe(first.provider.id);
    expect(providers.get(first.provider.id)?.apiKey).toBe('sk-import-key-1111');

    const second = passkeys.importToProvider(
      {
        platformSlug: 'deepseek',
        platformName: 'DeepSeek',
        offerId: 1,
        baseUrl: 'https://api.deepseek.com',
        models: ['deepseek-chat', 'deepseek-v3'],
      },
      providers,
    );
    expect(second.created).toBe(false);
    expect(second.provider.id).toBe(first.provider.id);
    expect(providers.list(true)).toHaveLength(1);
    expect(second.provider.models.map((m) => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner', 'deepseek-v3']);
  });

  it('queries DeepSeek remaining balance using the saved key', async () => {
    passkeys.save({
      platformSlug: 'deepseek',
      platformName: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-balance-2222',
    });
    responder = (url) => {
      if (url === 'https://api.deepseek.com/user/balance') {
        return jsonResponse({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '12.5', granted_balance: '2.5', topped_up_balance: '10' }],
        });
      }
      return jsonResponse({ error: 'not found' }, 404);
    };

    const record = await passkeys.check('deepseek');
    expect(record.status).toBe('valid');
    expect(record.quotaInfo?.source).toBe('remote');
    expect(record.quotaInfo?.remaining).toBe(12.5);
    expect(record.quotaInfo?.currency).toBe('CNY');
    expect(record.lastCheckedAt).toBeTruthy();
    expect(calls[0]?.url).toBe('https://api.deepseek.com/user/balance');
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-balance-2222');
  });

  it('marks the key expired on 401/403 so the UI can prompt re-login', async () => {
    passkeys.save({
      platformSlug: 'deepseek',
      platformName: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-old-key-0000',
    });
    responder = () => jsonResponse({ error: { message: 'Authentication Fails, invalid api key' } }, 401);

    const record = await passkeys.check('deepseek');
    expect(record.status).toBe('expired');
    expect(record.statusMessage).toContain('重新登录');
    expect(record.quotaInfo?.source).toBe('none');
    expect(passkeys.get('deepseek')?.status).toBe('expired');

    // 更新为新密钥后会回到“已保存”状态，等待重新查询
    const updated = passkeys.save({
      platformSlug: 'deepseek',
      platformName: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-new-key-3333',
    });
    expect(updated.status).toBe('saved');
    expect(updated.keyLast4).toBe('3333');
  });

  it('validates the key through /models when no balance endpoint exists', async () => {
    passkeys.save({
      platformSlug: 'custom-free',
      platformName: 'Custom Free',
      baseUrl: 'https://api.example.com/v1',
      models: ['free-model'],
      quota: { value: 1000, unit: 'tokens', reset_period: 'daily' },
      apiKey: 'sk-custom-4444',
    });
    responder = (url) => {
      if (url === 'https://api.example.com/user/balance') return jsonResponse({ error: 'not found' }, 404);
      if (url === 'https://api.example.com/v1/models') {
        return jsonResponse({ data: [{ id: 'free-model' }] });
      }
      return jsonResponse({ error: 'not found' }, 404);
    };

    const record = await passkeys.check('custom-free');
    expect(record.status).toBe('valid');
    expect(record.quotaInfo?.source).toBe('local');
    expect(record.quotaInfo?.total).toBe(1000);
    expect(record.quotaInfo?.remaining).toBe(1000);
    expect(calls.some((c) => c.url === 'https://api.example.com/v1/models')).toBe(true);
  });

  it('auto-fetches and merges model IDs using the saved key', async () => {
    passkeys.save({
      platformSlug: 'custom-free',
      platformName: 'Custom Free',
      baseUrl: 'https://api.example.com/v1',
      models: ['free-model'],
      apiKey: 'sk-models-6666',
    });
    responder = (url, init) => {
      if (url === 'https://api.example.com/v1/models') {
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-models-6666');
        return jsonResponse({ data: [{ id: 'free-model' }, { id: 'free-model-2' }, { id: 'reasoner-model' }] });
      }
      return jsonResponse({ error: 'not found' }, 404);
    };

    const result = await passkeys.fetchModels('custom-free');
    expect(result.ok).toBe(true);
    expect(result.models).toEqual(['free-model', 'free-model-2', 'reasoner-model']);
    expect(result.record.models).toEqual(['free-model', 'free-model-2', 'reasoner-model']);
    expect(result.record.modelsFetchedAt).toBeTruthy();
    expect(result.record.modelsError).toBeNull();
    expect(passkeys.get('custom-free')?.models).toEqual(['free-model', 'free-model-2', 'reasoner-model']);
  });

  it('marks the passkey expired when model auto-fetch gets 401', async () => {
    passkeys.save({
      platformSlug: 'custom-free',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-expired-7777',
    });
    responder = () => jsonResponse({ error: 'invalid api key' }, 401);

    const result = await passkeys.fetchModels('custom-free');
    expect(result.ok).toBe(false);
    expect(result.authFailed).toBe(true);
    expect(result.record.status).toBe('expired');
    expect(result.record.statusMessage).toContain('重新登录');
    expect(result.record.modelsError).toBeTruthy();
  });

  it('returns a readable failure when the passkey has no base URL', async () => {
    passkeys.save({ platformSlug: 'no-url', apiKey: 'sk-no-url-8888' });
    const result = await passkeys.fetchModels('no-url');
    expect(result.ok).toBe(false);
    expect(result.record.models).toEqual([]);
    expect(result.message).toContain('Base URL');
    expect(result.record.modelsError).toContain('Base URL');
  });

  it('removes the saved key secret and metadata', () => {
    passkeys.save({ platformSlug: 'deepseek', apiKey: 'sk-remove-5555' });
    passkeys.remove('deepseek');
    expect(passkeys.get('deepseek')).toBeNull();
    expect(passkeys.list()).toHaveLength(0);
    expect(ctx.db.get('SELECT value FROM secrets WHERE name = ?', ['platform:deepseek:passkey'])).toBeUndefined();
  });
});
