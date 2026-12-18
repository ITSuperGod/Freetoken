import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SettingsService } from '../src/main/settings';
import {
  compareSemver,
  normalizeSemver,
  parseRelease,
  selectLatestRelease,
  UpdateService,
} from '../src/main/update-service';
import { jsonResponse, openTestDb, type TestDb } from './helpers';

function release(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: 'v0.2.0',
    name: 'FreeToken v0.2.0',
    body: '## 更新\n- 自动检查 GitHub Release',
    html_url: 'https://github.com/ITSuperGod/Freetoken/releases/tag/v0.2.0',
    published_at: '2026-12-18T08:00:00Z',
    draft: false,
    prerelease: false,
    assets: [
      {
        name: 'FreeToken-Setup-0.2.0-x64.exe',
        size: 134_000_000,
        browser_download_url: 'https://github.com/ITSuperGod/Freetoken/releases/download/v0.2.0/FreeToken-Setup-0.2.0-x64.exe',
      },
    ],
    ...overrides,
  };
}

describe('update-service helpers', () => {
  it('normalizes and compares semantic versions', () => {
    expect(normalizeSemver('v0.2.0')).toBe('0.2.0');
    expect(normalizeSemver('release-1.0.0')).toBe('1.0.0');
    expect(normalizeSemver('0.2.0-beta.1')).toBe('0.2.0-beta.1');
    expect(normalizeSemver('not-a-version')).toBeNull();

    expect(compareSemver('0.2.0', '0.1.0')).toBe(1);
    expect(compareSemver('0.1.0', '0.1.0')).toBe(0);
    expect(compareSemver('0.1.0', '0.2.0')).toBe(-1);
    expect(compareSemver('1.0.0', '0.9.9')).toBe(1);
    expect(compareSemver('0.2.0-beta.1', '0.2.0')).toBe(-1);
    expect(compareSemver('0.2.0-beta.2', '0.2.0-beta.1')).toBe(1);
    expect(compareSemver('0.2.0-beta.1', '0.2.0-alpha.9')).toBe(1);
    expect(compareSemver('0.2.0-1', '0.2.0-alpha')).toBe(-1);
  });

  it('parses releases and picks the recommended installer asset', () => {
    const parsed = parseRelease(release());
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe('0.2.0');
    expect(parsed?.recommendedAsset?.name).toBe('FreeToken-Setup-0.2.0-x64.exe');
    expect(parsed?.downloadUrl).toContain('FreeToken-Setup-0.2.0-x64.exe');
    expect(parsed?.body).toContain('自动检查');
    expect(parseRelease(release({ draft: true }))).toBeNull();
    expect(parseRelease(release({ tag_name: 'latest' }))).toBeNull();
  });

  it('selects the latest stable release first and falls back to prerelease', () => {
    const stable = parseRelease(release({ tag_name: 'v0.2.0' }))!;
    const higherPrerelease = parseRelease(release({ tag_name: 'v0.3.0-rc.1', prerelease: true }))!;
    expect(selectLatestRelease([stable, higherPrerelease])?.version).toBe('0.2.0');
    expect(selectLatestRelease([higherPrerelease])?.version).toBe('0.3.0-rc.1');
    expect(selectLatestRelease([])).toBeNull();
  });
});

describe('UpdateService', () => {
  let ctx: TestDb;

  beforeEach(async () => {
    ctx = await openTestDb();
  });

  afterEach(() => ctx.cleanup());

  it('detects a newer GitHub release and caches the result', async () => {
    const settings = new SettingsService(ctx.db);
    let calls = 0;
    const service = new UpdateService({
      settings,
      currentVersion: '0.1.0',
      fetchImpl: async (url, init) => {
        calls += 1;
        expect(url).toContain('/repos/ITSuperGod/Freetoken/releases');
        expect((init?.headers as Record<string, string>)['User-Agent']).toContain('FreeToken-Desktop/0.1.0');
        return jsonResponse([release(), release({ tag_name: 'v0.1.0', name: 'old', assets: [] })]);
      },
    });

    expect(service.getState()).toBeNull();
    const result = await service.check(true);
    expect(result.hasUpdate).toBe(true);
    expect(result.currentVersion).toBe('0.1.0');
    expect(result.latestVersion).toBe('0.2.0');
    expect(result.latest?.recommendedAsset?.name).toBe('FreeToken-Setup-0.2.0-x64.exe');
    expect(result.error).toBeNull();
    expect(result.recentReleases).toHaveLength(2);
    expect(calls).toBe(1);

    // 10 分钟内非强制检查使用缓存，不再请求 GitHub
    const cached = await service.check(false);
    expect(cached.cached).toBe(true);
    expect(cached.hasUpdate).toBe(true);
    expect(calls).toBe(1);

    // 缓存写入 settings，可由新实例读取
    const lazy = new UpdateService({
      settings,
      currentVersion: '0.1.0',
      fetchImpl: async () => {
        throw new Error('should not fetch');
      },
    });
    const state = lazy.getState();
    expect(state?.hasUpdate).toBe(true);
    expect(state?.latestVersion).toBe('0.2.0');
  });

  it('reports up-to-date when the latest release is not newer', async () => {
    const service = new UpdateService({
      settings: new SettingsService(ctx.db),
      currentVersion: '0.2.0',
      fetchImpl: async () => jsonResponse([release(), release({ tag_name: 'v0.1.9', assets: [] })]),
    });
    const result = await service.check(true);
    expect(result.hasUpdate).toBe(false);
    expect(result.latestVersion).toBe('0.2.0');
    expect(result.error).toBeNull();
  });

  it('handles empty releases, HTTP errors and network failures gracefully', async () => {
    const settings = new SettingsService(ctx.db);
    const empty = await new UpdateService({
      settings,
      currentVersion: '0.1.0',
      fetchImpl: async () => jsonResponse([]),
    }).check(true);
    expect(empty.hasUpdate).toBe(false);
    expect(empty.latest).toBeNull();
    expect(empty.error).toBeNull();

    const limited = await new UpdateService({
      settings,
      currentVersion: '0.1.0',
      fetchImpl: async () => jsonResponse({ message: 'API rate limit exceeded' }, 403),
    }).check(true);
    expect(limited.hasUpdate).toBe(false);
    expect(limited.error).toContain('访问受限');
    expect(limited.error).toContain('HTTP 403');

    const netError = await new UpdateService({
      settings,
      currentVersion: '0.1.0',
      fetchImpl: async () => {
        throw new Error('getaddrinfo ENOTFOUND api.github.com');
      },
    }).check(true);
    expect(netError.error).toContain('无法连接 GitHub');
    expect(netError.error).toContain('ENOTFOUND');
  });

  it('pushes auto-check results through onUpdate and stops when disabled', async () => {
    const settings = new SettingsService(ctx.db);
    const events: string[] = [];
    const service = new UpdateService({
      settings,
      currentVersion: '0.1.0',
      onUpdate: (result) => events.push(result.latestVersion ?? 'none'),
      fetchImpl: async () => jsonResponse([release()]),
    });
    // 关闭自动检查后 start 不安排定时器，也不应推送事件
    settings.update({ autoCheckUpdate: false });
    service.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toEqual([]);
    service.dispose();
  });
});
