export const IPC = {
  appInfo: 'app:info',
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
  claimStart: 'claim:start',
  claimSetBounds: 'claim:set-bounds',
  claimNavigate: 'claim:navigate',
  claimScroll: 'claim:scroll',
  claimCancel: 'claim:cancel',
  claimContinue: 'claim:continue',
  claimStop: 'claim:stop',
  claimRunPlaybook: 'claim:run-playbook',
  claimLogs: 'claim:logs',
} as const;

export const EVENT_CHANNELS = ['gateway:event', 'intel:update', 'claim:event', 'usage:changed'] as const;
export type EventChannel = (typeof EVENT_CHANNELS)[number];
