import { estimateTextTokens } from './estimate';
import type { UsageRecord } from '../usage';

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
}

export interface PriceLike {
  inputPer1m?: number | null;
  outputPer1m?: number | null;
  cacheReadPer1m?: number | null;
  currency?: string;
}

export function toInt(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

/** 解析 OpenAI 兼容响应中的 usage 字段（含缓存命中详情）。 */
export function normalizeOpenAIUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const u = raw as Record<string, unknown>;
  const prompt = toInt(u.prompt_tokens ?? u.input_tokens);
  const completion = toInt(u.completion_tokens ?? u.output_tokens);
  const totalRaw = toInt(u.total_tokens);
  if (prompt === 0 && completion === 0 && totalRaw === 0 && u.prompt_tokens === undefined && u.completion_tokens === undefined) {
    return null;
  }
  const details = (u.prompt_tokens_details ?? u.input_tokens_details ?? {}) as Record<string, unknown>;
  const cached = toInt(details.cached_tokens ?? u.cached_tokens ?? u.prompt_cache_hit_tokens);
  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: totalRaw || prompt + completion,
    cachedTokens: Math.min(cached, prompt),
  };
}

export function estimateUsage(messages: unknown, completionText: string): TokenUsage {
  const promptText = typeof messages === 'string' ? messages : JSON.stringify(messages ?? '');
  const promptTokens = estimateTextTokens(promptText);
  const completionTokens = estimateTextTokens(completionText);
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    cachedTokens: 0,
  };
}

/**
 * 计算单次请求费用（返回主要币种数值，保留 6 位小数）。
 * 未配置输入/输出价格时返回 null（不计入费用曲线）。
 */
export function computeCost(usage: TokenUsage, price: PriceLike, isFree = false): number | null {
  if (isFree) return 0;
  const hasInput = price.inputPer1m !== null && price.inputPer1m !== undefined;
  const hasOutput = price.outputPer1m !== null && price.outputPer1m !== undefined;
  if (!hasInput && !hasOutput) return null;
  const inputPrice = hasInput ? Number(price.inputPer1m) : 0;
  const outputPrice = hasOutput ? Number(price.outputPer1m) : 0;
  const cachePrice =
    price.cacheReadPer1m !== null && price.cacheReadPer1m !== undefined
      ? Number(price.cacheReadPer1m)
      : inputPrice;
  const cached = Math.min(usage.cachedTokens, usage.promptTokens);
  const billableInput = Math.max(0, usage.promptTokens - cached);
  const cost = (billableInput * inputPrice + cached * cachePrice + usage.completionTokens * outputPrice) / 1_000_000;
  if (!Number.isFinite(cost)) return null;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export function makeUsageRecord(input: Omit<UsageRecord, 'id' | 'timestamp'> & { id?: string; timestamp?: number }): UsageRecord {
  return {
    ...input,
    id: input.id ?? cryptoRandomId(),
    timestamp: input.timestamp ?? Date.now(),
  };
}

function cryptoRandomId(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (g.crypto?.randomUUID) return g.crypto.randomUUID();
  return `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
