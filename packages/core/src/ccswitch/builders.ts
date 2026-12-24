import type { CustomAlias, VirtualModelInfo } from '../providers/types';
import { BUILTIN_VIRTUAL_MODELS } from '../providers/types';

export type ClientId = 'opencode' | 'claude-code' | 'codex' | 'gemini-cli';

export interface ClientMeta {
  id: ClientId;
  name: string;
  configHint: string;
  description: string;
  gatewaySupport: 'full' | 'full-chat' | 'direct-v1';
}

export const CLIENT_METAS: ClientMeta[] = [
  {
    id: 'opencode',
    name: 'OpenCode',
    configHint: '~/.config/opencode/opencode.json',
    description: '写入 provider.freetoken（@ai-sdk/openai-compatible），baseURL 指向本地网关 /v1',
    gatewaySupport: 'full',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    configHint: '~/.claude/settings.json',
    description: '写入 settings.json 的 env：ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / 默认模型',
    gatewaySupport: 'full-chat',
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    configHint: '~/.codex/config.toml',
    description: '写入 [model_providers.freetoken]（wire_api = "responses"），指向本地网关 /v1',
    gatewaySupport: 'full-chat',
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    configHint: '~/.gemini/settings.json',
    description: 'V1 仅提供直连配置说明（通过网关路由计划在 V2 支持）',
    gatewaySupport: 'direct-v1',
  },
];

export const OPENCODE_PROVIDER_KEY = 'freetoken';
export const CLAUDE_MANAGED_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
] as const;

/** 把虚拟模型 ID 转成 OpenCode/Claude/Codex 里配置的模型 key（ft-auto → auto，ft-x-coding → x-coding）。 */
export function modelKeyForGateway(virtualModelId: string): string {
  return virtualModelId.startsWith('ft-') ? virtualModelId.slice(3) : virtualModelId;
}

/** 网关内部把 `auto` / `freetoken/auto` / `ft/auto` / `ft-auto` 都规范化为 `ft-auto`。 */
export function normalizeGatewayBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

export interface OpencodeBuildInput {
  gatewayBaseUrl: string;
  token: string;
  virtualModels?: VirtualModelInfo[];
  customAliases?: CustomAlias[];
  setDefaultModel?: boolean;
}

export function buildOpencodeProvider(input: OpencodeBuildInput) {
  const baseUrl = normalizeGatewayBaseUrl(input.gatewayBaseUrl);
  const models: Record<string, { name: string }> = {};
  for (const m of input.virtualModels ?? BUILTIN_VIRTUAL_MODELS) {
    models[modelKeyForGateway(m.id)] = { name: m.name };
  }
  for (const alias of input.customAliases ?? []) {
    models[modelKeyForGateway(alias.id)] = { name: alias.label || alias.id };
  }
  return {
    npm: '@ai-sdk/openai-compatible',
    name: 'Ftoken',
    options: {
      baseURL: `${baseUrl}/v1`,
      apiKey: input.token,
    },
    models,
  };
}

/**
 * 生成合并进 opencode.json 的补丁：保留已有 provider/plugin/model 等设置，只覆盖 provider.freetoken，
 * 可选把默认 model 设为 freetoken/auto。
 */
export function buildOpencodeConfig(existing: unknown, input: OpencodeBuildInput): Record<string, unknown> {
  const base = isPlainObject(existing) ? structuredClone(existing) : {};
  const provider = isPlainObject(base.provider) ? { ...(base.provider as Record<string, unknown>) } : {};
  provider[OPENCODE_PROVIDER_KEY] = buildOpencodeProvider(input);
  base.provider = provider;
  if (input.setDefaultModel) {
    base.model = `${OPENCODE_PROVIDER_KEY}/auto`;
  }
  return base;
}

export function removeOpencodeConfig(existing: unknown): Record<string, unknown> {
  const base = isPlainObject(existing) ? structuredClone(existing) : {};
  if (isPlainObject(base.provider)) {
    const provider = { ...(base.provider as Record<string, unknown>) };
    delete provider[OPENCODE_PROVIDER_KEY];
    base.provider = provider;
  }
  if (typeof base.model === 'string' && base.model.startsWith(`${OPENCODE_PROVIDER_KEY}/`)) {
    delete base.model;
  }
  return base;
}

export interface ClaudeBuildInput {
  gatewayBaseUrl: string;
  token: string;
  model?: string;
  fastModel?: string;
}

export function buildClaudeEnv(input: ClaudeBuildInput): Record<string, string> {
  return {
    ANTHROPIC_BASE_URL: normalizeGatewayBaseUrl(input.gatewayBaseUrl),
    ANTHROPIC_AUTH_TOKEN: input.token,
    ANTHROPIC_MODEL: input.model ?? 'ft-auto',
    ANTHROPIC_SMALL_FAST_MODEL: input.fastModel ?? 'ft-fast',
  };
}

export function buildClaudeSettings(existing: unknown, input: ClaudeBuildInput): Record<string, unknown> {
  const base = isPlainObject(existing) ? structuredClone(existing) : {};
  const env = isPlainObject(base.env) ? { ...(base.env as Record<string, unknown>) } : {};
  Object.assign(env, buildClaudeEnv(input));
  base.env = env;
  return base;
}

export function removeClaudeSettings(existing: unknown): Record<string, unknown> {
  const base = isPlainObject(existing) ? structuredClone(existing) : {};
  if (isPlainObject(base.env)) {
    const env = { ...(base.env as Record<string, unknown>) };
    for (const key of CLAUDE_MANAGED_ENV_KEYS) delete env[key];
    base.env = env;
  }
  return base;
}

export interface CodexBuildInput {
  gatewayBaseUrl: string;
  token: string;
  model?: string;
  providerKey?: string;
  virtualModels?: VirtualModelInfo[];
  customAliases?: CustomAlias[];
  modelCatalogJson?: string;
}

const CODEX_SUPPORTED_REASONING_LEVELS = [
  { effort: 'low', description: '快速响应，使用较少推理' },
  { effort: 'medium', description: '平衡响应速度与推理深度' },
  { effort: 'high', description: '复杂任务使用更深推理' },
];

function buildCodexCatalogModel(input: {
  slug: string;
  displayName: string;
  description?: string;
  provider: string;
}): Record<string, unknown> {
  return {
    slug: input.slug,
    display_name: input.displayName,
    description: input.description || input.displayName,
    model_provider: input.provider,
    visibility: 'list',
    supported_in_api: true,
    priority: 1,
    // Codex validates every ModelInfo at startup, including aliases.
    shell_type: 'unified_exec',
    support_verbosity: false,
    truncation_policy: { mode: 'tokens', limit: 10000 },
    experimental_supported_tools: [],
    base_instructions: 'You are a coding assistant. Help the user complete their task accurately and safely.',
    supports_reasoning_summaries: false,
    default_reasoning_level: 'medium',
    supported_reasoning_levels: CODEX_SUPPORTED_REASONING_LEVELS,
  };
}

export function buildCodexModelCatalog(input: Pick<CodexBuildInput, 'virtualModels' | 'customAliases' | 'providerKey'>): { models: Array<Record<string, unknown>> } {
  const provider = input.providerKey ?? OPENCODE_PROVIDER_KEY;
  const models = [
    ...(input.virtualModels ?? BUILTIN_VIRTUAL_MODELS).map((model) => buildCodexCatalogModel({
      slug: model.id,
      displayName: model.name,
      description: model.description,
      provider,
    })),
    ...(input.customAliases ?? []).map((alias) => buildCodexCatalogModel({
      slug: alias.id,
      displayName: alias.label || alias.id,
      provider,
    })),
  ];
  return { models };
}

export function buildCodexConfig(existing: unknown, input: CodexBuildInput): Record<string, unknown> {
  const providerKey = input.providerKey ?? OPENCODE_PROVIDER_KEY;
  const base = isPlainObject(existing) ? structuredClone(existing) : {};
  const providers = isPlainObject(base.model_providers) ? { ...(base.model_providers as Record<string, unknown>) } : {};
  providers[providerKey] = {
    name: 'Ftoken',
    base_url: `${normalizeGatewayBaseUrl(input.gatewayBaseUrl)}/v1`,
    wire_api: 'responses',
    experimental_bearer_token: input.token,
  };
  base.model_provider = providerKey;
  base.model = input.model ?? 'ft-auto';
  if (input.modelCatalogJson) base.model_catalog_json = input.modelCatalogJson;
  base.model_providers = providers;
  return base;
}

export function removeCodexConfig(existing: unknown): Record<string, unknown> {
  const providerKey = OPENCODE_PROVIDER_KEY;
  const base = isPlainObject(existing) ? structuredClone(existing) : {};
  if (isPlainObject(base.model_providers)) {
    const providers = { ...(base.model_providers as Record<string, unknown>) };
    delete providers[providerKey];
    if (Object.keys(providers).length) base.model_providers = providers;
    else delete base.model_providers;
  }
  if (base.model_provider === providerKey) {
    delete base.model_provider;
    if (base.model === 'ft-auto') delete base.model;
  }
  return base;
}

export interface GeminiDirectBuildInput {
  apiKey: string;
  baseUrl?: string;
}

/** Gemini CLI V1 直连模式所需环境变量（不经过本地网关）。 */
export function buildGeminiDirectEnv(input: GeminiDirectBuildInput): Record<string, string> {
  const env: Record<string, string> = { GEMINI_API_KEY: input.apiKey };
  if (input.baseUrl) env.GOOGLE_GEMINI_BASE_URL = input.baseUrl.replace(/\/+$/, '');
  return env;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 递归合并补丁（对象合并，数组与标量覆盖）。用于设置类 JSON 配置。 */
export function deepMerge<T extends Record<string, unknown>>(base: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = out[key];
    if (isPlainObject(current) && isPlainObject(value)) {
      out[key] = deepMerge(current, value);
    } else {
      out[key] = value;
    }
  }
  return out as T;
}
