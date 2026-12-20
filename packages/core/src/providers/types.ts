export type ProviderProtocol = 'openai' | 'anthropic' | 'gemini' | 'openai-responses';

export type RoutingMode = 'normal' | 'free';

export type ModelTag = 'fast' | 'smart' | 'reasoning' | 'free' | (string & {});

export type ResetPeriod = 'one_time' | 'daily' | 'monthly' | 'rolling' | 'permanent' | 'unknown';

export interface ModelQuotaConfig {
  /** 额度总量（如 tokens 数、请求数），null/undefined 表示未知只按观测冷却 */
  value?: number | null;
  unit?: 'tokens' | 'credits' | 'requests' | (string & {});
  resetPeriod?: ResetPeriod;
  resetTz?: string;
  /** 平台文档来源链接（可选） */
  sourceUrl?: string;
  /** 用量达到额度的该比例即视为耗尽，默认 0.98 */
  softLimitRatio?: number;
}

export interface ModelConfig {
  /** 上游真实模型 ID */
  id: string;
  label?: string;
  /** 是否参与 free 模式自动切换 */
  free?: boolean;
  inputPer1m?: number | null;
  outputPer1m?: number | null;
  cacheReadPer1m?: number | null;
  outputPricePer1m?: number | null;
  currency?: 'CNY' | 'USD' | (string & {});
  contextWindow?: number | null;
  tags?: ModelTag[];
  quota?: ModelQuotaConfig | null;
  enabled?: boolean;
}

export interface UpstreamLimits {
  account?: string;
  concurrency?: number;
  rpm?: number;
  tpm?: number;
  plan?: 'api' | 'free' | 'restricted';
}

export interface ProviderConfig {
  limits?: UpstreamLimits;
  id: string;
  name: string;
  /** 关联情报平台 slug（可选，用于展示与价格参考） */
  slug?: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  /** 仅在主进程/网关内部持有真实密钥；渲染进程拿到的对象中该字段为空字符串 */
  apiKey: string;
  /** 渲染进程展示用：是否已保存密钥与末 4 位 */
  hasApiKey?: boolean;
  apiKeyLast4?: string | null;
  models: ModelConfig[];
  /** 数值越小越优先，默认 100 */
  priority: number;
  enabled: boolean;
  headers?: Record<string, string>;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CustomAlias {
  /** 形如 ft-x-coding */
  id: string;
  label: string;
  /** 形如 providerId:modelId，按顺序路由 */
  targets: string[];
}

export interface VirtualModelInfo {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
}

export const BUILTIN_VIRTUAL_MODELS: VirtualModelInfo[] = [
  {
    id: 'ft-auto',
    name: 'Ftoken Auto',
    description: '跟随当前模式：普通模式按供应商顺序，免费模式自动切换免费模型',
    builtin: true,
  },
  {
    id: 'ft-free',
    name: 'Ftoken Free',
    description: '始终只使用免费模型，额度耗尽/限流自动切换到下一个免费模型，不回退到付费',
    builtin: true,
  },
  {
    id: 'ft-normal',
    name: 'Ftoken Normal',
    description: '始终按供应商优先级顺序使用所有已启用模型',
    builtin: true,
  },
  {
    id: 'ft-fast',
    name: 'Ftoken Fast',
    description: '只使用打了 fast 标签的模型，按优先级路由',
    builtin: true,
  },
  {
    id: 'ft-smart',
    name: 'Ftoken Smart',
    description: '只使用打了 smart 标签的模型，按优先级路由',
    builtin: true,
  },
  {
    id: 'ft-reasoning',
    name: 'Ftoken Reasoning',
    description: '只使用打了 reasoning 标签的模型，按优先级路由',
    builtin: true,
  },
];
