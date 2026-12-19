import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UpdateDownloadState } from '../src/shared/api';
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
    name: 'Ftoken v0.2.0',
    body: '## 更新\n- 自动检查 GitHub Release',
    html_url: 'https://github.com/ITSuperGod/Freetoken/releases/tag/v0.2.0',
    published_at: '2026-12-18T08:00:00Z',
    draft: false,
    prerelease: false,
    assets: [
      {
        name: 'Ftoken-Setup-0.2.0-x64.exe',
        size: 134_000_000,
        browser_download_url: 'https://github.com/ITSuperGod/Freetoken/releases/download/v0.2.0/Ftoken-Setup-0.2.0-x64.exe',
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

  it('picks the recommended installer asset and parses its SHA-256 digest', () => {
    const parsed = parseRelease(release());
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe('0.2.0');
    expect(parsed?.recommendedAsset?.name).toBe('Ftoken-Setup-0.2.0-x64.exe');
    expect(parsed?.recommendedAsset?.digest).toBeNull();
    expect(parsed?.downloadUrl).toContain('Ftoken-Setup-0.2.0-x64.exe');
    expect(parsed?.body).toContain('自动检查');

    const digest = `sha256:${'a'.repeat(64)}`;
    const withDigest = parseRelease(
      release({
        assets: [
          {
            name: 'Ftoken-Setup-0.2.0-x64.exe',
            size: 134_000_000,
            browser_download_url: 'https://github.com/ITSuperGod/Freetoken/releases/download/v0.2.0/Ftoken-Setup-0.2.0-x64.exe',
            digest,
          },
        ],
      }),
    );
    expect(withDigest?.recommendedAsset?.digest).toBe(digest);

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
        expect((init?.headers as Record<string, string>)['User-Agent']).toContain('Ftoken-Desktop/0.1.0');
        return jsonResponse([release(), release({ tag_name: 'v0.1.0', name: 'old', assets: [] })]);
      },
    });

    expect(service.getState()).toBeNull();
    const result = await service.check(true);
    expect(result.hasUpdate).toBe(true);
    expect(result.currentVersion).toBe('0.1.0');
    expect(result.latestVersion).toBe('0.2.0');
    expect(result.latest?.recommendedAsset?.name).toBe('Ftoken-Setup-0.2.0-x64.exe');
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

  it('downloads, verifies and hot-installs the recommended installer', async () => {
    const settings = new SettingsService(ctx.db);
    const payload = Buffer.from('fake-ftoken-installer-binary-payload');
    const digest = createHash('sha256').update(payload).digest('hex');
    const assetName = 'Ftoken-Setup-0.4.0-x64.exe';
    const assetUrl = `https://github.com/ITSuperGod/Freetoken/releases/download/v0.4.0/${assetName}`;
    const updatesDir = path.join(ctx.dir, 'updates');
    const events: UpdateDownloadState[] = [];
    let installed: { filePath: string; version: string } | null = null;

    const service = new UpdateService({
      settings,
      currentVersion: '0.3.0',
      isPackaged: true,
      platform: 'win32',
      updatesDir,
      fetchImpl: async (url, init) => {
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([
            release({
              tag_name: 'v0.4.0',
              name: 'Ftoken v0.4.0',
              assets: [
                {
                  name: assetName,
                  size: payload.length,
                  browser_download_url: assetUrl,
                  digest: `sha256:${digest}`,
                },
              ],
            }),
          ]);
        }
        if (url === assetUrl) {
          expect((init?.headers as Record<string, string>)['User-Agent']).toContain('Ftoken-Desktop/0.3.0');
          return new Response(new Uint8Array(payload), {
            status: 200,
            headers: { 'content-type': 'application/octet-stream', 'content-length': String(payload.length) },
          });
        }
        throw new Error(`unexpected url: ${url}`);
      },
      onDownload: (state) => events.push(state),
      onInstall: (filePath, version) => {
        installed = { filePath, version };
      },
    });

    await service.check(true);
    expect(service.getDownloadState().canInstall).toBe(true);
    const initial = await service.startDownload({ autoInstall: true });
    expect(initial.phase).toBe('downloading');
    expect(initial.version).toBe('0.4.0');
    expect(initial.autoInstall).toBe(true);

    const final = await service.waitForDownload();
    expect(final.phase).toBe('installing');
    expect(final.error).toBeNull();
    expect(installed).toEqual({
      filePath: path.join(updatesDir, assetName),
      version: '0.4.0',
    });
    expect(fs.readFileSync(installed!.filePath)).toEqual(payload);
    expect(fs.existsSync(`${installed!.filePath}.part`)).toBe(false);
    expect(events.some((e) => e.phase === 'downloading')).toBe(true);
    expect(events.some((e) => e.phase === 'verifying')).toBe(true);
    expect(events.some((e) => e.phase === 'ready' && e.receivedBytes === payload.length && e.percent === 100)).toBe(true);
    expect(events.some((e) => e.phase === 'installing')).toBe(true);
  });

  it('rejects an installer with a mismatched SHA-256 digest and removes temporary files', async () => {
    const settings = new SettingsService(ctx.db);
    const payload = Buffer.from('tampered-installer');
    const assetName = 'Ftoken-Setup-0.4.0-x64.exe';
    const assetUrl = `https://github.com/ITSuperGod/Freetoken/releases/download/v0.4.0/${assetName}`;
    const updatesDir = path.join(ctx.dir, 'updates');
    let installed = false;

    const service = new UpdateService({
      settings,
      currentVersion: '0.3.0',
      isPackaged: true,
      platform: 'win32',
      updatesDir,
      fetchImpl: async (url) => {
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([
            release({
              tag_name: 'v0.4.0',
              assets: [
                {
                  name: assetName,
                  size: payload.length,
                  browser_download_url: assetUrl,
                  digest: `sha256:${'0'.repeat(64)}`,
                },
              ],
            }),
          ]);
        }
        return new Response(new Uint8Array(payload), {
          status: 200,
          headers: { 'content-length': String(payload.length) },
        });
      },
      onInstall: () => {
        installed = true;
      },
    });

    await service.check(true);
    await service.startDownload({ autoInstall: true });
    const final = await service.waitForDownload();
    expect(final.phase).toBe('error');
    expect(final.error).toContain('SHA-256');
    expect(final.autoInstall).toBe(false);
    expect(installed).toBe(false);
    const filePath = path.join(updatesDir, assetName);
    expect(fs.existsSync(filePath)).toBe(false);
    expect(fs.existsSync(`${filePath}.part`)).toBe(false);
  });

  it('rejects truncated downloads whose size does not match the release asset', async () => {
    const settings = new SettingsService(ctx.db);
    const payload = Buffer.from('short');
    const assetName = 'Ftoken-Setup-0.4.0-x64.exe';
    const assetUrl = `https://github.com/ITSuperGod/Freetoken/releases/download/v0.4.0/${assetName}`;
    const updatesDir = path.join(ctx.dir, 'updates');

    const service = new UpdateService({
      settings,
      currentVersion: '0.3.0',
      isPackaged: true,
      platform: 'win32',
      updatesDir,
      fetchImpl: async (url) => {
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([
            release({
              tag_name: 'v0.4.0',
              assets: [
                {
                  name: assetName,
                  size: payload.length + 10,
                  browser_download_url: assetUrl,
                  digest: null,
                },
              ],
            }),
          ]);
        }
        return new Response(new Uint8Array(payload), {
          status: 200,
          headers: { 'content-length': String(payload.length) },
        });
      },
      onInstall: () => undefined,
    });

    await service.check(true);
    await service.startDownload({ autoInstall: true });
    const final = await service.waitForDownload();
    expect(final.phase).toBe('error');
    expect(final.error).toContain('大小不一致');
    expect(fs.existsSync(path.join(updatesDir, assetName))).toBe(false);
  });

  it('cancels an in-progress download and returns to idle without installing', async () => {
    const settings = new SettingsService(ctx.db);
    const assetName = 'Ftoken-Setup-0.4.0-x64.exe';
    const assetUrl = `https://github.com/ITSuperGod/Freetoken/releases/download/v0.4.0/${assetName}`;
    const updatesDir = path.join(ctx.dir, 'updates');
    let installed = false;

    const service = new UpdateService({
      settings,
      currentVersion: '0.3.0',
      isPackaged: true,
      platform: 'win32',
      updatesDir,
      fetchImpl: async (url, init) => {
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([
            release({
              tag_name: 'v0.4.0',
              assets: [
                {
                  name: assetName,
                  size: 1024,
                  browser_download_url: assetUrl,
                },
              ],
            }),
          ]);
        }
        const stream = new NodeReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3, 4]));
            const signal = init?.signal;
            if (signal) {
              signal.addEventListener(
                'abort',
                () => {
                  try {
                    controller.error(new Error('aborted'));
                  } catch {
                    // stream already closed
                  }
                },
                { once: true },
              );
            }
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-length': '1024' } });
      },
      onInstall: () => {
        installed = true;
      },
    });

    await service.check(true);
    const started = await service.startDownload({ autoInstall: true });
    expect(started.phase).toBe('downloading');
    const cancelled = service.cancelDownload();
    expect(cancelled.phase).toBe('idle');
    const final = await service.waitForDownload();
    expect(final.phase).toBe('idle');
    expect(installed).toBe(false);
    const filePath = path.join(updatesDir, assetName);
    expect(fs.existsSync(filePath)).toBe(false);
    expect(fs.existsSync(`${filePath}.part`)).toBe(false);
  });

  it('refuses in-app installation in development mode or with non-exe assets', async () => {
    const settings = new SettingsService(ctx.db);
    const devService = new UpdateService({
      settings,
      currentVersion: '0.3.0',
      fetchImpl: async () =>
        jsonResponse([
          release({
            tag_name: 'v0.4.0',
            assets: [
              {
                name: 'Ftoken-Setup-0.4.0-x64.exe',
                size: 100,
                browser_download_url: 'https://github.com/ITSuperGod/Freetoken/releases/download/v0.4.0/Ftoken-Setup-0.4.0-x64.exe',
              },
            ],
          }),
        ]),
    });
    await devService.check(true);
    expect(devService.getDownloadState().canInstall).toBe(false);
    await expect(devService.startDownload()).rejects.toThrow('不支持应用内自动更新');

    const zipService = new UpdateService({
      settings,
      currentVersion: '0.3.0',
      isPackaged: true,
      platform: 'win32',
      updatesDir: path.join(ctx.dir, 'updates-zip'),
      fetchImpl: async () =>
        jsonResponse([
          release({
            tag_name: 'v0.4.0',
            assets: [
              {
                name: 'Ftoken-0.4.0-x64.zip',
                size: 100,
                browser_download_url: 'https://github.com/ITSuperGod/Freetoken/releases/download/v0.4.0/Ftoken-0.4.0-x64.zip',
              },
            ],
          }),
        ]),
    });
    await zipService.check(true);
    await expect(zipService.startDownload()).rejects.toThrow('不支持应用内自动更新');
  });
});
