import { z } from 'zod';

export const OFFER_KINDS = [
  'permanent_free',
  'daily_quota',
  'monthly_quota',
  'signup_credit',
  'voucher',
  'coupon',
  'event',
  'other',
] as const;

export const OFFER_KIND_LABELS: Record<string, string> = {
  permanent_free: '永久免费',
  daily_quota: '每日额度',
  monthly_quota: '每月额度',
  signup_credit: '注册赠金',
  voucher: '代金券',
  coupon: '优惠券',
  event: '限时活动',
  other: '其它',
};

export const offerKindSchema = z.enum(OFFER_KINDS).catch('other');

const nullableString = z
  .string()
  .nullish()
  .transform((v) => v ?? null);
const nullableNumber = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  });

export const evidenceSchema = z.object({
  url: z.string().default(''),
  quote: z.string().default(''),
  fetched_at: nullableString,
});

export const claimStepSchema = z
  .object({
    action: z
      .enum(['goto', 'click', 'fill', 'wait', 'waitFor', 'assertText', 'extract', 'human'])
      .catch('human'),
    selector: z.string().optional(),
    value: z.string().optional(),
    url: z.string().optional(),
    timeoutMs: z.number().optional(),
    saveAs: z.string().optional(),
  })
  .catch({ action: 'human' as const });

export const claimPlaybookSchema = z.object({
  id: z.number().optional(),
  platform: z.string().default(''),
  kind: z.enum(['api', 'browser', 'manual']).catch('manual'),
  steps: z.array(claimStepSchema).default([]),
  guide: z.array(z.string()).default([]),
  adapter_version: z.string().default('1'),
  last_tested_at: nullableString,
  success_rate: nullableNumber,
});

export const quotaSchema = z
  .object({
    value: nullableNumber,
    unit: nullableString,
    reset_period: nullableString,
    reset_tz: nullableString,
  })
  .partial()
  .transform((q) => ({
    value: q.value ?? null,
    unit: q.unit ?? null,
    reset_period: q.reset_period ?? null,
    reset_tz: q.reset_tz ?? null,
  }));

export const offerSchema = z.object({
  feedback: z.object({ ok: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), ratings: z.number().int().nonnegative(), stars: z.number().min(0).max(5) }).optional().catch(undefined),
  id: z.number(),
  provider_slug: nullableString,
  provider_name: nullableString,
  kind: offerKindSchema,
  title: z.string(),
  summary: nullableString,
  quota: quotaSchema.default({ value: null, unit: null, reset_period: null, reset_tz: null }),
  free_models: z.array(z.string()).default([]),
  eligibility: z.record(z.string(), z.unknown()).catch({}),
  rate_limits: z.record(z.string(), z.unknown()).catch({}),
  api_base_url: nullableString,
  protocol: nullableString,
  starts_at: nullableString,
  ends_at: nullableString,
  status: z.string().default('verified'),
  confidence: nullableNumber,
  last_verified_at: nullableString,
  source_url: nullableString,
  evidence: z.array(evidenceSchema).default([]),
  claim_playbooks: z.array(claimPlaybookSchema).default([]),
});

export const providerSchema = z.object({
  id: z.number(),
  slug: z.string(),
  name: z.string(),
  name_en: nullableString,
  website: nullableString,
  docs_url: nullableString,
  console_url: nullableString,
  api_base_url: nullableString,
  protocol: z.string().default('openai'),
  status: z.string().default('active'),
  regions: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  domains: z.array(z.string()).default([]),
  aliases: z.array(z.string()).default([]),
});

export const priceSchema = z.object({
  provider_slug: nullableString,
  model_id: z.string(),
  currency: z.string().default('CNY'),
  input_per_1m: nullableNumber,
  output_per_1m: nullableNumber,
  cache_read_per_1m: nullableNumber,
  cache_write_per_1m: nullableNumber,
  valid_from: nullableString,
});

export const snapshotSchema = z.object({
  version: z.string(),
  generated_at: z.string().default(() => new Date().toISOString()),
  events_cursor: z.number().int().default(0),
  providers: z.array(providerSchema).default([]),
  offers: z.array(offerSchema).default([]),
  prices: z.array(priceSchema).default([]),
});

export const intelEventSchema = z.object({
  id: z.number().int(),
  type: z.string(),
  title: z.string(),
  provider_id: nullableNumber,
  offer_id: nullableNumber,
  payload: z.record(z.string(), z.unknown()).catch({}),
  created_at: nullableString,
});

export const eventsResponseSchema = z.object({
  cursor: z.number().int(),
  events: z.array(intelEventSchema).default([]),
});

export const candidateSchema = z.object({
  id: z.number(),
  status: z.string().default('pending'),
  provider_slug: nullableString,
  provider_name: nullableString,
  is_new_provider: z.boolean().default(false),
  kind: z.string().default('other'),
  title: z.string().default(''),
  confidence: nullableNumber,
  evidence_verified: z.boolean().default(false),
  payload: z.record(z.string(), z.unknown()).catch({}),
});

export const submissionSchema = z.object({
  id: z.number(),
  url: z.string(),
  source: z.string().optional().default('link'),
  note: nullableString.optional(),
  status: z.string(),
  error: nullableString,
  result: z.record(z.string(), z.unknown()).nullish(),
  created_at: nullableString,
});

export const analyzeResponseSchema = z.object({
  submission: submissionSchema,
  candidates: z.array(candidateSchema).default([]),
  review_url: z.string().default(''),
});

export type Evidence = z.infer<typeof evidenceSchema>;
export type ClaimStep = z.infer<typeof claimStepSchema>;
export type ClaimPlaybook = z.infer<typeof claimPlaybookSchema>;
export type Offer = z.infer<typeof offerSchema>;
export type IntelProvider = z.infer<typeof providerSchema>;
export type PriceEntry = z.infer<typeof priceSchema>;
export type IntelSnapshot = z.infer<typeof snapshotSchema>;
export type IntelEvent = z.infer<typeof intelEventSchema>;
export type EventsResponse = z.infer<typeof eventsResponseSchema>;
export type Candidate = z.infer<typeof candidateSchema>;
export type AnalyzedSubmission = z.infer<typeof submissionSchema>;
export type AnalyzeResponse = z.infer<typeof analyzeResponseSchema>;

/**
 * 把领取攻略转换成可执行步骤：
 * - 有结构化 steps 时直接使用；
 * - 只有文字 guide（模型抽取的常见情况）时，把每条说明转换为等待用户确认的人工步骤；
 * - 返回空数组表示该攻略无法执行。
 */
export function resolveClaimSteps(playbook: Pick<ClaimPlaybook, 'steps' | 'guide'> | null | undefined): ClaimStep[] {
  if (!playbook) return [];
  if (Array.isArray(playbook.steps) && playbook.steps.length > 0) return playbook.steps;
  return (playbook.guide ?? [])
    .map((line) => String(line ?? '').trim())
    .filter((line) => line !== '')
    .map((value) => ({ action: 'human' as const, value }));
}

export function parseSnapshot(raw: unknown): IntelSnapshot {
  return snapshotSchema.parse(raw);
}

export function parseEventsResponse(raw: unknown): EventsResponse {
  return eventsResponseSchema.parse(raw);
}

export function parseAnalyzeResponse(raw: unknown): AnalyzeResponse {
  return analyzeResponseSchema.parse(raw);
}

/** 按域名后缀匹配平台（最长后缀优先，与后端 PlatformMatcher 保持一致）。 */
export function matchProviderByUrl(url: string, providers: IntelProvider[]): IntelProvider | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
  if (!host) return null;

  let best: IntelProvider | null = null;
  let bestLen = 0;
  for (const provider of providers) {
    for (const rawDomain of provider.domains) {
      const domain = rawDomain.toLowerCase().replace(/^\./, '');
      if (!domain) continue;
      if (host === domain || host.endsWith(`.${domain}`)) {
        if (domain.length > bestLen) {
          bestLen = domain.length;
          best = provider;
        }
      }
    }
  }
  return best;
}

/** 规范化用于去重的链接（桌面端预览分析前展示用）。 */
export function canonicalUrl(input: string): string {
  try {
    const url = new URL(input.trim());
    url.hash = '';
    const drop = ['spm', 'from', 'share_source'];
    for (const key of [...url.searchParams.keys()]) {
      if (key.toLowerCase().startsWith('utm_') || drop.includes(key.toLowerCase())) {
        url.searchParams.delete(key);
      }
    }
    url.searchParams.sort();
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
    return url.toString();
  } catch {
    return input.trim();
  }
}
