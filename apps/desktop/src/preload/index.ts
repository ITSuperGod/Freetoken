import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { FreetokenAPI } from '@shared/api';
import { EVENT_CHANNELS, IPC, type EventChannel } from '@shared/ipc';

function toError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '')
    .trim();
  return new Error(cleaned || '操作失败');
}

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T;
  } catch (err) {
    throw toError(err);
  }
}

const api: FreetokenAPI = {
  benefits: (action) => invoke(IPC.benefits, action),
  app: {
    info: () => invoke(IPC.appInfo),
    updateState: () => invoke(IPC.appUpdateState),
    checkUpdate: (force) => invoke(IPC.appCheckUpdate, force === true),
    updateDownloadState: () => invoke(IPC.appUpdateDownloadState),
    startUpdateDownload: (options) => invoke(IPC.appStartUpdateDownload, options),
    cancelUpdateDownload: () => invoke(IPC.appCancelUpdateDownload),
    installUpdate: () => invoke(IPC.appInstallUpdate),
    openExternal: (url) => invoke(IPC.appOpenExternal, url),
    showItemInFolder: (path) => invoke(IPC.appShowItem, path),
  },
  settings: {
    get: () => invoke(IPC.settingsGet),
    update: (patch) => invoke(IPC.settingsUpdate, patch),
  },
  intel: {
    state: () => invoke(IPC.intelState),
    syncNow: (force) => invoke(IPC.intelSyncNow, force),
    analyze: (input) => invoke(IPC.intelAnalyze, input),
    submission: (id) => invoke(IPC.intelSubmission, id),
    report: (input) => invoke(IPC.intelReport, input),
  },
  providers: {
    list: () => invoke(IPC.providersList),
    save: (input) => invoke(IPC.providersSave, input),
    remove: (id) => invoke(IPC.providersRemove, id),
    reorder: (ids) => invoke(IPC.providersReorder, ids),
    probe: (input) => invoke(IPC.providersProbe, input),
    fetchModels: (input) => invoke(IPC.providersFetchModels, input),
    refreshModels: (providerId) => invoke(IPC.providersRefreshModels, providerId),
  },
  aliases: {
    list: () => invoke(IPC.aliasesList),
    save: (input) => invoke(IPC.aliasesSave, input),
    remove: (id) => invoke(IPC.aliasesRemove, id),
  },
  gateway: {
    status: () => invoke(IPC.gatewayStatus),
    runtime: () => invoke(IPC.gatewayRuntime),
    logs: () => invoke(IPC.gatewayLogs),
    setMode: (mode) => invoke(IPC.gatewaySetMode, mode),
    resetTarget: (key, options) => invoke(IPC.gatewayResetTarget, key, options),
    resetAll: () => invoke(IPC.gatewayResetAll),
    setQuota: (input) => invoke(IPC.gatewaySetQuota, input),
    preview: (input) => invoke(IPC.gatewayPreview, input),
    saveRouteOrder: (input) => invoke(IPC.gatewaySaveRouteOrder, input),
    restart: () => invoke(IPC.gatewayRestart),
  },
  usage: {
    query: (range) => invoke(IPC.usageQuery, range),
    clear: () => invoke(IPC.usageClear),
  },
  clients: {
    list: () => invoke(IPC.clientsList),
    preview: (clientId, options) => invoke(IPC.clientsPreview, clientId, options),
    apply: (clientId, options) => invoke(IPC.clientsApply, clientId, options),
    remove: (clientId) => invoke(IPC.clientsRemove, clientId),
  },
  claim: {
    session: () => invoke(IPC.claimSession),
    restore: (bounds) => invoke(IPC.claimRestore, bounds),
    start: (input, bounds) => invoke(IPC.claimStart, input, bounds),
    setBounds: (rect) => invoke(IPC.claimSetBounds, rect),
    navigate: (action) => invoke(IPC.claimNavigate, action),
    goto: (url) => invoke(IPC.claimGoto, url),
    scroll: (direction) => invoke(IPC.claimScroll, direction),
    continue: (input) => invoke(IPC.claimContinue, input),
    cancel: () => invoke(IPC.claimCancel),
    stop: () => invoke(IPC.claimStop),
    runPlaybook: (input) => invoke(IPC.claimRunPlaybook, input),
    logs: (limit) => invoke(IPC.claimLogs, limit),
  },
  passkeys: {
    list: () => invoke(IPC.passkeysList),
    get: (platformSlug) => invoke(IPC.passkeysGet, platformSlug),
    save: (input) => invoke(IPC.passkeysSave, input),
    importToProvider: (input) => invoke(IPC.passkeysImport, input),
    check: (platformSlug) => invoke(IPC.passkeysCheck, platformSlug),
    fetchModels: (platformSlug) => invoke(IPC.passkeysFetchModels, platformSlug),
    remove: (platformSlug) => invoke(IPC.passkeysRemove, platformSlug),
  },
  events: {
    on(channel: EventChannel, cb: (payload: unknown) => void) {
      if (!(EVENT_CHANNELS as readonly string[]).includes(channel)) {
        throw new Error(`不支持的订阅通道：${channel}`);
      }
      const listener = (_event: IpcRendererEvent, payload: unknown) => cb(payload);
      ipcRenderer.on(channel, listener);
      return () => {
        ipcRenderer.removeListener(channel, listener);
      };
    },
  },
};

contextBridge.exposeInMainWorld('freetoken', api);
