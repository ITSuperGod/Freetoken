import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SecretStore } from '../src/main/secrets';
import { generateGatewayToken, SettingsService, defaultSettings } from '../src/main/settings';
import { openTestDb, type TestDb } from './helpers';

describe('SettingsService', () => {
  let ctx: TestDb;

  beforeEach(async () => {
    ctx = await openTestDb();
  });

  afterEach(() => ctx.cleanup());

  it('generates a local gateway token with ft-local- prefix and 36 hex chars', () => {
    const token = generateGatewayToken();
    expect(token).toMatch(/^ft-local-[a-f0-9]{36}$/);
    expect(generateGatewayToken()).not.toBe(token);
  });

  it('creates sane defaults and persists them on first read', () => {
    const settings = new SettingsService(ctx.db);
    const value = settings.get();
    expect(value.mode).toBe('normal');
    expect(value.gatewayPort).toBe(18610);
    expect(value.syncIntervalMinutes).toBe(15);
    expect(value.autoStartGateway).toBe(true);
    expect(value.gatewayToken).toMatch(/^ft-local-[a-f0-9]{36}$/);
    expect(value).toEqual({ ...defaultSettings(), gatewayToken: value.gatewayToken });

    // 重新打开同一数据库时 Token 保持不变
    const again = new SettingsService(ctx.db).get();
    expect(again.gatewayToken).toBe(value.gatewayToken);
  });

  it('sanitizes updates (port clamp, mode, token prefix, baseUrl)', () => {
    const settings = new SettingsService(ctx.db);
    const updated = settings.update({
      baseUrl: ' https://intel.example.com/// ',
      mode: 'free',
      gatewayPort: 99999,
      syncIntervalMinutes: 0,
      gatewayToken: 'my-token',
      intelApiKey: '  secret  ',
      autoStartGateway: false,
    });
    expect(updated.baseUrl).toBe('https://intel.example.com');
    expect(updated.mode).toBe('free');
    expect(updated.gatewayPort).toBe(65535);
    expect(updated.syncIntervalMinutes).toBe(15);
    expect(updated.gatewayToken).toBe('ft-local-my-token');
    expect(updated.intelApiKey).toBe('secret');
    expect(updated.autoStartGateway).toBe(false);

    const low = settings.update({ gatewayPort: 80, mode: 'bogus' as never, baseUrl: '' });
    expect(low.gatewayPort).toBe(1024);
    expect(low.mode).toBe('normal');
    expect(low.baseUrl).toBe('http://localhost:8000');
  });

  it('repairs invalid persisted values', () => {
    ctx.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [
      'app',
      JSON.stringify({ mode: 'weird', gatewayPort: 1, syncIntervalMinutes: -5, gatewayToken: 'bad' }),
    ]);
    const value = new SettingsService(ctx.db).get();
    expect(value.mode).toBe('normal');
    expect(value.gatewayPort).toBe(18610);
    expect(value.syncIntervalMinutes).toBe(15);
    expect(value.gatewayToken).toMatch(/^ft-local-/);
  });

  it('raw key/value helpers round-trip without touching app settings', () => {
    const settings = new SettingsService(ctx.db);
    const before = settings.get();
    settings.setRaw('custom.key', 'value');
    expect(settings.getRaw('custom.key')).toBe('value');
    expect(settings.get()).toEqual(before);
    expect(settings.getRaw('missing')).toBeNull();
  });
});

describe('SecretStore', () => {
  let ctx: TestDb;

  beforeEach(async () => {
    ctx = await openTestDb();
  });

  afterEach(() => ctx.cleanup());

  it('uses safeStorage adapter when available', () => {
    const adapter = {
      isAvailable: () => true,
      encrypt: (plain: string) => Buffer.from(`enc:${plain}`),
      decrypt: (cipher: Buffer) => cipher.toString('utf8').replace(/^enc:/, ''),
    };
    const store = new SecretStore(ctx.db, adapter);
    store.set('a', 'hello');
    const row = ctx.db.get<{ value: string }>('SELECT value FROM secrets WHERE name = ?', ['a']);
    expect(row?.value.startsWith('safe:')).toBe(true);
    expect(row?.value).not.toContain('hello');
    expect(store.get('a')).toBe('hello');
  });

  it('falls back to plain base64 when adapter is unavailable', () => {
    const store = new SecretStore(ctx.db);
    store.set('b', 'world');
    const row = ctx.db.get<{ value: string }>('SELECT value FROM secrets WHERE name = ?', ['b']);
    expect(row?.value).toBe(`plain:${Buffer.from('world').toString('base64')}`);
    expect(store.get('b')).toBe('world');
    expect(store.get('missing')).toBeNull();
  });

  it('deletes secrets on null/undefined', () => {
    const store = new SecretStore(ctx.db);
    store.set('c', 'x');
    expect(store.get('c')).toBe('x');
    store.set('c', null);
    expect(store.get('c')).toBeNull();
  });
});
