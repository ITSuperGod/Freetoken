import crypto from 'node:crypto';
import { resolveCandidates, targetKey } from '@freetoken/core';
import type { CustomAlias, ProviderConfig } from '@freetoken/core';
import type { ProviderSaveInput } from '@shared/api';
import type { AppDatabase } from './db';
import type { SecretStore } from './secrets';

const PROTOCOLS = new Set(['openai', 'anthropic', 'gemini', 'openai-responses']);

export interface GatewayConfigSnapshot {
  routeOrders: Record<string, string[]>;
  providers: ProviderConfig[];
  customAliases: CustomAlias[];
  mode: 'normal' | 'free';
}

function cleanProvider(input: ProviderSaveInput, id: string): Omit<ProviderConfig, 'apiKey' | 'hasApiKey' | 'apiKeyLast4'> {
  const protocol = PROTOCOLS.has(input.protocol) ? input.protocol : 'openai';
  const seen = new Set<string>();
  const models = [];
  for (const m of input.models ?? []) {
    const mid = String(m.id ?? '').trim();
    if (!mid || seen.has(mid)) continue;
    seen.add(mid);
    const free = m.free === true;
    const tags = Array.isArray(m.tags)
      ? [...new Set(m.tags.map((t) => (typeof t === 'string' ? t.trim() : '')).filter((t) => t !== '' && t !== 'free'))]
      : [];
    if (free) tags.push('free');
    models.push({
      ...m,
      id: mid,
      free,
      label: m.label?.trim() || undefined,
      // 以 free 布尔为唯一事实来源，移除取消免费后残留的 free 标签
      tags,
      quota: m.quota ?? null,
    });
  }
  return {
    id,
    name: (input.name ?? '').trim() || '未命名供应商',
    slug: input.slug?.trim() || undefined,
    protocol,
    baseUrl: (input.baseUrl ?? '').trim().replace(/\/+$/, ''),
    models,
    priority: Number.isFinite(Number(input.priority)) ? Number(input.priority) : 100,
    enabled: input.enabled !== false,
    headers: input.headers && Object.keys(input.headers).length > 0 ? input.headers : undefined,
    notes: input.notes?.trim() || undefined,
    createdAt: input.createdAt,
    updatedAt: new Date().toISOString(),
  };
}

export class ProviderService {
  benefits: ProviderConfig[] = [];
  constructor(
    private readonly db: AppDatabase,
    private readonly secrets: SecretStore,
  ) {}

  private secretName(id: string): string {
    return `provider:${id}:apiKey`;
  }

  private rowToProvider(row: { data: string }, withKey: boolean): ProviderConfig {
    const parsed = JSON.parse(row.data) as Omit<ProviderConfig, 'apiKey'>;
    const key = this.secrets.get(this.secretName(parsed.id)) ?? '';
    const base: ProviderConfig = {
      ...parsed,
      apiKey: withKey ? key : '',
      hasApiKey: key !== '',
      apiKeyLast4: key ? key.slice(-4) : null,
    };
    return base;
  }

  list(includeKeys = false): ProviderConfig[] {
    const rows = this.db.all<{ data: string }>('SELECT data FROM providers ORDER BY position ASC, updated_at ASC');
    const list = rows.map((r) => this.rowToProvider(r, includeKeys));
    return list.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.name.localeCompare(b.name);
    });
  }

  get(id: string, includeKey = true): ProviderConfig | null {
    const row = this.db.get<{ data: string }>('SELECT data FROM providers WHERE id = ?', [id]);
    return row ? this.rowToProvider(row, includeKey) : null;
  }

  save(input: ProviderSaveInput): ProviderConfig[] {
    const existing = input.id ? this.get(input.id, true) : null;
    const id = existing?.id ?? `p_${crypto.randomBytes(4).toString('hex')}`;
    const cleaned = cleanProvider(input, id);
    const limits = input.limits ?? existing?.limits;
    if (limits) {
      const { concurrency, rpm, tpm, plan } = limits;
      for (const n of [concurrency, rpm, tpm]) {
        if (n !== undefined && (!Number.isSafeInteger(n) || n < 1)) throw new Error('调用限额应为正整数或留空');
      }
      if (plan && !['api', 'free', 'restricted'].includes(plan)) throw new Error('未知套餐类型');
      cleaned.limits = { account: limits.account?.trim(), concurrency, rpm, tpm, plan };
    }
    if (!cleaned.baseUrl) throw new Error('请填写 API Base URL');
    try {
      new URL(cleaned.baseUrl);
    } catch {
      throw new Error('API Base URL 格式不正确，需要以 http:// 或 https:// 开头');
    }

    if (existing) {
      cleaned.createdAt = existing.createdAt ?? new Date().toISOString();
      if (typeof input.apiKey === 'string' && input.apiKey.trim() !== '') {
        this.secrets.set(this.secretName(id), input.apiKey.trim());
      } else if (input.apiKey === null) {
        this.secrets.set(this.secretName(id), null);
      }
      this.db.run('UPDATE providers SET data = ?, updated_at = ? WHERE id = ?', [
        JSON.stringify(cleaned),
        Date.now(),
        id,
      ]);
    } else {
      if (typeof input.apiKey !== 'string' || input.apiKey.trim() === '') {
        throw new Error('新建供应商需要填写 API Key');
      }
      cleaned.createdAt = new Date().toISOString();
      this.secrets.set(this.secretName(id), input.apiKey.trim());
      const maxPos = this.db.get<{ maxPos: number | null }>('SELECT MAX(position) AS maxPos FROM providers')?.maxPos ?? 0;
      this.db.run('INSERT INTO providers (id, data, position, updated_at) VALUES (?, ?, ?, ?)', [
        id,
        JSON.stringify(cleaned),
        maxPos + 1,
        Date.now(),
      ]);
    }
    return this.list();
  }

  remove(id: string): ProviderConfig[] {
    this.db.run('DELETE FROM providers WHERE id = ?', [id]);
    this.secrets.set(this.secretName(id), null);
    this.db.run('DELETE FROM runtime_states WHERE key LIKE ?', [`${id}:%`]);
    return this.list();
  }

  reorder(ids: string[]): ProviderConfig[] {
    const current = this.list(true);
    const ordered = [...ids.map((id) => current.find((p) => p.id === id)).filter((p): p is ProviderConfig => !!p)];
    for (const p of current) if (!ids.includes(p.id)) ordered.push(p);
    this.db.transaction(() => {
      ordered.forEach((p, index) => {
        const data: Record<string, unknown> = { ...p, priority: index + 1 };
        delete data.apiKey;
        delete data.hasApiKey;
        delete data.apiKeyLast4;
        this.db.run('UPDATE providers SET position = ?, data = ?, updated_at = ? WHERE id = ?', [
          index,
          JSON.stringify(data),
          Date.now(),
          p.id,
        ]);
      });
    });
    return this.list();
  }

  aliasList(): CustomAlias[] {
    const rows = this.db.all<{ data: string }>('SELECT data FROM aliases ORDER BY updated_at ASC');
    return rows.map((r) => JSON.parse(r.data) as CustomAlias);
  }

  aliasSave(input: CustomAlias): CustomAlias[] {
    const id = String(input.id ?? '').trim().toLowerCase();
    if (!/^ft-x-[a-z0-9][a-z0-9_-]*$/.test(id)) {
      throw new Error('自定义虚拟模型 ID 需要形如 ft-x-coding（小写字母/数字/-/_）');
    }
    const targets = [...new Set((input.targets ?? []).map((t) => String(t).trim()).filter(Boolean))];
    if (targets.length === 0) throw new Error('至少需要一个目标（形如 providerId:modelId）');
    const alias: CustomAlias = { id, label: (input.label ?? '').trim() || id, targets };
    this.db.run('INSERT OR REPLACE INTO aliases (id, data, updated_at) VALUES (?, ?, ?)', [id, JSON.stringify(alias), Date.now()]);
    this.clearAliasOrder(id);
    return this.aliasList();
  }

  aliasRemove(id: string): CustomAlias[] {
    this.db.run('DELETE FROM aliases WHERE id = ?', [id]);
    this.clearAliasOrder(id);
    return this.aliasList();
  }

  private clearAliasOrder(id: string): void {
    this.db.run('DELETE FROM settings WHERE key IN (?, ?)', [`route:normal:${id}`, `route:free:${id}`]);
  }

  saveRouteOrder(model: string, mode: GatewayConfigSnapshot['mode'], keys: string[] | null): void {
    const result = resolveCandidates({ ...this.gatewaySnapshot(mode), requestedModel: model });
    const key = `route:${result.effectiveMode}:${result.canonicalModel}`;
    if (keys === null) {
      this.db.run('DELETE FROM settings WHERE key = ?', [key]);
      return;
    }
    const expected = new Set(result.candidates.map(targetKey));
    if (!Array.isArray(keys) || keys.length < 2 || keys.length !== expected.size || !keys.every((k) => expected.delete(k))) {
      throw new Error('候选目标已变化，请重新预演');
    }
    this.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, JSON.stringify(keys)]);
  }

  gatewaySnapshot(mode: GatewayConfigSnapshot['mode']): GatewayConfigSnapshot {
    const rows = this.db.all<{key: string; value: string}>("SELECT key, value FROM settings WHERE key LIKE 'route:%'");
    return {
      routeOrders: Object.fromEntries(rows.map((row) => [row.key.slice(6), JSON.parse(row.value)])),
      providers: [...this.benefits, ...this.list(true)],
      customAliases: this.aliasList(),
      mode,
    };
  }
}
