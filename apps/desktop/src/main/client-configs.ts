import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildClaudeSettings,
  buildCodexConfig,
  buildCodexModelCatalog,
  buildGeminiDirectEnv,
  buildOpencodeConfig,
  CLIENT_METAS,
  removeClaudeSettings,
  removeCodexConfig,
  removeOpencodeConfig,
  type ClientId,
  type CustomAlias,
  type VirtualModelInfo,
} from '@freetoken/core';
import { parse as parseJsonc } from 'jsonc-parser';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import type { ClientApplyResult, ClientConfigStatus, ClientPreview } from '@shared/api';
import type { AppDatabase } from './db';
import type { SettingsService } from './settings';

const APPLIED_KEY = 'clients.applied';
type CodexDefaults = { model?: string; model_provider?: string };
type AppliedMap = Record<string, { at: number; path: string; defaults?: CodexDefaults }>;

interface ClientDef {
  id: ClientId;
  format: 'json' | 'toml' | 'manual';
  supportsApply: boolean;
  resolvePath: (home: string) => string;
}

const CLIENT_DEFS: ClientDef[] = [
  {
    id: 'opencode',
    format: 'json',
    supportsApply: true,
    resolvePath: (home) => path.join(home, '.config', 'opencode', 'opencode.json'),
  },
  {
    id: 'claude-code',
    format: 'json',
    supportsApply: true,
    resolvePath: (home) => path.join(home, '.claude', 'settings.json'),
  },
  {
    id: 'codex',
    format: 'toml',
    supportsApply: true,
    resolvePath: (home) => path.join(home, '.codex', 'config.toml'),
  },
  {
    id: 'gemini-cli',
    format: 'manual',
    supportsApply: false,
    resolvePath: (home) => path.join(home, '.gemini', 'settings.json'),
  },
];

export interface ClientConfigBuildInput {
  gatewayBaseUrl: string;
  token: string;
  virtualModels?: VirtualModelInfo[];
  customAliases?: CustomAlias[];
  modelCatalogJson?: string;
  setDefaultModel?: boolean;
}

export interface ClientConfigServiceOptions {
  db: AppDatabase;
  settings: SettingsService;
  getCustomAliases: () => CustomAlias[];
  homeDir?: string;
  backupSuffix?: () => string;
}

export class ClientConfigService {
  private readonly homeDir: string;
  private readonly backupSuffix: () => string;

  constructor(private readonly opts: ClientConfigServiceOptions) {
    this.homeDir = opts.homeDir ?? os.homedir();
    this.backupSuffix = opts.backupSuffix ?? (() => new Date().toISOString().replace(/[:.]/g, '-'));
  }

  private def(clientId: ClientId): ClientDef {
    const def = CLIENT_DEFS.find((d) => d.id === clientId);
    if (!def) throw new Error(`未知客户端：${clientId}`);
    return def;
  }

  private filePath(clientId: ClientId): string {
    return this.def(clientId).resolvePath(this.homeDir);
  }

  private codexCatalogPath(): string {
    return path.join(this.homeDir, '.codex', 'freetoken-model-catalog.json');
  }

  private appliedMap(): AppliedMap {
    const raw = this.opts.settings.getRaw(APPLIED_KEY);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as AppliedMap;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private setApplied(clientId: ClientId, applied: boolean, defaults?: CodexDefaults): void {
    const map = this.appliedMap();
    if (applied) map[clientId] = { at: Date.now(), path: this.filePath(clientId), defaults };
    else delete map[clientId];
    this.opts.settings.setRaw(APPLIED_KEY, JSON.stringify(map));
  }

  list(): ClientConfigStatus[] {
    const applied = this.appliedMap();
    return CLIENT_METAS.map((meta) => {
      const def = this.def(meta.id);
      const file = this.filePath(meta.id);
      const dir = path.dirname(file);
      return {
        id: meta.id,
        name: meta.name,
        configHint: meta.configHint,
        description: meta.description,
        path: file,
        dirExists: fs.existsSync(dir),
        exists: fs.existsSync(file),
        applied: applied[meta.id] !== undefined,
        appliedAt: applied[meta.id]?.at ?? null,
        supportsApply: def.supportsApply,
        gatewaySupport: meta.gatewaySupport,
        ...(def.supportsApply
          ? {}
          : { note: 'V1 仅提供 Gemini CLI 直连配置参考（环境变量方式），暂不支持经本地网关路由，V2 将支持。' }),
      };
    });
  }

  private buildInput(): ClientConfigBuildInput {
    const settings = this.opts.settings.get();
    return {
      gatewayBaseUrl: `http://127.0.0.1:${settings.gatewayPort}`,
      token: settings.gatewayToken,
      customAliases: this.opts.getCustomAliases(),
      modelCatalogJson: this.codexCatalogPath(),
    };
  }

  private parseExisting(clientId: ClientId, text: string): Record<string, unknown> {
    const def = this.def(clientId);
    if (text.trim() === '') return {};
    if (def.format === 'json') {
      const errors: Array<{ error: number; offset: number; length: number }> = [];
      const parsed = parseJsonc(text, errors, { allowTrailingComma: true, disallowComments: false }) as unknown;
      if (errors.length > 0) {
        throw new Error(`现有配置文件不是合法的 JSON/JSONC（第 ${errors[0]!.offset} 字符附近），为避免破坏原配置已取消写入`);
      }
      if (parsed === null || parsed === undefined) return {};
      if (typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('现有配置文件顶层不是对象，已取消写入');
      return parsed as Record<string, unknown>;
    }
    if (def.format === 'toml') {
      try {
        const parsed = parseToml(text) as Record<string, unknown>;
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch (err) {
        throw new Error(`现有配置文件不是合法的 TOML（${err instanceof Error ? err.message : String(err)}），为避免破坏原配置已取消写入`, {
          cause: err,
        });
      }
    }
    return {};
  }

  private serialize(clientId: ClientId, config: Record<string, unknown>): string {
    const def = this.def(clientId);
    if (def.format === 'toml') return stringifyToml(config);
    return `${JSON.stringify(config, null, 2)}\n`;
  }

  private computeNext(
    clientId: ClientId,
    existing: Record<string, unknown>,
    mode: 'apply' | 'remove',
    options: { setDefaultModel?: boolean },
  ): Record<string, unknown> {
    const input = this.buildInput();
    if (clientId === 'opencode') {
      return mode === 'apply'
        ? buildOpencodeConfig(existing, { ...input, setDefaultModel: options.setDefaultModel === true })
        : removeOpencodeConfig(existing);
    }
    if (clientId === 'claude-code') {
      return mode === 'apply' ? buildClaudeSettings(existing, input) : removeClaudeSettings(existing);
    }
    if (clientId === 'codex') {
      if (mode === 'apply') return buildCodexConfig(existing, { ...input, customAliases: this.opts.getCustomAliases() });
      const next = removeCodexConfig(existing);
      const saved = this.appliedMap().codex;
      if (existing.model_provider === 'freetoken' && saved?.path === this.filePath(clientId)) {
        if (existing.model_catalog_json === this.codexCatalogPath()) delete next.model_catalog_json;
        const defaults = saved.defaults;
        if (defaults?.model && existing.model === 'ft-auto') next.model = defaults.model;
        if (defaults?.model_provider) next.model_provider = defaults.model_provider;
      }
      return next;
    }
    return existing;
  }

  preview(clientId: ClientId, options: { setDefaultModel?: boolean } = {}): ClientPreview {
    const def = this.def(clientId);
    const file = this.filePath(clientId);
    const exists = fs.existsSync(file);
    const before = exists ? fs.readFileSync(file, 'utf8') : '';
    if (!def.supportsApply) {
      const env = buildGeminiDirectEnv({ apiKey: '（你的 Gemini API Key）', baseUrl: '' });
      const lines = Object.entries(env).map(([k, v]) => `setx ${k} "${v}"  # 或写入系统环境变量`);
      const after = [before.trim(), '# Ftoken V1: Gemini CLI 直连参考（不经过本地网关）', ...lines].filter(Boolean).join('\n') + '\n';
      return { id: clientId, path: file, exists, before, after, changed: false, supportsApply: false };
    }
    try {
      const existing = this.parseExisting(clientId, before);
      const next = this.computeNext(clientId, existing, 'apply', options);
      const after = this.serialize(clientId, next);
      return { id: clientId, path: file, exists, before, after, changed: after !== before, supportsApply: true };
    } catch (err) {
      return {
        id: clientId,
        path: file,
        exists,
        before,
        after: before,
        changed: false,
        supportsApply: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  apply(clientId: ClientId, options: { setDefaultModel?: boolean } = {}): ClientApplyResult {
    const def = this.def(clientId);
    if (!def.supportsApply) {
      throw new Error('V1 暂不支持一键写入 Gemini CLI 配置，请参考页面说明手动配置环境变量');
    }
    const preview = this.preview(clientId, options);
    if (preview.error) throw new Error(preview.error);
    const file = preview.path;
    // Keep only the original selectors across repeated writes, never the provider tokens.
    let defaults: CodexDefaults | undefined;
    if (clientId === 'codex') {
      const before = this.parseExisting(clientId, preview.before);
      const saved = this.appliedMap().codex;
      if (before.model_provider === 'freetoken') {
        if (saved?.path === file) defaults = saved.defaults;
      } else {
        defaults = {};
        if (typeof before.model_provider === 'string') defaults.model_provider = before.model_provider;
        if (typeof before.model === 'string' && (before.model !== 'ft-auto' || before.model_provider)) {
          defaults.model = before.model;
        }
      }
    }
    const willWrite = preview.changed || !preview.exists;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let backupPath: string | null = null;
    if (willWrite && preview.exists && preview.before !== '') {
      backupPath = `${file}.freetoken-${this.backupSuffix()}.bak`;
      fs.copyFileSync(file, backupPath);
    }
    // Publish the catalog before config.toml references it, even on a catalog-only repair.
    let catalogChanged = false;
    if (clientId === 'codex') {
      const catalog = buildCodexModelCatalog({ customAliases: this.opts.getCustomAliases() });
      const catalogPath = this.codexCatalogPath();
      const content = `${JSON.stringify(catalog, null, 2)}\n`;
      catalogChanged = !fs.existsSync(catalogPath) || fs.readFileSync(catalogPath, 'utf8') !== content;
      if (catalogChanged) atomicWriteFile(catalogPath, content);
    }
    if (willWrite) {
      atomicWriteFile(file, preview.after);
    }
    this.setApplied(clientId, true, defaults);
    return { id: clientId, path: file, changed: willWrite || catalogChanged, backupPath, after: preview.after };
  }

  remove(clientId: ClientId): ClientApplyResult {
    const def = this.def(clientId);
    if (!def.supportsApply) throw new Error('无需移除：Gemini CLI 未由 Ftoken 管理');
    const file = this.filePath(clientId);
    const exists = fs.existsSync(file);
    const before = exists ? fs.readFileSync(file, 'utf8') : '';
    let after = before;
    let backupPath: string | null = null;
    if (exists) {
      const existing = this.parseExisting(clientId, before);
      const next = this.computeNext(clientId, existing, 'remove', {});
      after = this.serialize(clientId, next);
      if (after !== before) {
        backupPath = `${file}.freetoken-${this.backupSuffix()}.bak`;
        fs.copyFileSync(file, backupPath);
        atomicWriteFile(file, after);
      }
    }
    if (clientId === 'codex' && fs.existsSync(this.codexCatalogPath())) {
      fs.rmSync(this.codexCatalogPath(), { force: true });
    }
    this.setApplied(clientId, false);
    return { id: clientId, path: file, changed: after !== before, backupPath, after };
  }
}

/** 原子写入：同目录临时文件 + rename。 */
export function atomicWriteFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.copyFileSync(tmp, file);
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
    }
    if (!fs.existsSync(file)) throw err;
  }
}
