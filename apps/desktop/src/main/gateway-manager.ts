import crypto from 'node:crypto';
import path from 'node:path';
import { utilityProcess, type UtilityProcess } from 'electron';
import {
  resolveCandidates,
  type GatewayRuntimeSnapshot,
  type GatewayStatus,
  type ProviderConfig,
  type RoutingMode,
  type RuntimeStateMap,
  type TargetRuntimeState,
} from '@freetoken/core';
import type { GatewayConfigSnapshot, GatewayOutboundEvent } from '@freetoken/gateway';
import type {
  GatewayEventPayload,
  GatewayLogEntry,
  ProbeResult,
  RoutingPreview as SharedRoutingPreview,
  RoutingPreviewCandidate,
} from '@shared/api';
import type { AppDatabase } from './db';
import type { ProviderService } from './providers';
import type { SettingsService } from './settings';
import type { UsageService } from './usage-service';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

type GatewayMessage =
  | { type: 'ready'; host: string; port: number; startedAt: number }
  | { type: 'fatal'; message: string }
  | { type: 'gateway-event'; event: GatewayOutboundEvent }
  | { type: 'reply'; requestId: string; ok: boolean; data?: unknown; error?: string };

export interface GatewayManagerOptions {
  db: AppDatabase;
  settings: SettingsService;
  providers: ProviderService;
  usage: UsageService;
  onEvent: (payload: GatewayEventPayload) => void;
  onUsageChanged?: () => void;
  gatewayEntryPath?: string;
}

const MAX_LOGS = 300;

export class GatewayManager {
  private child: UtilityProcess | null = null;
  private starting = false;
  private intentionalStop = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private restartAttempts = 0;
  private status: GatewayStatus;
  private cachedState: GatewayRuntimeSnapshot;
  private logs: GatewayLogEntry[] = [];
  private pending = new Map<string, PendingRequest>();
  private readonly gatewayEntryPath: string;

  constructor(private readonly opts: GatewayManagerOptions) {
    const settings = opts.settings.get();
    this.status = {
      running: false,
      host: '127.0.0.1',
      port: settings.gatewayPort,
      token: settings.gatewayToken,
      mode: settings.mode,
      startedAt: null,
      lastError: null,
    };
    this.gatewayEntryPath = opts.gatewayEntryPath ?? path.join(__dirname, 'gateway.js');
    const states = this.loadRuntimeStates();
    this.cachedState = {
      updatedAt: Date.now(),
      mode: settings.mode,
      targetCount: 0,
      targets: Object.values(states),
      freeExhausted: false,
    };
  }

  getStatus(): GatewayStatus {
    return { ...this.status };
  }

  async getState(): Promise<GatewayRuntimeSnapshot> {
    if (this.child && this.status.running) return this.request<GatewayRuntimeSnapshot>({ type: 'snapshot' }).catch(() => this.cachedState);
    return this.cachedState;
  }

  getLogs(): GatewayLogEntry[] {
    return [...this.logs];
  }

  private emit(payload: GatewayEventPayload): void {
    try {
      this.opts.onEvent(payload);
    } catch {
      // 窗口可能已销毁
    }
  }

  private emitStatus(): void {
    this.emit({ type: 'status', status: this.getStatus() });
  }

  addLog(level: GatewayLogEntry['level'], message: string, source: GatewayLogEntry['source'] = 'main', broadcast = true): void {
    const text = message.trim();
    if (!text) return;
    const entry: GatewayLogEntry = { at: Date.now(), level, message: text.slice(0, 2000), source };
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
    if (broadcast) this.emit({ type: 'log', entry });
  }

  private loadRuntimeStates(): RuntimeStateMap {
    const map: RuntimeStateMap = {};
    try {
      const rows = this.opts.db.all<{ data: string }>('SELECT data FROM runtime_states');
      for (const row of rows) {
        const state = JSON.parse(row.data) as TargetRuntimeState;
        if (state && typeof state.key === 'string') map[state.key] = state;
      }
    } catch {
      // 忽略损坏的缓存
    }
    return map;
  }

  private persistState(snapshot: GatewayRuntimeSnapshot): void {
    try {
      this.opts.db.transaction(() => {
        this.opts.db.run('DELETE FROM runtime_states');
        for (const t of snapshot.targets) {
          this.opts.db.run('INSERT OR REPLACE INTO runtime_states (key, data, updated_at) VALUES (?, ?, ?)', [
            t.key,
            JSON.stringify(t),
            snapshot.updatedAt,
          ]);
        }
      });
    } catch {
      // 持久化失败不影响网关运行
    }
  }

  private buildConfig(): GatewayConfigSnapshot {
    const settings = this.opts.settings.get();
    return {
      ...this.opts.providers.gatewaySnapshot(settings.mode),
      transientCooldown: {
        enabled: settings.transientCooldownEnabled,
        networkSeconds: settings.networkCooldownSeconds,
        serverSeconds: settings.serverCooldownSeconds,
      },
    };
  }

  start(): void {
    if (this.child || this.starting) return;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.intentionalStop = false;
    this.starting = true;
    const settings = this.opts.settings.get();
    this.status = {
      ...this.status,
      port: settings.gatewayPort,
      token: settings.gatewayToken,
      mode: settings.mode,
      lastError: null,
    };

    let child: UtilityProcess;
    try {
      child = utilityProcess.fork(this.gatewayEntryPath, [], {
        serviceName: 'Ftoken Gateway',
        stdio: 'pipe',
        env: { ...process.env },
      });
    } catch (err) {
      this.starting = false;
      this.status.running = false;
      this.status.lastError = `无法启动本地网关进程：${err instanceof Error ? err.message : String(err)}`;
      this.addLog('error', this.status.lastError);
      this.emitStatus();
      this.scheduleRestart();
      return;
    }
    this.child = child;

    child.stdout?.on('data', (chunk: Buffer) => {
      this.addLog('info', chunk.toString('utf8'), 'gateway', false);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      this.addLog('warn', chunk.toString('utf8'), 'gateway', false);
    });

    child.on('spawn', () => {
      this.starting = false;
      const config = this.buildConfig();
      child.postMessage({
        type: 'init',
        token: settings.gatewayToken,
        host: '127.0.0.1',
        port: settings.gatewayPort,
        config,
        runtimeStates: this.loadRuntimeStates(),
      });
    });

    child.on('message', (message: unknown) => {
      this.handleMessage(message as GatewayMessage);
    });

    child.on('exit', (code: number) => {
      this.handleExit(code);
    });
  }

  private handleMessage(msg: GatewayMessage): void {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'ready': {
        this.status = {
          ...this.status,
          running: true,
          host: msg.host,
          port: msg.port,
          startedAt: msg.startedAt,
          lastError: null,
        };
        this.restartAttempts = 0;
        this.addLog('info', `本地网关已启动：http://${msg.host}:${msg.port}/v1`, 'gateway');
        this.emitStatus();
        this.emit({ type: 'state', snapshot: this.cachedState });
        break;
      }
      case 'fatal': {
        this.status.lastError = msg.message;
        this.addLog('error', msg.message, 'gateway');
        this.emitStatus();
        break;
      }
      case 'reply': {
        const pending = this.pending.get(msg.requestId);
        if (!pending) return;
        this.pending.delete(msg.requestId);
        clearTimeout(pending.timer);
        if (msg.ok) pending.resolve(msg.data);
        else pending.reject(new Error(msg.error || '网关请求失败'));
        break;
      }
      case 'gateway-event': {
        this.handleGatewayEvent(msg.event);
        break;
      }
      default:
        break;
    }
  }

  private handleGatewayEvent(event: GatewayOutboundEvent): void {
    switch (event.type) {
      case 'ready':
        break;
      case 'usage': {
        try {
          this.opts.usage.insert(event.record);
        } catch (err) {
          this.addLog('error', `保存用量记录失败：${err instanceof Error ? err.message : String(err)}`, 'main');
        }
        this.emit({ type: 'usage', record: event.record });
        try {
          this.opts.onUsageChanged?.();
        } catch {
          // ignore
        }
        break;
      }
      case 'state': {
        this.cachedState = event.snapshot;
        this.persistState(event.snapshot);
        this.emit({ type: 'state', snapshot: event.snapshot });
        break;
      }
      case 'log': {
        this.addLog(event.level, event.message, 'gateway');
        break;
      }
      case 'config-applied': {
        this.status.mode = event.mode;
        this.addLog('info', `路由配置已更新：模式=${event.mode === 'free' ? '免费' : '普通'}，供应商 ${event.providers} 个，自定义别名 ${event.aliases} 个`, 'gateway', false);
        this.emitStatus();
        break;
      }
      default:
        break;
    }
  }

  private handleExit(code: number): void {
    this.child = null;
    this.starting = false;
    const wasRunning = this.status.running;
    this.status.running = false;
    this.status.startedAt = null;
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('本地网关进程已退出'));
    }
    this.pending.clear();
    if (this.intentionalStop) {
      this.emitStatus();
      return;
    }
    if (wasRunning || code !== 0) {
      this.addLog('error', `本地网关进程意外退出（code=${code}），准备自动重启`, 'main');
    }
    this.emitStatus();
    this.scheduleRestart();
  }

  private scheduleRestart(): void {
    if (this.intentionalStop || this.restartTimer) return;
    if (this.restartAttempts >= 5) {
      this.status.lastError = this.status.lastError ?? '本地网关多次启动失败，请检查端口是否被占用后手动重启';
      this.emitStatus();
      return;
    }
    const delay = Math.min(8000, 600 * 2 ** this.restartAttempts);
    this.restartAttempts += 1;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.start();
    }, delay);
    this.restartTimer.unref?.();
  }

  applyConfig(): void {
    const config = this.buildConfig();
    this.status.mode = config.mode;
    if (this.child) {
      try {
        this.child.postMessage({ type: 'configure', config });
      } catch (err) {
        this.addLog('error', `下发网关配置失败：${err instanceof Error ? err.message : String(err)}`, 'main');
      }
    }
    this.emitStatus();
  }

  setMode(mode: RoutingMode): GatewayStatus {
    this.opts.settings.update({ mode });
    this.applyConfig();
    return this.getStatus();
  }

  private request<T>(payload: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
    if (!this.child) return Promise.reject(new Error('本地网关未运行'));
    const requestId = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('本地网关响应超时'));
      }, timeoutMs);
      this.pending.set(requestId, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      try {
        this.child!.postMessage({ ...payload, requestId });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async preview(model: string, mode?: RoutingMode): Promise<SharedRoutingPreview> {
    if (this.child && this.status.running) {
      return this.request<SharedRoutingPreview>({ type: 'preview', model, mode });
    }
    // 网关未就绪时退化为纯函数预览（不包含冷却/额度信息）
    const config = this.buildConfig();
    const res = resolveCandidates({
      requestedModel: model,
      providers: config.providers,
      mode: mode ?? config.mode,
      customAliases: config.customAliases,
      routeOrders: config.routeOrders,
    });
    let selected = false;
    const candidates: RoutingPreviewCandidate[] = res.candidates.map((t) => {
      const pick = !selected && t.protocol === 'openai';
      if (pick) selected = true;
      return {
        key: `${t.providerId}:${t.modelId}`,
        providerId: t.providerId,
        providerName: t.providerName,
        modelId: t.modelId,
        isFree: t.isFree,
        tags: t.tags,
        available: true,
        selected: pick,
        protocol: t.protocol,
      };
    });
    const preview: SharedRoutingPreview = {
      requestedModel: res.requestedModel,
      canonicalModel: res.canonicalModel,
      kind: res.kind,
      effectiveMode: res.effectiveMode,
      customOrder: res.customOrder === true,
      ...(res.error ? { error: res.error } : {}),
      candidates,
    };
    return preview;
  }

  async probe(providerId: string, modelId: string): Promise<ProbeResult> {
    const provider = this.opts.providers.get(providerId, true);
    if (!provider) throw new Error('供应商不存在');
    if (!provider.apiKey) throw new Error('该供应商尚未保存 API Key');
    if (!provider.enabled) throw new Error('该供应商已停用，请先启用再测试');
    if (!this.child || !this.status.running) throw new Error('本地网关未运行，无法测试连接');
    let result: ProbeResult;
    try {
      result = await this.request<ProbeResult>(
        { type: 'probe', provider: sanitizeProviderForGateway(provider), modelId },
        60_000,
      );
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : String(err), { cause: err });
    }
    if (result.ok) {
      this.addLog('info', `测试连接成功：${provider.name} / ${modelId}（${result.latencyMs}ms）`, 'main');
    } else {
      this.addLog('warn', `测试连接失败：${provider.name} / ${modelId} — ${result.message}`, 'main');
    }
    return { ...result, modelId };
  }

  async resetTarget(key: string, options: { clearQuotaUsed?: boolean; recomputeQuota?: boolean } = {}): Promise<GatewayRuntimeSnapshot> {
    const snapshot = await this.request<GatewayRuntimeSnapshot>({ type: 'reset-target', key, options });
    this.cachedState = snapshot;
    this.emit({ type: 'state', snapshot });
    return snapshot;
  }

  async resetAll(): Promise<GatewayRuntimeSnapshot> {
    const snapshot = await this.request<GatewayRuntimeSnapshot>({ type: 'reset-all' });
    this.cachedState = snapshot;
    this.emit({ type: 'state', snapshot });
    return snapshot;
  }

  async setQuota(input: {
    providerId: string;
    modelId: string;
    limit?: number | null;
    used?: number;
    resetPeriod?: string;
    resetTz?: string;
    softLimitRatio?: number;
    exhausted?: boolean;
  }): Promise<GatewayRuntimeSnapshot> {
    const { providerId, modelId, ...patch } = input;
    const snapshot = await this.request<GatewayRuntimeSnapshot>({ type: 'set-quota', providerId, modelId, patch });
    this.cachedState = snapshot;
    this.emit({ type: 'state', snapshot });
    return snapshot;
  }

  async restart(): Promise<GatewayStatus> {
    await this.stopProcess();
    this.restartAttempts = 0;
    this.status.lastError = null;
    this.start();
    return this.getStatus();
  }

  private async stopProcess(): Promise<void> {
    this.intentionalStop = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    if (!child) {
      this.status.running = false;
      this.emitStatus();
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      child.once('exit', done);
      try {
        child.postMessage({ type: 'shutdown' });
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        setTimeout(done, 200);
      }, 700).unref?.();
    });
    this.child = null;
    this.status.running = false;
    this.status.startedAt = null;
    this.emitStatus();
  }

  async stop(): Promise<void> {
    await this.stopProcess();
  }

  /** 应用退出时同步触发，不等待完整关闭流程。 */
  shutdownNow(): void {
    this.intentionalStop = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    const child = this.child;
    if (child) {
      try {
        child.postMessage({ type: 'shutdown' });
      } catch {
        // ignore
      }
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
    this.child = null;
  }
}

function sanitizeProviderForGateway(provider: ProviderConfig): ProviderConfig {
  const { hasApiKey: _h, apiKeyLast4: _l, ...rest } = provider;
  return rest;
}
