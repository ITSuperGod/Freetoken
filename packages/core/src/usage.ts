import type { RoutingMode } from './providers/types';

export interface UsageRecord {
  id: string;
  /** epoch ms */
  timestamp: number;
  /** 客户端请求的 model 原文 */
  requestedModel: string;
  /** 规范化后的虚拟/直通模型 ID */
  canonicalModel: string;
  mode: RoutingMode;
  endpoint: string;
  providerId: string;
  providerName: string;
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  cost: number | null;
  currency: string;
  latencyMs: number;
  stream: boolean;
  attempts: number;
  status: 'ok' | 'error';
  errorCode?: string;
  /** usage 是否由本地估算（上游未返回 usage） */
  estimated?: boolean;
  sessionKey?: string;
}

export interface UsageSummary {
  totalRequests: number;
  successRequests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  costCny: number;
  costUsd: number;
  costOther: number;
  /** 成功请求的平均耗时（毫秒） */
  avgLatencyMs: number;
  streamRequests: number;
  freeRequests: number;
  freeTokens: number;
}

export type CooldownReason = 'rate_limit' | 'quota' | 'server_error' | 'network' | 'not_found' | 'auth';

export interface QuotaState {
  limit: number | null;
  used: number;
  unit: string;
  resetPeriod: string;
  resetTz: string;
  windowStartedAt: number | null;
  resetAt: number | null;
  source: 'docs' | 'api' | 'observed';
  softLimitRatio: number;
  exhausted: boolean;
  updatedAt: number;
}

export interface TargetRuntimeState {
  key: string;
  providerId: string;
  providerName?: string;
  modelId: string;
  cooldownUntil: number | null;
  cooldownReason: CooldownReason | null;
  failureCount: number;
  transientFailures?: number;
  credentialInvalid: boolean;
  credentialInvalidAt: number | null;
  quota: QuotaState | null;
  lastError: { status?: number | null; message?: string | null; at: number } | null;
  lastUsedAt: number | null;
  lastSuccessAt: number | null;
}

export type RuntimeStateMap = Record<string, TargetRuntimeState>;

export interface GatewayRuntimeSnapshot {
  protection?: Array<{
    providerIds: string[];
    active: number;
    queued: number;
    rpm: number;
    tpm: number;
    concurrency: number;
    rpmLimit?: number;
    tpmLimit?: number;
    waitSeconds: number;
    reason: string;
  }>;
  updatedAt: number;
  mode: RoutingMode;
  targetCount: number;
  targets: TargetRuntimeState[];
  freeExhausted: boolean;
}

export interface GatewayStatus {
  running: boolean;
  host: string;
  port: number;
  token: string;
  mode: RoutingMode;
  startedAt: number | null;
  lastError: string | null;
}

export interface ParsedUsageTotals {
  [key: string]: unknown;
}
