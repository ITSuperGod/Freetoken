import type { ModelFetchResult } from '@shared/api';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const MAX_MODELS = 200;

function normalizeModelId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let id = raw.trim();
  if (!id) return null;
  // Gemini 返回的 name 形如 models/gemini-2.5-flash
  if (/^models\//i.test(id)) id = id.replace(/^models\//i, '').trim();
  if (!id || id.length > 200) return null;
  return id;
}

/**
 * 从常见模型列表响应中提取模型 ID。
 * 兼容 OpenAI / Anthropic（data[].id）、Gemini（models[].name）、
 * Ollama（models[].model）以及直接在 data/models 中返回字符串数组的格式。
 */
export function parseModelIds(json: unknown): string[] {
  const models: string[] = [];
  const seen = new Set<string>();
  const add = (raw: unknown): void => {
    const id = normalizeModelId(raw);
    if (!id || seen.has(id)) return;
    seen.add(id);
    if (models.length < MAX_MODELS) models.push(id);
  };
  const addItem = (item: unknown): void => {
    if (typeof item === 'string') {
      add(item);
      return;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) return;
    const row = item as Record<string, unknown>;
    const candidates = [row.id, row.model, row.model_id, row.modelId, row.name, row.slug, row.code];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim() !== '') {
        add(candidate);
        return;
      }
    }
  };
  const visit = (node: unknown, depth: number): void => {
    if (depth > 4 || node === null || node === undefined) return;
    if (Array.isArray(node)) {
      for (const item of node) addItem(item);
      return;
    }
    if (typeof node !== 'object') return;
    const row = node as Record<string, unknown>;
    for (const key of ['data', 'models', 'items', 'list', 'result', 'model_list', 'modelList']) {
      if (row[key] !== undefined) visit(row[key], depth + 1);
    }
  };
  visit(json, 0);
  return models;
}

/** 合并多组模型 ID，保留先出现的顺序并去重。 */
export function mergeModelIds(...groups: Array<readonly string[] | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const raw of group ?? []) {
      const id = normalizeModelId(raw);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (out.length < MAX_MODELS) out.push(id);
    }
  }
  return out;
}

/** 依次尝试常见的模型列表接口地址。 */
export function modelListUrls(baseUrl: string): string[] {
  const clean = (baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!clean) return [];
  const urls: string[] = [];
  const push = (url: string): void => {
    if (url && !urls.includes(url)) urls.push(url);
  };
  push(`${clean}/models`);
  try {
    const origin = new URL(clean).origin;
    push(`${origin}/v1/models`);
    push(`${origin}/models`);
  } catch {
    // baseUrl 校验交给调用方
  }
  return urls;
}

interface RawFetchResult {
  ok: boolean;
  status: number;
  json: unknown;
  text: string;
  networkError?: string;
}

async function requestJson(
  url: string,
  headers: Record<string, string>,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<RawFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // 非 JSON 响应
    }
    return { ok: res.ok, status: res.status, json, text: text.slice(0, 300) };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      json: null,
      text: '',
      networkError: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface FetchModelIdsOptions {
  baseUrl: string;
  apiKey: string;
  protocol?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

/** 调用平台 `/models` 接口自动获取可用模型 ID。 */
export async function fetchModelIds(options: FetchModelIdsOptions): Promise<ModelFetchResult> {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const baseUrl = (options.baseUrl ?? '').trim().replace(/\/+$/, '');
  const apiKey = (options.apiKey ?? '').trim();
  const fail = (message: string, extra: Partial<ModelFetchResult> = {}): ModelFetchResult => ({
    ok: false,
    models: [],
    endpoint: null,
    status: 0,
    message,
    authFailed: false,
    ...extra,
  });

  if (!baseUrl) return fail('缺少 API Base URL');
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fail('API Base URL 格式不正确，需要以 http:// 或 https:// 开头');
    }
  } catch {
    return fail('API Base URL 格式不正确，需要以 http:// 或 https:// 开头');
  }
  if (!apiKey) return fail('缺少 API Key');

  const protocol = (options.protocol ?? 'openai').toLowerCase();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${apiKey}`,
    ...(options.headers ?? {}),
  };
  if (protocol === 'anthropic') {
    headers['x-api-key'] = headers['x-api-key'] ?? apiKey;
    headers['anthropic-version'] = headers['anthropic-version'] ?? '2023-06-01';
  }
  if (protocol === 'gemini') {
    headers['x-goog-api-key'] = headers['x-goog-api-key'] ?? apiKey;
  }

  const timeoutMs = options.timeoutMs ?? 10_000;
  let lastEndpoint: string | null = null;
  let lastStatus = 0;
  let lastMessage = '';
  let authStatus = 0;

  for (const url of modelListUrls(baseUrl)) {
    lastEndpoint = url;
    const res = await requestJson(url, headers, fetchImpl, timeoutMs);
    if (res.networkError) {
      lastMessage = `网络请求失败：${res.networkError}`;
      continue;
    }
    lastStatus = res.status;
    if (res.status === 401 || res.status === 403) {
      authStatus = res.status;
      lastMessage = `API Key 无效或无权限（HTTP ${res.status}）`;
      continue;
    }
    if (res.ok) {
      const models = parseModelIds(res.json);
      if (models.length > 0) {
        return {
          ok: true,
          models,
          endpoint: url,
          status: res.status,
          message: `已获取 ${models.length} 个模型 ID`,
          authFailed: false,
        };
      }
      lastMessage = '模型列表接口返回成功，但未解析到模型 ID';
      continue;
    }
    if (res.status === 404 || res.status === 405) {
      lastMessage = `平台未提供模型列表接口（HTTP ${res.status}）`;
      continue;
    }
    lastMessage = `HTTP ${res.status}${res.text ? `：${res.text.replace(/\s+/g, ' ').slice(0, 120)}` : ''}`;
  }

  if (authStatus > 0) {
    return {
      ok: false,
      models: [],
      endpoint: lastEndpoint,
      status: authStatus,
      message: `API Key 无效或已过期（HTTP ${authStatus}）`,
      authFailed: true,
    };
  }
  return {
    ok: false,
    models: [],
    endpoint: lastEndpoint,
    status: lastStatus,
    message: lastMessage || '平台未提供可用的模型列表接口',
    authFailed: false,
  };
}
