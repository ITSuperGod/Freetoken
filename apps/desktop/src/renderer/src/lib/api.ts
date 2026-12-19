import type { FreetokenAPI } from '@shared/api';

function getApi(): FreetokenAPI {
  if (typeof window === 'undefined' || !window.freetoken) {
    throw new Error('Ftoken 桌面 API 不可用：请通过 Electron 桌面端启动');
  }
  return window.freetoken;
}

export const api: FreetokenAPI = new Proxy({} as FreetokenAPI, {
  get(_target, prop) {
    const real = getApi() as unknown as Record<PropertyKey, unknown>;
    const value = real[prop];
    return typeof value === 'function' ? value.bind(real) : value;
  },
});

export const queryKeys = {
  intel: ['intel', 'state'] as const,
  settings: ['settings'] as const,
  providers: ['providers'] as const,
  aliases: ['aliases'] as const,
  gatewayStatus: ['gateway', 'status'] as const,
  gatewayRuntime: ['gateway', 'runtime'] as const,
  gatewayLogs: ['gateway', 'logs'] as const,
  usage: (range: string) => ['usage', range] as const,
  clients: ['clients'] as const,
  clientPreview: (clientId: string, setDefault?: boolean) => ['clients', 'preview', clientId, setDefault === true] as const,
  claimSession: ['claim', 'session'] as const,
  claimLogs: ['claim', 'logs'] as const,
  passkeys: ['passkeys'] as const,
  appInfo: ['app', 'info'] as const,
  update: ['app', 'update'] as const,
  updateDownload: ['app', 'update-download'] as const,
};
