import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UpdateDownloadState } from '../src/shared/api';
import { deltaAssetNames, type UpdateDeltaManifest } from '../src/shared/update-delta';
import { SettingsService } from '../src/main/settings';
import {
  buildUpdateDownloadUrls,
  compareSemver,
  DEFAULT_UPDATE_MIRRORS,
  normalizeSemver,
  parseRelease,
  resolveUpdateMirrors,
  selectLatestRelease,
  UpdateService,
  type UpdateInstallRequest,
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

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function writeTree(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function buildDeltaRelease(
  version: string,
  files: Record<string, string>,
  options: { installerSize?: number } = {},
): {
  manifest: UpdateDeltaManifest;
  manifestBuffer: Buffer;
  bundle: Buffer;
  assets: Array<Record<string, unknown>>;
  manifestUrl: string;
  bundleUrl: string;
  installerUrl: string;
} {
  const entries: UpdateDeltaManifest['files'] = [];
  const chunks: Buffer[] = [];
  let offset = 0;
  for (const relative of Object.keys(files).sort()) {
    const data = Buffer.from(files[relative]!);
    const compressed = gzipSync(data);
    entries.push({
      path: relative,
      size: data.length,
      sha256: sha256Hex(data),
      offset,
      length: compressed.length,
      encoding: 'gzip',
    });
    chunks.push(compressed);
    offset += compressed.length;
  }
  const bundle = Buffer.concat(chunks, offset);
  const names = deltaAssetNames(version);
  const manifest: UpdateDeltaManifest = {
    format: 1,
    version,
    createdAt: '2026-12-20T00:00:00.000Z',
    bundle: { name: names.bundle, size: bundle.length, sha256: sha256Hex(bundle) },
    files: entries,
  };
  const manifestBuffer = Buffer.from(JSON.stringify(manifest));
  const base = `https://github.com/ITSuperGod/Freetoken/releases/download/v${version}`;
  const installerUrl = `${base}/Ftoken-Setup-${version}-x64.exe`;
  const manifestUrl = `${base}/${names.manifest}`;
  const bundleUrl = `${base}/${names.bundle}`;
  return {
    manifest,
    manifestBuffer,
    bundle,
    manifestUrl,
    bundleUrl,
    installerUrl,
    assets: [
      { name: `Ftoken-Setup-${version}-x64.exe`, size: options.installerSize ?? 120_000, browser_download_url: installerUrl },
      {
        name: names.manifest,
        size: manifestBuffer.length,
        browser_download_url: manifestUrl,
        digest: `sha256:${sha256Hex(manifestBuffer)}`,
      },
      {
        name: names.bundle,
        size: bundle.length,
        browser_download_url: bundleUrl,
        digest: `sha256:${sha256Hex(bundle)}`,
      },
    ],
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

  it('recognizes versioned delta manifest and bundle assets on a release', () => {
    const delta = buildDeltaRelease('0.5.0', { 'package.json': '{"version":"0.5.0"}' });
    const parsed = parseRelease(release({ tag_name: 'v0.5.0', assets: delta.assets }));
    expect(parsed?.version).toBe('0.5.0');
    expect(parsed?.recommendedAsset?.name).toBe('Ftoken-Setup-0.5.0-x64.exe');
    expect(parsed?.deltaManifestAsset?.name).toBe('Ftoken-app-0.5.0.json');
    expect(parsed?.deltaBundleAsset?.name).toBe('Ftoken-app-0.5.0.bin.gz');
  });

  it('builds mirror-first download URLs and honors FTOKEN_UPDATE_MIRRORS override', () => {
    const url = 'https://github.com/ITSuperGod/Freetoken/releases/download/v0.5.0/Ftoken-Setup-0.5.0-x64.exe';
    expect(buildUpdateDownloadUrls(url, ['https://mirror.example', 'https://mirror.example/'])).toEqual([
      { url: `https://mirror.example/${url}`, source: 'mirror' },
      { url, source: 'github' },
    ]);
    expect(buildUpdateDownloadUrls('https://other.example/app.exe', ['https://mirror.example/'])).toEqual([
      { url: 'https://other.example/app.exe', source: 'github' },
    ]);
    expect(resolveUpdateMirrors([])).toEqual([]);
    expect(resolveUpdateMirrors(['https://custom.example'])).toEqual(['https://custom.example/']);

    const prev = process.env['FTOKEN_UPDATE_MIRRORS'];
    try {
      delete process.env['FTOKEN_UPDATE_MIRRORS'];
      expect(resolveUpdateMirrors()).toEqual(DEFAULT_UPDATE_MIRRORS);
      process.env['FTOKEN_UPDATE_MIRRORS'] = 'off';
      expect(resolveUpdateMirrors()).toEqual([]);
      process.env['FTOKEN_UPDATE_MIRRORS'] = 'https://a.example,https://b.example/';
      expect(resolveUpdateMirrors()).toEqual(['https://a.example/', 'https://b.example/']);
    } finally {
      if (prev === undefined) delete process.env['FTOKEN_UPDATE_MIRRORS'];
      else process.env['FTOKEN_UPDATE_MIRRORS'] = prev;
    }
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
      mirrorPrefixes: [],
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
      onInstall: (request, version) => {
        expect(request.kind).toBe('installer');
        installed = { filePath: request.kind === 'installer' ? request.filePath : '', version };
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

  it('downloads the full installer through a mirror and falls back to GitHub direct', async () => {
    const settings = new SettingsService(ctx.db);
    const payload = Buffer.from('installer-payload-from-github');
    const assetName = 'Ftoken-Setup-0.5.0-x64.exe';
    const assetUrl = `https://github.com/ITSuperGod/Freetoken/releases/download/v0.5.0/${assetName}`;
    const mirrors = ['https://mirror-a.example/', 'https://mirror-b.example/'];
    const requested: string[] = [];
    let installRequest: UpdateInstallRequest | null = null;

    const service = new UpdateService({
      settings,
      currentVersion: '0.4.0',
      isPackaged: true,
      platform: 'win32',
      updatesDir: path.join(ctx.dir, 'updates-mirror'),
      mirrorPrefixes: mirrors,
      fetchImpl: async (url) => {
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([
            release({
              tag_name: 'v0.5.0',
              assets: [
                {
                  name: assetName,
                  size: payload.length,
                  browser_download_url: assetUrl,
                  digest: `sha256:${sha256Hex(payload)}`,
                },
              ],
            }),
          ]);
        }
        requested.push(url);
        if (url === `${mirrors[0]}${assetUrl}`) return new Response('bad gateway', { status: 503 });
        if (url === `${mirrors[1]}${assetUrl}`) throw new Error('mirror timeout');
        if (url === assetUrl) {
          return new Response(new Uint8Array(payload), {
            status: 200,
            headers: { 'content-length': String(payload.length) },
          });
        }
        throw new Error(`unexpected url: ${url}`);
      },
      onInstall: (request) => {
        installRequest = request;
      },
    });

    await service.check(true);
    await service.startDownload({ autoInstall: true });
    const final = await service.waitForDownload();
    expect(final.phase).toBe('installing');
    expect(final.mode).toBe('installer');
    expect(final.source).toBe('github');
    expect(requested).toEqual([`${mirrors[0]}${assetUrl}`, `${mirrors[1]}${assetUrl}`, assetUrl]);
    expect(installRequest).toEqual({
      kind: 'installer',
      filePath: path.join(path.join(ctx.dir, 'updates-mirror'), assetName),
    });
  });

  it('performs a file-level delta update, downloading only changed chunks via mirrors', async () => {
    const settings = new SettingsService(ctx.db);
    const appDir = path.join(ctx.dir, 'app');
    writeTree(appDir, {
      'package.json': '{"version":"0.4.0"}',
      'out/main/index.js': 'old main',
      'out/renderer/stable.js': 'same renderer library',
      'out/renderer/old.js': 'stale file',
    });
    const delta = buildDeltaRelease(
      '0.5.0',
      {
        'package.json': '{"version":"0.5.0"}',
        'out/main/index.js': 'new main',
        'out/renderer/stable.js': 'same renderer library',
        'out/renderer/new.js': 'new renderer chunk',
      },
      { installerSize: 120_000 },
    );
    const badMirror = 'https://bad-mirror.example/';
    const goodMirror = 'https://good-mirror.example/';
    const updatesDir = path.join(ctx.dir, 'updates-delta');
    const events: UpdateDownloadState[] = [];
    const rangePaths: string[] = [];
    let installRequest: UpdateInstallRequest | null = null;
    let installVersion: string | null = null;

    const service = new UpdateService({
      settings,
      currentVersion: '0.4.0',
      isPackaged: true,
      platform: 'win32',
      updatesDir,
      appDir,
      mirrorPrefixes: [badMirror, goodMirror],
      fetchImpl: async (url, init) => {
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([release({ tag_name: 'v0.5.0', name: 'Ftoken v0.5.0', assets: delta.assets })]);
        }
        if (url.startsWith(badMirror)) return new Response('mirror error', { status: 503 });
        if (url === `${goodMirror}${delta.manifestUrl}`) {
          return new Response(new Uint8Array(delta.manifestBuffer), {
            status: 200,
            headers: { 'content-length': String(delta.manifestBuffer.length) },
          });
        }
        if (url === `${goodMirror}${delta.bundleUrl}`) {
          const range = (init?.headers as Record<string, string>)['Range'];
          const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
          expect(match).not.toBeNull();
          const start = Number(match![1]);
          const end = Number(match![2]);
          const entry = delta.manifest.files.find((f) => f.offset === start && f.offset + f.length - 1 === end);
          expect(entry).toBeTruthy();
          rangePaths.push(entry!.path);
          const body = delta.bundle.subarray(start, end + 1);
          return new Response(new Uint8Array(body), {
            status: 206,
            headers: {
              'content-length': String(body.length),
              'content-range': `bytes ${start}-${end}/${delta.bundle.length}`,
            },
          });
        }
        throw new Error(`unexpected url: ${url}`);
      },
      onDownload: (state) => events.push(state),
      onInstall: (request, version) => {
        installRequest = request;
        installVersion = version;
      },
    });

    await service.check(true);
    const started = await service.startDownload({ autoInstall: true });
    expect(started.phase).toBe('preparing');
    expect(started.mode).toBe('delta');
    const final = await service.waitForDownload();

    expect(final.phase).toBe('installing');
    expect(final.mode).toBe('delta');
    expect(final.error).toBeNull();
    expect(final.source).toBe('mirror');
    expect(final.changedFiles).toBe(3);
    expect(final.removedFiles).toBe(1);
    expect(final.totalFiles).toBe(4);
    const changedEntries = delta.manifest.files.filter((f) => f.path !== 'out/renderer/stable.js');
    const expectedBytes = changedEntries.reduce((sum, f) => sum + f.length, 0);
    expect(final.receivedBytes).toBe(expectedBytes);
    expect(final.totalBytes).toBe(expectedBytes);
    expect(final.percent).toBe(100);
    expect(final.savedBytes).toBe(120_000 - expectedBytes);
    expect([...rangePaths].sort()).toEqual(['out/main/index.js', 'out/renderer/new.js', 'package.json']);
    expect(installVersion).toBe('0.5.0');
    expect(installRequest).toEqual({ kind: 'delta', version: '0.5.0', appDir });

    expect(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).toBe('{"version":"0.5.0"}');
    expect(fs.readFileSync(path.join(appDir, 'out/main/index.js'), 'utf8')).toBe('new main');
    expect(fs.readFileSync(path.join(appDir, 'out/renderer/new.js'), 'utf8')).toBe('new renderer chunk');
    expect(fs.readFileSync(path.join(appDir, 'out/renderer/stable.js'), 'utf8')).toBe('same renderer library');
    expect(fs.existsSync(path.join(appDir, 'out/renderer/old.js'))).toBe(false);

    expect(events.some((e) => e.phase === 'preparing')).toBe(true);
    expect(events.some((e) => e.phase === 'downloading' && e.mode === 'delta' && e.changedFiles === 3)).toBe(true);
    expect(events.some((e) => e.phase === 'verifying')).toBe(true);
    expect(events.some((e) => e.phase === 'ready' && e.mode === 'delta' && e.percent === 100)).toBe(true);
  });

  it('downloads the complete delta bundle once when servers ignore Range requests', async () => {
    const settings = new SettingsService(ctx.db);
    const appDir = path.join(ctx.dir, 'app-range-ignored');
    writeTree(appDir, { 'a.txt': 'old-a', 'keep.txt': 'same' });
    const delta = buildDeltaRelease(
      '0.5.0',
      { 'a.txt': 'new-a', 'b.txt': 'new-b', 'keep.txt': 'same' },
      { installerSize: 100_000 },
    );
    const mirror = 'https://mirror.example/';
    let rangeAttempts = 0;
    let fullBundleRequests = 0;
    let installRequest: UpdateInstallRequest | null = null;

    const service = new UpdateService({
      settings,
      currentVersion: '0.4.0',
      isPackaged: true,
      platform: 'win32',
      updatesDir: path.join(ctx.dir, 'updates-bundle-fallback'),
      appDir,
      mirrorPrefixes: [mirror],
      fetchImpl: async (url, init) => {
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([release({ tag_name: 'v0.5.0', assets: delta.assets })]);
        }
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (url === `${mirror}${delta.manifestUrl}`) {
          return new Response(new Uint8Array(delta.manifestBuffer), { status: 200 });
        }
        if (url === `${mirror}${delta.bundleUrl}` || url === delta.bundleUrl) {
          if (headers['Range']) {
            rangeAttempts += 1;
            return new Response(new Uint8Array(delta.bundle), {
              status: 200,
              headers: { 'content-length': String(delta.bundle.length) },
            });
          }
          fullBundleRequests += 1;
          return new Response(new Uint8Array(delta.bundle), {
            status: 200,
            headers: { 'content-length': String(delta.bundle.length) },
          });
        }
        throw new Error(`unexpected url: ${url}`);
      },
      onInstall: (request) => {
        installRequest = request;
      },
    });

    await service.check(true);
    const started = await service.startDownload();
    expect(started.mode).toBe('delta');
    const ready = await service.waitForDownload();
    expect(ready.phase).toBe('ready');
    expect(ready.mode).toBe('delta');
    expect(ready.source).toBe('mirror');
    expect(ready.changedFiles).toBe(2);
    expect(ready.removedFiles).toBe(0);
    expect(ready.totalFiles).toBe(3);
    expect(ready.receivedBytes).toBe(delta.manifest.bundle.size);
    expect(ready.totalBytes).toBe(delta.manifest.bundle.size);
    expect(ready.savedBytes).toBe(100_000 - delta.manifest.bundle.size);
    expect(rangeAttempts).toBe(2);
    expect(fullBundleRequests).toBe(1);
    expect(fs.readFileSync(path.join(appDir, 'a.txt'), 'utf8')).toBe('old-a');

    await service.install();
    expect(installRequest).toEqual({ kind: 'delta', version: '0.5.0', appDir });
    expect(fs.readFileSync(path.join(appDir, 'a.txt'), 'utf8')).toBe('new-a');
    expect(fs.readFileSync(path.join(appDir, 'b.txt'), 'utf8')).toBe('new-b');
    expect(fs.readFileSync(path.join(appDir, 'keep.txt'), 'utf8')).toBe('same');
  });

  it('falls back to the full installer when delta assets are invalid or unusable', async () => {
    const settings = new SettingsService(ctx.db);
    const appDir = path.join(ctx.dir, 'app-fallback');
    writeTree(appDir, { 'a.txt': 'old-a' });
    const payload = Buffer.from('full-installer-fallback');
    const delta = buildDeltaRelease('0.5.0', { 'a.txt': 'new-a' }, { installerSize: payload.length });
    const updatesDir = path.join(ctx.dir, 'updates-fallback');
    let manifestRequests = 0;
    let installRequest: UpdateInstallRequest | null = null;

    const service = new UpdateService({
      settings,
      currentVersion: '0.4.0',
      isPackaged: true,
      platform: 'win32',
      updatesDir,
      appDir,
      mirrorPrefixes: [],
      fetchImpl: async (url) => {
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([release({ tag_name: 'v0.5.0', assets: delta.assets })]);
        }
        if (url === delta.manifestUrl) {
          manifestRequests += 1;
          return new Response('not-json', { status: 200 });
        }
        if (url === delta.installerUrl) {
          return new Response(new Uint8Array(payload), {
            status: 200,
            headers: { 'content-length': String(payload.length) },
          });
        }
        throw new Error(`unexpected url: ${url}`);
      },
      onInstall: (request) => {
        installRequest = request;
      },
    });

    await service.check(true);
    const started = await service.startDownload({ autoInstall: true });
    expect(started.mode).toBe('delta');
    const final = await service.waitForDownload();
    expect(manifestRequests).toBe(1);
    expect(final.phase).toBe('installing');
    expect(final.mode).toBe('installer');
    expect(final.changedFiles).toBe(0);
    expect(final.source).toBe('github');
    expect(final.savedBytes).toBe(0);
    expect(installRequest).toEqual({
      kind: 'installer',
      filePath: path.join(updatesDir, 'Ftoken-Setup-0.5.0-x64.exe'),
    });
    expect(fs.readFileSync(path.join(updatesDir, 'Ftoken-Setup-0.5.0-x64.exe'))).toEqual(payload);
    expect(fs.readFileSync(path.join(appDir, 'a.txt'), 'utf8')).toBe('old-a');
  });

  it('uses the full installer directly when the installed app is still app.asar', async () => {
    const settings = new SettingsService(ctx.db);
    const resourcesDir = path.join(ctx.dir, 'resources');
    fs.mkdirSync(resourcesDir, { recursive: true });
    const appAsarPath = path.join(resourcesDir, 'app.asar');
    fs.writeFileSync(appAsarPath, 'asar-archive');
    const payload = Buffer.from('migration-installer');
    const delta = buildDeltaRelease('0.5.0', { 'a.txt': 'x' }, { installerSize: payload.length });
    let manifestRequests = 0;
    let installRequest: UpdateInstallRequest | null = null;

    const service = new UpdateService({
      settings,
      currentVersion: '0.4.1',
      isPackaged: true,
      platform: 'win32',
      updatesDir: path.join(ctx.dir, 'updates-asar'),
      appDir: appAsarPath,
      mirrorPrefixes: [],
      fetchImpl: async (url) => {
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([release({ tag_name: 'v0.5.0', assets: delta.assets })]);
        }
        if (url === delta.manifestUrl || url === delta.bundleUrl) {
          manifestRequests += 1;
          throw new Error('delta assets should not be requested for asar installs');
        }
        if (url === delta.installerUrl) {
          return new Response(new Uint8Array(payload), {
            status: 200,
            headers: { 'content-length': String(payload.length) },
          });
        }
        throw new Error(`unexpected url: ${url}`);
      },
      onInstall: (request) => {
        installRequest = request;
      },
    });

    await service.check(true);
    const started = await service.startDownload({ autoInstall: true });
    expect(started.phase).toBe('downloading');
    expect(started.mode).toBe('installer');
    const final = await service.waitForDownload();
    expect(manifestRequests).toBe(0);
    expect(final.phase).toBe('installing');
    expect(final.mode).toBe('installer');
    const captured = installRequest as UpdateInstallRequest | null;
    expect(captured).not.toBeNull();
    expect(captured!.kind).toBe('installer');
  });

  it('cancels an in-progress delta update without falling back to the installer', async () => {
    const settings = new SettingsService(ctx.db);
    const appDir = path.join(ctx.dir, 'app-cancel');
    writeTree(appDir, { 'a.txt': 'old-a' });
    const delta = buildDeltaRelease('0.5.0', { 'a.txt': 'new-a' });
    let installerRequests = 0;
    let installCalls = 0;

    const service = new UpdateService({
      settings,
      currentVersion: '0.4.0',
      isPackaged: true,
      platform: 'win32',
      updatesDir: path.join(ctx.dir, 'updates-cancel'),
      appDir,
      mirrorPrefixes: [],
      fetchImpl: async (url, init) => {
        if (url.startsWith('https://api.github.com/')) {
          return jsonResponse([release({ tag_name: 'v0.5.0', assets: delta.assets })]);
        }
        if (url === delta.manifestUrl) {
          return await new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (signal?.aborted) {
              reject(new Error('aborted'));
              return;
            }
            signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        }
        installerRequests += 1;
        throw new Error(`unexpected request during cancellation: ${url}`);
      },
      onInstall: () => {
        installCalls += 1;
      },
    });

    await service.check(true);
    const started = await service.startDownload({ autoInstall: true });
    expect(started.phase).toBe('preparing');
    expect(started.mode).toBe('delta');
    await new Promise((resolve) => setTimeout(resolve, 10));

    const cancelled = service.cancelDownload();
    expect(cancelled.phase).toBe('idle');
    const final = await service.waitForDownload();
    expect(final.phase).toBe('idle');
    expect(final.mode).toBeNull();
    expect(final.error).toBeNull();
    expect(installerRequests).toBe(0);
    expect(installCalls).toBe(0);
    expect(fs.readFileSync(path.join(appDir, 'a.txt'), 'utf8')).toBe('old-a');
  });
});
