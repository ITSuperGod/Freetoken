import type { UpdateAsset, UpdateCheckResult, UpdateReleaseInfo } from '@shared/api';
import { RELEASES_API_URL, RELEASES_PAGE_URL } from '@shared/release';
import type { SettingsService } from './settings';

export type UpdateFetch = (input: string, init?: RequestInit) => Promise<Response>;

const CACHE_KEY = 'update.lastCheck';
const CACHE_TTL_MS = 10 * 60 * 1000;
const PERIODIC_MS = 6 * 60 * 60 * 1000;
const INITIAL_DELAY_MS = 2_000;
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_BODY_LENGTH = 8_000;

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
  return { name, size, downloadUrl: url };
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
  fetchImpl?: UpdateFetch;
  now?: () => number;
  apiUrl?: string;
}

/**
 * 版本管理与更新推送：从 GitHub Releases 拉取发布信息，
 * 与当前版本比较后通过 onUpdate 推送到渲染进程弹窗提示。
 */
export class UpdateService {
  private cache: UpdateCheckResult | null = null;
  private inFlight: Promise<UpdateCheckResult> | null = null;
  private initialTimer: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  private disposed = false;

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
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private get enabled(): boolean {
    return this.opts.settings.get().autoCheckUpdate !== false;
  }

  /** 返回最近一次检查结果（来自内存或本地缓存），不发起网络请求。 */
  getState(): UpdateCheckResult | null {
    return this.cache ? { ...this.cache, cached: true } : null;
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
        'User-Agent': `FreeToken-Desktop/${this.opts.currentVersion}`,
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
