import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import {
  dedupeIntelEvents,
  dedupeIntelSnapshot,
  parseAnalyzeResponse,
  parseEventsResponse,
  parseSnapshot,
  type AnalyzeResponse,
  type IntelEvent,
  type IntelSnapshot,
} from '@freetoken/core';
import type { AnalyzeInput, ClaimReportInput, IntelReportResult, IntelState } from '@shared/api';
import { INTEL_API_KEY, INTEL_BASE_URL } from '@shared/config';
import type { AppDatabase } from './db';
import type { SettingsService } from './settings';

interface IntelOptions {
  db: AppDatabase;
  settings: SettingsService;
  bundledSnapshotPath: string;
  appVersion: string;
  onUpdate: (state: IntelState) => void;
  /** 仅供测试覆盖；生产环境固定使用 @shared/config 里的内置地址与 Key */
  baseUrl?: string;
  apiKey?: string;
}

interface PendingReport {
  payload: Record<string, unknown>;
  createdAt: number;
}

const KEY_SNAPSHOT = 'intel.snapshot';
const KEY_SOURCE = 'intel.source';
const KEY_CURSOR = 'intel.cursor';
const KEY_LAST_SYNC = 'intel.lastSyncAt';
const KEY_PENDING_REPORTS = 'intel.pendingReports';

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class IntelService {
  private syncing = false;
  private syncPromise: Promise<IntelState> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lastAttemptAt: number | null = null;
  private error: string | null = null;
  private snapshot: IntelSnapshot | null = null;
  private offerIdMap = new Map<number, number>();
  private source: IntelState['source'] = null;
  private disposed = false;

  constructor(private readonly opts: IntelOptions) {
    this.loadFromDb();
  }

  private get db(): AppDatabase {
    return this.opts.db;
  }

  private get settings(): SettingsService {
    return this.opts.settings;
  }

  /** 对快照做去重并缓存「被合并活动 id -> 保留活动 id」映射，供事件去重使用。 */
  private applySnapshot(snapshot: IntelSnapshot): IntelSnapshot {
    const deduped = dedupeIntelSnapshot(snapshot);
    this.snapshot = deduped.snapshot;
    this.offerIdMap = deduped.offerIdMap;
    return this.snapshot;
  }

  private loadFromDb(): void {
    const raw = this.settings.getRaw(KEY_SNAPSHOT);
    if (raw) {
      try {
        this.applySnapshot(parseSnapshot(JSON.parse(raw)));
        const src = this.settings.getRaw(KEY_SOURCE);
        this.source = src === 'remote' || src === 'bundled' || src === 'cache' ? src : 'cache';
      } catch {
        this.snapshot = null;
        this.offerIdMap = new Map();
      }
    }
    if (!this.snapshot) this.loadBundledSnapshot();
  }

  private loadBundledSnapshot(): boolean {
    try {
      if (!fs.existsSync(this.opts.bundledSnapshotPath)) return false;
      const parsed = parseSnapshot(JSON.parse(fs.readFileSync(this.opts.bundledSnapshotPath, 'utf8')));
      const snapshot = this.applySnapshot(parsed);
      this.source = 'bundled';
      this.settings.setRaw(KEY_SNAPSHOT, JSON.stringify(snapshot));
      this.settings.setRaw(KEY_SOURCE, 'bundled');
      if (this.cursor() === 0) this.settings.setRaw(KEY_CURSOR, String(snapshot.events_cursor ?? 0));
      return true;
    } catch (err) {
      console.warn('[intel] bundled snapshot unavailable:', err instanceof Error ? err.message : err);
      return false;
    }
  }

  private cursor(): number {
    const v = Number(this.settings.getRaw(KEY_CURSOR) ?? '0');
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  }

  private events(): IntelEvent[] {
    const rows = this.db.all<{ data: string }>('SELECT data FROM intel_events ORDER BY id DESC LIMIT 300');
    const events = rows
      .map((r) => {
        try {
          return JSON.parse(r.data) as IntelEvent;
        } catch {
          return null;
        }
      })
      .filter((e): e is IntelEvent => !!e);
    return dedupeIntelEvents(events, this.snapshot, this.offerIdMap);
  }

  getState(): IntelState {
    const lastSyncRaw = this.settings.getRaw(KEY_LAST_SYNC);
    return {
      snapshot: this.snapshot,
      lastSyncAt: lastSyncRaw ? Number(lastSyncRaw) : null,
      lastAttemptAt: this.lastAttemptAt,
      syncing: this.syncing,
      error: this.error,
      events: this.events(),
      cursor: this.cursor(),
      source: this.source,
    };
  }

  private emit(): void {
    if (this.disposed) return;
    try {
      this.opts.onUpdate(this.getState());
    } catch {
      // ignore listener errors
    }
  }

  startSchedule(): void {
    this.stopSchedule();
    const minutes = this.settings.get().syncIntervalMinutes;
    this.timer = setInterval(() => {
      void this.syncNow();
    }, Math.max(1, minutes) * 60_000);
    if (this.timer.unref) this.timer.unref();
    // 启动后稍后拉取一次远端更新，不阻塞窗口显示
    setTimeout(() => {
      if (!this.disposed) void this.syncNow();
    }, 600).unref?.();
  }

  reschedule(): void {
    this.startSchedule();
  }

  stopSchedule(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopSchedule();
  }

  private get baseUrl(): string {
    return (this.opts.baseUrl ?? INTEL_BASE_URL).trim().replace(/\/+$/, '');
  }

  private get apiKey(): string {
    return (this.opts.apiKey ?? INTEL_API_KEY).trim();
  }

  private async request(
    path: string,
    init: RequestInit & { timeoutMs?: number } = {},
    options: { auth?: boolean; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const base = this.baseUrl;
    const headers: Record<string, string> = { accept: 'application/json', ...(init.headers as Record<string, string> | undefined) };
    if (init.body) headers['content-type'] = headers['content-type'] ?? 'application/json';
    const key = this.apiKey;
    if (options.auth !== false && key) headers['x-api-key'] = key;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('timeout')), init.timeoutMs ?? 30_000);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const url = path.startsWith('http') ? path : `${base}${path}`;
      return await fetch(url, { ...init, headers, signal: controller.signal });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (controller.signal.aborted && !options.signal?.aborted) {
        throw new HttpError(0, '请求情报服务超时，请稍后重试');
      }
      throw new HttpError(0, `无法连接情报服务（${msg}）。本地情报与网关仍可离线使用。`);
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  private async readError(res: Response): Promise<string> {
    let text = '';
    try {
      text = await res.text();
    } catch {
      // ignore
    }
    try {
      const json = JSON.parse(text) as { message?: string; error?: string };
      if (json.message) return json.message;
      if (json.error) return json.error;
    } catch {
      // not json
    }
    return text.slice(0, 300) || `HTTP ${res.status}`;
  }

  /** 拉取快照 + 增量事件；失败时把错误写进状态而不抛出，供界面显示离线提示。 */
  syncNow(force = false): Promise<IntelState> {
    if (this.syncPromise) return this.syncPromise;
    this.syncPromise = this.doSync(force).finally(() => {
      this.syncPromise = null;
    });
    return this.syncPromise;
  }

  private async doSync(force: boolean): Promise<IntelState> {
    this.syncing = true;
    this.lastAttemptAt = Date.now();
    this.error = null;
    this.emit();
    try {
      // 1) 快照条件请求
      const query = !force && this.snapshot ? `?version=${encodeURIComponent(this.snapshot.version)}` : '';
      const snapRes = await this.request(`/api/v1/intel/snapshot${query}`, { method: 'GET', timeoutMs: 20_000 }, { auth: false });
      if (snapRes.status === 304) {
        // 无变化
      } else if (snapRes.ok) {
        const parsed = parseSnapshot(await snapRes.json());
        const prevVersion = this.snapshot?.version;
        const snapshot = this.applySnapshot(parsed);
        this.source = 'remote';
        this.settings.setRaw(KEY_SNAPSHOT, JSON.stringify(snapshot));
        this.settings.setRaw(KEY_SOURCE, 'remote');
        if (prevVersion === undefined) {
          // 首次从远端拿到快照：已包含 cursor 之前的事件，直接把游标推进到快照位置
          this.settings.setRaw(KEY_CURSOR, String(Math.max(this.cursor(), snapshot.events_cursor ?? 0)));
        }
      } else {
        throw new HttpError(snapRes.status, `获取快照失败：${await this.readError(snapRes)}`);
      }

      // 2) 增量事件（最多翻 5 页）
      let after = this.cursor();
      for (let page = 0; page < 5; page++) {
        const evRes = await this.request(`/api/v1/intel/events?after=${after}&limit=200`, { method: 'GET', timeoutMs: 20_000 }, { auth: false });
        if (!evRes.ok) {
          throw new HttpError(evRes.status, `获取事件失败：${await this.readError(evRes)}`);
        }
        const parsedEvents = parseEventsResponse(await evRes.json());
        if (parsedEvents.events.length === 0) {
          if (parsedEvents.cursor > after) {
            after = parsedEvents.cursor;
            this.settings.setRaw(KEY_CURSOR, String(after));
          }
          break;
        }
        this.db.transaction(() => {
          for (const ev of parsedEvents.events) {
            this.db.run('INSERT OR REPLACE INTO intel_events (id, data) VALUES (?, ?)', [ev.id, JSON.stringify(ev)]);
          }
          this.db.run('DELETE FROM intel_events WHERE id NOT IN (SELECT id FROM intel_events ORDER BY id DESC LIMIT 300)');
        });
        after = Math.max(after, parsedEvents.cursor, ...parsedEvents.events.map((e) => e.id));
        this.settings.setRaw(KEY_CURSOR, String(after));
        if (parsedEvents.events.length < 200) break;
      }

      // 3) 补报离线队列（失败不阻塞同步）
      await this.flushPendingReports().catch(() => undefined);

      this.settings.setRaw(KEY_LAST_SYNC, String(Date.now()));
      this.error = null;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.syncing = false;
    this.emit();
    return this.getState();
  }

  async analyze(input: AnalyzeInput): Promise<AnalyzeResponse> {
    const url = (input.url ?? '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('请输入以 http:// 或 https:// 开头的完整链接');
    // 分析是同步请求：DeepSeek Fetch + Chat 可能需要几十秒
    const res = await this.request(
      '/api/v1/intel/analyze',
      {
        method: 'POST',
        body: JSON.stringify({ url, note: (input.note ?? '').trim() || undefined, sync: true }),
        timeoutMs: 300_000,
      },
      { auth: true },
    );
    if (!res.ok) {
      throw new HttpError(res.status, await this.readError(res));
    }
    const parsed = parseAnalyzeResponse(await res.json());
    this.cacheSubmission(parsed);
    return parsed;
  }

  private cacheSubmission(data: AnalyzeResponse): void {
    this.db.run('INSERT OR REPLACE INTO submissions (id, data, updated_at) VALUES (?, ?, ?)', [
      data.submission.id,
      JSON.stringify(data),
      Date.now(),
    ]);
  }

  async submission(id: number, allowCache = true): Promise<AnalyzeResponse> {
    try {
      const res = await this.request(`/api/v1/intel/submissions/${id}`, { method: 'GET', timeoutMs: 20_000 }, { auth: false });
      if (!res.ok) {
        throw new HttpError(res.status, await this.readError(res));
      }
      const parsed = parseAnalyzeResponse(await res.json());
      this.cacheSubmission(parsed);
      return parsed;
    } catch (err) {
      if (allowCache) {
        const row = this.db.get<{ data: string }>('SELECT data FROM submissions WHERE id = ?', [id]);
        if (row) {
          try {
            return parseAnalyzeResponse(JSON.parse(row.data));
          } catch {
            // fall through
          }
        }
      }
      throw err;
    }
  }

  /** 上报探测/领取结果；离线时进入本地补报队列并返回 localOnly。 */
  async report(input: ClaimReportInput, localLog?: (input: ClaimReportInput) => void): Promise<IntelReportResult> {
    const meta = { ...input.meta };
    if (meta.source === 'intel_detail' && input.offerId) {
      const name = `intel.vote.${input.offerId}`;
      meta.vote = this.settings.getRaw(name) || randomBytes(16).toString('hex');
      this.settings.setRaw(name, String(meta.vote));
    }
    const payload = {
      kind: input.kind,
      ok: input.ok,
      offer_id: input.offerId,
      provider_id: input.providerId ?? null,
      error_code: input.errorCode ? String(input.errorCode).slice(0, 64) : null,
      app_version: this.opts.appVersion,
      meta: { platform: input.platform, note: input.note ?? undefined, ...meta },
    };
    let result: IntelReportResult;
    try {
      const res = await this.request('/api/v1/intel/reports', { method: 'POST', body: JSON.stringify(payload), timeoutMs: 20_000 }, { auth: true });
      if (!res.ok) throw new HttpError(res.status, await this.readError(res));
      const json = (await res.json()) as { id?: number };
      result = { id: Number(json.id ?? 0) };
      if (meta.vote) this.removeQueuedVote(meta.vote);
    } catch (err) {
      if (err instanceof HttpError && [400, 422].includes(err.status)) throw new Error('反馈被拒绝，请更新情报后重试', { cause: err });
      if (meta.vote) this.removeQueuedVote(meta.vote);
      this.enqueuePendingReport(payload);
      result = { id: 0, localOnly: true, message: err instanceof Error ? err.message : String(err) };
    }
    localLog?.(input);
    return result;
  }

  private removeQueuedVote(vote: unknown): void {
    const remaining = this.pendingReports().filter(item => (item.payload.meta as Record<string, unknown> | undefined)?.vote !== vote);
    this.settings.setRaw(KEY_PENDING_REPORTS, JSON.stringify(remaining));
  }

  private enqueuePendingReport(payload: Record<string, unknown>): void {
    const list = this.pendingReports();
    list.push({ payload, createdAt: Date.now() });
    // 最多保留 50 条
    this.settings.setRaw(KEY_PENDING_REPORTS, JSON.stringify(list.slice(-50)));
  }

  private pendingReports(): PendingReport[] {
    try {
      const raw = this.settings.getRaw(KEY_PENDING_REPORTS);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as PendingReport[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private async flushPendingReports(): Promise<void> {
    const list = this.pendingReports();
    if (list.length === 0) return;
    const remaining: PendingReport[] = [];
    for (const item of list) {
      try {
        const meta = item.payload.meta as Record<string, unknown> | undefined;
        if (meta && 'extracted' in meta) {
          delete meta.extracted;
          delete meta.session_id;
          delete meta.note;
        }
        const res = await this.request('/api/v1/intel/reports', { method: 'POST', body: JSON.stringify(item.payload), timeoutMs: 15_000 }, { auth: true });
        if (!res.ok && ![400, 422].includes(res.status)) remaining.push(item);
      } catch {
        remaining.push(item);
      }
    }
    const added = this.pendingReports().filter(item => !list.some(old => old.createdAt === item.createdAt));
    this.settings.setRaw(KEY_PENDING_REPORTS, JSON.stringify([...remaining, ...added].slice(-50)));
  }
}
