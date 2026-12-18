import type { ModelConfig, ModelQuotaConfig, ProviderProtocol } from '@freetoken/core';
import type {
  CapturedCredential,
  ModelFetchResult,
  PlatformImportInput,
  PlatformImportResult,
  PlatformKeyRecord,
  PlatformKeySaveInput,
  PlatformKeyStatus,
  PlatformModelFetchResult,
  PlatformQuotaInfo,
} from '@shared/api';
import type { AppDatabase } from './db';
import { fetchModelIds, mergeModelIds } from './model-catalog';
import type { ProviderService } from './providers';
import type { SecretStore } from './secrets';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface StoredPlatformKey {
  platformSlug: string;
  platformName: string;
  offerId: number | null;
  providerId: string | null;
  baseUrl: string | null;
  protocol: string;
  models: string[];
  modelsFetchedAt: number | null;
  modelsError: string | null;
  quota: { value: number | null; unit: string | null; resetPeriod: string | null } | null;
  status: PlatformKeyStatus;
  statusMessage: string | null;
  lastCheckedAt: number | null;
  savedAt: number;
  updatedAt: number;
  quotaInfo: PlatformQuotaInfo | null;
}

interface RemoteQuota {
  remaining: number | null;
  total: number | null;
  used: number | null;
  currency: string | null;
  unit: string | null;
  message: string | null;
}

interface HttpResult {
  ok: boolean;
  status: number;
  json: unknown;
  text: string;
  networkError?: string;
}

const PROTOCOLS = new Set<ProviderProtocol>(['openai', 'anthropic', 'gemini', 'openai-responses']);
const RESET_PERIODS = new Set(['one_time', 'daily', 'monthly', 'rolling', 'permanent', 'unknown']);
const DEBUG_MARKERS = /(auth|unauthorized|invalid[_ -]?api[_ -]?key|invalid[_ -]?token|token[_ -]?expired|key[_ -]?expired|令牌|密钥|未授权)/i;

export function looksLikeCredential(label: string, value: string): boolean {
  const v = value.trim();
  if (v.length < 6 || v.length > 512 || /\s/.test(v)) return false;
  if (/(api[_ -]?key|apikey|pass[_ -]?key|access[_ -]?token|auth[_ -]?token|secret[_ -]?key|^key$|^token$|^secret$)/i.test(label.trim())) {
    return true;
  }
  return /^(sk-|ak-|key-|pk-)[A-Za-z0-9._-]{6,}$/i.test(v) || /^[A-Za-z0-9_-]{24,}$/.test(v);
}

function normalizeSlug(input: string): string {
  return (
    input
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '')
      .slice(0, 48) || 'platform'
  );
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const cleaned = value.replace(/[,$\s]/g, '');
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function normalizeModels(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const models: string[] = [];
  for (const raw of input) {
    const id = String(raw ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push(id.slice(0, 200));
    if (models.length >= 200) break;
  }
  return models;
}

function normalizeQuota(input: PlatformKeySaveInput['quota']): StoredPlatformKey['quota'] {
  if (!input || typeof input !== 'object') return null;
  const value = toNumber(input.value);
  const unit = typeof input.unit === 'string' && input.unit.trim() !== '' ? input.unit.trim().slice(0, 32) : null;
  const rawPeriod = input.resetPeriod ?? input.reset_period ?? null;
  const resetPeriod = typeof rawPeriod === 'string' && rawPeriod.trim() !== '' ? rawPeriod.trim().slice(0, 32) : null;
  if (value === null && unit === null && resetPeriod === null) return null;
  return { value, unit, resetPeriod };
}

function normalizeProtocol(input: string | undefined): ProviderProtocol {
  return input && PROTOCOLS.has(input as ProviderProtocol) ? (input as ProviderProtocol) : 'openai';
}

function cleanBaseUrl(input: string | null | undefined): string | null {
  const raw = (input ?? '').trim().replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return raw;
  } catch {
    return null;
  }
}

function periodStart(period: string | null | undefined): number | null {
  const now = new Date();
  if (period === 'daily') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (period === 'monthly') return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  if (period === 'rolling') return now.getTime() - 24 * 3_600_000;
  return null;
}

function mapModelQuota(quota: StoredPlatformKey['quota']): ModelQuotaConfig | null {
  if (!quota) return null;
  if (quota.value === null && !quota.unit && !quota.resetPeriod) return null;
  const resetPeriod = quota.resetPeriod && RESET_PERIODS.has(quota.resetPeriod) ? quota.resetPeriod : 'unknown';
  return {
    value: quota.value,
    unit: quota.unit ?? undefined,
    resetPeriod: resetPeriod as NonNullable<ModelQuotaConfig['resetPeriod']>,
  };
}

function pickBalanceFromObject(obj: unknown): RemoteQuota | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const row = obj as Record<string, unknown>;
  const data = row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? (row.data as Record<string, unknown>) : null;
  const merged = data ? { ...row, ...data } : row;

  const remaining = toNumber(
    merged.remaining ??
      merged.balance ??
      merged.total_balance ??
      merged.totalBalance ??
      merged.available ??
      merged.credits ??
      merged.credit_balance,
  );
  const totalRaw = toNumber(merged.total ?? merged.total_credits ?? merged.totalCredits ?? merged.totalBalance ?? merged.total_quota);
  const usedRaw = toNumber(merged.used ?? merged.total_usage ?? merged.totalUsage ?? merged.used_balance ?? merged.consumed);
  const currencyRaw = merged.currency ?? merged.currency_code;
  const currency = typeof currencyRaw === 'string' && currencyRaw.trim() !== '' ? currencyRaw.trim().slice(0, 12) : null;
  if (remaining === null && totalRaw === null && usedRaw === null) return null;
  let computedRemaining = remaining;
  if (computedRemaining === null && totalRaw !== null && usedRaw !== null) computedRemaining = Math.max(0, totalRaw - usedRaw);
  return {
    remaining: computedRemaining ?? null,
    total: totalRaw ?? null,
    used: usedRaw ?? null,
    currency,
    unit: currency,
    message: null,
  };
}

function parseDeepSeekBalance(json: unknown): RemoteQuota | null {
  if (!json || typeof json !== 'object') return null;
  const row = json as Record<string, unknown>;
  const infos = Array.isArray(row.balance_infos) ? row.balance_infos : [];
  if (infos.length === 0) return pickBalanceFromObject(json);
  const list = infos.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  const cny = list.find((x) => String(x.currency ?? '').toUpperCase() === 'CNY');
  const picked = cny ?? list[0];
  if (!picked) return null;
  const remaining = toNumber(picked.total_balance ?? picked.balance ?? picked.granted_balance);
  const currency = typeof picked.currency === 'string' ? picked.currency : null;
  if (remaining === null) return null;
  const available = row.is_available === false;
  return {
    remaining,
    total: null,
    used: null,
    currency,
    unit: currency ?? 'CNY',
    message: available ? '余额不足' : null,
  };
}

function parseSiliconFlowBalance(json: unknown): RemoteQuota | null {
  if (!json || typeof json !== 'object') return null;
  const row = json as Record<string, unknown>;
  const data = row.data && typeof row.data === 'object' ? (row.data as Record<string, unknown>) : row;
  const totalBalance = toNumber(data.totalBalance ?? data.total_balance);
  const balance = toNumber(data.balance);
  const charge = toNumber(data.chargeBalance ?? data.charge_balance);
  const remaining = totalBalance ?? (balance !== null || charge !== null ? (balance ?? 0) + (charge ?? 0) : null);
  if (remaining === null) return pickBalanceFromObject(json);
  const currencyRaw = data.currency;
  const currency = typeof currencyRaw === 'string' ? currencyRaw : 'CNY';
  return { remaining, total: totalBalance ?? null, used: null, currency, unit: currency, message: null };
}

function parseOpenRouterCredits(json: unknown): RemoteQuota | null {
  if (!json || typeof json !== 'object') return null;
  const row = json as Record<string, unknown>;
  const data = row.data && typeof row.data === 'object' ? (row.data as Record<string, unknown>) : row;
  const total = toNumber(data.total_credits ?? data.totalCredits);
  const used = toNumber(data.total_usage ?? data.totalUsage);
  if (total === null) return pickBalanceFromObject(json);
  const remaining = Math.max(0, total - (used ?? 0));
  return { remaining, total, used, currency: 'USD', unit: 'USD', message: null };
}

function isAuthFailure(result: HttpResult): boolean {
  if (result.status === 401 || result.status === 403) return true;
  if (result.ok) return false;
  return DEBUG_MARKERS.test(result.text);
}

export class PasskeyService {
  constructor(
    private readonly db: AppDatabase,
    private readonly secrets: SecretStore,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
  ) {}

  private secretName(slug: string): string {
    return `platform:${slug}:passkey`;
  }

  private rowToStored(slug: string): StoredPlatformKey | null {
    const row = this.db.get<{ data: string }>('SELECT data FROM platform_keys WHERE platform_slug = ?', [slug]);
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.data) as StoredPlatformKey;
      if (!parsed || typeof parsed !== 'object') return null;
      return {
        ...parsed,
        models: normalizeModels(parsed.models),
        modelsFetchedAt: typeof parsed.modelsFetchedAt === 'number' ? parsed.modelsFetchedAt : null,
        modelsError: typeof parsed.modelsError === 'string' ? parsed.modelsError : null,
      };
    } catch {
      return null;
    }
  }

  private toRecord(meta: StoredPlatformKey): PlatformKeyRecord {
    const key = this.secrets.get(this.secretName(meta.platformSlug)) ?? '';
    return {
      ...meta,
      hasKey: key !== '',
      keyLast4: key ? key.slice(-4) : null,
    };
  }

  private persist(meta: StoredPlatformKey): void {
    this.db.run('INSERT OR REPLACE INTO platform_keys (platform_slug, data, updated_at) VALUES (?, ?, ?)', [
      meta.platformSlug,
      JSON.stringify(meta),
      meta.updatedAt,
    ]);
  }

  list(): PlatformKeyRecord[] {
    const rows = this.db.all<{ data: string }>('SELECT data FROM platform_keys ORDER BY updated_at DESC');
    const list: PlatformKeyRecord[] = [];
    for (const row of rows) {
      try {
        const meta = JSON.parse(row.data) as StoredPlatformKey;
        if (meta && typeof meta.platformSlug === 'string') list.push(this.toRecord(meta));
      } catch {
        // ignore corrupt row
      }
    }
    return list;
  }

  get(platformSlug: string): PlatformKeyRecord | null {
    const slug = normalizeSlug(platformSlug);
    const meta = this.rowToStored(slug);
    return meta ? this.toRecord(meta) : null;
  }

  getKey(platformSlug: string): string | null {
    const slug = normalizeSlug(platformSlug);
    const key = this.secrets.get(this.secretName(slug));
    return key && key.trim() !== '' ? key : null;
  }

  private defaultMeta(slug: string): StoredPlatformKey {
    const now = Date.now();
    return {
      platformSlug: slug,
      platformName: slug,
      offerId: null,
      providerId: null,
      baseUrl: null,
      protocol: 'openai',
      models: [],
      modelsFetchedAt: null,
      modelsError: null,
      quota: null,
      status: 'saved',
      statusMessage: null,
      lastCheckedAt: null,
      savedAt: now,
      updatedAt: now,
      quotaInfo: null,
    };
  }

  save(input: PlatformKeySaveInput): PlatformKeyRecord {
    if (!input || typeof input !== 'object') throw new Error('密钥参数不正确');
    const slug = normalizeSlug(String(input.platformSlug ?? ''));
    const apiKey = String(input.apiKey ?? '').trim();
    if (!apiKey) throw new Error('请填写平台 API Key');
    if (apiKey.length > 2048) throw new Error('API Key 过长');

    const existing = this.rowToStored(slug);
    const previousKey = this.secrets.get(this.secretName(slug));
    const keyChanged = previousKey !== apiKey;
    const now = Date.now();
    const baseUrlInput = input.baseUrl === undefined || input.baseUrl === null ? undefined : cleanBaseUrl(input.baseUrl);
    if (input.baseUrl && input.baseUrl.trim() !== '' && baseUrlInput === null) {
      // 允许只保存密钥时暂不填 Base URL；但若明确传入了非法 URL 则报错
      throw new Error('API Base URL 格式不正确，需要以 http:// 或 https:// 开头');
    }
    const base = existing ?? this.defaultMeta(slug);
    const meta: StoredPlatformKey = {
      ...base,
      platformSlug: slug,
      platformName: (input.platformName ?? base.platformName ?? slug).trim().slice(0, 120) || slug,
      offerId: input.offerId === undefined ? base.offerId : input.offerId === null ? null : Number(input.offerId),
      baseUrl: baseUrlInput !== undefined ? baseUrlInput : base.baseUrl,
      protocol: normalizeProtocol(input.protocol ?? base.protocol),
      models: input.models !== undefined ? normalizeModels(input.models) : base.models,
      quota: input.quota !== undefined ? normalizeQuota(input.quota) : base.quota,
      status: keyChanged ? 'saved' : base.status,
      statusMessage: keyChanged ? null : base.statusMessage,
      lastCheckedAt: keyChanged ? null : base.lastCheckedAt,
      quotaInfo: keyChanged ? null : base.quotaInfo,
      modelsFetchedAt: keyChanged ? null : base.modelsFetchedAt,
      modelsError: keyChanged ? null : base.modelsError,
      savedAt: keyChanged || !existing ? now : base.savedAt,
      updatedAt: now,
    };
    this.secrets.set(this.secretName(slug), apiKey);
    this.persist(meta);
    return this.toRecord(meta);
  }

  /** 从登录领取页面自动捕获 API Key 并保存到本地（不立即创建供应商）。 */
  capture(
    credential: CapturedCredential & {
      platformName?: string;
      offerId?: number | null;
      baseUrl?: string | null;
      protocol?: string;
      models?: string[];
      quota?: PlatformKeySaveInput['quota'];
    },
  ): PlatformKeyRecord | null {
    if (!credential || !credential.providerSlug) return null;
    const value = String(credential.value ?? '').trim();
    if (!value || !looksLikeCredential(String(credential.label ?? ''), value)) return null;
    const baseUrl = cleanBaseUrl(credential.baseUrl ?? null);
    try {
      return this.save({
        platformSlug: credential.providerSlug,
        ...(credential.platformName ? { platformName: credential.platformName } : {}),
        ...(credential.offerId !== undefined ? { offerId: credential.offerId } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        ...(credential.protocol ? { protocol: credential.protocol } : {}),
        ...(credential.models !== undefined ? { models: credential.models } : {}),
        ...(credential.quota !== undefined ? { quota: credential.quota } : {}),
        apiKey: value,
      });
    } catch {
      return null;
    }
  }

  linkProvider(platformSlug: string, providerId: string): void {
    const slug = normalizeSlug(platformSlug);
    const meta = this.rowToStored(slug);
    if (!meta) return;
    meta.providerId = providerId;
    meta.updatedAt = Date.now();
    this.persist(meta);
  }

  remove(platformSlug: string): void {
    const slug = normalizeSlug(platformSlug);
    this.secrets.set(this.secretName(slug), null);
    this.db.run('DELETE FROM platform_keys WHERE platform_slug = ?', [slug]);
  }

  importToProvider(input: PlatformImportInput, providers: ProviderService): PlatformImportResult {
    if (!input || typeof input !== 'object') throw new Error('导入参数不正确');
    const slug = normalizeSlug(String(input.platformSlug ?? ''));
    const baseUrl = cleanBaseUrl(input.baseUrl);
    if (!baseUrl) throw new Error('API Base URL 格式不正确，需要以 http:// 或 https:// 开头');
    const keyInput = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    const storedKey = this.getKey(slug);
    const apiKey = keyInput || storedKey || '';
    if (!apiKey) throw new Error('尚未保存该平台密钥，请先登录平台获取并填写 API Key');

    const existingRecord = this.rowToStored(slug);
    const all = providers.list(true);
    const existingProvider =
      all.find((p) => existingRecord?.providerId && p.id === existingRecord.providerId) ??
      all.find((p) => p.slug && normalizeSlug(p.slug) === slug) ??
      null;

    const platformName =
      (input.platformName ?? '').trim().slice(0, 120) ||
      existingProvider?.name ||
      existingRecord?.platformName ||
      slug;
    const protocol = normalizeProtocol(input.protocol ?? existingProvider?.protocol);
    const models = input.models !== undefined ? normalizeModels(input.models) : (existingRecord?.models ?? []);
    const record = this.save({
      platformSlug: slug,
      platformName,
      offerId: input.offerId ?? existingRecord?.offerId ?? null,
      baseUrl,
      protocol,
      models,
      quota: input.quota,
      apiKey: keyInput || apiKey,
    });
    const modelQuota = mapModelQuota(record.quota);
    const notes = (input.notes ?? '').trim().slice(0, 500) || existingProvider?.notes || `来自登录领取导入：${platformName}`;

    if (existingProvider) {
      const merged: ModelConfig[] = [...existingProvider.models];
      for (const id of models) {
        if (merged.some((m) => m.id === id)) continue;
        merged.push({ id, free: true, tags: ['free'], enabled: true, quota: modelQuota });
      }
      providers.save({
        id: existingProvider.id,
        name: existingProvider.name,
        slug: existingProvider.slug || slug,
        protocol,
        baseUrl,
        apiKey,
        models: merged,
        priority: existingProvider.priority,
        enabled: existingProvider.enabled,
        headers: existingProvider.headers,
        notes,
        createdAt: existingProvider.createdAt,
        updatedAt: new Date().toISOString(),
      });
      this.linkProvider(slug, existingProvider.id);
      const masked = providers.get(existingProvider.id, false);
      if (!masked) throw new Error('导入供应商失败');
      return {
        record: this.get(slug)!,
        provider: masked,
        created: false,
        apiKeyLast4: apiKey.slice(-4),
      };
    }

    const modelConfigs: ModelConfig[] = models.map((id) => ({
      id,
      free: true,
      tags: ['free'],
      enabled: true,
      quota: modelQuota,
    }));
    const beforeIds = new Set(all.map((p) => p.id));
    const maxPriority = Math.max(0, ...all.map((p) => p.priority));
    providers.save({
      id: '',
      name: platformName,
      slug,
      protocol,
      baseUrl,
      apiKey,
      models: modelConfigs,
      priority: maxPriority + 1,
      enabled: true,
      notes,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const createdProvider = providers.list(true).find((p) => !beforeIds.has(p.id)) ?? null;
    if (!createdProvider) throw new Error('导入供应商失败');
    this.linkProvider(slug, createdProvider.id);
    const masked = providers.get(createdProvider.id, false);
    if (!masked) throw new Error('导入供应商失败');
    return {
      record: this.get(slug)!,
      provider: masked,
      created: true,
      apiKeyLast4: apiKey.slice(-4),
    };
  }

  private async requestJson(url: string, apiKey: string, timeoutMs = 12_000): Promise<HttpResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        // not json
      }
      return { ok: res.ok, status: res.status, json, text: text.slice(0, 500) };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        json: null,
        text: '',
        networkError: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private localUsage(meta: StoredPlatformKey): { used: number; total: number | null; remaining: number | null; unit: string | null } {
    const unit = meta.quota?.unit ?? 'tokens';
    const total = meta.quota?.value ?? null;
    if (!meta.providerId) return { used: 0, total, remaining: total, unit };
    const start = periodStart(meta.quota?.resetPeriod ?? null);
    let row: { tokens: number; requests: number } | undefined;
    if (start !== null) {
      row = this.db.get<{ tokens: number; requests: number }>(
        `SELECT COALESCE(SUM(total_tokens), 0) AS tokens, COUNT(*) AS requests
         FROM usage_records WHERE provider_id = ? AND status = 'ok' AND timestamp >= ?`,
        [meta.providerId, start],
      );
    } else {
      row = this.db.get<{ tokens: number; requests: number }>(
        `SELECT COALESCE(SUM(total_tokens), 0) AS tokens, COUNT(*) AS requests
         FROM usage_records WHERE provider_id = ? AND status = 'ok'`,
        [meta.providerId],
      );
    }
    const tokens = Number(row?.tokens ?? 0);
    const requests = Number(row?.requests ?? 0);
    const used = unit === 'requests' ? requests : tokens;
    return {
      used,
      total,
      remaining: total !== null ? Math.max(0, total - used) : null,
      unit,
    };
  }

  private finish(
    meta: StoredPlatformKey,
    patch: Partial<StoredPlatformKey>,
  ): PlatformKeyRecord {
    const next: StoredPlatformKey = { ...meta, ...patch, updatedAt: Date.now() };
    this.persist(next);
    return this.toRecord(next);
  }

  private expired(meta: StoredPlatformKey, status: number): PlatformKeyRecord {
    const message = `密钥已过期或无效（HTTP ${status || 401}），请重新登录平台获取新的 API Key`;
    return this.finish(meta, {
      status: 'expired',
      statusMessage: message,
      lastCheckedAt: Date.now(),
      quotaInfo: {
        checkedAt: Date.now(),
        source: 'none',
        remaining: null,
        total: null,
        used: null,
        currency: null,
        unit: null,
        message,
      },
    });
  }

  /** 将自动获取模型的结果写入平台密钥记录（合并模型 ID、记录时间/错误，鉴权失败时标记过期）。 */
  applyModelsFetch(platformSlug: string, result: ModelFetchResult): PlatformModelFetchResult | null {
    const slug = normalizeSlug(platformSlug);
    const meta = this.rowToStored(slug);
    if (!meta) return null;
    const now = Date.now();
    if (result.authFailed) {
      const message = `密钥已过期或无效（HTTP ${result.status || 401}），请重新登录平台获取新的 API Key`;
      const record = this.finish(meta, {
        status: 'expired',
        statusMessage: message,
        lastCheckedAt: now,
        modelsError: result.message || message,
        quotaInfo: {
          checkedAt: now,
          source: 'none',
          remaining: null,
          total: null,
          used: null,
          currency: null,
          unit: null,
          message,
        },
      });
      return { ...result, message: result.message || message, record };
    }
    if (result.ok && result.models.length > 0) {
      const record = this.finish(meta, {
        models: mergeModelIds(meta.models, result.models),
        modelsFetchedAt: now,
        modelsError: null,
      });
      return { ...result, record };
    }
    const record = this.finish(meta, { modelsError: result.message || '自动获取模型 ID 失败' });
    return { ...result, record };
  }

  /** 调用平台 `/models` 接口自动获取模型 ID，并更新本地平台密钥记录。 */
  async fetchModels(
    platformSlug: string,
    options?: { timeoutMs?: number; baseUrl?: string | null; apiKey?: string | null; protocol?: string },
  ): Promise<PlatformModelFetchResult> {
    const slug = normalizeSlug(platformSlug);
    const meta = this.rowToStored(slug);
    const apiKey = (options?.apiKey ?? '').trim() || this.getKey(slug) || '';
    if (!apiKey) throw new Error('该平台尚未保存密钥，请先登录获取或保存 API Key');
    const baseUrl = cleanBaseUrl(options?.baseUrl ?? meta?.baseUrl ?? null);
    if (!baseUrl) {
      const result: ModelFetchResult = {
        ok: false,
        models: [],
        endpoint: null,
        status: 0,
        message: '尚未配置 API Base URL，无法自动获取模型 ID',
        authFailed: false,
      };
      if (meta) return { ...result, record: this.applyModelsFetch(slug, result)?.record ?? this.toRecord(meta) };
      throw new Error('尚未配置 API Base URL，无法自动获取模型 ID');
    }
    const result = await fetchModelIds({
      baseUrl,
      apiKey,
      protocol: options?.protocol ?? meta?.protocol ?? 'openai',
      timeoutMs: options?.timeoutMs,
      fetchImpl: this.fetchImpl,
    });
    if (meta) {
      const applied = this.applyModelsFetch(slug, result);
      if (applied) return applied;
    }
    throw new Error(result.message || '尚未保存该平台密钥记录，请先保存 API Key');
  }

  async check(platformSlug: string): Promise<PlatformKeyRecord> {
    const slug = normalizeSlug(platformSlug);
    const meta = this.rowToStored(slug);
    const apiKey = this.getKey(slug);
    if (!meta || !apiKey) throw new Error('该平台尚未保存密钥，请先登录获取或保存 API Key');

    const baseUrl = meta.baseUrl ? cleanBaseUrl(meta.baseUrl) : null;
    if (!baseUrl) {
      return this.finish(meta, {
        status: 'unknown',
        statusMessage: '尚未配置 API Base URL，请先一键导入供应商后再查询剩余额度',
        lastCheckedAt: Date.now(),
        quotaInfo: {
          checkedAt: Date.now(),
          source: 'none',
          remaining: null,
          total: null,
          used: null,
          currency: null,
          unit: meta.quota?.unit ?? null,
          message: '尚未配置 API Base URL，无法联网查询余额',
        },
      });
    }

    let parsed: { origin: string; host: string };
    try {
      const u = new URL(baseUrl);
      parsed = { origin: u.origin, host: u.hostname.toLowerCase() };
    } catch {
      return this.finish(meta, {
        status: 'error',
        statusMessage: 'API Base URL 格式不正确',
        lastCheckedAt: Date.now(),
        quotaInfo: null,
      });
    }
    const { origin, host } = parsed;

    const lowerSlug = slug.toLowerCase();
    let remote: RemoteQuota | null = null;
    let validFromModels = false;
    let lastStatus = 0;
    let lastMessage = '';
    let authFailedStatus: number | null = null;
    let networkError: string | null = null;

    const handleAuth = (res: HttpResult): boolean => {
      if (isAuthFailure(res)) {
        authFailedStatus = res.status || 401;
        return true;
      }
      return false;
    };

    // 1. 已知平台的余额接口
    if (lowerSlug.includes('deepseek') || host.includes('deepseek.com') || host.includes('deepseek.cn')) {
      const res = await this.requestJson(`${origin}/user/balance`, apiKey);
      lastStatus = res.status;
      if (res.networkError) networkError = res.networkError;
      else if (handleAuth(res)) return this.expired(meta, authFailedStatus!);
      else if (res.ok) remote = parseDeepSeekBalance(res.json);
      else lastMessage = res.text;
    } else if (lowerSlug.includes('siliconflow') || host.includes('siliconflow')) {
      const res = await this.requestJson(`${origin}/v1/user/info`, apiKey);
      lastStatus = res.status;
      if (res.networkError) networkError = res.networkError;
      else if (handleAuth(res)) return this.expired(meta, authFailedStatus!);
      else if (res.ok) remote = parseSiliconFlowBalance(res.json);
      else lastMessage = res.text;
    } else if (lowerSlug.includes('openrouter') || host.includes('openrouter.ai')) {
      const res = await this.requestJson(`${origin}/api/v1/credits`, apiKey);
      lastStatus = res.status;
      if (res.networkError) networkError = res.networkError;
      else if (handleAuth(res)) return this.expired(meta, authFailedStatus!);
      else if (res.ok) remote = parseOpenRouterCredits(res.json);
      else lastMessage = res.text;
    }

    // 2. 通用余额接口（部分平台兼容 /user/balance）
    if (!remote && !authFailedStatus) {
      const tried = new Set<string>();
      const candidates = [`${origin}/user/balance`];
      if (lowerSlug.length > 0) candidates.push(`${origin}/user/balance`);
      for (const url of candidates) {
        if (tried.has(url)) continue;
        tried.add(url);
        const res = await this.requestJson(url, apiKey);
        if (res.status === 404 || res.status === 405) continue;
        lastStatus = res.status;
        if (res.networkError) {
          networkError = res.networkError;
          continue;
        }
        if (handleAuth(res)) return this.expired(meta, authFailedStatus!);
        if (res.ok) {
          remote = parseDeepSeekBalance(res.json) ?? parseSiliconFlowBalance(res.json) ?? parseOpenRouterCredits(res.json);
          if (remote) break;
        } else {
          lastMessage = res.text;
        }
      }
    }

    // 3. 通过 /models 验证 Key 是否有效
    if (!remote && !authFailedStatus) {
      const baseNoSlash = baseUrl.replace(/\/+$/, '');
      const modelUrls = new Set<string>();
      modelUrls.add(`${baseNoSlash}/models`);
      if (!/\/v\d+([a-z0-9/_-]*)?$/i.test(new URL(baseUrl).pathname.replace(/\/+$/, ''))) {
        modelUrls.add(`${origin}/v1/models`);
      }
      for (const url of modelUrls) {
        const res = await this.requestJson(url, apiKey);
        lastStatus = res.status;
        if (res.networkError) {
          networkError = res.networkError;
          continue;
        }
        if (handleAuth(res)) return this.expired(meta, authFailedStatus!);
        if (res.ok) {
          validFromModels = true;
          break;
        }
        if (res.status === 404 || res.status === 405) continue;
        lastMessage = res.text;
      }
    }

    if (authFailedStatus) return this.expired(meta, authFailedStatus);

    const now = Date.now();
    if (remote) {
      const unit = remote.unit ?? remote.currency ?? null;
      const message =
        remote.message ??
        (remote.remaining !== null
          ? `剩余额度 ${remote.remaining}${unit ? ` ${unit}` : ''}`
          : '密钥有效');
      return this.finish(meta, {
        status: 'valid',
        statusMessage: remote.message,
        lastCheckedAt: now,
        quotaInfo: {
          checkedAt: now,
          source: 'remote',
          remaining: remote.remaining,
          total: remote.total,
          used: remote.used,
          currency: remote.currency,
          unit,
          message,
        },
      });
    }

    if (validFromModels) {
      const local = this.localUsage(meta);
      const hasLocalQuota = local.remaining !== null;
      const message = hasLocalQuota
        ? '密钥有效；平台未返回余额接口，已按本地配置额度与本地用量估算剩余额度'
        : '密钥有效；平台未提供余额查询接口，仅记录本地用量';
      return this.finish(meta, {
        status: 'valid',
        statusMessage: null,
        lastCheckedAt: now,
        quotaInfo: {
          checkedAt: now,
          source: hasLocalQuota ? 'local' : 'none',
          remaining: local.remaining,
          total: local.total,
          used: local.used,
          currency: null,
          unit: local.unit,
          message,
        },
      });
    }

    if (networkError) {
      const message = `查询失败：${networkError}`;
      return this.finish(meta, {
        status: 'error',
        statusMessage: message,
        lastCheckedAt: now,
        quotaInfo: {
          checkedAt: now,
          source: 'none',
          remaining: null,
          total: null,
          used: null,
          currency: null,
          unit: meta.quota?.unit ?? null,
          message,
        },
      });
    }

    const message = lastStatus
      ? `平台未提供可用的余额/验证接口（HTTP ${lastStatus}）${lastMessage ? `：${lastMessage.slice(0, 120)}` : ''}`
      : '平台未提供可用的余额/验证接口';
    return this.finish(meta, {
      status: 'unknown',
      statusMessage: message,
      lastCheckedAt: now,
      quotaInfo: {
        checkedAt: now,
        source: 'none',
        remaining: null,
        total: null,
        used: null,
        currency: null,
        unit: meta.quota?.unit ?? null,
        message,
      },
    });
  }
}
