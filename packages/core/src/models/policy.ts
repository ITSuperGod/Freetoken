import { normalizeModelId } from './aliases';
import type {
  CustomAlias,
  ModelConfig,
  ProviderConfig,
  RoutingMode,
} from '../providers/types';

export interface TargetRef {
  providerId: string;
  providerName: string;
  providerSlug?: string;
  protocol: ProviderConfig['protocol'];
  baseUrl: string;
  modelId: string;
  modelLabel?: string;
  modelIndex: number;
  isFree: boolean;
  tags: string[];
  /** 虚拟模型 ID（用于响应头/统计） */
  virtualModel: string;
  inputPer1m?: number | null;
  outputPer1m?: number | null;
  cacheReadPer1m?: number | null;
  currency?: string;
  quota?: ModelConfig['quota'];
  config: ProviderConfig;
  modelConfig: ModelConfig;
}

export interface ResolveError {
  code:
    | 'empty_model'
    | 'unknown_custom_alias'
    | 'no_free_models'
    | 'no_tagged_models'
    | 'no_providers'
    | 'no_targets'
    | 'no_matching_model';
  message: string;
  requestedModel: string;
}

export interface ResolveResult {
  requestedModel: string;
  /** 规范化后的虚拟模型 ID；直通时为上游模型 ID */
  canonicalModel: string;
  kind: 'virtual' | 'provider' | 'passthrough';
  /** 实际生效的模式（ft-free 强制 free，ft-normal 强制 normal，ft-auto 跟随 currentMode） */
  effectiveMode: RoutingMode;
  candidates: TargetRef[];
  customOrder?: boolean;
  error?: ResolveError;
}

export function targetKey(t: Pick<TargetRef, 'providerId' | 'modelId'>): string {
  return `${t.providerId}:${t.modelId}`;
}

/** 按 providerId + modelId 在配置中查找目标（用于桌面端手动调整额度账本等场景）。 */
export function findTarget(
  providers: ProviderConfig[],
  providerId: string,
  modelId: string,
  virtualModel = 'manual',
): TargetRef | null {
  const provider = providers.find((p) => p.id === providerId);
  if (!provider) return null;
  const models = enabledModels(provider);
  const index = models.findIndex((m) => m.id === modelId);
  if (index < 0) return null;
  return buildTarget(provider, models[index]!, index, virtualModel);
}

export function parseTargetKey(key: string): { providerId: string; modelId: string } | null {
  const idx = key.indexOf(':');
  if (idx <= 0 || idx >= key.length - 1) return null;
  return { providerId: key.slice(0, idx), modelId: key.slice(idx + 1) };
}

export function targetKeyFromParts(providerId: string, modelId: string): string {
  return `${providerId}:${modelId}`;
}

export function sortProviders(providers: ProviderConfig[]): ProviderConfig[] {
  return [...providers]
    .filter((p) => p.enabled)
    .sort((a, b) => {
      const pa = Number.isFinite(a.priority) ? a.priority : 100;
      const pb = Number.isFinite(b.priority) ? b.priority : 100;
      if (pa !== pb) return pa - pb;
      return a.name.localeCompare(b.name);
    });
}

function buildTarget(
  provider: ProviderConfig,
  model: ModelConfig,
  modelIndex: number,
  virtualModel: string,
): TargetRef {
  return {
    providerId: provider.id,
    providerName: provider.name,
    providerSlug: provider.slug,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    modelId: model.id,
    modelLabel: model.label,
    modelIndex,
    isFree: model.free === true,
    tags: model.tags ?? [],
    virtualModel,
    inputPer1m: model.inputPer1m ?? null,
    outputPer1m: model.outputPer1m ?? null,
    cacheReadPer1m: model.cacheReadPer1m ?? null,
    currency: model.currency ?? 'CNY',
    quota: model.quota ?? null,
    config: provider,
    modelConfig: model,
  };
}

function enabledModels(provider: ProviderConfig): ModelConfig[] {
  return (provider.models ?? []).filter((m) => m && typeof m.id === 'string' && m.id.trim() !== '' && m.enabled !== false);
}

function allTargets(providers: ProviderConfig[], virtualModel: string): TargetRef[] {
  const out: TargetRef[] = [];
  for (const provider of sortProviders(providers)) {
    enabledModels(provider).forEach((model, index) => {
      out.push(buildTarget(provider, model, index, virtualModel));
    });
  }
  return out;
}

function freeTargets(providers: ProviderConfig[], virtualModel: string): TargetRef[] {
  return allTargets(providers, virtualModel).filter((t) => t.isFree);
}

/**
 * 将客户端请求的模型解析为有序候选目标列表（纯函数，不做冷却/额度过滤，那部分由 RoutingEngine 在运行时完成）。
 */
interface ResolveInput {
  requestedModel: string;
  providers: ProviderConfig[];
  mode: RoutingMode;
  customAliases?: CustomAlias[];
  routeOrders?: Record<string, string[]>;
}

export function resolveCandidates(input: ResolveInput): ResolveResult {
  const result = resolveDefault(input);
  const order = input.routeOrders?.[`${result.effectiveMode}:${result.canonicalModel}`];
  if (!order?.length || result.kind === 'provider') return result;
  // Rank only eligible targets. Newly available targets retain their relative order at the end.
  const rank = new Map(order.map((key, index) => [key, index]));
  const position = (target: TargetRef) => rank.get(targetKey(target)) ?? order.length;
  result.candidates.sort((a, b) => position(a) - position(b));
  result.customOrder = true;
  return result;
}

function resolveDefault(input: ResolveInput): ResolveResult {
  const { requestedModel, providers, mode, customAliases = [] } = input;
  const normalized = normalizeModelId(
    requestedModel,
    providers.map((p) => ({ id: p.id, slug: p.slug, name: p.name })),
  );
  const requested = normalized.requested;

  const fail = (
    effectiveMode: RoutingMode,
    code: ResolveError['code'],
    message: string,
  ): ResolveResult => ({
    requestedModel: requested,
    canonicalModel: normalized.canonical,
    kind: normalized.kind,
    effectiveMode,
    candidates: [],
    error: { code, message, requestedModel: requested },
  });

  if (!requested) {
    return fail(mode, 'empty_model', '请求缺少 model 字段');
  }

  const hasEnabledProvider = providers.some((p) => p.enabled);
  if (!hasEnabledProvider) {
    return fail(mode, 'no_providers', '尚未配置任何已启用的供应商，请先在「供应商」页面添加');
  }

  // 1) 强制指定供应商：<provider>/<model>
  if (normalized.kind === 'provider' && normalized.providerId && normalized.modelId) {
    const provider = providers.find((p) => p.id === normalized.providerId && p.enabled);
    const models = provider ? enabledModels(provider) : [];
    const index = models.findIndex((m) => m.id === normalized.modelId);
    if (provider && index >= 0) {
      const target = buildTarget(provider, models[index]!, index, normalized.canonical);
      return {
        requestedModel: requested,
        canonicalModel: normalized.canonical,
        kind: 'provider',
        effectiveMode: target.isFree ? 'free' : 'normal',
        candidates: [target],
      };
    }
    return fail(mode, 'no_matching_model', `供应商或模型不可用：${requested}`);
  }

  // 2) 直通模型：在所有已启用供应商中按优先级查找同名模型
  if (normalized.kind === 'passthrough' && normalized.modelId) {
    const modelId = normalized.modelId;
    const candidates: TargetRef[] = [];
    for (const provider of sortProviders(providers)) {
      enabledModels(provider).forEach((model, index) => {
        if (model.id === modelId) {
          candidates.push(buildTarget(provider, model, index, modelId));
        }
      });
    }
    if (candidates.length === 0) {
      return fail(
        mode,
        'no_matching_model',
        `没有供应商提供模型 "${requested}"。可使用虚拟模型 ft-auto / ft-free / ft-smart，或 "<供应商名>/<模型ID>" 指定路由。`,
      );
    }
    return {
      requestedModel: requested,
      canonicalModel: modelId,
      kind: 'passthrough',
      effectiveMode: mode,
      candidates,
    };
  }

  // 3) 虚拟模型
  const canonical = normalized.canonical;
  const effectiveMode: RoutingMode =
    canonical === 'ft-free' ? 'free' : canonical === 'ft-normal' ? 'normal' : mode;

  switch (canonical) {
    case 'ft-auto': {
      if (effectiveMode === 'free') {
        const candidates = freeTargets(providers, canonical);
        if (candidates.length === 0) {
          return fail(effectiveMode, 'no_free_models', '当前是免费模式，但没有标记为 free 的模型，请在供应商模型中开启「免费」');
        }
        return { requestedModel: requested, canonicalModel: canonical, kind: 'virtual', effectiveMode, candidates };
      }
      const candidates = allTargets(providers, canonical);
      if (candidates.length === 0) {
        return fail(effectiveMode, 'no_targets', '没有可用模型，请先在供应商中添加模型');
      }
      return { requestedModel: requested, canonicalModel: canonical, kind: 'virtual', effectiveMode, candidates };
    }
    case 'ft-free': {
      const candidates = freeTargets(providers, canonical);
      if (candidates.length === 0) {
        return fail('free', 'no_free_models', '没有启用任何免费模型，请在供应商模型中开启「免费」');
      }
      return { requestedModel: requested, canonicalModel: canonical, kind: 'virtual', effectiveMode: 'free', candidates };
    }
    case 'ft-normal': {
      const candidates = allTargets(providers, canonical);
      if (candidates.length === 0) {
        return fail('normal', 'no_targets', '没有可用模型，请先在供应商中添加模型');
      }
      return { requestedModel: requested, canonicalModel: canonical, kind: 'virtual', effectiveMode: 'normal', candidates };
    }
    case 'ft-fast':
    case 'ft-smart':
    case 'ft-reasoning': {
      const tag = canonical.slice(3);
      const candidates = allTargets(providers, canonical).filter((t) => t.tags.includes(tag));
      if (candidates.length === 0) {
        return fail(
          effectiveMode,
          'no_tagged_models',
          `没有打了 "${tag}" 标签的模型，请在供应商的模型设置中勾选该标签`,
        );
      }
      return { requestedModel: requested, canonicalModel: canonical, kind: 'virtual', effectiveMode, candidates };
    }
    default: {
      // ft-x-<name>
      const alias = customAliases.find((a) => a.id === canonical);
      if (!alias) {
        return fail(effectiveMode, 'unknown_custom_alias', `未定义的自定义虚拟模型：${canonical}`);
      }
      const candidates: TargetRef[] = [];
      for (const ref of alias.targets) {
        const provider = providers.find((p) => p.enabled && ref.startsWith(`${p.id}:`));
        if (!provider) continue;
        const modelId = ref.slice(provider.id.length + 1);
        const models = enabledModels(provider);
        const index = models.findIndex((m) => m.id === modelId);
        if (index >= 0) {
          candidates.push(buildTarget(provider, models[index]!, index, canonical));
        }
      }
      if (candidates.length === 0) {
        return fail(effectiveMode, 'no_targets', `自定义虚拟模型 ${canonical} 没有可用目标，请检查其指向的供应商/模型是否已启用`);
      }
      return { requestedModel: requested, canonicalModel: canonical, kind: 'virtual', effectiveMode, candidates };
    }
  }
}
