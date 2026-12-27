import { estimateTextTokens, type ProviderConfig } from '@freetoken/core';
import type { GatewayConfigSnapshot } from './runtime';

type CooldownPolicy = () => GatewayConfigSnapshot['transientCooldown'];

const windowMs = 60_000;
const queueTimeout = 65_000;
type Entry = { start: number; end?: number; tokens: number };
type Waiter = { tokens: number; probe: boolean; deadline: number; resolve: (result: Admission) => void; detach: () => void };
type Admission = { ok: true; finish: (status: number, tokens?: number, retryMs?: number | null) => void }
  | { ok: false; status: number; message: string; retry?: number };

function group(p: ProviderConfig) {
  return p.limits?.account ? `account:${p.limits.account}` : `provider:${p.id}`;
}

function minimum(values: (number | undefined)[]) {
  const set = values.filter((v): v is number => v !== undefined && v > 0);
  return set.length ? Math.min(...set) : undefined;
}

class Bucket {
  entries: Entry[] = [];
  queue: Waiter[] = [];
  failures = 0;
  failureUntil = 0;
  until = 0;
  reason = '';
  concurrency = 2;
  rpmLimit?: number;
  tpmLimit?: number;
  timer?: ReturnType<typeof setTimeout>;

  constructor(private now: () => number, private policy: CooldownPolicy) {}

  configure(providers: ProviderConfig[]) {
    if (this.policy()?.enabled === false) this.failureUntil = this.failures = 0;
    this.concurrency = minimum(providers.map(p => p.limits?.concurrency ?? 2)) ?? 2;
    this.rpmLimit = minimum(providers.map(p => p.limits?.rpm));
    this.tpmLimit = minimum(providers.map(p => p.limits?.tpm));
  }

  stats(tokens = 0, probe = false) {
    const now = this.now();
    this.entries = this.entries.filter(e => e.end === undefined || e.end > now - windowMs);
    const recent = this.entries.filter(e => e.start > now - windowMs);
    const active = this.entries.filter(e => e.end === undefined).length;
    const tpm = this.entries.reduce((sum, e) => sum + e.tokens, 0);
    const rpm = recent.length;
    let wait = this.until > now && Number.isFinite(this.until) ? this.until - now : 0;
    const paused = !probe && this.failureUntil > now;
    if (paused) wait = Math.max(wait, this.failureUntil - now);
    if (this.rpmLimit && rpm >= this.rpmLimit) wait = Math.max(wait, recent[rpm - this.rpmLimit]!.start + windowMs - now);
    if (this.tpmLimit && tpm + tokens > this.tpmLimit) {
      let excess = tpm + tokens - this.tpmLimit;
      for (const e of this.entries.filter(e => e.end !== undefined).sort((a,b) => a.end! - b.end!)) {
        wait = Math.max(wait, e.end! + windowMs - now);
        excess -= e.tokens;
        if (excess <= 0) break;
      }
      if (excess > 0) wait = Math.max(wait, windowMs);
    }
    return { active, queued: this.queue.length, rpm, tpm, concurrency: this.concurrency, rpmLimit: this.rpmLimit,
      tpmLimit: this.tpmLimit, waitSeconds: Math.ceil(wait / 1000), reason: this.until > now ? this.reason : paused ? '连续失败，暂停调用' : '' };
  }

  admit(tokens: number, signal?: AbortSignal, probe = false): Promise<Admission> {
    if (signal?.aborted) return Promise.resolve({ ok: false, status: 499, message: '客户端已断开' });
    if (this.queue.length >= 32) return Promise.resolve({ ok: false, status: 429, message: '上游等待队列已满', retry: 1 });
    return new Promise(resolve => {
      const cancel = () => {
        this.queue = this.queue.filter(w => w !== waiter);
        resolve({ ok: false, status: 499, message: '客户端已断开' });
        this.pump();
      };
      const waiter = { tokens, probe, deadline: this.now() + (probe ? 0 : queueTimeout), resolve, detach: () => signal?.removeEventListener('abort', cancel) };
      signal?.addEventListener('abort', cancel, { once: true });
      this.queue.push(waiter);
      this.pump();
    });
  }

  pump() {
    clearTimeout(this.timer);
    for (const w of [...this.queue]) {
      const s = this.stats(w.tokens, w.probe);
      const oversized = this.tpmLimit && w.tokens > this.tpmLimit;
      const busy = this.queue[0] !== w || s.active >= this.concurrency || s.waitSeconds > 0;
      if (!oversized && !s.reason && busy && w.deadline > this.now()) continue;
      this.queue.splice(this.queue.indexOf(w), 1);
      w.detach();
      if (s.reason || oversized || busy) {
        w.resolve({ ok: false, status: this.until === Infinity ? 401 : oversized ? 400 : 429,
          message: s.reason || (oversized ? '单次预估用量超过 TPM 限额，请缩短输入或降低输出上限' : '上游调用繁忙或已达限额'),
          retry: this.until !== Infinity && !oversized ? s.waitSeconds || 1 : undefined });
        continue;
      }
      const entry: Entry = { start: this.now(), tokens: w.tokens };
      this.entries.push(entry);
      w.resolve({ ok: true, finish: (status, tokens, retryMs) => {
        if (entry.end !== undefined) return;
        entry.end = this.now();
        entry.tokens = tokens ?? entry.tokens;
        const policy = this.policy();
        if (!w.probe && status !== 499) {
          const networkError = status === 0;
          this.failures = (networkError || status >= 500) && policy?.enabled !== false ? this.failures + 1 : 0;
          if (this.failures >= 3 && !retryMs) {
            this.failureUntil = entry.end + 1000 * (networkError ? policy?.networkSeconds ?? 5 : policy?.serverSeconds ?? 30);
          }
        }
        if (status === 401) {
          this.until = Infinity;
          this.reason = '401 凭据暂停，请检查密钥后重置';
        } else if (status === 429 || retryMs) {
          const until = entry.end + (retryMs || 30_000);
          if (until > this.until) {
            this.until = until;
            this.reason = status === 429 ? '429 上游限流' : `HTTP ${status} 上游要求等待`;
          }
        }
        this.pump();
      } });
    }
    const head = this.queue[0];
    if (head) {
      const wait = this.stats(head.tokens).waitSeconds * 1000;
      this.timer = setTimeout(() => this.pump(), Math.max(1, Math.min(head.deadline - this.now(), wait || queueTimeout)));
    }
  }
}

export class Protection {
  revision = 0;
  private buckets = new Map<string, Bucket>();
  constructor(private providers: () => ProviderConfig[], private now: () => number, private policy: CooldownPolicy = () => undefined) {}

  snapshot() {
    return [...this.buckets].flatMap(([key, b]) => {
      const providerIds = this.providers().filter(p => group(p) === key).map(p => p.id);
      return providerIds.length ? [{ providerIds, ...b.stats(b.queue[0]?.tokens) }] : [];
    });
  }

  reconfigure() {
    this.revision++;
    for (const [key, b] of this.buckets) {
      for (const waiter of b.queue.splice(0)) {
        waiter.detach();
        waiter.resolve({ ok: false, status: 409, message: '网关配置已更新，请重新提交请求' });
      }
      clearTimeout(b.timer);
      b.configure(this.providers().filter(p => p.enabled && group(p) === key));
    }
  }

  reset(provider?: ProviderConfig) {
    for (const [key, b] of this.buckets) {
      if (provider && group(provider) !== key) continue;
      if (b.until === Infinity) b.until = 0;
      b.failures = 0;
      b.failureUntil = 0;
    }
  }

  acquire(p: ProviderConfig, body: Record<string, unknown>, signal?: AbortSignal, probe = false): Promise<Admission> {
    if (p.limits?.plan === 'restricted') return Promise.resolve({ ok: false, status: 403, message: '限定用途套餐已禁止网关转发' });
    const key = group(p);
    const b = this.buckets.get(key) ?? new Bucket(this.now, this.policy);
    this.buckets.set(key, b);
    b.configure([p, ...this.providers().filter(x => x.enabled && group(x) === key)]);
    const output = Number(body.max_completion_tokens ?? body.max_tokens ?? 0);
    const tokens = estimateTextTokens(JSON.stringify(body)) + (Number.isSafeInteger(output) && output > 0 ? output : 0);
    return b.admit(tokens, signal, probe);
  }
}
