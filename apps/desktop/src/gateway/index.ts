import {
  findTarget,
  resolveCandidates,
  type CustomAlias,
  type ProviderConfig,
  type RoutingMode,
  type RuntimeStateMap,
} from '@freetoken/core';
import {
  createGatewayApp,
  GatewayRuntime,
  GATEWAY_HOST,
  GATEWAY_PORT,
  type GatewayConfigSnapshot,
  type GatewayOutboundEvent,
} from '@freetoken/gateway';
import { serve } from '@hono/node-server';

interface ParentPortLike {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
  start?(): void;
}

const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort;

function post(message: unknown): void {
  try {
    parentPort?.postMessage(message);
  } catch {
    // 父进程已退出
  }
}

if (!parentPort) {
  console.error('[gateway] must be started as an Electron utilityProcess');
  process.exit(1);
}

type ParentMessage =
  | { type: 'snapshot'; requestId: string }
  | {
      type: 'init';
      token: string;
      host?: string;
      port?: number;
      config: GatewayConfigSnapshot;
      runtimeStates?: RuntimeStateMap | null;
    }
  | { type: 'configure'; config: GatewayConfigSnapshot; requestId?: string }
  | { type: 'reset-target'; key: string; options?: { clearQuotaUsed?: boolean; recomputeQuota?: boolean }; requestId?: string }
  | { type: 'reset-all'; requestId?: string }
  | {
      type: 'set-quota';
      providerId: string;
      modelId: string;
      patch: {
        limit?: number | null;
        used?: number;
        resetPeriod?: string;
        resetTz?: string;
        softLimitRatio?: number;
        exhausted?: boolean;
      };
      requestId?: string;
    }
  | { type: 'preview'; requestId: string; model: string; mode?: RoutingMode }
  | { type: 'probe'; requestId: string; provider: ProviderConfig; modelId: string }
  | { type: 'hydrate'; states: RuntimeStateMap; requestId?: string }
  | { type: 'shutdown' };

let config: GatewayConfigSnapshot = { providers: [], customAliases: [], mode: 'normal' };
let runtime: GatewayRuntime | null = null;

function reply(requestId: string, ok: boolean, data?: unknown, error?: string): void {
  post({ type: 'reply', requestId, ok, ...(data !== undefined ? { data } : {}), ...(error ? { error } : {}) });
}

function buildPreview(inputModel: string, modeOverride?: RoutingMode) {
  const effMode = modeOverride ?? config.mode;
  const res = resolveCandidates({
    requestedModel: inputModel,
    providers: config.providers,
    mode: effMode,
    customAliases: config.customAliases,
    routeOrders: config.routeOrders,
  });
  let selectedKey: string | null = null;
  const candidates = res.candidates.map((target) => {
    const availability = target.config.limits?.plan === 'restricted'
      ? { available: false, reason: 'restricted', until: null }
      : runtime ? runtime.engine.evaluate(target) : { available: true };
    const key = `${target.providerId}:${target.modelId}`;
    const selected = selectedKey === null && availability.available && target.protocol === 'openai';
    if (selected) selectedKey = key;
    return {
      key,
      providerId: target.providerId,
      providerName: target.providerName,
      modelId: target.modelId,
      isFree: target.isFree,
      tags: target.tags,
      available: availability.available,
      ...(availability.reason ? { reason: availability.reason } : {}),
      ...(availability.until !== undefined ? { until: availability.until } : {}),
      selected,
      protocol: target.protocol,
    };
  });
  return {
    requestedModel: res.requestedModel,
    canonicalModel: res.canonicalModel,
    kind: res.kind,
    effectiveMode: res.effectiveMode,
    customOrder: res.customOrder === true,
    ...(res.error ? { error: res.error } : {}),
    candidates,
  };
}

function handleMessage(msg: ParentMessage): void {
  switch (msg.type) {
    case 'snapshot':
      reply(msg.requestId, !!runtime, runtime?.runtimeSnapshot());
      break;
    case 'init': {
      config = msg.config;
      runtime = new GatewayRuntime({
        token: msg.token,
        host: msg.host ?? GATEWAY_HOST,
        port: msg.port ?? GATEWAY_PORT,
        getConfig: () => config,
        onEvent: (event: GatewayOutboundEvent) => post({ type: 'gateway-event', event }),
      });
      if (msg.runtimeStates) runtime.engine.hydrate(msg.runtimeStates);
      const app = createGatewayApp(runtime);
      const host = msg.host ?? GATEWAY_HOST;
      const port = msg.port ?? GATEWAY_PORT;
      try {
        const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
          runtime!.startedAt = Date.now();
          post({ type: 'ready', host, port: info.port, startedAt: runtime!.startedAt });
          post({ type: 'gateway-event', event: { type: 'ready', host, port: info.port, startedAt: runtime!.startedAt } });
        });
        server.on('error', (err: Error) => {
          post({ type: 'fatal', message: `本地网关启动失败（${host}:${port}）：${err.message}` });
        });
      } catch (err) {
        post({ type: 'fatal', message: err instanceof Error ? err.message : String(err) });
      }
      break;
    }
    case 'configure': {
      config = msg.config;
      runtime?.protection.reconfigure();
      runtime?.emits().emit({ type: 'config-applied', mode: config.mode, providers: config.providers.length, aliases: config.customAliases.length });
      runtime?.emitState(true);
      if (msg.requestId) reply(msg.requestId, true, { mode: config.mode });
      break;
    }
    case 'reset-target': {
      if (!runtime) {
        if (msg.requestId) reply(msg.requestId, false, undefined, 'gateway not ready');
        return;
      }
      runtime.engine.reset(msg.key, msg.options ?? {});
      const provider = config.providers.find(p => msg.key.startsWith(`${p.id}:`));
      if (provider) runtime.protection.reset(provider);
      runtime.emitState(true);
      if (msg.requestId) reply(msg.requestId, true, runtime.runtimeSnapshot());
      break;
    }
    case 'reset-all': {
      if (!runtime) {
        if (msg.requestId) reply(msg.requestId, false, undefined, 'gateway not ready');
        return;
      }
      runtime.engine.resetAll();
      runtime.protection.reset();
      runtime.emitState(true);
      if (msg.requestId) reply(msg.requestId, true, runtime.runtimeSnapshot());
      break;
    }
    case 'set-quota': {
      if (!runtime) {
        if (msg.requestId) reply(msg.requestId, false, undefined, 'gateway not ready');
        return;
      }
      const target = findTarget(config.providers, msg.providerId, msg.modelId);
      if (!target) {
        if (msg.requestId) reply(msg.requestId, false, undefined, `目标不存在或未启用：${msg.providerId}:${msg.modelId}`);
        return;
      }
      runtime.engine.setQuota(target, msg.patch);
      runtime.emitState(true);
      if (msg.requestId) reply(msg.requestId, true, runtime.runtimeSnapshot());
      break;
    }
    case 'hydrate': {
      runtime?.engine.hydrate(msg.states);
      if (msg.requestId) reply(msg.requestId, true);
      break;
    }
    case 'preview': {
      reply(msg.requestId, true, buildPreview(msg.model, msg.mode));
      break;
    }
    case 'probe': {
      if (!runtime) {
        reply(msg.requestId, false, undefined, 'gateway not ready');
        return;
      }
      void runtime
        .probe(msg.provider, msg.modelId)
        .then((result) => reply(msg.requestId, true, result))
        .catch((err) => reply(msg.requestId, false, undefined, err instanceof Error ? err.message : String(err)));
      break;
    }
    case 'shutdown': {
      post({ type: 'gateway-event', event: { type: 'log', level: 'info', message: '本地网关正在停止…', at: Date.now() } });
      setTimeout(() => process.exit(0), 30);
      break;
    }
    default:
      break;
  }
}

parentPort.on('message', (event) => {
  handleMessage(event.data as ParentMessage);
});

process.on('uncaughtException', (err) => {
  post({ type: 'fatal', message: `uncaught: ${err.message}` });
});
process.on('unhandledRejection', (err) => {
  post({ type: 'fatal', message: `unhandled rejection: ${err instanceof Error ? err.message : String(err)}` });
});

export type { CustomAlias };
