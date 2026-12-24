import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClientConfigService } from '../src/main/client-configs';
import { SettingsService } from '../src/main/settings';
import { openTestDb, type TestDb } from './helpers';

describe('ClientConfigService', () => {
  let ctx: TestDb;
  let home: string;
  let settings: SettingsService;
  let clients: ClientConfigService;
  let tick = 0;

  beforeEach(async () => {
    ctx = await openTestDb();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'freetoken-home-'));
    settings = new SettingsService(ctx.db);
    settings.update({ gatewayPort: 19999, gatewayToken: 'ft-local-test-token' });
    clients = new ClientConfigService({
      db: ctx.db,
      settings,
      getCustomAliases: () => [{ id: 'ft-x-coding', label: '代码专用', targets: ['p:m'] }],
      homeDir: home,
      backupSuffix: () => `t${++tick}`,
    });
  });

  afterEach(() => {
    ctx.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('lists all clients with resolved paths and support flags', () => {
    const list = clients.list();
    expect(list.map((c) => c.id)).toEqual(['opencode', 'claude-code', 'codex', 'gemini-cli']);
    const opencode = list[0]!;
    expect(opencode.path).toBe(path.join(home, '.config', 'opencode', 'opencode.json'));
    expect(opencode.exists).toBe(false);
    expect(opencode.supportsApply).toBe(true);
    expect(opencode.applied).toBe(false);
    const gemini = list[3]!;
    expect(gemini.supportsApply).toBe(false);
    expect(gemini.note).toBeTruthy();
  });

  it('applies opencode config, preserves existing keys, and creates backups', () => {
    const file = path.join(home, '.config', 'opencode', 'opencode.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ theme: 'dark', provider: { other: { npm: 'x' } }, model: 'other/x' }, null, 2));

    const result = clients.apply('opencode', { setDefaultModel: true });
    expect(result.changed).toBe(true);
    expect(result.backupPath).toBe(`${file}.freetoken-t1.bak`);
    expect(fs.existsSync(result.backupPath!)).toBe(true);

    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(written.theme).toBe('dark');
    expect(written.model).toBe('freetoken/auto');
    expect(written.provider.other).toEqual({ npm: 'x' });
    const ft = written.provider.freetoken;
    expect(ft.npm).toBe('@ai-sdk/openai-compatible');
    expect(ft.options.baseURL).toBe('http://127.0.0.1:19999/v1');
    expect(ft.options.apiKey).toBe('ft-local-test-token');
    expect(ft.models.auto).toBeTruthy();
    expect(ft.models['x-coding']).toEqual({ name: '代码专用' });
    expect(clients.list().find((c) => c.id === 'opencode')?.applied).toBe(true);

    // 再次 apply 相同选项：无变化，不产生新备份
    const second = clients.apply('opencode', { setDefaultModel: true });
    expect(second.changed).toBe(false);
    expect(second.backupPath).toBeNull();
  });

  it('refuses to overwrite invalid JSON and keeps the original file intact', () => {
    const file = path.join(home, '.config', 'opencode', 'opencode.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ not valid json');
    const preview = clients.preview('opencode');
    expect(preview.error).toBeTruthy();
    expect(() => clients.apply('opencode')).toThrow(/JSON/);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ not valid json');
  });

  it('applies and removes Claude Code settings env without touching other keys', () => {
    const file = path.join(home, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_API_KEY: 'old', FOO: 'bar' }, permissions: { allow: ['x'] } }));

    clients.apply('claude-code');
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(written.env).toEqual({
      ANTHROPIC_API_KEY: 'old',
      FOO: 'bar',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:19999',
      ANTHROPIC_AUTH_TOKEN: 'ft-local-test-token',
      ANTHROPIC_MODEL: 'ft-auto',
      ANTHROPIC_SMALL_FAST_MODEL: 'ft-fast',
    });
    expect(written.permissions).toEqual({ allow: ['x'] });

    clients.remove('claude-code');
    const removed = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(removed.env).toEqual({ ANTHROPIC_API_KEY: 'old', FOO: 'bar' });
    expect(clients.list().find((c) => c.id === 'claude-code')?.applied).toBe(false);
  });

  it('applies and removes Codex TOML config', () => {
    const file = path.join(home, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'approval_policy = "never"\n\n[model_providers.other]\nname = "Other"\n');

    clients.apply('codex');
    const parsed = parseToml(fs.readFileSync(file, 'utf8')) as Record<string, any>;
    expect(parsed.approval_policy).toBe('never');
    expect(parsed.model_provider).toBe('freetoken');
    expect(parsed.model).toBe('ft-auto');
    expect(parsed.model_providers.other).toEqual({ name: 'Other' });
    expect(parsed.model_providers.freetoken).toMatchObject({
      name: 'Ftoken',
      base_url: 'http://127.0.0.1:19999/v1',
      wire_api: 'responses',
      experimental_bearer_token: 'ft-local-test-token',
    });
    expect(parsed.model_catalog_json).toBe(path.join(home, '.codex', 'freetoken-model-catalog.json'));
    const catalog = JSON.parse(fs.readFileSync(parsed.model_catalog_json, 'utf8'));
    expect(catalog.models).toEqual(expect.arrayContaining([
      expect.objectContaining({
        slug: 'ft-auto',
        display_name: 'Ftoken Auto',
        model_provider: 'freetoken',
        shell_type: 'unified_exec',
        support_verbosity: false,
        truncation_policy: { mode: 'tokens', limit: 10000 },
        experimental_supported_tools: [],
        base_instructions: expect.any(String),
        default_reasoning_level: 'medium',
        supported_reasoning_levels: expect.any(Array),
      }),
      expect.objectContaining({
        slug: 'ft-x-coding',
        display_name: '代码专用',
        model_provider: 'freetoken',
        supported_reasoning_levels: expect.any(Array),
      }),
    ]));

    clients.remove('codex');
    const removed = parseToml(fs.readFileSync(file, 'utf8')) as Record<string, any>;
    expect(removed.model_providers.freetoken).toBeUndefined();
    expect(removed.model_providers.other).toEqual({ name: 'Other' });
    expect(removed.model_provider).toBeUndefined();
    expect(removed.model).toBeUndefined();
  });

  it('repairs a stale Codex model catalog even when config.toml is already current', () => {
    clients.apply('codex');
    const config = parseToml(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')) as Record<string, any>;
    const catalogPath = config.model_catalog_json as string;
    fs.writeFileSync(catalogPath, JSON.stringify({ models: [{ slug: 'ft-auto' }] }));

    const result = clients.apply('codex');
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    expect(result.changed).toBe(true);
    expect(catalog.models[0]).toMatchObject({
      slug: 'ft-auto',
      shell_type: 'unified_exec',
      support_verbosity: false,
      truncation_policy: { mode: 'tokens', limit: 10000 },
      experimental_supported_tools: [],
      base_instructions: expect.any(String),
    });
  });

  it('upgrades legacy Codex chat configs and removes the managed default', () => {
    const file = path.join(home, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const legacy = 'model_provider = "freetoken"\nmodel = "ft-auto"\n[model_providers.freetoken]\nwire_api = "chat"\n';
    fs.writeFileSync(file, legacy);
    const result = clients.apply('codex');
    expect(fs.readFileSync(result.backupPath!, 'utf8')).toBe(legacy);
    expect(parseToml(result.after)).toMatchObject({ model_providers: { freetoken: { wire_api: 'responses' } } });
    expect(parseToml(clients.remove('codex').after)).toEqual({});
  });

  it('restores previous Codex defaults after reapplying without reverting unrelated edits', () => {
    const file = path.join(home, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'model = "original"\nmodel_provider = "other"\n[model_providers.other]\nname = "Other"\n');
    clients.apply('codex');
    clients.apply('codex');
    fs.appendFileSync(file, '\n[features]\nshell_tool = true\n');
    expect(parseToml(clients.remove('codex').after)).toMatchObject({
      model: 'original', model_provider: 'other', features: { shell_tool: true },
    });
  });

  it('rejects applying Gemini CLI and returns a manual reference preview', () => {
    const preview = clients.preview('gemini-cli');
    expect(preview.supportsApply).toBe(false);
    expect(preview.changed).toBe(false);
    expect(preview.after).toContain('GEMINI_API_KEY');
    expect(() => clients.apply('gemini-cli')).toThrow(/Gemini/);
    expect(() => clients.remove('gemini-cli')).toThrow(/Gemini/);
  });
});
