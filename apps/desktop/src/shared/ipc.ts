export const IPC = {
  appInfo: 'app:info',
  appUpdateState: 'app:update-state',
  appCheckUpdate: 'app:check-update',
  appUpdateDownloadState: 'app:update-download-state',
  appStartUpdateDownload: 'app:start-update-download',
  appCancelUpdateDownload: 'app:cancel-update-download',
  appInstallUpdate: 'app:install-update',
  appOpenExternal: 'app:open-external',
  appShowItem: 'app:show-item',

  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',

  intelState: 'intel:state',
  intelSyncNow: 'intel:sync-now',
  intelAnalyze: 'intel:analyze',
  intelSubmission: 'intel:submission',
  intelReport: 'intel:report',

  providersList: 'providers:list',
  providersSave: 'providers:save',
  providersRemove: 'providers:remove',
  providersReorder: 'providers:reorder',
  providersProbe: 'providers:probe',
  providersFetchModels: 'providers:fetch-models',
  providersRefreshModels: 'providers:refresh-models',

  aliasesList: 'aliases:list',
  aliasesSave: 'aliases:save',
  aliasesRemove: 'aliases:remove',

  gatewayStatus: 'gateway:status',
  gatewayRuntime: 'gateway:runtime',
  gatewayLogs: 'gateway:logs',
  gatewaySetMode: 'gateway:set-mode',
  gatewayResetTarget: 'gateway:reset-target',
  gatewayResetAll: 'gateway:reset-all',
  gatewaySetQuota: 'gateway:set-quota',
  gatewayPreview: 'gateway:preview',
  gatewayRestart: 'gateway:restart',

  usageQuery: 'usage:query',
  usageClear: 'usage:clear',

  clientsList: 'clients:list',
  clientsPreview: 'clients:preview',
  clientsApply: 'clients:apply',
  clientsRemove: 'clients:remove',

  claimSession: 'claim:session',
  claimRestore: 'claim:restore',
  claimStart: 'claim:start',
  claimSetBounds: 'claim:set-bounds',
  claimNavigate: 'claim:navigate',
  claimScroll: 'claim:scroll',
  claimCancel: 'claim:cancel',
  claimContinue: 'claim:continue',
  claimStop: 'claim:stop',
  claimGoto: 'claim:goto',
  claimRunPlaybook: 'claim:run-playbook',
  claimLogs: 'claim:logs',

  passkeysList: 'passkeys:list',
  passkeysGet: 'passkeys:get',
  passkeysSave: 'passkeys:save',
  passkeysImport: 'passkeys:import',
  passkeysCheck: 'passkeys:check',
  passkeysFetchModels: 'passkeys:fetch-models',
  passkeysRemove: 'passkeys:remove',
} as const;

export const EVENT_CHANNELS = ['gateway:event', 'intel:update', 'claim:event', 'usage:changed', 'app:open-url', 'app:update'] as const;
export type EventChannel = (typeof EVENT_CHANNELS)[number];
