import type { IntelProvider } from '@freetoken/core';

export type ClaimGuideTone = 'accent' | 'ok' | 'violet' | 'warn';

export interface PlatformClaimGuide {
  slug: string;
  /** 简短标签，例如「注册送免费额度」「免费层」 */
  badge: string | null;
  tone: ClaimGuideTone;
  /** 是否在「注册即有免费额度」推荐列表中优先展示 */
  featured: boolean;
  summary: string;
  steps: string[];
  /** 控制台 API Key 页面（用于「直接打开 API Key 页面」快捷按钮） */
  keyPageUrl: string | null;
  /** 平台未提供 /models 时用于兜底的模型 ID */
  suggestedModels: string[];
  /** 额外提示，例如自动配置的 Base URL */
  tip: string | null;
}

export type ClaimGuideProvider = Pick<IntelProvider, 'slug' | 'name' | 'console_url' | 'website' | 'api_base_url' | 'protocol'> & {
  console_url?: string | null;
  website?: string | null;
  api_base_url?: string | null;
  protocol?: string | null;
};

interface GuideOverride {
  badge?: string;
  tone?: ClaimGuideTone;
  featured?: boolean;
  summary?: string;
  steps?: string[];
  keyPageUrl?: string;
  suggestedModels?: string[];
  tip?: string;
}

const GUIDE_OVERRIDES: Record<string, GuideOverride> = {
  'aliyun-bailian': {
    badge: '注册/开通送免费额度',
    tone: 'ok',
    featured: true,
    summary:
      '首次开通阿里云百炼会自动发放新人免费额度，无需手动领取；开通后在控制台创建 API Key 即可自动完成供应商配置。',
    steps: [
      '打开阿里云百炼控制台并登录；没有阿里云账号先注册并完成实名认证。',
      '首次使用按页面提示开通百炼服务。新人免费额度由系统自动发放（通常 2 小时内生效，是否到账及剩余额度以控制台展示为准），无需手动领取。',
      '进入「API Key」页面（右上角可切换地域，Base URL 需与地域匹配；默认华北2北京）。点击创建 API Key，完整密钥通常只在创建成功时显示一次，请立即复制。',
      '回到右侧粘贴 API Key，或停留在密钥页面等待自动检测；Ftoken 会自动加密保存、导入供应商并同步本地网关。',
      '若平台未返回模型列表，可点击「填入推荐模型」补全 qwen-plus / qwen-turbo 等模型 ID，再点「更新供应商配置」。',
    ],
    keyPageUrl: 'https://bailian.console.aliyun.com/?apiKey=1',
    suggestedModels: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen-long'],
    tip: '将自动配置 Base URL：https://dashscope.aliyuncs.com/compatible-mode/v1',
  },
  siliconflow: {
    badge: '注册送额度',
    tone: 'ok',
    featured: true,
    summary: '硅基流动新用户注册后可领取免费额度，部分模型长期免费；注册并创建 API Key 后会自动完成配置。',
    steps: [
      '打开硅基流动控制台并注册/登录账号。',
      '按控制台提示查看新用户免费额度（额度和有效期以平台页面为准）。',
      '进入「API 密钥」页面，新建并复制 API Key（形如 sk-...）。',
      '回到右侧粘贴 API Key，或停留在密钥页面等待自动检测；Ftoken 会自动保存密钥、导入供应商并同步本地网关。',
    ],
    keyPageUrl: 'https://cloud.siliconflow.cn/account/ak',
  },
  modelscope: {
    badge: '每日免费调用',
    tone: 'accent',
    featured: true,
    summary: '魔搭社区绑定阿里云账号后可获得免费 API 调用额度，使用访问令牌即可完成配置。',
    steps: [
      '打开魔搭社区并登录（需要绑定阿里云账号）。',
      '进入「访问令牌 / Access Token」页面，复制已有令牌或新建一个。',
      '回到右侧粘贴令牌，或停留在令牌页面等待自动检测。',
      'Ftoken 会自动保存密钥、创建供应商并同步本地网关。',
    ],
    keyPageUrl: 'https://modelscope.cn/my/myaccesstoken',
  },
  zhipu: {
    badge: '有免费模型',
    tone: 'accent',
    featured: true,
    summary: '智谱开放平台提供免费模型（如 GLM Flash 系列），注册登录后创建 API Key 即可使用。',
    steps: [
      '打开智谱开放平台并注册/登录账号。',
      '进入「API Keys」页面（用户中心 → API 密钥），新建并复制 Key。',
      '回到右侧粘贴 Key，或停留在页面等待自动检测。',
      'Ftoken 会自动配置 Base URL、导入供应商并同步本地网关。',
    ],
    keyPageUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  },
  'google-ai-studio': {
    badge: '免费层',
    tone: 'accent',
    featured: true,
    summary: 'Google AI Studio 提供 Gemini API 免费层，登录 Google 账号后即可创建 API Key。',
    steps: [
      '打开 Google AI Studio 并登录 Google 账号（需自备可访问 Google 的网络环境）。',
      '进入「Get API key」页面，创建并复制 API Key。',
      '回到右侧粘贴 Key，或停留在页面等待自动检测。',
      'Ftoken 会自动保存 Key、导入供应商并同步本地网关；模型列表会自动获取。',
    ],
    keyPageUrl: 'https://aistudio.google.com/apikey',
  },
  groq: {
    badge: '免费层',
    tone: 'accent',
    featured: true,
    summary: 'Groq Cloud 提供免费层额度，登录后创建 API Key 即可在 Ftoken 中自动配置。',
    steps: [
      '打开 Groq Cloud 控制台并注册/登录账号。',
      '进入「API Keys」页面，新建并复制 API Key。',
      '回到右侧粘贴 API Key，或停留在页面等待自动检测。',
      'Ftoken 会自动保存密钥、导入供应商并同步本地网关。',
    ],
    keyPageUrl: 'https://console.groq.com/keys',
  },
  openrouter: {
    badge: '免费模型',
    tone: 'accent',
    featured: true,
    summary: 'OpenRouter 提供带 :free 后缀的免费模型，注册登录后创建 API Key 即可自动配置。',
    steps: [
      '打开 OpenRouter 并注册/登录账号。',
      '进入「Keys」页面，新建并复制 API Key（形如 sk-or-v1-...）。',
      '回到右侧粘贴 API Key，或停留在页面等待自动检测。',
      'Ftoken 会自动保存密钥、导入供应商并同步本地网关。',
    ],
    keyPageUrl: 'https://openrouter.ai/keys',
  },
  cerebras: {
    badge: '免费层',
    tone: 'accent',
    featured: true,
    summary: 'Cerebras Cloud 提供免费层额度，注册登录后创建 API Key 即可自动配置。',
    steps: [
      '打开 Cerebras Cloud 控制台并注册/登录账号。',
      '进入「API Keys」页面，新建并复制 API Key。',
      '回到右侧粘贴 API Key，或停留在页面等待自动检测。',
      'Ftoken 会自动保存密钥、导入供应商并同步本地网关。',
    ],
    keyPageUrl: 'https://cloud.cerebras.ai',
  },
  mistral: {
    badge: '免费层',
    tone: 'accent',
    featured: true,
    summary: 'Mistral AI 控制台提供免费层/试用额度，登录后创建 API Key 即可自动配置。',
    steps: [
      '打开 Mistral 控制台并注册/登录账号。',
      '进入「API Keys」页面，创建并复制 API Key。',
      '回到右侧粘贴 API Key，或停留在页面等待自动检测。',
      'Ftoken 会自动保存密钥、导入供应商并同步本地网关。',
    ],
    keyPageUrl: 'https://console.mistral.ai/api-keys',
  },
  volcengine: {
    badge: '新用户送额度',
    tone: 'ok',
    featured: true,
    summary: '火山方舟常为新用户提供免费额度/体验额度；按控制台指引开通并创建 API Key 即可自动配置。',
    steps: [
      '打开火山方舟控制台并登录；没有账号先注册。',
      '按页面提示开通火山方舟相关服务，查看新用户免费额度/体验额度（以控制台页面为准）。',
      '在「API Key 管理」页面创建并复制 API Key。',
      '回到右侧粘贴 API Key，或停留在页面等待自动检测；Ftoken 会自动保存并导入供应商。',
      '若未自动获取到模型 ID，可在右侧手动填写推理接入点/模型 ID 后更新供应商配置。',
    ],
    keyPageUrl: 'https://console.volcengine.com/ark',
  },
  'baidu-qianfan': {
    badge: '新用户送额度',
    tone: 'ok',
    featured: true,
    summary: '百度千帆常为新用户提供免费额度或代金券；开通服务后创建 API Key 即可自动配置。',
    steps: [
      '打开百度智能云千帆控制台并登录；没有账号先注册（按要求完成实名认证）。',
      '按页面提示开通千帆大模型平台服务，并查看新用户免费额度/代金券（以控制台页面为准）。',
      '进入 API Key 管理页面，创建并复制 API Key。',
      '回到右侧粘贴 API Key，或停留在页面等待自动检测；Ftoken 会自动保存并导入供应商。',
    ],
    keyPageUrl: 'https://console.bce.baidu.com/qianfan',
  },
  'tencent-hunyuan': {
    badge: '有免费模型',
    tone: 'accent',
    featured: true,
    summary: '腾讯混元开放平台提供免费模型/新用户额度，登录后创建 API Key 即可自动配置。',
    steps: [
      '打开腾讯云混元控制台并登录；没有账号先注册。',
      '按页面提示开通混元服务，并查看免费模型或新用户额度（以控制台页面为准）。',
      '进入 API Key 管理页面，创建并复制 API Key。',
      '回到右侧粘贴 API Key，或停留在页面等待自动检测；Ftoken 会自动保存并导入供应商。',
    ],
    keyPageUrl: 'https://console.cloud.tencent.com/hunyuan',
  },
  'nvidia-nim': {
    badge: '免费开发额度',
    tone: 'accent',
    featured: true,
    summary: 'NVIDIA NIM 为开发者提供免费开发额度，登录后创建 API Key 即可自动配置。',
    steps: [
      '打开 NVIDIA NIM / build.nvidia.com 并登录（需要 NVIDIA 账号）。',
      '在账号或模型页面生成并复制 API Key（形如 nvapi-...）。',
      '回到右侧粘贴 API Key，或停留在页面等待自动检测。',
      'Ftoken 会自动保存密钥、导入供应商并同步本地网关。',
    ],
    keyPageUrl: 'https://build.nvidia.com',
  },
  cohere: {
    badge: '试用 Key',
    tone: 'accent',
    featured: true,
    summary: 'Cohere 提供免费试用 Key，登录控制台后创建 API Key 即可自动配置。',
    steps: [
      '打开 Cohere Dashboard 并注册/登录账号。',
      '进入「API Keys」页面，创建或复制试用 API Key。',
      '回到右侧粘贴 API Key，或停留在页面等待自动检测。',
      'Ftoken 会自动保存密钥、导入供应商并同步本地网关。',
    ],
    keyPageUrl: 'https://dashboard.cohere.com/api-keys',
  },
};

/** 推荐优先展示的「注册即有免费额度 / 免费模型」平台（按推荐顺序） */
export const SIGNUP_FREE_PLATFORM_SLUGS: string[] = [
  'aliyun-bailian',
  'siliconflow',
  'modelscope',
  'zhipu',
  'google-ai-studio',
  'groq',
  'openrouter',
  'cerebras',
  'mistral',
  'volcengine',
  'baidu-qianfan',
  'tencent-hunyuan',
  'nvidia-nim',
  'cohere',
];

function defaultSteps(provider: ClaimGuideProvider): string[] {
  const name = provider.name || provider.slug;
  return [
    `打开 ${name} 控制台并登录；没有账号就先注册（很多平台注册后即送免费额度或免费模型，具体以平台页面为准）。`,
    '在控制台找到「API Keys / 密钥管理」页面，新建并复制 API Key。',
    '回到 Ftoken 右侧粘贴 API Key，或停留在密钥页面等待自动检测；Ftoken 会自动加密保存密钥并导入供应商。',
    '导入后会自动同步本地网关；若模型列表未自动获取，可在右侧手动填写模型 ID。',
  ];
}

export function getPlatformClaimGuide(provider: ClaimGuideProvider): PlatformClaimGuide {
  const slug = String(provider.slug ?? '').trim();
  const override = GUIDE_OVERRIDES[slug] ?? {};
  const name = provider.name || slug || '平台';
  const keyPageUrl =
    override.keyPageUrl ||
    (provider.console_url && provider.console_url.trim() !== '' ? provider.console_url : null) ||
    (provider.website && provider.website.trim() !== '' ? provider.website : null);
  const apiBaseUrl = provider.api_base_url && provider.api_base_url.trim() !== '' ? provider.api_base_url.trim() : null;
  return {
    slug,
    badge: override.badge ?? null,
    tone: override.tone ?? 'accent',
    featured: override.featured === true,
    summary:
      override.summary ??
      `登录 ${name} 后创建并复制 API Key，Ftoken 会自动完成密钥保存、供应商配置与本地网关同步。很多平台注册后就有免费额度或免费模型，具体以平台页面为准。`,
    steps: override.steps && override.steps.length > 0 ? override.steps : defaultSteps(provider),
    keyPageUrl,
    suggestedModels: override.suggestedModels ? [...override.suggestedModels] : [],
    tip: override.tip ?? (apiBaseUrl ? `将自动配置 Base URL：${apiBaseUrl}` : null),
  };
}

/** 平台未提供 /models 或自动获取失败时的兜底模型 ID（目前仅收录明确常用的平台） */
export function recommendedModelsForPlatform(slug: string | null | undefined): string[] {
  const key = String(slug ?? '').trim().toLowerCase();
  if (!key) return [];
  const models = GUIDE_OVERRIDES[key]?.suggestedModels;
  return models ? [...models] : [];
}
