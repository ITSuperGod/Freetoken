import type {
  AnalyzeResponse,
  Candidate,
  ClaimPlaybook,
  ClientId,
  CustomAlias,
  GatewayRuntimeSnapshot,
  GatewayStatus,
  IntelEvent,
  IntelSnapshot,
  Offer,
  ProviderConfig,
  RoutingMode,
  UsageRecord,
  UsageSummary,
} from '@freetoken/core';

export type { ClaimPlaybook, ClientId, CustomAlias, GatewayRuntimeSnapshot, GatewayStatus, Offer, ProviderConfig, RoutingMode, UsageRecord };

export interface AppInfo {
  version: string;
  name: string;
  platform: string;
  userDataDir: string;
  dbPath: string;
  isPackaged: boolean;
}

export interface AppSettings {
  /** 情报后端地址，如 https://freetoken.example.com 或 http://localhost:8000 */
  baseUrl: string;
  /** 后端写接口 X-Api-Key（服务端 INTEL_API_KEY），留空表示服务端未开启鉴权 */
  intelApiKey: string;
  /** 本地网关 Token（ft-local-xxx），给 OpenCode/Claude Code/Codex 使用 */
  gatewayToken: string;
  mode: RoutingMode;
  gatewayPort: number;
  syncIntervalMinutes: number;
  autoStartGateway: boolean;
}

export interface IntelState {
  snapshot: IntelSnapshot | null;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  syncing: boolean;
  error: string | null;
  events: IntelEvent[];
  cursor: number;
  source: 'remote' | 'bundled' | 'cache' | null;
}

export interface ProviderSaveInput extends Omit<ProviderConfig, 'apiKey'> {
  /**
   * undefined / '' 表示保留已保存的密钥（新建供应商时必须提供）；
   * null 表示清除密钥。
   */
  apiKey?: string | null;
}

export interface ProbeResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  message: string;
  modelId?: string;
}

export interface RoutingPreviewCandidate {
  key: string;
  providerId: string;
  providerName: string;
  modelId: string;
  isFree: boolean;
  tags: string[];
  available: boolean;
  reason?: string;
  until?: number | null;
  selected: boolean;
  sticky?: boolean;
  protocol: string;
}

export interface RoutingPreview {
  requestedModel: string;
  canonicalModel: string;
  kind: string;
  effectiveMode: RoutingMode;
  error?: { code: string; message: string };
  candidates: RoutingPreviewCandidate[];
}

export interface GatewayLogEntry {
  at: number;
  level: 'info' | 'warn' | 'error';
  message: string;
  source: 'main' | 'gateway';
}

export type UsageRange = '24h' | '7d' | '30d' | 'all';

export interface UsageBucket {
  key: string;
  label: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  costCny: number;
  costUsd: number;
  costOther: number;
  requests: number;
  successes: number;
}

export interface UsageBreakdownRow {
  key: string;
  name: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costCny: number;
  costUsd: number;
}

export interface UsageAnalytics {
  range: UsageRange;
  from: number | null;
  to: number;
  buckets: UsageBucket[];
  byProvider: UsageBreakdownRow[];
  byModel: UsageBreakdownRow[];
  byMode: UsageBreakdownRow[];
  summary: UsageSummary;
  recent: UsageRecord[];
}

export interface ClientConfigStatus {
  id: ClientId;
  name: string;
  configHint: string;
  description: string;
  path: string;
  dirExists: boolean;
  exists: boolean;
  applied: boolean;
  appliedAt: number | null;
  supportsApply: boolean;
  gatewaySupport: 'full' | 'full-chat' | 'direct-v1';
  note?: string;
}

export interface ClientPreview {
  id: ClientId;
  path: string;
  exists: boolean;
  before: string;
  after: string;
  changed: boolean;
  supportsApply: boolean;
  error?: string;
}

export interface ClientApplyResult {
  id: ClientId;
  path: string;
  changed: boolean;
  backupPath: string | null;
  after: string;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ClaimSessionStatus = 'idle' | 'ready' | 'running' | 'waiting_human' | 'finished' | 'error';

export interface ClaimExtractedValue {
  label: string;
  value: string;
}

export interface ClaimSessionInfo {
  id: string;
  offerId: number | null;
  providerSlug: string | null;
  title: string;
  startUrl: string;
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  status: ClaimSessionStatus;
  playbookName: string | null;
  currentStep: number | null;
  totalSteps: number;
  humanMessage: string | null;
  vars: Record<string, string>;
  extracted: ClaimExtractedValue[];
  error: string | null;
  logs: Array<{ at: number; level: 'info' | 'warn' | 'error'; message: string }>;
}

export interface ClaimStepEvent {
  index: number;
  action: string;
  status: 'running' | 'ok' | 'error' | 'waiting_human';
  message?: string;
}

export interface ClaimStateEvent {
  type: 'state';
  session: ClaimSessionInfo | null;
  step?: ClaimStepEvent;
}

export interface ClaimStartInput {
  offerId: number | null;
  providerSlug: string;
  title: string;
  startUrl: string;
  /** null/undefined 表示只打开平台页面供用户手动登录/领取 */
  playbook?: ClaimPlaybook | null;
  partitionKey?: string;
}

export interface ClaimReportInput {
  offerId: number | null;
  providerId?: number | null;
  platform: string;
  kind: 'claim' | 'probe';
  ok: boolean;
  errorCode?: string | null;
  note?: string | null;
  meta?: Record<string, unknown>;
}

export interface ClaimLogEntry {
  id: number;
  offerId: number | null;
  platform: string;
  ok: boolean;
  errorCode: string | null;
  note: string | null;
  createdAt: number;
}

export interface AnalyzeInput {
  url: string;
  note?: string;
}

export interface IntelReportResult {
  id: number;
  localOnly?: boolean;
  message?: string;
}

export type GatewayEventPayload =
  | { type: 'status'; status: GatewayStatus }
  | { type: 'usage'; record: UsageRecord }
  | { type: 'state'; snapshot: GatewayRuntimeSnapshot }
  | { type: 'log'; entry: GatewayLogEntry };

export type IntelUpdatePayload = { type: 'state'; state: IntelState };

export interface FreetokenAPI {
  app: {
    info(): Promise<AppInfo>;
    openExternal(url: string): Promise<void>;
    showItemInFolder(path: string): Promise<void>;
  };
  settings: {
    get(): Promise<AppSettings>;
    update(patch: Partial<AppSettings>): Promise<AppSettings>;
  };
  intel: {
    state(): Promise<IntelState>;
    syncNow(force?: boolean): Promise<IntelState>;
    analyze(input: AnalyzeInput): Promise<AnalyzeResponse>;
    submission(id: number): Promise<AnalyzeResponse>;
    report(input: ClaimReportInput): Promise<IntelReportResult>;
  };
  providers: {
    list(): Promise<ProviderConfig[]>;
    save(input: ProviderSaveInput): Promise<ProviderConfig[]>;
    remove(id: string): Promise<ProviderConfig[]>;
    reorder(ids: string[]): Promise<ProviderConfig[]>;
    probe(input: { providerId: string; modelId: string }): Promise<ProbeResult>;
  };
  aliases: {
    list(): Promise<CustomAlias[]>;
    save(input: CustomAlias): Promise<CustomAlias[]>;
    remove(id: string): Promise<CustomAlias[]>;
  };
  gateway: {
    status(): Promise<GatewayStatus>;
    runtime(): Promise<GatewayRuntimeSnapshot>;
    logs(): Promise<GatewayLogEntry[]>;
    setMode(mode: RoutingMode): Promise<GatewayStatus>;
    resetTarget(key: string, options?: { clearQuotaUsed?: boolean; recomputeQuota?: boolean }): Promise<GatewayRuntimeSnapshot>;
    resetAll(): Promise<GatewayRuntimeSnapshot>;
    setQuota(input: {
      providerId: string;
      modelId: string;
      limit?: number | null;
      used?: number;
      resetPeriod?: string;
      resetTz?: string;
      softLimitRatio?: number;
      exhausted?: boolean;
    }): Promise<GatewayRuntimeSnapshot>;
    preview(input: { model: string; mode?: RoutingMode }): Promise<RoutingPreview>;
    restart(): Promise<GatewayStatus>;
  };
  usage: {
    query(range: UsageRange): Promise<UsageAnalytics>;
    clear(): Promise<void>;
  };
  clients: {
    list(): Promise<ClientConfigStatus[]>;
    preview(clientId: ClientId, options?: { setDefaultModel?: boolean }): Promise<ClientPreview>;
    apply(clientId: ClientId, options?: { setDefaultModel?: boolean }): Promise<ClientApplyResult>;
    remove(clientId: ClientId): Promise<ClientApplyResult>;
  };
  claim: {
    session(): Promise<ClaimSessionInfo | null>;
    start(input: ClaimStartInput, bounds: Rect): Promise<ClaimSessionInfo>;
    setBounds(rect: Rect): Promise<void>;
    navigate(action: 'back' | 'forward' | 'reload' | 'stop' | 'home'): Promise<void>;
    continue(input?: { value?: string }): Promise<void>;
    stop(): Promise<void>;
    runPlaybook(input: { playbook: ClaimPlaybook; variables?: Record<string, string> }): Promise<void>;
    logs(limit?: number): Promise<ClaimLogEntry[]>;
  };
  events: {
    on(channel: 'gateway:event' | 'intel:update' | 'claim:event' | 'usage:changed', cb: (payload: unknown) => void): () => void;
  };
}

export type { AnalyzeResponse, Candidate, IntelSnapshot };
