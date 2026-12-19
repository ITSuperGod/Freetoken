import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import type { UpdateAsset, UpdateCheckResult, UpdateDownloadState, UpdateReleaseInfo } from '@shared/api';
import { RELEASES_API_URL, RELEASES_PAGE_URL } from '@shared/release';
import type { SettingsService } from './settings';

export type UpdateFetch = (input: string, init?: RequestInit) => Promise<Response>;

const CACHE_KEY = 'update.lastCheck';
const CACHE_TTL_MS = 10 * 60 * 1000;
const PERIODIC_MS = 6 * 60 * 60 * 1000;
const INITIAL_DELAY_MS = 2_000;
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_BODY_LENGTH = 8_000;
const DOWNLOAD_PROGRESS_INTERVAL_MS = 100;

class DownloadCancelledError extends Error {
  constructor() {
    super('已取消下载更新');
    this.name = 'DownloadCancelledError';
  }
}

function parseDigest(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^sha256:([0-9a-f]{64})$/i);
  return match?.[1]?.toLowerCase() ?? null;
}

function safeInstallerFileName(version: string, name: string): string {
  const base = path
    .basename(name.replace(/\\/g, '/'))
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base && /\.exe$/i.test(base) ? base : `Ftoken-Setup-${version}-x64.exe`;
}

function idleDownloadState(canInstall: boolean, now: number): UpdateDownloadState {
  return {
    phase: 'idle',
    version: null,
    assetName: null,
    receivedBytes: 0,
    totalBytes: 0,
    percent: null,
    error: null,
    autoInstall: false,
    canInstall,
    updatedAt: now,
  };
}

function parseSemver(raw: string): { core: [number, number, number]; prerelease: string[] } | null {
  const match = raw.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  const core: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (core.some((n) => !Number.isSafeInteger(n))) return null;
  const prerelease = match[4] ? match[4].split('.').filter(Boolean) : [];
  return { core, prerelease };
}

/** 提取并规范化版本号（支持 v0.2.0 / release-0.2.0 / 0.2.0-beta.1）。 */
export function normalizeSemver(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/^v/i, '').replace(/^release[-_/]/i, '');
  const parsed = parseSemver(value);
  if (!parsed) return null;
  const [major, minor, patch] = parsed.core;
  return parsed.prerelease.length > 0 ? `${major}.${minor}.${patch}-${parsed.prerelease.join('.')}` : `${major}.${minor}.${patch}`;
}

/** 比较两个语义化版本，返回 -1 / 0 / 1（a < b / a === b / a > b）。 */
export function compareSemver(aRaw: string, bRaw: string): number {
  const a = parseSemver((normalizeSemver(aRaw) ?? aRaw).trim());
  const b = parseSemver((normalizeSemver(bRaw) ?? bRaw).trim());
  if (!a || !b) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (a.core[i]! !== b.core[i]!) return a.core[i]! > b.core[i]! ? 1 : -1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < length; i += 1) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      if (Number(x) !== Number(y)) return Number(x) > Number(y) ? 1 : -1;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

function parseAsset(raw: unknown): UpdateAsset | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const url = typeof row.browser_download_url === 'string' ? row.browser_download_url.trim() : '';
  if (!/^https?:\/\//i.test(url)) return null;
  const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : url.split('/').pop() || 'asset';
  const size = Number.isFinite(Number(row.size)) ? Math.max(0, Number(row.size)) : 0;
  const digest = typeof row.digest === 'string' && row.digest.trim() ? row.digest.trim() : null;
  return { name, size, downloadUrl: url, digest };
}

function pickRecommendedAsset(assets: UpdateAsset[]): UpdateAsset | null {
  const exe = assets.filter((asset) => /\.exe$/i.test(asset.name));
  return (
    exe.find((asset) => /setup/i.test(asset.name) && /x64/i.test(asset.name)) ??
    exe.find((asset) => /x64/i.test(asset.name)) ??
    exe.find((asset) => /setup/i.test(asset.name)) ??
    exe[0] ??
    assets.find((asset) => /\.(msi|zip)$/i.test(asset.name)) ??
    null
  );
}

/** 解析单个 GitHub Release 响应；忽略草稿与非语义化版本标签。 */
export function parseRelease(raw: unknown): UpdateReleaseInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (row.draft === true) return null;
  const tagName = typeof row.tag_name === 'string' ? row.tag_name.trim() : '';
  const version = normalizeSemver(tagName) ?? normalizeSemver(row.name);
  if (!tagName || !version) return null;
  const htmlUrl =
    typeof row.html_url === 'string' && /^https?:\/\//i.test(row.html_url)
      ? row.html_url
      : `${RELEASES_PAGE_URL}/tag/${encodeURIComponent(tagName)}`;
  const rawAssets = Array.isArray(row.assets) ? row.assets : [];
  const assets = rawAssets.map(parseAsset).filter((asset): asset is UpdateAsset => !!asset);
  const recommendedAsset = pickRecommendedAsset(assets);
  return {
    tagName,
    version,
    name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : tagName,
    body: typeof row.body === 'string' ? row.body.slice(0, MAX_BODY_LENGTH) : '',
    htmlUrl,
    publishedAt: typeof row.published_at === 'string' ? row.published_at : null,
    prerelease: row.prerelease === true || version.includes('-'),
    assets,
    recommendedAsset,
    downloadUrl: recommendedAsset?.downloadUrl ?? htmlUrl,
  };
}

/** 从 Release 列表中选出最新版本：优先正式版，没有正式版时才回退到预发布版。 */
export function selectLatestRelease(releases: UpdateReleaseInfo[]): UpdateReleaseInfo | null {
  const pickHighest = (list: UpdateReleaseInfo[]): UpdateReleaseInfo | null => {
    let best: UpdateReleaseInfo | null = null;
    for (const release of list) {
      if (!best || compareSemver(release.version, best.version) > 0) best = release;
    }
    return best;
  };
  const stable = releases.filter((release) => !release.prerelease);
  return pickHighest(stable) ?? pickHighest(releases);
}

function sortReleases(releases: UpdateReleaseInfo[]): UpdateReleaseInfo[] {
  return [...releases].sort((a, b) => {
    const byVersion = compareSemver(b.version, a.version);
    if (byVersion !== 0) return byVersion;
    return (Date.parse(b.publishedAt ?? '') || 0) - (Date.parse(a.publishedAt ?? '') || 0);
  });
}

export interface UpdateServiceOptions {
  settings: SettingsService;
  currentVersion: string;
  onUpdate?: (result: UpdateCheckResult) => void;
  onDownload?: (state: UpdateDownloadState) => void;
  /** 安装包下载并校验完成后调用：由主进程保存路径并退出应用以启动静默安装器 */
  onInstall?: (filePath: string, version: string) => void;
  fetchImpl?: UpdateFetch;
  now?: () => number;
  apiUrl?: string;
  /** 是否为安装版（开发模式无法自动安装覆盖） */
  isPackaged?: boolean;
  platform?: string;
  updatesDir?: string;
}

/**
 * 版本管理与应用内热更新：从 GitHub Releases 拉取发布信息，
 * 与当前版本比较后通过 onUpdate 推送到渲染进程弹窗提示；
 * 下载安装包时流式校验大小与 SHA-256，完成后可自动重启并静默安装。
 */
export class UpdateService {
  private cache: UpdateCheckResult | null = null;
  private inFlight: Promise<UpdateCheckResult> | null = null;
  private initialTimer: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  private disposed = false;
  private downloadState: UpdateDownloadState;
  private downloadAbort: AbortController | null = null;
  private downloadTask: Promise<void> | null = null;
  private readyInstall: { version: string; filePath: string; assetName: string; sha256: string } | null = null;
  private lastEmitAt = 0;

  constructor(private readonly opts: UpdateServiceOptions) {
    const raw = opts.settings.getRaw(CACHE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as UpdateCheckResult;
        if (parsed && parsed.currentVersion === opts.currentVersion) {
          this.cache = { ...parsed, cached: true };
        }
      } catch {
        // 忽略损坏的缓存
      }
    }
    this.downloadState = idleDownloadState(this.supportsHotUpdate(), this.now());
    this.cleanupOldInstallers();
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private get enabled(): boolean {
    return this.opts.settings.get().autoCheckUpdate !== false;
  }

  private get updatesDir(): string {
    return this.opts.updatesDir ?? path.join(os.tmpdir(), 'ftoken-updates');
  }

  /** 仅 Windows 安装版支持下载后静默覆盖安装并自动重启 */
  private supportsHotUpdate(): boolean {
    return (this.opts.platform ?? process.platform) === 'win32' && this.opts.isPackaged === true;
  }

  private cleanupOldInstallers(): void {
    try {
      const dir = this.updatesDir;
      if (!fs.existsSync(dir)) return;
      for (const name of fs.readdirSync(dir)) {
        if (!/\.(exe|part)$/i.test(name)) continue;
        try {
          fs.rmSync(path.join(dir, name), { force: true });
        } catch {
          // 旧安装器可能仍在运行，下次启动再清理
        }
      }
    } catch {
      // 清理失败不影响更新功能
    }
  }

  private emitDownload(force: boolean): void {
    const clock = Date.now();
    if (!force && clock - this.lastEmitAt < DOWNLOAD_PROGRESS_INTERVAL_MS) return;
    this.lastEmitAt = clock;
    if (this.disposed) return;
    try {
      this.opts.onDownload?.(this.getDownloadState());
    } catch {
      // 渲染进程可能已退出
    }
  }

  /** 返回最近一次检查结果（来自内存或本地缓存），不发起网络请求。 */
  getState(): UpdateCheckResult | null {
    return this.cache ? { ...this.cache, cached: true } : null;
  }

  /** 返回当前安装包下载/校验/安装状态。 */
  getDownloadState(): UpdateDownloadState {
    return { ...this.downloadState };
  }

  /** 启动自动检查：启动约 2 秒后检查一次，此后每 6 小时检查一次。 */
  start(): void {
    this.clearTimers();
    if (this.disposed || !this.enabled) return;
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      void this.autoCheck();
    }, INITIAL_DELAY_MS);
    this.interval = setInterval(() => {
      void this.autoCheck();
    }, PERIODIC_MS);
  }

  /** 设置变更后重新安排自动检查。 */
  reschedule(): void {
    this.start();
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    this.downloadAbort?.abort();
  }

  private clearTimers(): void {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  private async autoCheck(): Promise<void> {
    if (this.disposed || !this.enabled) return;
    try {
      const result = await this.check(false);
      if (!this.disposed) this.opts.onUpdate?.(result);
    } catch {
      // 自动检查失败不打断应用
    }
  }

  async check(force = false): Promise<UpdateCheckResult> {
    const now = this.now();
    if (!force && this.cache && !this.cache.error && now - this.cache.checkedAt < CACHE_TTL_MS) {
      return { ...this.cache, cached: true };
    }
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.fetchAndBuild(now).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  /** 开始应用内下载最新安装包；进度与结果通过 onDownload 推送。 */
  async startDownload(options: { autoInstall?: boolean } = {}): Promise<UpdateDownloadState> {
    if (this.disposed) throw new Error('更新服务已停止');
    const wantsAutoInstall = options.autoInstall === true;
    if (
      this.downloadState.phase === 'downloading' ||
      this.downloadState.phase === 'verifying' ||
      this.downloadState.phase === 'installing'
    ) {
      if (wantsAutoInstall && !this.downloadState.autoInstall && this.downloadState.phase !== 'installing') {
        this.downloadState = { ...this.downloadState, autoInstall: true, updatedAt: this.now() };
        this.emitDownload(true);
      }
      return this.getDownloadState();
    }

    // 上一次下载被取消后可能仍在清理临时文件，等它完全结束后再开始新一轮，避免状态互相覆盖
    if (this.downloadTask) await this.downloadTask;

    let result = this.cache;
    if (!result || !result.hasUpdate || !result.latest) {
      result = await this.check(false);
    }
    if (!result.hasUpdate || !result.latest) {
      throw new Error(result.error ?? '当前已是最新版本，无需更新');
    }
    const latest = result.latest;
    const asset = latest.recommendedAsset;
    if (!asset) throw new Error('该版本没有提供可下载的安装包，请前往 Release 页面手动下载');
    if (!this.supportsHotUpdate() || !/\.exe$/i.test(asset.name)) {
      throw new Error('当前环境不支持应用内自动更新，请手动下载安装包覆盖安装');
    }

    if (this.downloadState.phase === 'ready' && this.readyInstall && this.downloadState.version === latest.version) {
      if (wantsAutoInstall) await this.install();
      return this.getDownloadState();
    }

    let expectedDigest: string | null = null;
    if (asset.digest) {
      expectedDigest = parseDigest(asset.digest);
      if (!expectedDigest) throw new Error('GitHub Release 返回的安装包摘要格式不正确');
    }

    this.readyInstall = null;
    const filePath = path.join(this.updatesDir, safeInstallerFileName(latest.version, asset.name));
    await fs.promises.mkdir(this.updatesDir, { recursive: true });
    const totalBytes = asset.size > 0 ? asset.size : 0;
    this.downloadState = {
      phase: 'downloading',
      version: latest.version,
      assetName: asset.name,
      receivedBytes: 0,
      totalBytes,
      percent: totalBytes > 0 ? 0 : null,
      error: null,
      autoInstall: wantsAutoInstall,
      canInstall: true,
      updatedAt: this.now(),
    };
    this.emitDownload(true);

    const controller = new AbortController();
    this.downloadAbort = controller;
    this.downloadTask = this.runDownload(latest, asset, filePath, expectedDigest, controller, wantsAutoInstall)
      .catch((err: unknown) => {
        this.handleDownloadError(err, controller);
      })
      .finally(() => {
        if (this.downloadAbort === controller) {
          this.downloadAbort = null;
          this.downloadTask = null;
        }
      });
    return this.getDownloadState();
  }

  private async runDownload(
    latest: UpdateReleaseInfo,
    asset: UpdateAsset,
    filePath: string,
    expectedDigest: string | null,
    controller: AbortController,
    autoInstall: boolean,
  ): Promise<void> {
    const tmpPath = `${filePath}.part`;
    const fetchImpl: UpdateFetch = this.opts.fetchImpl ?? ((input, init) => fetch(input, init));
    if (controller.signal.aborted) throw new DownloadCancelledError();
    await fs.promises.rm(tmpPath, { force: true });
    if (controller.signal.aborted) throw new DownloadCancelledError();

    let res: Response;
    try {
      res = await fetchImpl(asset.downloadUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          Accept: 'application/octet-stream',
          'User-Agent': `Ftoken-Desktop/${this.opts.currentVersion}`,
        },
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) throw new DownloadCancelledError();
      throw new Error(`下载安装包失败：${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    if (controller.signal.aborted) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      throw new DownloadCancelledError();
    }
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      throw new Error(`下载安装包失败（HTTP ${res.status}）`);
    }
    if (!res.body) throw new Error('下载响应为空，无法获取安装包');

    const headerLength = Number(res.headers.get('content-length'));
    const totalBytes = asset.size > 0 ? asset.size : Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
    if (totalBytes > 0) {
      this.downloadState = { ...this.downloadState, totalBytes, percent: 0, updatedAt: this.now() };
      this.emitDownload(true);
    }

    const hash = createHash('sha256');
    let received = 0;
    const meter = new Transform({
      transform: (chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null, data?: Buffer) => void) => {
        try {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          received += buf.length;
          if (totalBytes > 0 && received > totalBytes) {
            callback(new Error('安装包大小超出预期，下载可能已损坏或被替换'));
            return;
          }
          hash.update(buf);
          const percent = totalBytes > 0 ? Math.min(99.9, (received / totalBytes) * 100) : null;
          this.downloadState = {
            ...this.downloadState,
            receivedBytes: received,
            totalBytes,
            percent,
            updatedAt: this.now(),
          };
          this.emitDownload(false);
          callback(null, buf);
        } catch (err) {
          callback(err instanceof Error ? err : new Error(String(err)));
        }
      },
    });

    const source = Readable.fromWeb(res.body as unknown as NodeWebReadableStream<Uint8Array>);
    const sink = fs.createWriteStream(tmpPath);
    const onAbort = (): void => {
      const cancelled = new DownloadCancelledError();
      source.destroy(cancelled);
      sink.destroy(cancelled);
    };
    controller.signal.addEventListener('abort', onAbort, { once: true });
    try {
      await pipeline(source, meter, sink);
    } catch (err) {
      await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
      if (controller.signal.aborted) throw new DownloadCancelledError();
      throw err;
    } finally {
      controller.signal.removeEventListener('abort', onAbort);
    }
    if (controller.signal.aborted) {
      await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
      throw new DownloadCancelledError();
    }

    try {
      if (totalBytes > 0 && received !== totalBytes) {
        throw new Error(`安装包大小不一致（预期 ${totalBytes} 字节，实际 ${received} 字节）`);
      }
      this.downloadState = {
        ...this.downloadState,
        phase: 'verifying',
        receivedBytes: received,
        totalBytes: totalBytes || received,
        percent: 100,
        updatedAt: this.now(),
      };
      this.emitDownload(true);
      const actualDigest = hash.digest('hex');
      if (expectedDigest && actualDigest !== expectedDigest) {
        throw new Error('安装包 SHA-256 校验失败，已取消安装，请重试');
      }
      await fs.promises.rm(filePath, { force: true });
      await fs.promises.rename(tmpPath, filePath);
      this.readyInstall = { version: latest.version, filePath, assetName: asset.name, sha256: actualDigest };
      this.downloadState = {
        ...this.downloadState,
        phase: 'ready',
        receivedBytes: received,
        totalBytes: totalBytes || received,
        percent: 100,
        error: null,
        updatedAt: this.now(),
      };
      this.emitDownload(true);
    } catch (err) {
      await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }

    if (controller.signal.aborted) {
      await fs.promises.rm(filePath, { force: true }).catch(() => undefined);
      this.readyInstall = null;
      throw new DownloadCancelledError();
    }
    if (autoInstall) await this.install();
  }

  /** 启动已校验的安装包并退出应用；安装器会静默覆盖安装并重新拉起新版本。 */
  async install(): Promise<UpdateDownloadState> {
    if (this.downloadState.phase === 'installing') return this.getDownloadState();
    const ready = this.readyInstall;
    if (!ready || this.downloadState.phase !== 'ready' || this.downloadState.version !== ready.version) {
      throw new Error('安装包尚未下载完成，请先下载更新');
    }
    if (!this.opts.onInstall) throw new Error('当前环境不支持应用内自动安装，请手动运行安装包');
    if (!fs.existsSync(ready.filePath)) {
      this.readyInstall = null;
      this.downloadState = {
        ...this.downloadState,
        phase: 'error',
        error: '安装包文件不存在，请重新下载更新',
        autoInstall: false,
        updatedAt: this.now(),
      };
      this.emitDownload(true);
      throw new Error('安装包文件不存在，请重新下载更新');
    }
    this.downloadState = { ...this.downloadState, phase: 'installing', error: null, updatedAt: this.now() };
    this.emitDownload(true);
    try {
      this.opts.onInstall(ready.filePath, ready.version);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.downloadState = {
        ...this.downloadState,
        phase: 'error',
        error: `启动安装程序失败：${message}`,
        autoInstall: false,
        updatedAt: this.now(),
      };
      this.emitDownload(true);
      throw err;
    }
    return this.getDownloadState();
  }

  /** 取消正在进行的下载，回到可重新更新的状态。 */
  cancelDownload(): UpdateDownloadState {
    if (this.downloadState.phase !== 'downloading' && this.downloadState.phase !== 'verifying') {
      return this.getDownloadState();
    }
    this.downloadAbort?.abort();
    this.readyInstall = null;
    this.downloadState = idleDownloadState(this.supportsHotUpdate(), this.now());
    this.emitDownload(true);
    return this.getDownloadState();
  }

  /** 等待当前下载任务结束（成功、失败或取消），便于测试与主进程生命周期管理。 */
  async waitForDownload(): Promise<UpdateDownloadState> {
    const task = this.downloadTask;
    if (task) await task;
    return this.getDownloadState();
  }

  private handleDownloadError(err: unknown, controller: AbortController): void {
    if (this.downloadAbort !== controller) return;
    if (controller.signal.aborted || err instanceof DownloadCancelledError) {
      if (this.downloadState.phase === 'downloading' || this.downloadState.phase === 'verifying') {
        this.readyInstall = null;
        this.downloadState = idleDownloadState(this.supportsHotUpdate(), this.now());
        this.emitDownload(true);
      }
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    this.readyInstall = null;
    this.downloadState = {
      ...this.downloadState,
      phase: 'error',
      error: message || '下载安装包失败，请稍后重试',
      autoInstall: false,
      updatedAt: this.now(),
    };
    this.emitDownload(true);
  }

  private failed(message: string, checkedAt: number): UpdateCheckResult {
    const prev = this.cache;
    return {
      currentVersion: this.opts.currentVersion,
      latestVersion: prev?.latestVersion ?? null,
      hasUpdate: prev?.hasUpdate ?? false,
      latest: prev?.latest ?? null,
      recentReleases: prev?.recentReleases ?? [],
      checkedAt,
      cached: !!prev,
      error: message,
      releasesUrl: RELEASES_PAGE_URL,
    };
  }

  private async fetchAndBuild(checkedAt: number): Promise<UpdateCheckResult> {
    const fetchImpl: UpdateFetch = this.opts.fetchImpl ?? ((input, init) => fetch(input, init));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = this.opts.apiUrl ?? `${RELEASES_API_URL}?per_page=30`;
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Ftoken-Desktop/${this.opts.currentVersion}`,
      };
      if (process.env['GITHUB_TOKEN']) headers.Authorization = `Bearer ${process.env['GITHUB_TOKEN']}`;
      const res = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });

      if (!res.ok) {
        let detail = '';
        try {
          const body = (await res.json()) as { message?: unknown };
          if (typeof body?.message === 'string') detail = `：${body.message.slice(0, 120)}`;
        } catch {
          // 非 JSON 错误响应
        }
        if (res.status === 403 || res.status === 429) {
          return this.failed(`GitHub API 访问受限（HTTP ${res.status}，可能是请求频率限制），请稍后重试${detail}`, checkedAt);
        }
        if (res.status === 404) {
          return this.failed('GitHub 仓库尚未发布 Release 或不可访问', checkedAt);
        }
        return this.failed(`GitHub 返回 HTTP ${res.status}${detail}`, checkedAt);
      }

      const data = (await res.json()) as unknown;
      if (!Array.isArray(data)) return this.failed('GitHub Release 响应格式不正确', checkedAt);
      const releases = sortReleases(
        data.map(parseRelease).filter((release): release is UpdateReleaseInfo => !!release),
      );
      const latest = selectLatestRelease(releases);
      const hasUpdate = !!latest && compareSemver(latest.version, this.opts.currentVersion) > 0;
      const result: UpdateCheckResult = {
        currentVersion: this.opts.currentVersion,
        latestVersion: latest?.version ?? null,
        hasUpdate,
        latest,
        recentReleases: releases.slice(0, 6),
        checkedAt,
        cached: false,
        error: null,
        releasesUrl: RELEASES_PAGE_URL,
      };
      this.cache = result;
      try {
        this.opts.settings.setRaw(CACHE_KEY, JSON.stringify(result));
      } catch {
        // 缓存写入失败不影响检查结果
      }
      return { ...result };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const message = isAbort
        ? '请求 GitHub 超时，请检查网络后重试'
        : `无法连接 GitHub：${err instanceof Error ? err.message : String(err)}`;
      return this.failed(message, checkedAt);
    } finally {
      clearTimeout(timer);
    }
  }
}
