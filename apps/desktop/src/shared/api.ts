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
  transientCooldownEnabled: boolean;
  networkCooldownSeconds: number;
  serverCooldownSeconds: number;
  /** 本地网关 Token（ft-local-xxx），给 OpenCode/Claude Code/Codex 使用 */
  gatewayToken: string;
  mode: RoutingMode;
  gatewayPort: number;
  syncIntervalMinutes: number;
  autoStartGateway: boolean;
  /** 启动时及定时从 GitHub Releases 检查新版本并弹窗提示 */
  autoCheckUpdate: boolean;
}

export interface UpdateAsset {
  name: string;
  size: number;
  downloadUrl: string;
  /** GitHub Release 提供的资源摘要（如 sha256:...），用于校验下载的安装包 */
  digest?: string | null;
}

export interface UpdateReleaseInfo {
  tagName: string;
  version: string;
  name: string;
  body: string;
  htmlUrl: string;
  publishedAt: string | null;
  prerelease: boolean;
  assets: UpdateAsset[];
  recommendedAsset: UpdateAsset | null;
  /** 文件级差异更新清单资源（Ftoken-app-<version>.json），旧 Release 可能没有 */
  deltaManifestAsset?: UpdateAsset | null;
  /** 文件级差异更新文件包资源（Ftoken-app-<version>.bin.gz），旧 Release 可能没有 */
  deltaBundleAsset?: UpdateAsset | null;
  /** 优先使用匹配当前平台的安装包下载地址，没有时回退到 Release 页面 */
  downloadUrl: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  latest: UpdateReleaseInfo | null;
  recentReleases: UpdateReleaseInfo[];
  checkedAt: number;
  cached: boolean;
  error: string | null;
  releasesUrl: string;
}

export type UpdateDownloadPhase = 'idle' | 'preparing' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error';

/** 文件级差异更新或完整安装包更新 */
export type UpdateDownloadMode = 'delta' | 'installer';

/** 实际下载渠道：镜像加速站或 GitHub 直连 */
export type UpdateDownloadSource = 'mirror' | 'github';

/** 软件内热更新：差异文件 / 安装包下载、校验与安装进度 */
export interface UpdateDownloadState {
  phase: UpdateDownloadPhase;
  version: string | null;
  assetName: string | null;
  /** 本次更新采用的方式：仅替换变更文件（delta）或完整安装包（installer） */
  mode: UpdateDownloadMode | null;
  /** 差异更新中需要新增 / 替换的文件数 */
  changedFiles: number;
  /** 差异更新中需要删除的旧文件数 */
  removedFiles: number;
  /** 新版本应用文件总数 */
  totalFiles: number;
  /** 相比下载完整安装包节省的字节数 */
  savedBytes: number;
  /** 成功获取更新资源的渠道 */
  source: UpdateDownloadSource | null;
  receivedBytes: number;
  totalBytes: number;
  /** 0–100；总大小未知时为 null */
  percent: number | null;
  error: string | null;
  /** 下载完成后是否自动重启并安装 */
  autoInstall: boolean;
  /** 当前环境是否支持应用内下载并静默安装（安装版 Windows） */
  canInstall: boolean;
  updatedAt: number;
}

export type AppUpdateEventPayload =
  | { type: 'update'; result: UpdateCheckResult }
  | { type: 'download'; state: UpdateDownloadState };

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

/** 自动获取模型 ID 的结果（调用平台 /models 等接口） */
export interface ModelFetchResult {
  ok: boolean;
  models: string[];
  endpoint: string | null;
  status: number;
  message: string;
  authFailed: boolean;
}

export interface ProviderModelFetchInput {
  providerId?: string;
  slug?: string;
  baseUrl: string;
  protocol?: string;
  apiKey?: string;
  headers?: Record<string, string>;
}

export interface ProviderModelRefreshResult extends ModelFetchResult {
  provider: ProviderConfig | null;
  added: string[];
}

export interface PlatformModelFetchResult extends ModelFetchResult {
  record: PlatformKeyRecord;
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
  customOrder?: boolean;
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
  captured?: {
    platformSlug: string;
    label: string;
    keyLast4: string | null;
    /** 捕获后是否已自动导入供应商并同步本地网关 */
    imported?: boolean;
    providerName?: string | null;
    providerId?: string | null;
    /** 自动获取到的模型 ID 数量 */
    modelsFetched?: number;
    modelCount?: number;
  };
}

export interface ClaimStartInput {
  offerId: number | null;
  providerSlug: string;
  title: string;
  startUrl: string;
  /** null/undefined 表示只打开平台页面供用户手动登录/领取 */
  playbook?: ClaimPlaybook | null;
  partitionKey?: string;
  /** 用于登录后自动保存平台密钥并支持一键导入/余额查询 */
  platformName?: string;
  baseUrl?: string | null;
  protocol?: string;
  models?: string[];
  quota?: PlatformKeySaveInput['quota'];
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

export type PlatformKeyStatus = 'saved' | 'valid' | 'expired' | 'error' | 'unknown';

export interface PlatformQuotaInfo {
  checkedAt: number;
  source: 'remote' | 'local' | 'none';
  remaining: number | null;
  total: number | null;
  used: number | null;
  currency: string | null;
  unit: string | null;
  message: string | null;
}

export interface PlatformKeyRecord {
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
  hasKey: boolean;
  keyLast4: string | null;
  status: PlatformKeyStatus;
  statusMessage: string | null;
  lastCheckedAt: number | null;
  savedAt: number;
  updatedAt: number;
  quotaInfo: PlatformQuotaInfo | null;
}

export interface PlatformKeySaveInput {
  platformSlug: string;
  platformName?: string;
  offerId?: number | null;
  baseUrl?: string | null;
  protocol?: string;
  models?: string[];
  quota?: {
    value?: number | string | null;
    unit?: string | null;
    reset_period?: string | null;
    resetPeriod?: string | null;
    reset_tz?: string | null;
  } | null;
  apiKey: string;
}

export interface PlatformImportInput {
  platformSlug: string;
  platformName?: string;
  offerId?: number | null;
  baseUrl: string;
  protocol?: string;
  models?: string[];
  /** 是否在导入前自动调用平台接口获取模型 ID（默认 true） */
  autoFetchModels?: boolean;
  quota?: PlatformKeySaveInput['quota'];
  notes?: string | null;
  apiKey?: string;
}

export interface PlatformImportResult {
  record: PlatformKeyRecord;
  provider: ProviderConfig;
  created: boolean;
  apiKeyLast4: string;
  /** 导入前自动获取模型 ID 的结果（未尝试时为 null/undefined） */
  modelsFetched?: ModelFetchResult | null;
}

export interface CapturedCredential {
  providerSlug: string | null;
  label: string;
  value: string;
  url: string;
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

export type BenefitAction = { op: 'login' | 'register'; username: string; password: string } | { op: 'claim'; id: number } | { op: 'list' | 'logout' };
export interface BenefitItem {
  id: number;
  title: string;
  pool: string;
  amount: number;
  remaining: number | null;
  synced: number | null;
  expires: number;
  models: string[];
  kind: 'daily' | 'new' | 'once';
  status: 'available' | 'active' | 'pending' | 'revoking' | 'revoked';
}
export interface BenefitState { username: string; items: BenefitItem[] }
export interface FreetokenAPI {
  benefits(action: BenefitAction): Promise<BenefitState>;
  app: {
    info(): Promise<AppInfo>;
    updateState(): Promise<UpdateCheckResult | null>;
    checkUpdate(force?: boolean): Promise<UpdateCheckResult>;
    updateDownloadState(): Promise<UpdateDownloadState>;
    /** 开始应用内下载最新安装包，可选择下载完成后自动重启并安装 */
    startUpdateDownload(options?: { autoInstall?: boolean }): Promise<UpdateDownloadState>;
    cancelUpdateDownload(): Promise<UpdateDownloadState>;
    /** 安装已校验的更新并重启应用 */
    installUpdate(): Promise<UpdateDownloadState>;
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
    fetchModels(input: ProviderModelFetchInput): Promise<ModelFetchResult>;
    refreshModels(providerId: string): Promise<ProviderModelRefreshResult>;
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
    saveRouteOrder(input: { model: string; mode: RoutingMode; keys: string[] | null }): Promise<void>;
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
    restore(bounds: Rect): Promise<ClaimSessionInfo | null>;
    start(input: ClaimStartInput, bounds: Rect): Promise<ClaimSessionInfo>;
    setBounds(rect: Rect): Promise<void>;
    navigate(action: 'back' | 'forward' | 'reload' | 'stop' | 'home'): Promise<void>;
    goto(url: string): Promise<void>;
    scroll(direction: 'left' | 'right'): Promise<void>;
    continue(input?: { value?: string; all?: boolean }): Promise<void>;
    cancel(): Promise<void>;
    stop(): Promise<void>;
    runPlaybook(input: { playbook: ClaimPlaybook; variables?: Record<string, string> }): Promise<void>;
    logs(limit?: number): Promise<ClaimLogEntry[]>;
  };
  passkeys: {
    list(): Promise<PlatformKeyRecord[]>;
    get(platformSlug: string): Promise<PlatformKeyRecord | null>;
    save(input: PlatformKeySaveInput): Promise<PlatformKeyRecord>;
    importToProvider(input: PlatformImportInput): Promise<PlatformImportResult>;
    check(platformSlug: string): Promise<PlatformKeyRecord>;
    fetchModels(platformSlug: string): Promise<PlatformModelFetchResult>;
    remove(platformSlug: string): Promise<void>;
  };
  events: {
    on(
      channel: 'gateway:event' | 'intel:update' | 'claim:event' | 'usage:changed' | 'app:open-url' | 'app:update',
      cb: (payload: unknown) => void,
    ): () => void;
  };
}

export type { AnalyzeResponse, Candidate, IntelSnapshot };
