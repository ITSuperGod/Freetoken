import { Protection } from './protection';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BUILTIN_VIRTUAL_MODELS,
  computeCost,
  estimateUsage,
  normalizeOpenAIUsage,
  resolveCandidates,
  RoutingEngine,
  targetKey,
  type CustomAlias,
  type GatewayRuntimeSnapshot,
  type ProviderConfig,
  type RoutingMode,
  type TargetRef,
  type TokenUsage,
  type UsageRecord,
} from '@freetoken/core';

export interface GatewayConfigSnapshot {
  transientCooldown?: { enabled: boolean; networkSeconds: number; serverSeconds: number };
  routeOrders?: Record<string, string[]>;
  providers: ProviderConfig[];
  customAliases: CustomAlias[];
  mode: RoutingMode;
}

export type GatewayOutboundEvent =
  | { type: 'ready'; host: string; port: number; startedAt: number }
  | { type: 'usage'; record: UsageRecord }
  | { type: 'state'; snapshot: GatewayRuntimeSnapshot }
  | { type: 'config-applied'; mode: RoutingMode; providers: number; aliases: number }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string; at: number };

export interface ChatMeta {
  inbound: 'openai' | 'anthropic' | 'responses';
  endpoint: string;
  sessionKey?: string;
  signal?: AbortSignal;
}

export interface ChatHeaders {
  [key: string]: string;
}

export interface UsageBox {
  usage: TokenUsage | null;
  estimated: boolean;
  completionText: string;
  finished: boolean;
}

export interface ChatOk {
  ok: true;
  status: number;
  headers: ChatHeaders;
  target: TargetRef;
  mode: RoutingMode;
  attempts: number;
  stream: boolean;
  canonicalModel: string;
  body?: Record<string, unknown>;
  chunks?: AsyncGenerator<Record<string, unknown>, void, unknown>;
  usageBox: UsageBox;
}

export interface ChatErr {
  ok: false;
  status: number;
  headers: ChatHeaders;
  code: string;
  message: string;
  attempts: number;
  mode: RoutingMode;
}

export type ChatOutcome = ChatOk | ChatErr;

export interface GatewayRuntimeOptions {
  token: string;
  host?: string;
  port?: number;
  getConfig: () => GatewayConfigSnapshot;
  engine?: RoutingEngine;
  onEvent?: (event: GatewayOutboundEvent) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
  maxAttempts?: number;
  requestTimeoutMs?: number;
  stickyTtlMs?: number;
  stateFlushIntervalMs?: number;
}

export const GATEWAY_HOST = '127.0.0.1';
export const GATEWAY_PORT = 18610;

const QUOTA_LIKE_RE = /quota|insufficient|exhaust|balance|billing|credit|余额|额度|欠费|配额/i;

function defaultSessionKey(body: Record<string, unknown>): string | undefined {
  const metadata = body.metadata as Record<string, unknown> | undefined;
  const candidates: unknown[] = [
    body.prompt_cache_key,
    metadata?.user_id,
    body.user,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() !== '') return c.trim().slice(0, 200);
  }
  const messages = body.messages;
  if (Array.isArray(messages) && messages.length > 0) {
    // 用首条消息的文本做会话指纹，使同一对话的后续请求保持粘性（prompt cache 命中）
    let seed = '';
    for (const m of messages.slice(0, 3)) {
      const content = (m as { content?: unknown })?.content;
      if (typeof content === 'string') seed += content.slice(0, 200);
      else if (Array.isArray(content)) {
        for (const part of content.slice(0, 2)) {
          const text = (part as { text?: unknown })?.text;
          if (typeof text === 'string') seed += text.slice(0, 200);
        }
      }
    }
    if (seed.trim() === '') return undefined;
    let h = 5381;
    for (let i = 0; i < seed.length; i++) {
      h = ((h << 5) + h + seed.charCodeAt(i)) | 0;
    }
    return `fp-${(h >>> 0).toString(36)}`;
  }
  return undefined;
}

export function parseRetryAfterMs(headers: Headers): number | null {
  const msHeader = headers.get('retry-after-ms');
  if (msHeader) {
    const ms = Number(msHeader);
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  const retry = headers.get('retry-after');
  if (retry) {
    const seconds = Number(retry);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
    const date = Date.parse(retry);
    if (Number.isFinite(date)) {
      const diff = date - Date.now();
      if (diff > 0) return diff;
    }
  }
  return null;
}

function extractErrorMessage(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  try {
    const json = JSON.parse(trimmed) as Record<string, unknown>;
    const err = json.error;
    if (typeof err === 'string') return err;
    if (err && typeof err === 'object') {
      const msg = (err as Record<string, unknown>).message;
      if (typeof msg === 'string') return msg;
    }
    if (typeof json.message === 'string') return json.message;
    if (typeof json.msg === 'string') return json.msg;
  } catch {
    // 非 JSON 错误体
  }
  return trimmed.slice(0, 500);
}

/** 解析 OpenAI 兼容 SSE 流，产出每个 data JSON chunk。 */
export async function* parseOpenAISSE(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
  strict = false,
): AsyncGenerator<Record<string, unknown>, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flushBlock = (block: string): Record<string, unknown> | null | 'done' => {
    const dataLines: string[] = [];
    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trimStart();
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return null;
    const data = dataLines.join('\n').trim();
    if (!data) return null;
    if (data === '[DONE]') return 'done';
    try {
      const parsed = JSON.parse(data) as unknown;
      if (strict && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error();
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      if (strict) throw new Error('Invalid upstream SSE data');
      return null;
    }
  };

  try {
    while (true) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sepIndex = buffer.search(/\r?\n\r?\n/);
      while (sepIndex >= 0) {
        const block = buffer.slice(0, sepIndex);
        const sepMatch = /\r?\n\r?\n/.exec(buffer.slice(sepIndex));
        const sepLen = sepMatch ? sepMatch[0].length : 2;
        buffer = buffer.slice(sepIndex + sepLen);
        const parsed = flushBlock(block);
        if (parsed === 'done') return;
        if (parsed) yield parsed;
        sepIndex = buffer.search(/\r?\n\r?\n/);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() !== '') {
      const parsed = flushBlock(buffer);
      if (parsed && parsed !== 'done') yield parsed;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

export class GatewayRuntime {
  readonly token: string;
  readonly host: string;
  readonly port: number;
  readonly engine: RoutingEngine;
  startedAt: number | null = null;

  private readonly getConfig: () => GatewayConfigSnapshot;
  private readonly onEvent?: (event: GatewayOutboundEvent) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly maxAttempts: number;
  readonly protection: Protection;
  private readonly requestTimeoutMs: number;
  private readonly stateFlushIntervalMs: number;
  private lastStateFlushAt = 0;

  constructor(options: GatewayRuntimeOptions) {
    this.token = options.token;
    this.host = options.host ?? GATEWAY_HOST;
    this.port = options.port ?? GATEWAY_PORT;
    this.getConfig = options.getConfig;
    this.onEvent = options.onEvent;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.now = options.now ?? Date.now;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.protection = new Protection(() => this.getConfig().providers, this.now, () => this.getConfig().transientCooldown);
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10 * 60_000;
    this.stateFlushIntervalMs = options.stateFlushIntervalMs ?? 400;
    this.engine =
      options.engine ??
      new RoutingEngine({
        now: this.now,
        stickyTtlMs: options.stickyTtlMs,
        transientCooldown: () => this.getConfig().transientCooldown,
      });
  }

  config(): GatewayConfigSnapshot {
    return this.getConfig();
  }

  emits(): { emit: (e: GatewayOutboundEvent) => void } {
    return {
      emit: (event) => {
        try {
          this.onEvent?.(event);
        } catch {
          // 监听端异常不影响网关转发
        }
      },
    };
  }

  checkAuth(headers: { authorization?: string | null; apiKey?: string | null }): boolean {
    const expected = this.token;
    if (!expected) return true;
    const bearer = headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    const key = headers.apiKey?.trim();
    return bearer === expected || key === expected;
  }

  runtimeSnapshot() {
    const config = this.getConfig();
    const states = this.engine.snapshotState();
    const targetKeys = new Set<string>();
    for (const p of config.providers) {
      if (!p.enabled) continue;
      for (const m of p.models ?? []) {
        if (m.enabled === false) continue;
        targetKeys.add(targetKey({ providerId: p.id, modelId: m.id }));
      }
    }
    const targets = Object.values(states).filter((s) => targetKeys.has(s.key) || s.cooldownUntil || s.credentialInvalid);
    const freeStates = Object.values(states).filter((s) => {
      const p = config.providers.find((x) => x.id === s.providerId);
      const m = p?.models.find((x) => x.id === s.modelId);
      return m?.free === true;
    });
    const freeExhausted =
      freeStates.length > 0 &&
      freeStates.every((s) => s.credentialInvalid || (s.quota?.exhausted ?? false) || s.cooldownUntil !== null);
    return {
      updatedAt: this.now(),
      mode: config.mode,
      targetCount: targetKeys.size,
      targets,
      freeExhausted,
      protection: this.protection.snapshot(),
    } satisfies GatewayRuntimeSnapshot;
  }

  emitState(force = false): void {
    const now = this.now();
    if (!force && now - this.lastStateFlushAt < this.stateFlushIntervalMs) return;
    this.lastStateFlushAt = now;
    this.emits().emit({ type: 'state', snapshot: this.runtimeSnapshot() });
  }

  private headersFor(target: TargetRef, mode: RoutingMode, attempts: number, canonicalModel: string): ChatHeaders {
    return {
      'x-freetoken-target': `${encodeURIComponent(target.providerId)}/${target.modelId}`,
      'x-freetoken-provider': target.providerId,
      'x-freetoken-mode': mode,
      'x-freetoken-attempts': String(attempts),
      'x-freetoken-model': canonicalModel,
    };
  }

  private recordUsage(
    target: TargetRef,
    meta: ChatMeta,
    info: {
      requestedModel: string;
      canonicalModel: string;
      mode: RoutingMode;
      usage: TokenUsage;
      estimated: boolean;
      latencyMs: number;
      stream: boolean;
      attempts: number;
      status: 'ok' | 'error';
      errorCode?: string;
      sessionKey?: string;
    },
  ): void {
    const cost = computeCost(
      info.usage,
      {
        inputPer1m: target.inputPer1m,
        outputPer1m: target.outputPer1m,
        cacheReadPer1m: target.cacheReadPer1m,
      },
      target.isFree,
    );
    const record: UsageRecord = {
      id: `u_${this.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
      timestamp: this.now(),
      requestedModel: info.requestedModel,
      canonicalModel: info.canonicalModel,
      mode: info.mode,
      endpoint: meta.endpoint,
      providerId: target.providerId,
      providerName: target.providerName,
      modelId: target.modelId,
      promptTokens: info.usage.promptTokens,
      completionTokens: info.usage.completionTokens,
      totalTokens: info.usage.totalTokens,
      cachedTokens: info.usage.cachedTokens,
      cost,
      currency: target.currency ?? 'CNY',
      latencyMs: info.latencyMs,
      stream: info.stream,
      attempts: info.attempts,
      status: info.status,
      ...(info.errorCode ? { errorCode: info.errorCode } : {}),
      ...(info.estimated ? { estimated: true } : {}),
      ...(info.sessionKey ? { sessionKey: info.sessionKey } : {}),
    };
    this.emits().emit({ type: 'usage', record });
  }

  /** 核心：解析模型 → 选目标 → 失败切换 → 转发 OpenAI chat/completions。 */
  async chatCompletion(rawBody: Record<string, unknown>, meta: ChatMeta): Promise<ChatOutcome> {
    const revision = this.protection.revision;
    const config = this.getConfig();
    const mode = config.mode;
    const requestedModel = typeof rawBody.model === 'string' ? rawBody.model : '';
    const stream = rawBody.stream === true;
    const resolved = resolveCandidates({
      requestedModel,
      providers: config.providers,
      mode,
      customAliases: config.customAliases,
      routeOrders: config.routeOrders,
    });
    const canonicalModel = resolved.canonicalModel || requestedModel;

    if (resolved.error) {
      return {
        ok: false,
        status: 400,
        code: resolved.error.code,
        message: resolved.error.message,
        attempts: 0,
        mode: resolved.effectiveMode,
        headers: {},
      };
    }

    const effectiveMode = resolved.effectiveMode;
    const sessionKey =
      meta.sessionKey && meta.sessionKey.trim() !== '' ? meta.sessionKey.trim() : defaultSessionKey(rawBody);
    const evaluated = this.engine.evaluateCandidates(resolved.candidates, sessionKey);
    let available = evaluated.filter((e) => e.available).map((e) => e.target);

    if (available.length === 0) {
      const untilList = evaluated
        .map((e) => e.until)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const retryAt = untilList.length > 0 ? Math.min(...untilList) : null;
      const headers: ChatHeaders = {};
      if (retryAt !== null) {
        const seconds = Math.max(1, Math.ceil((retryAt - this.now()) / 1000));
        headers['retry-after'] = String(seconds);
      }
      const summary = evaluated
        .map((e) => `${e.key}（${e.reason === 'credential' ? '凭据失效' : e.reason === 'quota' ? '额度耗尽' : '冷却中'}）`)
        .join('、');
      return {
        ok: false,
        status: 429,
        code: effectiveMode === 'free' ? 'free_exhausted' : 'no_available_target',
        message:
          effectiveMode === 'free'
            ? `免费模式没有可用模型：${summary}。不会回退到付费模型；可在「模型路由」页调整顺序/额度，或切换到普通模式。`
            : `当前没有可用模型：${summary}。可在「模型路由」页解除冷却或调整供应商顺序。`,
        attempts: 0,
        mode: effectiveMode,
        headers,
      };
    }

    // V1 上游仅支持 OpenAI 兼容协议；其它协议的供应商目标跳过并记录
    const skippedNonOpenAI = available.filter((t) => t.protocol !== 'openai');
    available = available.filter((t) => t.protocol === 'openai');

    if (available.length === 0) {
      return {
        ok: false,
        status: 400,
        code: 'unsupported_upstream_protocol',
        message: `V1 网关目前仅支持 OpenAI 兼容协议的上游供应商（${skippedNonOpenAI
          .map((t) => `${t.providerName}/${t.modelId}(${t.protocol})`)
          .join('、')} 暂不支持直连转发）`,
        attempts: 0,
        mode: effectiveMode,
        headers: {},
      };
    }

    const attempts = available.filter(t => t.config.limits?.plan !== 'restricted');
    if (!attempts.length) return { ok: false, status: 403, code: 'restricted_plan', message: '限定用途套餐已禁止网关转发', attempts: 0, mode: effectiveMode, headers: {} };
    let sent = 0;
    let delayedAfter = 0;
    const attemptErrors: string[] = [];
    let lastErr: ChatErr | null = null;

    for (let i = 0; i < attempts.length; i++) {
      const target = attempts[i]!;
      if (sent >= Math.max(1, this.maxAttempts)) break;
      const attemptNo = sent + 1;
      if (sent > delayedAfter && !meta.signal?.aborted) {
        delayedAfter = sent;
        await delay(250 * 2 ** Math.min(sent - 1, 4), undefined, { signal: meta.signal }).catch(() => undefined);
      }
      if (revision !== this.protection.revision) return { ok: false, status: 409, code: 'config_changed', message: '网关配置已更新，请重新提交请求', attempts: sent, mode: effectiveMode, headers: {} };
      if (meta.signal?.aborted) {
        return {
          ok: false,
          status: 499,
          code: 'client_closed',
          message: '客户端已断开',
          attempts: attemptNo,
          mode: effectiveMode,
          headers: {},
        };
      }

      const body: Record<string, unknown> = { ...rawBody, model: target.modelId };
      if (stream) body.stream = true;

      const url = upstreamChatUrl(target);
      const headers: Record<string, string> = {
        ...(target.config.headers ?? {}),
        'content-type': 'application/json',
        accept: stream ? 'text/event-stream' : 'application/json',
      };
      if (!hasHeader(headers, 'authorization') && !hasHeader(headers, 'x-api-key')) {
        headers.authorization = `Bearer ${target.config.apiKey}`;
      }

      const slot = await this.protection.acquire(target.config, body, meta.signal);
      if (!slot.ok) {
        if (slot.status === 429 && lastErr) continue;
        const denied: ChatErr = { ok: false, status: slot.status, code: 'upstream_protection', message: slot.message,
          mode: effectiveMode, attempts: sent, headers: slot.retry ? { 'retry-after': String(slot.retry) } : {} };
        if (slot.status !== 429) return denied;
        lastErr = denied;
        continue;
      }
      if (meta.signal?.aborted) {
        slot.finish(499, 0);
        return { ok: false, status: 499, code: 'client_closed', message: '客户端已断开', attempts: sent, mode: effectiveMode, headers: {} };
      }
      if (!this.engine.evaluate(target).available) {
        slot.finish(499, 0);
        return { ok: false, status: 429, code: 'target_unavailable', message: '等待期间模型已不可用，请查看目标运行状态', attempts: sent, mode: effectiveMode, headers: {} };
      }
      sent++;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new Error('upstream_timeout')), this.requestTimeoutMs);
      const onClientAbort = () => controller.abort(new Error('client_closed'));
      meta.signal?.addEventListener('abort', onClientAbort, { once: true });

      const startedAt = this.now();
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { ...headers, accept: stream ? 'text/event-stream' : 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (err) {
        slot.finish(meta.signal?.aborted ? 499 : 0);
        clearTimeout(timeout);
        meta.signal?.removeEventListener('abort', onClientAbort);
        const message = err instanceof Error ? err.message : String(err);
        if (meta.signal?.aborted) {
          return {
            ok: false,
            status: 499,
            code: 'client_closed',
            message: '客户端已断开',
            attempts: attemptNo,
            mode: effectiveMode,
            headers: {},
          };
        }
        this.engine.recordFailure(target, { status: null, message });
        this.emitState();
        attemptErrors.push(`${targetKey(target)}: ${message}`);
        lastErr = {
          ok: false,
          status: 502,
          code: 'upstream_network_error',
          message: `上游 ${target.providerName}/${target.modelId} 网络错误：${message}`,
          attempts: attemptNo,
          mode: effectiveMode,
          headers: this.headersFor(target, effectiveMode, attemptNo, canonicalModel),
        };
        this.emits().emit({ type: 'log', level: 'warn', message: `failover ${targetKey(target)} network: ${message}`, at: this.now() });
        continue;
      }

      if (!res.ok) {
        let text: string;
        try {
          text = (await res.text()).slice(0, 4000);
        } catch {
          text = '';
        }
        clearTimeout(timeout);
        meta.signal?.removeEventListener('abort', onClientAbort);
        const message = extractErrorMessage(text) || `HTTP ${res.status}`;
        const retryAfterMs = parseRetryAfterMs(res.headers);
        slot.finish(res.status, undefined, retryAfterMs);
        const state = this.engine.recordFailure(target, {
          status: res.status,
          message,
          retryAfterMs,
          sessionKey,
        });
        const retryable =
          state.cooldownUntil !== null ||
          state.credentialInvalid ||
          state.quota?.exhausted === true ||
          res.status === 429 ||
          res.status === 401 ||
          res.status === 402 ||
          res.status === 403 ||
          res.status === 404 ||
          res.status >= 500 ||
          QUOTA_LIKE_RE.test(message);
        attemptErrors.push(`${targetKey(target)}: HTTP ${res.status} ${message}`);
        this.emitState(true);
        const respHeaders: ChatHeaders = {
          ...this.headersFor(target, effectiveMode, attemptNo, canonicalModel),
        };
        if (res.status === 429 && retryAfterMs) respHeaders['retry-after'] = String(Math.ceil(retryAfterMs / 1000));
        lastErr = {
          ok: false,
          status: res.status >= 400 && res.status < 600 ? res.status : 502,
          code: res.status === 429 ? 'rate_limited' : res.status >= 500 ? 'upstream_error' : 'upstream_rejected',
          message: `上游 ${target.providerName}/${target.modelId} 返回 ${res.status}：${message}`,
          attempts: attemptNo,
          mode: effectiveMode,
          headers: respHeaders,
        };
        this.emits().emit({
          type: 'log',
          level: 'warn',
          message: `upstream ${targetKey(target)} HTTP ${res.status}: ${message}`,
          at: this.now(),
        });
        if (retryable && res.status !== 403 && res.status !== 401) continue;
        return lastErr;
      }

      const responseHeaders = {
        ...this.headersFor(target, effectiveMode, attemptNo, canonicalModel),
      };

      if (!stream) {
        let json: Record<string, unknown>;
        try {
          json = (await res.json()) as Record<string, unknown>;
          if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('invalid upstream object');
        } catch (err) {
          slot.finish(502);
          clearTimeout(timeout);
          meta.signal?.removeEventListener('abort', onClientAbort);
          const message = err instanceof Error ? err.message : String(err);
          this.engine.recordFailure(target, { status: 502, message: `invalid_json: ${message}` });
          attemptErrors.push(`${targetKey(target)}: invalid json`);
          lastErr = {
            ok: false,
            status: 502,
            code: 'invalid_upstream_response',
            message: `上游 ${target.providerName}/${target.modelId} 返回了无法解析的 JSON`,
            attempts: attemptNo,
            mode: effectiveMode,
            headers: responseHeaders,
          };
          continue;
        }
        clearTimeout(timeout);
        meta.signal?.removeEventListener('abort', onClientAbort);

        const usageInfo = normalizeOpenAIUsage(json.usage);
        let usage: TokenUsage;
        let estimated = false;
        const choices = Array.isArray(json.choices) ? (json.choices as Array<Record<string, unknown>>) : [];
        const firstMsg = (choices[0]?.message ?? {}) as Record<string, unknown>;
        const content = typeof firstMsg.content === 'string' ? firstMsg.content : '';
        if (usageInfo) usage = usageInfo;
        else {
          usage = estimateUsage(rawBody.messages, content);
          estimated = true;
        }
        json.model = canonicalModel;
        slot.finish(200, usage.totalTokens);
        const latencyMs = this.now() - startedAt;
        this.engine.recordSuccess(target, {
          usageTokens: usage.totalTokens,
          sessionKey,
        });
        this.recordUsage(target, meta, {
          requestedModel,
          canonicalModel,
          mode: effectiveMode,
          usage,
          estimated,
          latencyMs,
          stream: false,
          attempts: attemptNo,
          status: 'ok',
          sessionKey,
        });
        this.emitState();
        return {
          ok: true,
          status: 200,
          headers: responseHeaders,
          target,
          mode: effectiveMode,
          attempts: attemptNo,
          stream: false,
          canonicalModel,
          body: json,
          usageBox: { usage, estimated, completionText: content, finished: true },
        };
      }

      // 流式：上游已接受请求，开始向下游透传并统计 usage
      const upstreamBody = res.body;
      if (!upstreamBody) {
        slot.finish(502);
        clearTimeout(timeout);
        meta.signal?.removeEventListener('abort', onClientAbort);
        this.engine.recordFailure(target, { status: 502, message: 'empty stream body' });
        lastErr = {
          ok: false,
          status: 502,
          code: 'empty_stream',
          message: `上游 ${target.providerName}/${target.modelId} 没有返回流数据`,
          attempts: attemptNo,
          mode: effectiveMode,
          headers: responseHeaders,
        };
        continue;
      }

      const usageBox: UsageBox = { usage: null, estimated: false, completionText: '', finished: false };
      const engine = this.engine;
      const emit = this.emits().emit;
      const recordUsage = this.recordUsage.bind(this);
      const emitState = () => this.emitState();
      const nowFn = this.now;
      let sawChunk = false;
      let completedNormally = false;

      const chunks = (async function* (): AsyncGenerator<Record<string, unknown>, void, unknown> {
        let abortedByClient = false;
        try {
          const codex = meta.inbound === 'responses';
          for await (const chunk of parseOpenAISSE(upstreamBody, meta.signal, codex)) {
            if (codex && (chunk.error || chunk.type === 'error' || chunk.type === 'response.failed')) {
              throw new Error('Upstream SSE error');
            }
            sawChunk = true;
            if (chunk.model !== undefined) chunk.model = canonicalModel;
            if (chunk.usage) {
              const parsed = normalizeOpenAIUsage(chunk.usage);
              if (parsed) usageBox.usage = parsed;
            }
            const choices = Array.isArray(chunk.choices) ? (chunk.choices as Array<Record<string, unknown>>) : [];
            for (const choice of choices) {
              const delta = (choice?.delta ?? {}) as Record<string, unknown>;
              if (typeof delta.content === 'string') usageBox.completionText += delta.content;
            }
            yield chunk;
          }
          completedNormally = true;
        } catch (err) {
          const name = (err as { name?: string })?.name;
          abortedByClient = meta.signal?.aborted === true || (meta.inbound !== 'responses' && name === 'AbortError');
          if (meta.inbound === 'responses') throw err;
          if (!abortedByClient) {
            emit({
              type: 'log',
              level: 'warn',
              message: `stream interrupted ${targetKey(target)}: ${err instanceof Error ? err.message : String(err)}`,
              at: Date.now(),
            });
          }
        } finally {
          clearTimeout(timeout);
          meta.signal?.removeEventListener('abort', onClientAbort);
          const latencyMs = nowFn() - startedAt;
          let usage = usageBox.usage;
          let estimated = false;
          if (!usage) {
            usage = estimateUsage(rawBody.messages, usageBox.completionText);
            estimated = true;
          }
          usageBox.usage = usage;
          usageBox.estimated = estimated;
          usageBox.finished = true;

          const failedMidStream = !completedNormally && !abortedByClient && (!sawChunk || meta.inbound === 'responses');
          slot.finish(abortedByClient ? 499 : completedNormally ? 200 : 502, usage.totalTokens);
          if (failedMidStream) {
            engine.recordFailure(target, { status: 502, message: 'upstream stream interrupted' });
          } else {
            engine.recordSuccess(target, { usageTokens: usage.totalTokens, sessionKey });
          }
          recordUsage(target, meta, {
            requestedModel,
            canonicalModel,
            mode: effectiveMode,
            usage,
            estimated,
            latencyMs,
            stream: true,
            attempts: attemptNo,
            status: failedMidStream ? 'error' : 'ok',
            ...(failedMidStream ? { errorCode: 'stream_interrupted' } : {}),
            sessionKey,
          });
          emitState();
        }
      })();

      return {
        ok: true,
        status: 200,
        headers: responseHeaders,
        target,
        mode: effectiveMode,
        attempts: attemptNo,
        stream: true,
        canonicalModel,
        chunks,
        usageBox,
      };
    }

    if (!sent && lastErr) return lastErr;
    const message =
      attemptErrors.length > 0
        ? `所有候选模型均失败（尝试 ${attemptErrors.length} 个）：${attemptErrors.join('；')}`
        : '没有可用模型';
    return {
      ok: false,
      status: lastErr?.status ?? 502,
      code: 'all_targets_failed',
      message,
      attempts: sent,
      mode: effectiveMode,
      headers: lastErr?.headers ?? {},
    };
  }

  /** 供「测试连接」使用的探测请求（不消耗路由引擎状态之外的内容）。 */
  async probe(provider: ProviderConfig, modelId: string, signal?: AbortSignal): Promise<{ ok: boolean; status: number; latencyMs: number; message: string }> {
    const startedAt = this.now();
    const body = { model: modelId, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false };
    const slot = await this.protection.acquire(provider, body, signal, true);
    if (!slot.ok) return { ok: false, status: slot.status, message: slot.message, latencyMs: 0 };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45_000);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await this.fetchImpl(upstreamChatUrl({ config: provider }), {
        method: 'POST',
        headers: {
          ...(provider.headers ?? {}),
          'content-type': 'application/json',
          authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = (await res.text()).slice(0, 1000);
      slot.finish(res.status, undefined, parseRetryAfterMs(res.headers));
      const latencyMs = this.now() - startedAt;
      if (res.ok) return { ok: true, status: res.status, latencyMs, message: '连接成功' };
      return { ok: false, status: res.status, latencyMs, message: extractErrorMessage(text) || `HTTP ${res.status}` };
    } catch (err) {
      const latencyMs = this.now() - startedAt;
      return { ok: false, status: 0, latencyMs, message: err instanceof Error ? err.message : String(err) };
    } finally {
      slot.finish(signal?.aborted ? 499 : 502);
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  listModels(): Array<Record<string, unknown>> {
    const config = this.getConfig();
    const nowSec = Math.floor(this.now() / 1000);
    const out: Array<Record<string, unknown>> = [];
    for (const m of BUILTIN_VIRTUAL_MODELS) {
      out.push({ id: m.id, object: 'model', created: nowSec, owned_by: 'freetoken', name: m.name, description: m.description });
    }
    for (const alias of config.customAliases) {
      out.push({ id: alias.id, object: 'model', created: nowSec, owned_by: 'freetoken', name: alias.label || alias.id, description: `自定义虚拟模型 → ${alias.targets.join(', ')}` });
    }
    return out;
  }
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

export function upstreamChatUrl(target: { config: Pick<ProviderConfig, 'baseUrl'> }): string {
  const base = target.config.baseUrl.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) return base;
  if (/\/v\d+$/i.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}
