import type { UsageRecord } from '@freetoken/core';
import type { UsageAnalytics, UsageBreakdownRow, UsageBucket, UsageRange } from '@shared/api';
import type { AppDatabase } from './db';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface UsageRow {
  id: string;
  timestamp: number;
  requested_model: string;
  canonical_model: string;
  mode: string;
  endpoint: string;
  provider_id: string;
  provider_name: string;
  model_id: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cached_tokens: number;
  cost: number | null;
  currency: string;
  latency_ms: number;
  stream: number;
  attempts: number;
  status: string;
  error_code: string | null;
  estimated: number;
  session_key: string | null;
}

export function rangeStart(range: UsageRange, now = Date.now()): number | null {
  switch (range) {
    case '24h':
      return now - DAY;
    case '7d':
      return now - 7 * DAY;
    case '30d':
      return now - 30 * DAY;
    default:
      return null;
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function localDayStart(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function hourLabel(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:00`;
}

function dayLabel(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function monthLabel(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

interface BucketAcc {
  key: string;
  label: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  costCny: number;
  costUsd: number;
  costOther: number;
  requests: number;
  successes: number;
}

function newBucket(key: string, label: string): BucketAcc {
  return {
    key,
    label,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    costCny: 0,
    costUsd: 0,
    costOther: 0,
    requests: 0,
    successes: 0,
  };
}

function addToBucket(b: BucketAcc, r: UsageRow): void {
  b.promptTokens += r.prompt_tokens;
  b.completionTokens += r.completion_tokens;
  b.totalTokens += r.total_tokens;
  b.cachedTokens += r.cached_tokens;
  b.requests += 1;
  if (r.status === 'ok') b.successes += 1;
  if (r.cost !== null && r.cost !== undefined) {
    if (r.currency === 'USD') b.costUsd += r.cost;
    else if (r.currency === 'CNY') b.costCny += r.cost;
    else b.costOther += r.cost;
  }
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function toRecord(r: UsageRow): UsageRecord {
  return {
    id: r.id,
    timestamp: r.timestamp,
    requestedModel: r.requested_model,
    canonicalModel: r.canonical_model,
    mode: r.mode === 'free' ? 'free' : 'normal',
    endpoint: r.endpoint,
    providerId: r.provider_id,
    providerName: r.provider_name,
    modelId: r.model_id,
    promptTokens: r.prompt_tokens,
    completionTokens: r.completion_tokens,
    totalTokens: r.total_tokens,
    cachedTokens: r.cached_tokens,
    cost: r.cost,
    currency: r.currency,
    latencyMs: r.latency_ms,
    stream: r.stream === 1,
    attempts: r.attempts,
    status: r.status === 'ok' ? 'ok' : 'error',
    ...(r.error_code ? { errorCode: r.error_code } : {}),
    ...(r.estimated === 1 ? { estimated: true } : {}),
    ...(r.session_key ? { sessionKey: r.session_key } : {}),
  };
}

export class UsageService {
  constructor(private readonly db: AppDatabase) {}

  insert(record: UsageRecord): void {
    this.db.run(
      `INSERT OR REPLACE INTO usage_records (
        id, timestamp, requested_model, canonical_model, mode, endpoint, provider_id, provider_name, model_id,
        prompt_tokens, completion_tokens, total_tokens, cached_tokens, cost, currency, latency_ms, stream,
        attempts, status, error_code, estimated, session_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        record.timestamp,
        record.requestedModel,
        record.canonicalModel,
        record.mode,
        record.endpoint,
        record.providerId,
        record.providerName,
        record.modelId,
        record.promptTokens,
        record.completionTokens,
        record.totalTokens,
        record.cachedTokens,
        record.cost,
        record.currency || 'CNY',
        record.latencyMs,
        record.stream ? 1 : 0,
        record.attempts,
        record.status,
        record.errorCode ?? null,
        record.estimated ? 1 : 0,
        record.sessionKey ?? null,
      ],
    );
  }

  clear(): void {
    this.db.run('DELETE FROM usage_records');
  }

  recent(limit = 50): UsageRecord[] {
    const rows = this.db.all<UsageRow>('SELECT * FROM usage_records ORDER BY timestamp DESC LIMIT ?', [limit]);
    return rows.map(toRecord);
  }

  query(range: UsageRange, now = Date.now()): UsageAnalytics {
    const from = rangeStart(range, now);
    const rows = from === null
      ? this.db.all<UsageRow>('SELECT * FROM usage_records ORDER BY timestamp ASC')
      : this.db.all<UsageRow>('SELECT * FROM usage_records WHERE timestamp >= ? ORDER BY timestamp ASC', [from]);

    const buckets: BucketAcc[] = [];
    const bucketIndex = new Map<string, BucketAcc>();

    if (range === '24h') {
      const currentHour = Math.floor(now / HOUR) * HOUR;
      const start = currentHour - 23 * HOUR;
      for (let t = start; t <= currentHour; t += HOUR) {
        const b = newBucket(String(t), hourLabel(t));
        bucketIndex.set(b.key, b);
        buckets.push(b);
      }
      for (const r of rows) {
        const hourStart = Math.floor(r.timestamp / HOUR) * HOUR;
        const b = bucketIndex.get(String(hourStart));
        if (b) addToBucket(b, r);
      }
    } else if (range === '7d' || range === '30d') {
      const days = range === '7d' ? 7 : 30;
      const today = localDayStart(now);
      for (let i = days - 1; i >= 0; i--) {
        const dayTs = new Date(today);
        dayTs.setDate(dayTs.getDate() - i);
        const t = dayTs.getTime();
        const b = newBucket(`d:${t}`, dayLabel(t));
        bucketIndex.set(b.key, b);
        buckets.push(b);
      }
      for (const r of rows) {
        const t = localDayStart(r.timestamp);
        const b = bucketIndex.get(`d:${t}`);
        if (b) addToBucket(b, r);
      }
    } else {
      // all
      if (rows.length === 0) {
        buckets.push(newBucket('empty', '暂无数据'));
      } else {
        const first = rows[0]!.timestamp;
        const span = now - first;
        if (span > 62 * DAY) {
          const firstMonth = new Date(first);
          const cursor = new Date(firstMonth.getFullYear(), firstMonth.getMonth(), 1);
          const endMonth = new Date(now);
          const last = new Date(endMonth.getFullYear(), endMonth.getMonth(), 1);
          while (cursor.getTime() <= last.getTime()) {
            const t = cursor.getTime();
            const b = newBucket(`m:${t}`, monthLabel(t));
            bucketIndex.set(b.key, b);
            buckets.push(b);
            cursor.setMonth(cursor.getMonth() + 1);
          }
          for (const r of rows) {
            const d = new Date(r.timestamp);
            const t = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
            const b = bucketIndex.get(`m:${t}`);
            if (b) addToBucket(b, r);
          }
        } else {
          const firstDay = localDayStart(first);
          const today = localDayStart(now);
          const cursor = new Date(firstDay);
          while (cursor.getTime() <= today) {
            const t = cursor.getTime();
            const b = newBucket(`d:${t}`, dayLabel(t));
            bucketIndex.set(b.key, b);
            buckets.push(b);
            cursor.setDate(cursor.getDate() + 1);
          }
          for (const r of rows) {
            const t = localDayStart(r.timestamp);
            const b = bucketIndex.get(`d:${t}`);
            if (b) addToBucket(b, r);
          }
        }
      }
    }

    const byProviderMap = new Map<string, UsageBreakdownRow>();
    const byModelMap = new Map<string, UsageBreakdownRow>();
    const byModeMap = new Map<string, UsageBreakdownRow>();
    const summary = {
      totalRequests: rows.length,
      successRequests: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      costCny: 0,
      costUsd: 0,
      costOther: 0,
      avgLatencyMs: 0,
      streamRequests: 0,
      freeRequests: 0,
      freeTokens: 0,
    };
    let successLatencySum = 0;
    const bump = (map: Map<string, UsageBreakdownRow>, key: string, name: string, r: UsageRow): void => {
      let row = map.get(key);
      if (!row) {
        row = { key, name, requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, costCny: 0, costUsd: 0 };
        map.set(key, row);
      }
      row.requests += 1;
      row.promptTokens += r.prompt_tokens;
      row.completionTokens += r.completion_tokens;
      row.totalTokens += r.total_tokens;
      if (r.cost !== null && r.cost !== undefined) {
        if (r.currency === 'USD') row.costUsd += r.cost;
        else if (r.currency === 'CNY') row.costCny += r.cost;
      }
    };

    for (const r of rows) {
      summary.promptTokens += r.prompt_tokens;
      summary.completionTokens += r.completion_tokens;
      summary.totalTokens += r.total_tokens;
      summary.cachedTokens += r.cached_tokens;
      if (r.status === 'ok') {
        summary.successRequests += 1;
        successLatencySum += r.latency_ms;
      }
      if (r.stream === 1) summary.streamRequests += 1;
      if (r.mode === 'free') {
        summary.freeRequests += 1;
        summary.freeTokens += r.total_tokens;
      }
      if (r.cost !== null && r.cost !== undefined) {
        if (r.currency === 'USD') summary.costUsd += r.cost;
        else if (r.currency === 'CNY') summary.costCny += r.cost;
        else summary.costOther += r.cost;
      }
      bump(byProviderMap, r.provider_id, r.provider_name, r);
      bump(byModelMap, `${r.provider_id}:${r.model_id}`, `${r.provider_name} / ${r.model_id}`, r);
      bump(byModeMap, r.mode, r.mode === 'free' ? '免费模式' : '普通模式', r);
    }

    const finalizeBuckets: UsageBucket[] = buckets.map((b) => ({
      ...b,
      costCny: round6(b.costCny),
      costUsd: round6(b.costUsd),
      costOther: round6(b.costOther),
    }));
    const finalizeRows = (map: Map<string, UsageBreakdownRow>): UsageBreakdownRow[] =>
      [...map.values()]
        .map((r) => ({ ...r, costCny: round6(r.costCny), costUsd: round6(r.costUsd) }))
        .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);

    return {
      range,
      from,
      to: now,
      buckets: finalizeBuckets,
      byProvider: finalizeRows(byProviderMap),
      byModel: finalizeRows(byModelMap),
      byMode: finalizeRows(byModeMap),
      summary: {
        ...summary,
        avgLatencyMs: summary.successRequests > 0 ? Math.round(successLatencySum / summary.successRequests) : 0,
        costCny: round6(summary.costCny),
        costUsd: round6(summary.costUsd),
        costOther: round6(summary.costOther),
      },
      recent: [...rows].reverse().slice(0, 50).map(toRecord),
    };
  }
}
