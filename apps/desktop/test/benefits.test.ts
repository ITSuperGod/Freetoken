import { afterEach, expect, it, vi } from 'vitest';
import { BenefitService } from '../src/main/benefits';
import type { SecretStore } from '../src/main/secrets';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('keeps the grant in the gateway, strips credentials from IPC and removes expired routes', async () => {
  vi.useFakeTimers();
  const secrets = new Map<string, string>();
  const publish = vi.fn();
  const service = new BenefitService({ get: secrets.get.bind(secrets), set: secrets.set.bind(secrets), setSecure: secrets.set.bind(secrets) } as unknown as SecretStore, publish);
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ session: 'a'.repeat(64) })).mockResolvedValueOnce(Response.json({ username: 'user', items: [{
    id: 1, apiKey: 'mock-only', baseUrl: 'https://test.example/v1', models: ['mock'], status: 'active', expires: Math.floor(Date.now() / 1000) + 10,
  }] }));
  vi.stubGlobal('fetch', fetch);
  const result = await service.run({ op: 'login', username: 'user', password: 'test-password' });
  expect(fetch.mock.calls[0]?.[0].protocol).toBe('https:');
  expect(JSON.stringify(result)).not.toContain('mock-only');
  expect(result.items[0]).not.toHaveProperty('baseUrl');
  expect(publish).toHaveBeenCalledWith([expect.objectContaining({ apiKey: 'mock-only', priority: 0 })]);
  vi.advanceTimersByTime(11000);
  expect(publish).toHaveBeenLastCalledWith([]);
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await service.run({ op: 'list' })).username).toBe('');
  expect(secrets.get('benefits.session')).toBeFalsy();
});
