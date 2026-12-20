import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import type {
  UpdateAsset,
  UpdateCheckResult,
  UpdateDownloadSource,
  UpdateDownloadState,
  UpdateReleaseInfo,
} from '@shared/api';
import { RELEASES_API_URL, RELEASES_PAGE_URL } from '@shared/release';
import { deltaAssetNames, type UpdateDeltaFile, type UpdateDeltaManifest } from '@shared/update-delta';
import type { SettingsService } from './settings';
import {
  applyDeltaUpdate,
  compareLocalApp,
  extractDeltaEntry,
  parseDeltaManifest,
  sha256Buffer,
  verifyStagedDelta,
  type DeltaInstallPlan,
} from './update-delta';

export type UpdateFetch = (input: string, init?: RequestInit) => Promise<Response>;

const CACHE_KEY = 'update.lastCheck';
const CACHE_TTL_MS = 10 * 60 * 1000;
const PERIODIC_MS = 6 * 60 * 60 * 1000;
const INITIAL_DELAY_MS = 2_000;
const REQUEST_TIMEOUT_MS = 12_000;
const ASSET_HEADER_TIMEOUT_MS = 15_000;
const ASSET_IDLE_TIMEOUT_MS = 20_000;
const MAX_BODY_LENGTH = 8_000;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const DOWNLOAD_PROGRESS_INTERVAL_MS = 100;

/** 默认镜像加速站（GitHub Release 文件代理），失败时自动回退到下一个镜像和 GitHub 直连。 */
export const DEFAULT_UPDATE_MIRRORS = ['https://gh-proxy.com/', 'https://ghfast.top/'];

export interface UpdateDownloadUrl {
  url: string;
  source: UpdateDownloadSource;
}

/** 读取镜像配置：显式传入 > 环境变量 FTOKEN_UPDATE_MIRRORS > 默认镜像站。 */
export function resolveUpdateMirrors(override?: string[]): string[] {
  const normalize = (values: string[]): string[] => {
    const result: string[] = [];
    for (const value of values) {
      const trimmed = value.trim();
      if (!trimmed) continue;
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      } catch {
        continue;
      }
      const prefix = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
      if (!result.includes(prefix)) result.push(prefix);
    }
    return result;
  };
  if (override !== undefined) return normalize(override);
  const envRaw = process.env['FTOKEN_UPDATE_MIRRORS'];
  if (envRaw !== undefined) {
    if (/^(off|none|direct|0|false)$/i.test(envRaw.trim())) return [];
    return normalize(envRaw.split(','));
  }
  return [...DEFAULT_UPDATE_MIRRORS];
}

/** 为 GitHub Release 资源生成「镜像优先、GitHub 直连兜底」的候选下载地址。 */
export function buildUpdateDownloadUrls(url: string, mirrors: string[]): UpdateDownloadUrl[] {
  const result: UpdateDownloadUrl[] = [];
  const seen = new Set<string>();
  const isGithubReleaseAsset = /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//i.test(url);
  if (isGithubReleaseAsset) {
    for (const raw of mirrors) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const mirror = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
      const prefixed = `${mirror}${url}`;
      if (seen.has(prefixed)) continue;
      seen.add(prefixed);
      result.push({ url: prefixed, source: 'mirror' });
    }
  }
  if (!seen.has(url)) result.push({ url, source: 'github' });
  return result;
}

class DownloadCancelledError extends Error {
  constructor() {
    super('已取消下载更新');
    this.name = 'DownloadCancelledError';
  }
}

/** 单次请求的超时与取消保护：等待响应头与读取响应体期间都可以超时。 */
class AttemptGuard {
  private readonly controller = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  timedOut = false;
  private readonly onParentAbort = (): void => {
    this.controller.abort();
  };

  constructor(
    private readonly parent: AbortSignal,
    timeoutMs: number,
  ) {
    if (parent.aborted) this.controller.abort();
    else parent.addEventListener('abort', this.onParentAbort, { once: true });
    this.reset(timeoutMs);
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  reset(timeoutMs = ASSET_IDLE_TIMEOUT_MS): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.timedOut = true;
      this.controller.abort();
    }, timeoutMs);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.parent.removeEventListener('abort', this.onParentAbort);
  }
}

async function cancelResponseBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // ignore
  }
}

async function readResponseBuffer(
  res: Response,
  maxBytes: number,
  guard: AttemptGuard,
): Promise<Buffer> {
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const buf = Buffer.from(value);
      total += buf.length;
      if (total > maxBytes) throw new Error('响应内容超出预期大小');
      chunks.push(buf);
      guard.reset();
    }
  } catch (err) {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    throw err;
  }
  return Buffer.concat(chunks, total);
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

function safeVersionSegment(version: string): string {
  return version.replace(/[^0-9A-Za-z._-]+/g, '-');
}

function idleDownloadState(canInstall: boolean, now: number): UpdateDownloadState {
  return {
    phase: 'idle',
    version: null,
    assetName: null,
    mode: null,
    changedFiles: 0,
    removedFiles: 0,
    totalFiles: 0,
    savedBytes: 0,
    source: null,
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
  const names = deltaAssetNames(version);
  const deltaManifestAsset = assets.find((asset) => asset.name === names.manifest) ?? null;
  const deltaBundleAsset = assets.find((asset) => asset.name === names.bundle) ?? null;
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
    deltaManifestAsset,
    deltaBundleAsset,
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

export type UpdateInstallRequest =
  | { kind: 'installer'; filePath: string }
  | { kind: 'delta'; version: string; appDir: string };

type ReadyInstall =
  | { kind: 'installer'; version: string; filePath: string; assetName: string; sha256: string }
  | { kind: 'delta'; version: string; plan: DeltaInstallPlan };

export interface UpdateServiceOptions {
  settings: SettingsService;
  currentVersion: string;
  onUpdate?: (result: UpdateCheckResult) => void;
  onDownload?: (state: UpdateDownloadState) => void;
  /**
   * 更新准备完成并已通过校验后调用：
   * - installer：主进程保存安装包路径并退出以启动 NSIS 静默安装器；
   * - delta：变更文件已经替换完成，主进程直接重启应用。
   */
  onInstall?: (request: UpdateInstallRequest, version: string) => void | Promise<void>;
  fetchImpl?: UpdateFetch;
  now?: () => number;
  apiUrl?: string;
  /** 是否为安装版（开发模式无法自动安装覆盖） */
  isPackaged?: boolean;
  platform?: string;
  updatesDir?: string;
  /** 当前安装目录（resources/app）；只有该路径为真实目录时才启用文件级差异更新 */
  appDir?: string;
  /** 覆盖默认镜像加速站前缀列表；传入空数组表示仅直连 GitHub */
  mirrorPrefixes?: string[];
}

interface StreamAssetOptions {
  destPath: string;
  urls: UpdateDownloadUrl[];
  expectedSize: number;
  expectedDigest: string | null;
  controller: AbortController;
  label: string;
  onAttemptStart: (source: UpdateDownloadSource, totalBytes: number) => void;
  onProgress: (receivedBytes: number, totalBytes: number) => void;
  onVerifyStart: (receivedBytes: number, totalBytes: number) => void;
}

/**
 * 版本管理与应用内热更新：从 GitHub Releases 拉取发布信息，
 * 新版 Release 带差异清单时仅下载变更文件并逐文件替换，否则回退为完整安装包；
 * 所有下载均优先走镜像加速站并自动回退到 GitHub 直连，完成后校验 SHA-256 并自动安装/重启。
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
  private readyInstall: ReadyInstall | null = null;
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
    this.cleanupOldFiles();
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

  private mirrors(): string[] {
    return resolveUpdateMirrors(this.opts.mirrorPrefixes);
  }

  private stagingDir(version: string): string {
    return path.join(this.updatesDir, `stage-${safeVersionSegment(version)}`);
  }

  /** 仅 Windows 安装版支持下载后静默覆盖安装并自动重启 */
  private supportsHotUpdate(): boolean {
    return (this.opts.platform ?? process.platform) === 'win32' && this.opts.isPackaged === true;
  }

  private canTryDelta(latest: UpdateReleaseInfo): boolean {
    if (!latest.deltaManifestAsset || !latest.deltaBundleAsset) return false;
    const appDir = this.opts.appDir;
    if (!appDir) return false;
    try {
      return fs.statSync(appDir).isDirectory();
    } catch {
      return false;
    }
  }

  private cleanupOldFiles(): void {
    try {
      const dir = this.updatesDir;
      if (!fs.existsSync(dir)) return;
      for (const name of fs.readdirSync(dir)) {
        const lower = name.toLowerCase();
        const removable =
          /\.(exe|part|bundle|tmp)$/i.test(name) ||
          lower.startsWith('stage-') ||
          lower.endsWith('.backup') ||
          /^ftoken-app-.*\.(json|bin\.gz)$/i.test(name);
        if (!removable) continue;
        try {
          fs.rmSync(path.join(dir, name), { recursive: true, force: true });
        } catch {
          // 旧安装器/文件可能仍被占用，下次启动再清理
        }
      }
    } catch {
      // 清理失败不影响更新功能
    }
  }

  private cleanupVersionTemp(version: string | null): void {
    if (!version) return;
    const segment = safeVersionSegment(version);
    for (const name of [`stage-${segment}`, `stage-${segment}.backup`, `delta-${segment}.bundle`]) {
      try {
        fs.rmSync(path.join(this.updatesDir, name), { recursive: true, force: true });
      } catch {
        // ignore
      }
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

  /** 返回当前更新准备 / 下载 / 校验 / 安装状态。 */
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

  /** 开始应用内更新：优先文件级差异更新，失败或无差异资源时回退完整安装包；进度通过 onDownload 推送。 */
  async startDownload(options: { autoInstall?: boolean } = {}): Promise<UpdateDownloadState> {
    if (this.disposed) throw new Error('更新服务已停止');
    const wantsAutoInstall = options.autoInstall === true;
    const isBusy = (phase: string): boolean =>
      phase === 'preparing' || phase === 'downloading' || phase === 'verifying' || phase === 'installing';
    if (isBusy(this.downloadState.phase)) {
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
    const deltaRequested = this.canTryDelta(latest);
    const totalBytes = asset.size > 0 ? asset.size : 0;
    this.downloadState = {
      phase: deltaRequested ? 'preparing' : 'downloading',
      version: latest.version,
      assetName: deltaRequested ? latest.deltaManifestAsset!.name : asset.name,
      mode: deltaRequested ? 'delta' : 'installer',
      changedFiles: 0,
      removedFiles: 0,
      totalFiles: 0,
      savedBytes: 0,
      source: null,
      receivedBytes: 0,
      totalBytes: deltaRequested ? 0 : totalBytes,
      percent: deltaRequested ? null : totalBytes > 0 ? 0 : null,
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
    const fetchImpl: UpdateFetch = this.opts.fetchImpl ?? ((input, init) => fetch(input, init));
    let deltaReady = false;

    if (this.canTryDelta(latest)) {
      try {
        await this.runDeltaDownload(latest, asset, fetchImpl, controller);
        deltaReady = true;
      } catch (err) {
        const stage = this.stagingDir(latest.version);
        if (controller.signal.aborted || err instanceof DownloadCancelledError) {
          fs.rmSync(stage, { recursive: true, force: true });
          throw new DownloadCancelledError();
        }
        // 差异清单/文件包异常或下载失败时，自动回退到完整安装包
        console.warn(
          '[update] file-level delta update unavailable, falling back to installer:',
          err instanceof Error ? err.message : String(err),
        );
        fs.rmSync(stage, { recursive: true, force: true });
        this.cleanupVersionTemp(latest.version);
        this.readyInstall = null;
      }
    }

    if (!deltaReady) {
      this.resetStateForInstaller(latest, asset, autoInstall);
      this.emitDownload(true);
      await this.runInstallerDownload(latest, asset, filePath, expectedDigest, fetchImpl, controller);
    }

    if (autoInstall) await this.install();
  }

  private resetStateForInstaller(latest: UpdateReleaseInfo, asset: UpdateAsset, autoInstall: boolean): void {
    const totalBytes = asset.size > 0 ? asset.size : 0;
    this.downloadState = {
      phase: 'downloading',
      version: latest.version,
      assetName: asset.name,
      mode: 'installer',
      changedFiles: 0,
      removedFiles: 0,
      totalFiles: 0,
      savedBytes: 0,
      source: null,
      receivedBytes: 0,
      totalBytes,
      percent: totalBytes > 0 ? 0 : null,
      error: null,
      autoInstall,
      canInstall: true,
      updatedAt: this.now(),
    };
  }

  private async runInstallerDownload(
    latest: UpdateReleaseInfo,
    asset: UpdateAsset,
    filePath: string,
    expectedDigest: string | null,
    fetchImpl: UpdateFetch,
    controller: AbortController,
  ): Promise<void> {
    const result = await this.streamAssetToFile({
      destPath: filePath,
      urls: buildUpdateDownloadUrls(asset.downloadUrl, this.mirrors()),
      expectedSize: asset.size,
      expectedDigest,
      controller,
      fetchImpl,
      label: '安装包',
      onAttemptStart: (source, totalBytes) => {
        this.downloadState = {
          ...this.downloadState,
          phase: 'downloading',
          mode: 'installer',
          assetName: asset.name,
          source,
          receivedBytes: 0,
          totalBytes,
          percent: totalBytes > 0 ? 0 : null,
          updatedAt: this.now(),
        };
        this.emitDownload(true);
      },
      onProgress: (receivedBytes, totalBytes) => {
        this.downloadState = {
          ...this.downloadState,
          receivedBytes,
          totalBytes,
          percent: totalBytes > 0 ? Math.min(99.9, (receivedBytes / totalBytes) * 100) : null,
          updatedAt: this.now(),
        };
        this.emitDownload(false);
      },
      onVerifyStart: (receivedBytes, totalBytes) => {
        this.downloadState = {
          ...this.downloadState,
          phase: 'verifying',
          receivedBytes,
          totalBytes: totalBytes || receivedBytes,
          percent: 100,
          updatedAt: this.now(),
        };
        this.emitDownload(true);
      },
    });
    if (controller.signal.aborted) {
      await fs.promises.rm(filePath, { force: true }).catch(() => undefined);
      throw new DownloadCancelledError();
    }
    this.readyInstall = {
      kind: 'installer',
      version: latest.version,
      filePath,
      assetName: asset.name,
      sha256: result.sha256,
    };
    this.downloadState = {
      ...this.downloadState,
      phase: 'ready',
      assetName: asset.name,
      mode: 'installer',
      source: result.source,
      receivedBytes: result.size,
      totalBytes: this.downloadState.totalBytes || result.size,
      percent: 100,
      error: null,
      updatedAt: this.now(),
    };
    this.emitDownload(true);
  }

  private async streamAssetToFile(options: StreamAssetOptions & { fetchImpl: UpdateFetch }): Promise<{
    size: number;
    sha256: string;
    source: UpdateDownloadSource;
  }> {
    const { destPath, urls, expectedSize, expectedDigest, controller, label, fetchImpl } = options;
    const tmpPath = `${destPath}.part`;
    let lastError: Error | null = null;

    for (const candidate of urls) {
      if (controller.signal.aborted) throw new DownloadCancelledError();
      await fs.promises.rm(tmpPath, { force: true });
      if (controller.signal.aborted) throw new DownloadCancelledError();

      const guard = new AttemptGuard(controller.signal, ASSET_HEADER_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetchImpl(candidate.url, {
          method: 'GET',
          redirect: 'follow',
          headers: {
            Accept: 'application/octet-stream',
            'User-Agent': `Ftoken-Desktop/${this.opts.currentVersion}`,
          },
          signal: guard.signal,
        });
        guard.reset();
      } catch (err) {
        guard.dispose();
        if (controller.signal.aborted) throw new DownloadCancelledError();
        lastError = new Error(
          guard.timedOut
            ? `${label}请求超时`
            : `${label}下载失败：${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      if (controller.signal.aborted) {
        await cancelResponseBody(res);
        guard.dispose();
        throw new DownloadCancelledError();
      }
      if (!res.ok) {
        await cancelResponseBody(res);
        guard.dispose();
        lastError = new Error(`${label}下载失败（HTTP ${res.status}）`);
        continue;
      }
      if (!res.body) {
        guard.dispose();
        lastError = new Error(`${label}下载响应为空`);
        continue;
      }

      const headerLength = Number(res.headers.get('content-length'));
      const totalBytes =
        expectedSize > 0 ? expectedSize : Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0;
      options.onAttemptStart(candidate.source, totalBytes);

      const hash = createHash('sha256');
      let received = 0;
      const meter = new Transform({
        transform: (
          chunk: unknown,
          _encoding: BufferEncoding,
          callback: (error?: Error | null, data?: Buffer) => void,
        ) => {
          try {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
            received += buf.length;
            if (totalBytes > 0 && received > totalBytes) {
              callback(new Error(`${label}大小超出预期，下载可能已损坏或被替换`));
              return;
            }
            hash.update(buf);
            guard.reset();
            options.onProgress(received, totalBytes);
            callback(null, buf);
          } catch (err) {
            callback(err instanceof Error ? err : new Error(String(err)));
          }
        },
      });

      const source = Readable.fromWeb(res.body as unknown as NodeWebReadableStream<Uint8Array>);
      const sink = fs.createWriteStream(tmpPath);
      const onAbort = (): void => {
        const aborted = guard.timedOut ? new Error(`${label}下载超时`) : new DownloadCancelledError();
        source.destroy(aborted);
        sink.destroy(aborted);
      };
      guard.signal.addEventListener('abort', onAbort, { once: true });
      let streamError: unknown = null;
      try {
        await pipeline(source, meter, sink);
      } catch (err) {
        streamError = err;
      } finally {
        guard.signal.removeEventListener('abort', onAbort);
      }
      if (controller.signal.aborted) {
        guard.dispose();
        await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
        throw new DownloadCancelledError();
      }
      if (streamError) {
        guard.dispose();
        await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
        if (guard.timedOut) {
          lastError = new Error(`${label}下载超时`);
        } else {
          lastError = new Error(
            `${label}下载中断：${streamError instanceof Error ? streamError.message : String(streamError)}`,
          );
        }
        continue;
      }
      guard.dispose();

      options.onVerifyStart(received, totalBytes);
      if (totalBytes > 0 && received !== totalBytes) {
        await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
        lastError = new Error(`${label}大小不一致（预期 ${totalBytes} 字节，实际 ${received} 字节）`);
        continue;
      }
      const actualDigest = hash.digest('hex');
      if (expectedDigest && actualDigest !== expectedDigest) {
        await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
        lastError = new Error(`${label} SHA-256 校验失败，已取消安装，请重试`);
        continue;
      }
      try {
        await fs.promises.rm(destPath, { force: true });
        await fs.promises.rename(tmpPath, destPath);
      } catch (err) {
        await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
        lastError = new Error(
          `${label}保存失败：${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      return { size: received, sha256: actualDigest, source: candidate.source };
    }

    throw lastError ?? new Error(`${label}下载失败，请稍后重试`);
  }

  private async fetchDeltaManifest(
    asset: UpdateAsset,
    version: string,
    fetchImpl: UpdateFetch,
    controller: AbortController,
  ): Promise<UpdateDeltaManifest> {
    let expectedDigest: string | null = null;
    if (asset.digest) {
      expectedDigest = parseDigest(asset.digest);
      if (!expectedDigest) throw new Error('差异清单摘要格式不正确');
    }
    const urls = buildUpdateDownloadUrls(asset.downloadUrl, this.mirrors());
    let lastError: Error | null = null;
    for (const candidate of urls) {
      if (controller.signal.aborted) throw new DownloadCancelledError();
      const guard = new AttemptGuard(controller.signal, ASSET_HEADER_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetchImpl(candidate.url, {
          method: 'GET',
          redirect: 'follow',
          headers: {
            Accept: 'application/json, application/octet-stream;q=0.9',
            'User-Agent': `Ftoken-Desktop/${this.opts.currentVersion}`,
          },
          signal: guard.signal,
        });
        guard.reset();
      } catch (err) {
        guard.dispose();
        if (controller.signal.aborted) throw new DownloadCancelledError();
        lastError = new Error(
          guard.timedOut
            ? '差异清单请求超时'
            : `差异清单下载失败：${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      if (controller.signal.aborted) {
        await cancelResponseBody(res);
        guard.dispose();
        throw new DownloadCancelledError();
      }
      if (!res.ok) {
        await cancelResponseBody(res);
        guard.dispose();
        lastError = new Error(`差异清单下载失败（HTTP ${res.status}）`);
        continue;
      }
      if (!res.body) {
        guard.dispose();
        lastError = new Error('差异清单响应为空');
        continue;
      }
      let buffer: Buffer;
      try {
        buffer = await readResponseBuffer(
          res,
          Math.max(MAX_MANIFEST_BYTES, asset.size > 0 ? asset.size : 0),
          guard,
        );
      } catch (err) {
        guard.dispose();
        if (controller.signal.aborted) throw new DownloadCancelledError();
        lastError = new Error(
          guard.timedOut
            ? '差异清单下载超时'
            : `读取差异清单失败：${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      guard.dispose();
      if (asset.size > 0 && buffer.length !== asset.size) {
        lastError = new Error(`差异清单大小不一致（预期 ${asset.size} 字节，实际 ${buffer.length} 字节）`);
        continue;
      }
      if (expectedDigest && sha256Buffer(buffer) !== expectedDigest) {
        lastError = new Error('差异清单 SHA-256 校验失败');
        continue;
      }
      try {
        const parsed = JSON.parse(buffer.toString('utf8')) as unknown;
        return parseDeltaManifest(parsed, version);
      } catch (err) {
        lastError = new Error(
          `差异清单无效：${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
    }
    throw new Error(`获取差异清单失败：${lastError?.message ?? '未知错误'}`);
  }

  private async runDeltaDownload(
    latest: UpdateReleaseInfo,
    installerAsset: UpdateAsset,
    fetchImpl: UpdateFetch,
    controller: AbortController,
  ): Promise<void> {
    const manifestAsset = latest.deltaManifestAsset;
    const bundleAsset = latest.deltaBundleAsset;
    const appDir = this.opts.appDir;
    if (!manifestAsset || !bundleAsset || !appDir) throw new Error('该版本未提供文件级差异更新资源');

    const manifest = await this.fetchDeltaManifest(manifestAsset, latest.version, fetchImpl, controller);
    if (controller.signal.aborted) throw new DownloadCancelledError();
    if (bundleAsset.size > 0 && bundleAsset.size !== manifest.bundle.size) {
      throw new Error('差异文件包大小与清单不一致');
    }
    if (bundleAsset.digest) {
      const bundleDigest = parseDigest(bundleAsset.digest);
      if (!bundleDigest) throw new Error('差异文件包摘要格式不正确');
      if (bundleDigest !== manifest.bundle.sha256) throw new Error('差异文件包摘要与清单不一致');
    }

    const comparison = compareLocalApp(appDir, manifest);
    if (controller.signal.aborted) throw new DownloadCancelledError();
    const stagingDir = this.stagingDir(latest.version);
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });

    const savedByRange =
      installerAsset.size > 0 ? Math.max(0, installerAsset.size - comparison.downloadBytes) : 0;
    this.downloadState = {
      ...this.downloadState,
      phase: 'downloading',
      version: latest.version,
      assetName: bundleAsset.name,
      mode: 'delta',
      changedFiles: comparison.files.length,
      removedFiles: comparison.removed.length,
      totalFiles: comparison.totalFiles,
      savedBytes: savedByRange,
      source: null,
      receivedBytes: 0,
      totalBytes: comparison.downloadBytes,
      percent: comparison.downloadBytes > 0 ? 0 : 100,
      error: null,
      updatedAt: this.now(),
    };
    this.emitDownload(true);

    let actualSource: UpdateDownloadSource | null = null;
    let actualDownloadedBytes = 0;
    let actualSavedBytes = savedByRange;
    let useFullBundle = false;

    if (comparison.files.length > 0) {
      let received = 0;
      for (const entry of comparison.files) {
        if (controller.signal.aborted) throw new DownloadCancelledError();
        const chunk = await this.downloadDeltaChunk(entry, bundleAsset.downloadUrl, fetchImpl, controller, stagingDir);
        if (chunk.status === 'full-bundle') {
          useFullBundle = true;
          break;
        }
        actualSource = chunk.source;
        received += entry.length;
        actualDownloadedBytes = received;
        this.downloadState = {
          ...this.downloadState,
          phase: 'downloading',
          mode: 'delta',
          source: actualSource,
          receivedBytes: received,
          totalBytes: comparison.downloadBytes,
          percent: Math.min(99.9, (received / comparison.downloadBytes) * 100),
          updatedAt: this.now(),
        };
        this.emitDownload(false);
      }
    }

    if (useFullBundle) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      fs.mkdirSync(stagingDir, { recursive: true });
      const bundlePath = path.join(this.updatesDir, `delta-${safeVersionSegment(latest.version)}.bundle`);
      await fs.promises.rm(bundlePath, { force: true });
      const totalBytes = manifest.bundle.size;
      actualSavedBytes =
        installerAsset.size > 0 ? Math.max(0, installerAsset.size - manifest.bundle.size) : 0;
      this.downloadState = {
        ...this.downloadState,
        phase: 'downloading',
        mode: 'delta',
        source: null,
        receivedBytes: 0,
        totalBytes,
        percent: totalBytes > 0 ? 0 : null,
        savedBytes: actualSavedBytes,
        updatedAt: this.now(),
      };
      this.emitDownload(true);
      const bundleResult = await this.streamAssetToFile({
        destPath: bundlePath,
        urls: buildUpdateDownloadUrls(bundleAsset.downloadUrl, this.mirrors()),
        expectedSize: manifest.bundle.size,
        expectedDigest: manifest.bundle.sha256,
        controller,
        fetchImpl,
        label: '差异文件包',
        onAttemptStart: (source, bytes) => {
          this.downloadState = {
            ...this.downloadState,
            phase: 'downloading',
            mode: 'delta',
            source,
            receivedBytes: 0,
            totalBytes: bytes,
            percent: bytes > 0 ? 0 : null,
            savedBytes: actualSavedBytes,
            updatedAt: this.now(),
          };
          this.emitDownload(true);
        },
        onProgress: (receivedBytes, bytes) => {
          this.downloadState = {
            ...this.downloadState,
            receivedBytes,
            totalBytes: bytes,
            percent: bytes > 0 ? Math.min(99.9, (receivedBytes / bytes) * 100) : null,
            updatedAt: this.now(),
          };
          this.emitDownload(false);
        },
        onVerifyStart: (receivedBytes, bytes) => {
          this.downloadState = {
            ...this.downloadState,
            phase: 'verifying',
            receivedBytes,
            totalBytes: bytes || receivedBytes,
            percent: 100,
            updatedAt: this.now(),
          };
          this.emitDownload(true);
        },
      });
      actualSource = bundleResult.source;
      actualDownloadedBytes = bundleResult.size;
      try {
        const bundleBuffer = await fs.promises.readFile(bundlePath);
        for (const entry of comparison.files) {
          extractDeltaEntry(entry, bundleBuffer.subarray(entry.offset, entry.offset + entry.length), stagingDir);
        }
      } finally {
        await fs.promises.rm(bundlePath, { force: true }).catch(() => undefined);
      }
    }

    if (controller.signal.aborted) throw new DownloadCancelledError();
    this.downloadState = {
      ...this.downloadState,
      phase: 'verifying',
      receivedBytes: actualDownloadedBytes,
      totalBytes: actualDownloadedBytes,
      percent: 100,
      updatedAt: this.now(),
    };
    this.emitDownload(true);

    const plan: DeltaInstallPlan = {
      version: latest.version,
      appDir,
      stagingDir,
      files: comparison.files.map((entry) => ({
        path: entry.path,
        size: entry.size,
        sha256: entry.sha256,
      })),
      removed: comparison.removed,
    };
    verifyStagedDelta(plan);
    this.readyInstall = { kind: 'delta', version: latest.version, plan };
    this.downloadState = {
      ...this.downloadState,
      phase: 'ready',
      assetName: bundleAsset.name,
      mode: 'delta',
      changedFiles: comparison.files.length,
      removedFiles: comparison.removed.length,
      totalFiles: comparison.totalFiles,
      savedBytes: actualSavedBytes,
      source: actualSource,
      receivedBytes: actualDownloadedBytes,
      totalBytes: actualDownloadedBytes,
      percent: 100,
      error: null,
      updatedAt: this.now(),
    };
    this.emitDownload(true);
  }

  private async downloadDeltaChunk(
    entry: UpdateDeltaFile,
    downloadUrl: string,
    fetchImpl: UpdateFetch,
    controller: AbortController,
    stagingDir: string,
  ): Promise<{ status: 'ok'; source: UpdateDownloadSource } | { status: 'full-bundle' }> {
    const urls = buildUpdateDownloadUrls(downloadUrl, this.mirrors());
    let lastError: Error | null = null;
    let sawRangeIgnored = false;
    for (const candidate of urls) {
      if (controller.signal.aborted) throw new DownloadCancelledError();
      const guard = new AttemptGuard(controller.signal, ASSET_HEADER_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetchImpl(candidate.url, {
          method: 'GET',
          redirect: 'follow',
          headers: {
            Accept: 'application/octet-stream',
            'User-Agent': `Ftoken-Desktop/${this.opts.currentVersion}`,
            Range: `bytes=${entry.offset}-${entry.offset + entry.length - 1}`,
          },
          signal: guard.signal,
        });
        guard.reset();
      } catch (err) {
        guard.dispose();
        if (controller.signal.aborted) throw new DownloadCancelledError();
        lastError = new Error(
          guard.timedOut
            ? '下载差异文件请求超时'
            : `下载差异文件失败：${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      if (controller.signal.aborted) {
        await cancelResponseBody(res);
        guard.dispose();
        throw new DownloadCancelledError();
      }
      if (res.status === 200) {
        // 该渠道不支持 Range：取消响应并尝试下一个渠道（GitHub 直连通常支持 Range）
        await cancelResponseBody(res);
        guard.dispose();
        sawRangeIgnored = true;
        continue;
      }
      if (res.status !== 206) {
        await cancelResponseBody(res);
        guard.dispose();
        lastError = new Error(`下载差异文件失败（HTTP ${res.status}）`);
        continue;
      }
      const contentRange = res.headers.get('content-range');
      if (contentRange) {
        const match = contentRange.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
        if (
          match &&
          (Number(match[1]) !== entry.offset || Number(match[2]) !== entry.offset + entry.length - 1)
        ) {
          await cancelResponseBody(res);
          guard.dispose();
          lastError = new Error('镜像返回的差异分块范围不正确');
          continue;
        }
      }
      if (!res.body) {
        guard.dispose();
        lastError = new Error('下载差异文件响应为空');
        continue;
      }
      let data: Buffer;
      try {
        data = await readResponseBuffer(res, entry.length, guard);
      } catch (err) {
        guard.dispose();
        if (controller.signal.aborted) throw new DownloadCancelledError();
        lastError = new Error(
          guard.timedOut
            ? '下载差异文件超时'
            : `读取差异文件失败：${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      guard.dispose();
      if (data.length !== entry.length) {
        lastError = new Error(`差异文件分块大小不一致：${entry.path}`);
        continue;
      }
      try {
        extractDeltaEntry(entry, data, stagingDir);
        return { status: 'ok', source: candidate.source };
      } catch (err) {
        lastError = new Error(err instanceof Error ? err.message : String(err));
        continue;
      }
    }
    if (sawRangeIgnored && !lastError) return { status: 'full-bundle' };
    if (sawRangeIgnored && lastError) {
      // 镜像忽略 Range 且其余渠道也失败时，尝试下载完整差异包（体积仍远小于安装包）
      return { status: 'full-bundle' };
    }
    throw lastError ?? new Error('下载差异文件失败，请稍后重试');
  }

  /** 启动已校验的更新：差异更新直接替换变更文件后重启；安装包则静默运行 NSIS 安装器。 */
  async install(): Promise<UpdateDownloadState> {
    if (this.downloadState.phase === 'installing') return this.getDownloadState();
    const ready = this.readyInstall;
    if (!ready || this.downloadState.phase !== 'ready' || this.downloadState.version !== ready.version) {
      throw new Error('更新尚未准备完成，请先下载更新');
    }
    if (!this.opts.onInstall) throw new Error('当前环境不支持应用内自动安装，请手动运行安装包');

    if (ready.kind === 'installer' && !fs.existsSync(ready.filePath)) {
      this.readyInstall = null;
      this.setInstallError('安装包文件不存在，请重新下载更新');
      throw new Error('安装包文件不存在，请重新下载更新');
    }

    this.downloadState = { ...this.downloadState, phase: 'installing', error: null, updatedAt: this.now() };
    this.emitDownload(true);

    if (ready.kind === 'delta') {
      try {
        applyDeltaUpdate(ready.plan);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.readyInstall = null;
        this.setInstallError(message || '替换更新文件失败');
        throw err;
      }
      try {
        await this.opts.onInstall(
          { kind: 'delta', version: ready.version, appDir: ready.plan.appDir },
          ready.version,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.setInstallError(`重启应用失败：${message}`);
        throw err;
      }
      return this.getDownloadState();
    }

    try {
      await this.opts.onInstall({ kind: 'installer', filePath: ready.filePath }, ready.version);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.setInstallError(`启动安装程序失败：${message}`);
      throw err;
    }
    return this.getDownloadState();
  }

  private setInstallError(message: string): void {
    this.downloadState = {
      ...this.downloadState,
      phase: 'error',
      error: message,
      autoInstall: false,
      updatedAt: this.now(),
    };
    this.emitDownload(true);
  }

  /** 取消正在进行的下载，回到可重新更新的状态。 */
  cancelDownload(): UpdateDownloadState {
    if (
      this.downloadState.phase !== 'preparing' &&
      this.downloadState.phase !== 'downloading' &&
      this.downloadState.phase !== 'verifying'
    ) {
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
      const phase = this.downloadState.phase;
      if (phase === 'preparing' || phase === 'downloading' || phase === 'verifying') {
        this.cleanupVersionTemp(this.downloadState.version);
        this.readyInstall = null;
        this.downloadState = idleDownloadState(this.supportsHotUpdate(), this.now());
        this.emitDownload(true);
      }
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    if (this.downloadState.mode === 'delta') this.cleanupVersionTemp(this.downloadState.version);
    this.readyInstall = null;
    this.downloadState = {
      ...this.downloadState,
      phase: 'error',
      error: message || '更新失败，请稍后重试',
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
