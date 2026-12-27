import { ipcMain, shell } from 'electron';
import type { CustomAlias } from '@freetoken/core';
import type {
  AppInfo,
  AppSettings,
  ClaimReportInput,
  ClaimStartInput,
  ClientId,
  ModelFetchResult,
  PlatformImportInput,
  PlatformKeySaveInput,
  ProviderModelFetchInput,
  ProviderSaveInput,
  Rect,
  UsageRange,
} from '@shared/api';
import { IPC } from '@shared/ipc';
import type { ClaimService } from './claim-service';
import type { ClientConfigService } from './client-configs';
import type { GatewayManager } from './gateway-manager';
import type { IntelService } from './intel-service';
import { fetchModelIds, mergeModelIds } from './model-catalog';
import { recommendedModelsForPlatform } from '../shared/claim-guides';
import type { PasskeyService } from './passkeys';
import type { ProviderService } from './providers';
import type { SettingsService } from './settings';
import type { UpdateService } from './update-service';
import type { UsageService } from './usage-service';

export interface IpcDeps {
  benefits: import('./benefits').BenefitService;
  appInfo: AppInfo;
  getWindow: () => Electron.BrowserWindow | null;
  settings: SettingsService;
  intel: IntelService;
  providers: ProviderService;
  passkeys: PasskeyService;
  gateway: GatewayManager;
  usage: UsageService;
  clients: ClientConfigService;
  claim: ClaimService;
  updates: UpdateService;
}

function num(v: unknown, name: string): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} 必须是数字`);
  return n;
}

export function registerIpc(deps: IpcDeps): void {
  const { settings, intel, providers, passkeys, gateway, usage, clients, claim, updates } = deps;

  const handle = (channel: string, fn: (...args: any[]) => unknown | Promise<unknown>): void => {
    ipcMain.handle(channel, async (_event, ...args) => fn(...args));
  };

  handle(IPC.appInfo, async () => deps.appInfo);
  ipcMain.handle(IPC.benefits, (event, action) => {
    if (event.sender !== deps.getWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('操作不可用');
    return deps.benefits.run(action);
  });
  handle(IPC.appUpdateState, async () => updates.getState());
  handle(IPC.appCheckUpdate, async (force: unknown) => updates.check(force === true));
  handle(IPC.appUpdateDownloadState, async () => updates.getDownloadState());
  handle(IPC.appStartUpdateDownload, async (options?: { autoInstall?: boolean }) =>
    updates.startDownload({ autoInstall: options?.autoInstall === true }),
  );
  handle(IPC.appCancelUpdateDownload, async () => updates.cancelDownload());
  handle(IPC.appInstallUpdate, async () => updates.install());
  handle(IPC.appOpenExternal, async (url: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('只能打开 http/https 链接');
    await shell.openExternal(url);
  });
  handle(IPC.appShowItem, async (filePath: unknown) => {
    if (typeof filePath === 'string' && filePath) shell.showItemInFolder(filePath);
  });

  // ---------- 设置 ----------
  handle(IPC.settingsGet, async () => settings.get());
  handle(IPC.settingsUpdate, async (patch: Partial<AppSettings>) => {
    const before = settings.get();
    const allowed: Array<keyof AppSettings> = [
      'gatewayToken',
      'transientCooldownEnabled', 'networkCooldownSeconds', 'serverCooldownSeconds',
      'mode',
      'gatewayPort',
      'syncIntervalMinutes',
      'autoStartGateway',
      'autoCheckUpdate',
    ];
    const clean: Partial<AppSettings> = {};
    for (const key of allowed) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== undefined) {
        (clean as Record<string, unknown>)[key] = patch[key];
      }
    }
    const after = settings.update(clean);
    if (before.transientCooldownEnabled !== after.transientCooldownEnabled ||
        before.networkCooldownSeconds !== after.networkCooldownSeconds ||
        before.serverCooldownSeconds !== after.serverCooldownSeconds) gateway.applyConfig();

    const needsRestart =
      after.gatewayPort !== before.gatewayPort || after.gatewayToken !== before.gatewayToken;
    if (needsRestart) {
      if (after.autoStartGateway) void gateway.restart();
    } else if (after.mode !== before.mode) {
      gateway.setMode(after.mode);
    }
    if (after.syncIntervalMinutes !== before.syncIntervalMinutes) {
      intel.reschedule();
    }
    if (after.autoCheckUpdate !== before.autoCheckUpdate) {
      updates.reschedule();
    }
    return settings.get();
  });

  // ---------- 情报 ----------
  handle(IPC.intelState, async () => intel.getState());
  handle(IPC.intelSyncNow, async (force: unknown) => intel.syncNow(force === true));
  handle(IPC.intelAnalyze, async (input: { url?: string; note?: string }) => {
    if (!input || typeof input.url !== 'string') throw new Error('缺少链接');
    return intel.analyze({ url: input.url, note: typeof input.note === 'string' ? input.note.slice(0, 250) : '' });
  });
  handle(IPC.intelSubmission, async (id: unknown) => intel.submission(num(id, 'id')));
  handle(IPC.intelReport, async (input: ClaimReportInput) => {
    if (!input || typeof input !== 'object') throw new Error('上报参数不正确');
    if (input.kind !== 'claim' && input.kind !== 'probe') throw new Error('kind 必须是 claim 或 probe');
    const clean: ClaimReportInput = {
      offerId: input.offerId === null || input.offerId === undefined ? null : Number(input.offerId),
      providerId: input.providerId === null || input.providerId === undefined ? null : Number(input.providerId),
      platform: String(input.platform ?? '').slice(0, 100),
      kind: input.kind,
      ok: input.ok === true,
      errorCode: input.errorCode ? String(input.errorCode).slice(0, 64) : null,
      note: input.note ? String(input.note).slice(0, 500) : null,
      meta: input.meta && typeof input.meta === 'object' ? input.meta : undefined,
    };
    return intel.report(clean, (entry) => {
      claim.addClaimLog({
        offerId: entry.offerId,
        platform: entry.platform,
        ok: entry.ok,
        errorCode: entry.errorCode ?? null,
        note: [entry.kind, entry.note].filter(Boolean).join(' · ') || null,
      });
    });
  });

  // ---------- 供应商 ----------
  const applyGatewayConfig = () => gateway.applyConfig();
  handle(IPC.providersList, async () => providers.list());
  handle(IPC.providersSave, async (input: ProviderSaveInput) => {
    if (!input || typeof input !== 'object') throw new Error('供应商数据不正确');
    const list = providers.save(input);
    applyGatewayConfig();
    return list;
  });
  handle(IPC.providersRemove, async (id: unknown) => {
    if (typeof id !== 'string' || !id) throw new Error('供应商 ID 不正确');
    const list = providers.remove(id);
    applyGatewayConfig();
    return list;
  });
  handle(IPC.providersReorder, async (ids: unknown) => {
    if (!Array.isArray(ids)) throw new Error('排序参数不正确');
    const list = providers.reorder(ids.filter((x): x is string => typeof x === 'string'));
    applyGatewayConfig();
    return list;
  });
  handle(IPC.providersProbe, async (input: { providerId?: string; modelId?: string }) => {
    if (!input || typeof input.providerId !== 'string' || typeof input.modelId !== 'string') {
      throw new Error('缺少供应商或模型');
    }
    return gateway.probe(input.providerId, input.modelId);
  });
  handle(IPC.providersFetchModels, async (input: ProviderModelFetchInput) => {
    if (!input || typeof input !== 'object' || typeof input.baseUrl !== 'string') {
      throw new Error('缺少 API Base URL');
    }
    let apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    if (!apiKey && typeof input.providerId === 'string' && input.providerId) {
      apiKey = providers.get(input.providerId, true)?.apiKey ?? '';
    }
    if (!apiKey && typeof input.slug === 'string' && input.slug.trim()) {
      apiKey = passkeys.getKey(input.slug) ?? '';
    }
    if (!apiKey) throw new Error('请先填写 API Key，或先登录平台保存密钥');
    const headers: Record<string, string> = {};
    if (input.headers && typeof input.headers === 'object') {
      for (const [key, value] of Object.entries(input.headers)) {
        if (typeof key === 'string' && key.trim() && value !== undefined && value !== null) {
          headers[key.trim()] = String(value);
        }
      }
    }
    return fetchModelIds({
      baseUrl: input.baseUrl,
      apiKey,
      protocol: typeof input.protocol === 'string' ? input.protocol : 'openai',
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      timeoutMs: 10_000,
    });
  });
  handle(IPC.providersRefreshModels, async (id: unknown) => {
    if (typeof id !== 'string' || !id) throw new Error('供应商 ID 不正确');
    const provider = providers.get(id, true);
    if (!provider) throw new Error('供应商不存在');
    if (!provider.apiKey) throw new Error('该供应商尚未设置 API Key');
    const fetched = await fetchModelIds({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      protocol: provider.protocol,
      headers: provider.headers,
      timeoutMs: 10_000,
    });
    if (!fetched.ok) {
      return { ...fetched, provider: providers.get(id, false), added: [] };
    }
    const existing = new Set(provider.models.map((m) => m.id));
    const added = fetched.models.filter((modelId) => !existing.has(modelId));
    if (added.length > 0) {
      const merged = [
        ...provider.models,
        ...added.map((modelId) => ({ id: modelId, free: false, tags: [] as string[], enabled: true, quota: null })),
      ];
      providers.save({ ...provider, models: merged, apiKey: undefined });
      applyGatewayConfig();
    }
    return { ...fetched, provider: providers.get(id, false), added };
  });

  // ---------- 自定义虚拟模型 ----------
  handle(IPC.aliasesList, async () => providers.aliasList());
  handle(IPC.aliasesSave, async (input: CustomAlias) => {
    if (!input || typeof input !== 'object') throw new Error('别名数据不正确');
    const list = providers.aliasSave(input);
    applyGatewayConfig();
    return list;
  });
  handle(IPC.aliasesRemove, async (id: unknown) => {
    if (typeof id !== 'string') throw new Error('别名 ID 不正确');
    const list = providers.aliasRemove(id);
    applyGatewayConfig();
    return list;
  });

  // ---------- 本地网关 ----------
  handle(IPC.gatewayStatus, async () => gateway.getStatus());
  handle(IPC.gatewayRuntime, async () => gateway.getState());
  handle(IPC.gatewayLogs, async () => gateway.getLogs());
  handle(IPC.gatewaySetMode, async (mode: unknown) => {
    if (mode !== 'normal' && mode !== 'free') throw new Error('模式必须是 normal 或 free');
    return gateway.setMode(mode);
  });
  handle(IPC.gatewayResetTarget, async (key: unknown, options?: { clearQuotaUsed?: boolean; recomputeQuota?: boolean }) => {
    if (typeof key !== 'string' || !key) throw new Error('目标 key 不正确');
    return gateway.resetTarget(key, options ?? {});
  });
  handle(IPC.gatewayResetAll, async () => gateway.resetAll());
  handle(IPC.gatewaySetQuota, async (input: Parameters<GatewayManager['setQuota']>[0]) => {
    if (!input || typeof input.providerId !== 'string' || typeof input.modelId !== 'string') {
      throw new Error('额度参数不正确');
    }
    return gateway.setQuota(input);
  });
  handle(IPC.gatewaySaveRouteOrder, async (input: { model: string; mode: 'normal' | 'free'; keys: string[] | null }) => {
    if (input.mode !== 'normal' && input.mode !== 'free') throw new Error('路由模式无效');
    providers.saveRouteOrder(input.model, input.mode, input.keys);
    gateway.applyConfig();
  });
  handle(IPC.gatewayPreview, async (input: { model?: string; mode?: 'normal' | 'free' }) => {
    const model = typeof input?.model === 'string' ? input.model : 'ft-auto';
    return gateway.preview(model, input?.mode);
  });
  handle(IPC.gatewayRestart, async () => gateway.restart());

  // ---------- 用量统计 ----------
  handle(IPC.usageQuery, async (range: unknown) => {
    const r: UsageRange = range === '7d' || range === '30d' || range === 'all' ? range : '24h';
    return usage.query(r);
  });
  handle(IPC.usageClear, async () => {
    usage.clear();
  });

  // ---------- 客户端配置（CC Switch） ----------
  handle(IPC.clientsList, async () => clients.list());
  handle(IPC.clientsPreview, async (clientId: ClientId, options?: { setDefaultModel?: boolean }) => clients.preview(clientId, options ?? {}));
  handle(IPC.clientsApply, async (clientId: ClientId, options?: { setDefaultModel?: boolean }) => clients.apply(clientId, options ?? {}));
  handle(IPC.clientsRemove, async (clientId: ClientId) => clients.remove(clientId));

  // ---------- 登录 / 领取 ----------
  handle(IPC.claimSession, async () => claim.sessionInfo());
  handle(IPC.claimRestore, async (bounds?: Rect) => {
    return claim.restoreLast(bounds ?? { x: 0, y: 0, width: 0, height: 0 });
  });
  handle(IPC.claimStart, async (input: ClaimStartInput, bounds: Rect) => {
    if (!input || typeof input !== 'object') throw new Error('领取参数不正确');
    return claim.start(input, bounds ?? { x: 0, y: 0, width: 0, height: 0 });
  });
  handle(IPC.claimSetBounds, async (rect: Rect) => {
    if (!rect || typeof rect !== 'object') return;
    claim.setBounds(rect);
  });
  handle(IPC.claimNavigate, async (action: unknown) => {
    if (action !== 'back' && action !== 'forward' && action !== 'reload' && action !== 'stop' && action !== 'home') {
      throw new Error('未知的导航操作');
    }
    await claim.navigate(action);
  });
  handle(IPC.claimGoto, async (url: unknown) => {
    if (typeof url !== 'string' || !url.trim()) throw new Error('请输入网址');
    await claim.goto(url);
  });
  handle(IPC.claimScroll, async (direction: unknown) => {
    if (direction !== 'left' && direction !== 'right') throw new Error('未知的滑动方向');
    await claim.scroll(direction);
  });
  handle(IPC.claimContinue, async (input?: { value?: string; all?: boolean }) => {
    await claim.continue({
      value: typeof input?.value === 'string' ? input.value : undefined,
      all: input?.all === true,
    });
  });
  handle(IPC.claimCancel, async () => {
    claim.cancelPlaybook();
  });
  handle(IPC.claimStop, async () => {
    await claim.stop();
  });
  handle(
    IPC.claimRunPlaybook,
    async (input: { playbook?: { platform?: string; steps?: unknown[]; guide?: string[] }; variables?: Record<string, string> }) => {
      if (!input || !input.playbook) throw new Error('缺少领取攻略');
      const steps = Array.isArray(input.playbook.steps) ? input.playbook.steps : [];
      const guide = Array.isArray(input.playbook.guide) ? input.playbook.guide : [];
      if (steps.length === 0 && guide.length === 0) throw new Error('该活动没有可执行的领取步骤');
      if (!claim.sessionInfo()) throw new Error('请先打开平台登录页面并完成登录');
      if (claim.isRunning()) throw new Error('已有领取流程正在执行');
      // 异步执行，不阻塞 IPC 调用；进度通过 claim:event 推送
      void claim
        .runPlaybook({
          playbook: input.playbook as never,
          variables: input.variables && typeof input.variables === 'object' ? input.variables : {},
        })
        .catch((err) => {
          console.warn('[claim] runPlaybook failed:', err instanceof Error ? err.message : err);
        });
    },
  );
  handle(IPC.claimLogs, async (limit: unknown) => claim.claimLogs(Number.isFinite(Number(limit)) ? Number(limit) : 50));

  // ---------- 平台密钥（登录后本地保存）、剩余额度与一键导入 ----------
  handle(IPC.passkeysList, async () => passkeys.list());
  handle(IPC.passkeysGet, async (platformSlug: unknown) => {
    if (typeof platformSlug !== 'string' || !platformSlug.trim()) throw new Error('平台标识不正确');
    return passkeys.get(platformSlug);
  });
  handle(IPC.passkeysSave, async (input: PlatformKeySaveInput) => {
    if (!input || typeof input !== 'object') throw new Error('密钥参数不正确');
    return passkeys.save(input);
  });
  handle(IPC.passkeysImport, async (input: PlatformImportInput) => {
    if (!input || typeof input !== 'object') throw new Error('导入参数不正确');
    const key = (typeof input.apiKey === 'string' ? input.apiKey.trim() : '') || passkeys.getKey(input.platformSlug) || '';
    const existing = passkeys.get(input.platformSlug);
    let fetched: ModelFetchResult | null = null;
    if (input.autoFetchModels !== false && input.baseUrl && key) {
      fetched = await fetchModelIds({
        baseUrl: input.baseUrl,
        apiKey: key,
        protocol: input.protocol,
        timeoutMs: 8_000,
      });
    }
    const baseModels = input.models && input.models.length > 0 ? input.models : (existing?.models ?? []);
    const models = mergeModelIds(baseModels, recommendedModelsForPlatform(input.platformSlug), fetched?.ok ? fetched.models : []);
    const result = passkeys.importToProvider({ ...input, models }, providers);
    let record = result.record;
    if (fetched) {
      const applied = passkeys.applyModelsFetch(result.record.platformSlug, fetched);
      if (applied) record = applied.record;
    }
    applyGatewayConfig();
    return { ...result, record, modelsFetched: fetched };
  });
  handle(IPC.passkeysCheck, async (platformSlug: unknown) => {
    if (typeof platformSlug !== 'string' || !platformSlug.trim()) throw new Error('平台标识不正确');
    return passkeys.check(platformSlug);
  });
  handle(IPC.passkeysFetchModels, async (platformSlug: unknown) => {
    if (typeof platformSlug !== 'string' || !platformSlug.trim()) throw new Error('平台标识不正确');
    return passkeys.fetchModels(platformSlug);
  });
  handle(IPC.passkeysRemove, async (platformSlug: unknown) => {
    if (typeof platformSlug !== 'string' || !platformSlug.trim()) throw new Error('平台标识不正确');
    passkeys.remove(platformSlug);
  });
}
