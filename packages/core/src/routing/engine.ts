import type { TargetRef } from '../models/policy';
import { targetKey } from '../models/policy';
import type { ModelQuotaConfig, ResetPeriod } from '../providers/types';
import type { QuotaState, RuntimeStateMap, TargetRuntimeState } from '../usage';
import { nextResetAt, normalizeResetPeriod } from './time';

export interface RoutingEngineOptions {
  transientCooldown?: () => { enabled: boolean; networkSeconds: number; serverSeconds: number } | undefined;
  now?: () => number;
  stickyEnabled?: boolean;
  stickyTtlMs?: number;
  rateLimitCooldownMs?: number;
  maxRateLimitCooldownMs?: number;
  serverErrorCooldownMs?: number;
  networkCooldownMs?: number;
  notFoundCooldownMs?: number;
  quotaFallbackCooldownMs?: number;
}

export interface FailureInfo {
  status?: number | null;
  errorCode?: string | null;
  message?: string | null;
  retryAfterMs?: number | null;
  sessionKey?: string;
}

export type UnavailableReason = 'cooldown' | 'quota' | 'credential';

export interface Availability {
  available: boolean;
  reason?: UnavailableReason;
  /** 预计恢复时间（epoch ms），null 表示需要人工处理（如 one_time 额度耗尽、凭据失效） */
  until?: number | null;
}

export interface CandidateEvaluation {
  target: TargetRef;
  key: string;
  available: boolean;
  reason?: UnavailableReason;
  until?: number | null;
  sticky?: boolean;
}

interface StickyEntry {
  targetKey: string;
  expiresAt: number;
}

const QUOTA_LIKE_RE = /quota|insufficient|exhaust|balance|billing|credit|余额|额度|欠费|配额/i;

function defaultQuota(now: number): QuotaState {
  return {
    limit: null,
    used: 0,
    unit: 'tokens',
    resetPeriod: 'unknown',
    resetTz: 'UTC',
    windowStartedAt: now,
    resetAt: null,
    source: 'observed',
    softLimitRatio: 0.98,
    exhausted: false,
    updatedAt: now,
  };
}

export class RoutingEngine {
  private readonly now: () => number;
  private readonly stickyEnabled: boolean;
  private readonly stickyTtlMs: number;
  private readonly rateLimitCooldownMs: number;
  private readonly maxRateLimitCooldownMs: number;
  private readonly serverErrorCooldownMs: number;
  private readonly networkCooldownMs: number;
  private readonly transientCooldown: RoutingEngineOptions['transientCooldown'];
  private readonly notFoundCooldownMs: number;
  private readonly quotaFallbackCooldownMs: number;

  private states: RuntimeStateMap = {};
  private sticky = new Map<string, StickyEntry>();

  constructor(options: RoutingEngineOptions = {}) {
    this.now = options.now ?? Date.now;
    this.stickyEnabled = options.stickyEnabled ?? true;
    this.stickyTtlMs = options.stickyTtlMs ?? 15 * 60_000;
    this.rateLimitCooldownMs = options.rateLimitCooldownMs ?? 60_000;
    this.maxRateLimitCooldownMs = options.maxRateLimitCooldownMs ?? 6 * 60 * 60_000;
    this.serverErrorCooldownMs = options.serverErrorCooldownMs ?? 30_000;
    this.networkCooldownMs = options.networkCooldownMs ?? 5_000;
    this.transientCooldown = options.transientCooldown;
    this.notFoundCooldownMs = options.notFoundCooldownMs ?? 5 * 60_000;
    this.quotaFallbackCooldownMs = options.quotaFallbackCooldownMs ?? 24 * 60 * 60_000;
  }

  private ensureState(target: Pick<TargetRef, 'providerId' | 'providerName' | 'modelId'>): TargetRuntimeState {
    const key = targetKey(target);
    let state = this.states[key];
    if (!state) {
      state = {
        key,
        providerId: target.providerId,
        providerName: target.providerName,
        modelId: target.modelId,
        cooldownUntil: null,
        cooldownReason: null,
        failureCount: 0,
        credentialInvalid: false,
        credentialInvalidAt: null,
        quota: null,
        lastError: null,
        lastUsedAt: null,
        lastSuccessAt: null,
      };
      this.states[key] = state;
    }
    if (target.providerName) state.providerName = target.providerName;
    return state;
  }

  private rollQuotaWindow(q: QuotaState, now: number): void {
    if (q.resetAt !== null && now >= q.resetAt) {
      q.used = 0;
      q.exhausted = false;
      q.windowStartedAt = now;
      q.resetAt = nextResetAt(normalizeResetPeriod(q.resetPeriod), q.resetTz, now);
      q.updatedAt = now;
    }
  }

  /** 根据模型配置的额度文档初始化/刷新额度账本，并滚动已到期的窗口。 */
  private ensureQuota(
    state: TargetRuntimeState,
    quotaConfig: ModelQuotaConfig | null | undefined,
    now: number,
  ): QuotaState | null {
    const cfg = quotaConfig ?? null;
    const hasLimit = cfg?.value !== null && cfg?.value !== undefined && Number.isFinite(Number(cfg.value));

    if (!state.quota) {
      if (!cfg && !state.lastUsedAt) return null;
      state.quota = defaultQuota(now);
    }
    const q = state.quota;

    if (cfg && (cfg.value !== undefined || cfg.resetPeriod || cfg.resetTz || cfg.unit)) {
      const cfgPeriod = normalizeResetPeriod(cfg.resetPeriod);
      if (q.source === 'docs' || (q.limit === null && hasLimit)) {
        const limitChanged = hasLimit && q.limit !== Number(cfg.value);
        const periodChanged = cfgPeriod !== 'unknown' && cfgPeriod !== q.resetPeriod;
        const tzChanged = !!cfg.resetTz && cfg.resetTz !== q.resetTz;
        q.source = 'docs';
        if (hasLimit) q.limit = Number(cfg.value);
        if (cfg.unit) q.unit = cfg.unit;
        if (cfgPeriod !== 'unknown') q.resetPeriod = cfgPeriod;
        if (cfg.resetTz) q.resetTz = cfg.resetTz;
        if (cfg.softLimitRatio !== undefined) q.softLimitRatio = cfg.softLimitRatio;
        if ((limitChanged || periodChanged || tzChanged) && (periodChanged || tzChanged || q.resetAt === null)) {
          q.windowStartedAt = now;
          q.resetAt = nextResetAt(normalizeResetPeriod(q.resetPeriod), q.resetTz, now);
          if (q.exhausted && q.limit !== null && q.used < q.limit * q.softLimitRatio) {
            q.exhausted = false;
          }
        }
        q.updatedAt = now;
      }
    }

    this.rollQuotaWindow(q, now);
    return q;
  }

  getState(key: string): TargetRuntimeState | undefined {
    return this.states[key];
  }

  /** 评估单个目标当前是否可用（会同步额度窗口/文档额度）。 */
  evaluate(target: TargetRef, at?: number): Availability {
    const now = at ?? this.now();
    const state = this.ensureState(target);
    const quota = this.ensureQuota(state, target.quota, now);

    if (state.credentialInvalid) {
      return { available: false, reason: 'credential', until: null };
    }
    this.clearDisabledCooldown(state);
    if (state.cooldownUntil !== null) {
      if (state.cooldownUntil > now) {
        return {
          available: false,
          reason: state.cooldownReason === 'quota' ? 'quota' : 'cooldown',
          until: state.cooldownUntil,
        };
      }
      state.cooldownUntil = null;
      state.cooldownReason = null;
    }
    if (quota) {
      if (quota.exhausted) {
        return { available: false, reason: 'quota', until: quota.resetAt };
      }
      if (quota.limit !== null && quota.used >= quota.limit * quota.softLimitRatio) {
        quota.exhausted = true;
        quota.updatedAt = now;
        return { available: false, reason: 'quota', until: quota.resetAt };
      }
    }
    return { available: true };
  }

  /**
   * 按会话粘性 + 原有顺序评估候选列表。粘性目标仍可用时排到最前，保证 prompt cache 命中；
   * 粘性目标不可用时自然落到下一个可用目标。
   */
  evaluateCandidates(candidates: TargetRef[], sessionKey?: string): CandidateEvaluation[] {
    const now = this.now();
    const results: CandidateEvaluation[] = candidates.map((target) => {
      const key = targetKey(target);
      const a = this.evaluate(target, now);
      return { target, key, available: a.available, reason: a.reason, until: a.until };
    });

    if (sessionKey && this.stickyEnabled && results.length > 1) {
      const entry = this.sticky.get(sessionKey);
      if (entry) {
        if (entry.expiresAt <= now) {
          this.sticky.delete(sessionKey);
        } else {
          const index = results.findIndex((r) => r.key === entry.targetKey);
          if (index > 0 && results[index]!.available) {
            const [hit] = results.splice(index, 1);
            hit!.sticky = true;
            results.unshift(hit!);
          } else if (index === 0) {
            results[0]!.sticky = true;
          }
        }
      }
    }

    return results;
  }

  recordSuccess(
    target: TargetRef,
    info: { usageTokens?: number; quotaUnits?: number; sessionKey?: string } = {},
  ): TargetRuntimeState {
    const now = this.now();
    const state = this.ensureState(target);
    state.cooldownUntil = null;
    state.cooldownReason = null;
    state.failureCount = 0;
    state.transientFailures = 0;
    state.credentialInvalid = false;
    state.credentialInvalidAt = null;
    state.lastError = null;
    state.lastSuccessAt = now;
    state.lastUsedAt = now;

    const quota = this.ensureQuota(state, target.quota, now);
    if (quota && (info.usageTokens !== undefined || info.quotaUnits !== undefined)) {
      this.rollQuotaWindow(quota, now);
      const delta = info.quotaUnits ?? info.usageTokens ?? 0;
      if (delta > 0 && Number.isFinite(delta)) {
        quota.used += delta;
      }
      if (quota.limit !== null && quota.used >= quota.limit * quota.softLimitRatio) {
        quota.exhausted = true;
      }
      quota.updatedAt = now;
    }

    if (info.sessionKey && this.stickyEnabled) {
      this.pruneSticky(now);
      this.sticky.set(info.sessionKey, { targetKey: targetKey(target), expiresAt: now + this.stickyTtlMs });
    }
    return state;
  }

  recordFailure(target: TargetRef, info: FailureInfo): TargetRuntimeState {
    const now = this.now();
    const state = this.ensureState(target);
    const status = info.status ?? null;
    state.lastUsedAt = now;
    state.lastError = {
      status,
      message: info.message ? String(info.message).slice(0, 500) : null,
      at: now,
    };

    const messageText = `${info.message ?? ''} ${info.errorCode ?? ''}`;
    const quotaLike = status === 402 || (status !== 401 && status !== 403 && QUOTA_LIKE_RE.test(messageText));

    const transient = !quotaLike && (status === null || status >= 500);
    const policy = this.transientCooldown?.();
    state.transientFailures = transient && policy?.enabled !== false ? (state.transientFailures ?? 0) + 1 : 0;
    if (quotaLike) {
      state.failureCount += 1;
      const quota = this.ensureQuota(state, target.quota, now) ?? defaultQuota(now);
      if (!state.quota) state.quota = quota;
      this.rollQuotaWindow(quota, now);
      quota.exhausted = true;
      quota.source = 'observed';
      if (quota.resetAt === null || quota.resetAt <= now) {
        const scheduled = nextResetAt(normalizeResetPeriod(quota.resetPeriod), quota.resetTz, now);
        const retryAt = info.retryAfterMs && info.retryAfterMs > 0 ? now + info.retryAfterMs : null;
        quota.resetAt = scheduled ?? retryAt ?? now + this.quotaFallbackCooldownMs;
      }
      quota.updatedAt = now;
      state.cooldownUntil = quota.resetAt;
      state.cooldownReason = 'quota';
      return state;
    }

    if (status === 401 || status === 403) {
      state.credentialInvalid = true;
      state.credentialInvalidAt = now;
      state.cooldownUntil = null;
      state.cooldownReason = 'auth';
      return state;
    }

    state.failureCount += 1;
    if (status === 429) {
      const requested = info.retryAfterMs && info.retryAfterMs > 0 ? info.retryAfterMs : this.rateLimitCooldownMs;
      const cooldown = Math.min(Math.max(requested, 1000), this.maxRateLimitCooldownMs);
      state.cooldownUntil = now + cooldown;
      state.cooldownReason = 'rate_limit';
    } else if (status === 404) {
      state.cooldownUntil = now + this.notFoundCooldownMs;
      state.cooldownReason = 'not_found';
    } else if (state.transientFailures >= 3 && (state.cooldownReason === null || state.cooldownReason === 'network' || state.cooldownReason === 'server_error')) {
      const base = policy ? policy.serverSeconds * 1000 : this.serverErrorCooldownMs;
      const network = policy ? policy.networkSeconds * 1000 : this.networkCooldownMs;
      const backoff = Math.min(base * 2 ** Math.min(state.transientFailures - 3, 3), 300_000);
      state.cooldownUntil = now + (status === null ? network : backoff);
      state.cooldownReason = status === null ? 'network' : 'server_error';
    }
    return state;
  }

  /** 手动解除冷却 / 凭据失效 / 额度耗尽（可同时清零已用额度）。 */
  reset(key: string, options: { clearQuotaUsed?: boolean; recomputeQuota?: boolean } = {}): void {
    const state = this.states[key];
    if (!state) return;
    const now = this.now();
    state.cooldownUntil = null;
    state.cooldownReason = null;
    state.credentialInvalid = false;
    state.credentialInvalidAt = null;
    state.failureCount = 0;
    state.transientFailures = 0;
    state.lastError = null;
    if (state.quota) {
      if (options.clearQuotaUsed) {
        state.quota.used = 0;
        state.quota.source = 'observed';
      }
      if (options.recomputeQuota || options.clearQuotaUsed) {
        state.quota.windowStartedAt = now;
        state.quota.resetAt = nextResetAt(normalizeResetPeriod(state.quota.resetPeriod), state.quota.resetTz, now);
      }
      state.quota.exhausted = false;
      state.quota.updatedAt = now;
    }
    for (const [session, entry] of this.sticky) {
      if (entry.targetKey === key) this.sticky.delete(session);
    }
  }

  resetAll(): void {
    for (const key of Object.keys(this.states)) {
      this.reset(key);
    }
    this.sticky.clear();
  }

  /** 手动调整某个目标的额度账本（桌面端「模型路由」页可改）。 */
  setQuota(
    target: TargetRef,
    patch: {
      limit?: number | null;
      used?: number;
      resetPeriod?: ResetPeriod | string;
      resetTz?: string;
      softLimitRatio?: number;
      exhausted?: boolean;
    },
  ): TargetRuntimeState {
    const now = this.now();
    const state = this.ensureState(target);
    this.ensureQuota(state, target.quota, now);
    const q = state.quota ?? defaultQuota(now);
    state.quota = q;
    if (patch.limit !== undefined) q.limit = patch.limit;
    if (patch.used !== undefined && Number.isFinite(patch.used)) q.used = Math.max(0, patch.used);
    if (patch.resetPeriod !== undefined) q.resetPeriod = normalizeResetPeriod(patch.resetPeriod);
    if (patch.resetTz !== undefined) q.resetTz = patch.resetTz || 'UTC';
    if (patch.softLimitRatio !== undefined) q.softLimitRatio = Math.min(1, Math.max(0.1, patch.softLimitRatio));
    q.source = 'observed';
    q.windowStartedAt = now;
    q.resetAt = nextResetAt(normalizeResetPeriod(q.resetPeriod), q.resetTz, now);
    if (patch.exhausted !== undefined) {
      q.exhausted = patch.exhausted;
    } else {
      q.exhausted = q.limit !== null && q.used >= q.limit * q.softLimitRatio;
    }
    if (q.exhausted) {
      state.cooldownUntil = q.resetAt;
      state.cooldownReason = 'quota';
    } else if (state.cooldownReason === 'quota') {
      state.cooldownUntil = null;
      state.cooldownReason = null;
    }
    q.updatedAt = now;
    return state;
  }

  clearSticky(sessionKey?: string): void {
    if (sessionKey) this.sticky.delete(sessionKey);
    else this.sticky.clear();
  }

  private clearDisabledCooldown(state: TargetRuntimeState): void {
    if (this.transientCooldown?.()?.enabled !== false) return;
    state.transientFailures = 0;
    if (state.cooldownReason === 'network' || state.cooldownReason === 'server_error') {
      state.cooldownReason = null;
      state.cooldownUntil = null;
    }
  }

  snapshotState(): RuntimeStateMap {
    const copy: RuntimeStateMap = {};
    for (const [key, state] of Object.entries(this.states)) {
      this.clearDisabledCooldown(state);
      copy[key] = {
        ...state,
        quota: state.quota ? { ...state.quota } : null,
        lastError: state.lastError ? { ...state.lastError } : null,
      };
    }
    return copy;
  }

  hydrate(stateMap: RuntimeStateMap | null | undefined): void {
    if (!stateMap) return;
    const next: RuntimeStateMap = {};
    for (const [key, state] of Object.entries(stateMap)) {
      if (!state || typeof state !== 'object') continue;
      next[key] = {
        ...state,
        key: state.key ?? key,
        cooldownUntil: state.cooldownUntil ?? null,
        cooldownReason: state.cooldownReason ?? null,
        failureCount: state.failureCount ?? 0,
        credentialInvalid: state.credentialInvalid ?? false,
        credentialInvalidAt: state.credentialInvalidAt ?? null,
        quota: state.quota ? { ...defaultQuota(0), ...state.quota } : null,
        lastError: state.lastError ?? null,
        lastUsedAt: state.lastUsedAt ?? null,
        lastSuccessAt: state.lastSuccessAt ?? null,
      };
    }
    this.states = next;
  }

  private pruneSticky(now: number): void {
    if (this.sticky.size < 500) return;
    for (const [session, entry] of this.sticky) {
      if (entry.expiresAt <= now) this.sticky.delete(session);
    }
  }
}
