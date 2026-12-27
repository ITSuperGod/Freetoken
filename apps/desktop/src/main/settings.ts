import crypto from 'node:crypto';
import type { AppSettings } from '@shared/api';
import type { AppDatabase } from './db';

const SETTINGS_KEY = 'app';

function cooldownSeconds(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 300 ? value : fallback;
}

export function generateGatewayToken(): string {
  return `ft-local-${crypto.randomBytes(18).toString('hex')}`;
}

export function defaultSettings(): AppSettings {
  return {
    gatewayToken: generateGatewayToken(),
    mode: 'normal',
    transientCooldownEnabled: true,
    networkCooldownSeconds: 5,
    serverCooldownSeconds: 30,
    gatewayPort: 18610,
    syncIntervalMinutes: 15,
    autoStartGateway: true,
    autoCheckUpdate: true,
  };
}

export class SettingsService {
  private cache: AppSettings | null = null;

  constructor(private readonly db: AppDatabase) {}

  get(): AppSettings {
    if (this.cache) return { ...this.cache };
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [SETTINGS_KEY]);
    let parsed: Partial<AppSettings> = {};
    if (row) {
      try {
        parsed = JSON.parse(row.value) as Partial<AppSettings>;
      } catch {
        parsed = {};
      }
    }
    const base = defaultSettings();
    const merged: AppSettings = {
      transientCooldownEnabled: parsed.transientCooldownEnabled !== false,
      networkCooldownSeconds: cooldownSeconds(parsed.networkCooldownSeconds, base.networkCooldownSeconds),
      serverCooldownSeconds: cooldownSeconds(parsed.serverCooldownSeconds, base.serverCooldownSeconds),
      gatewayToken: typeof parsed.gatewayToken === 'string' ? parsed.gatewayToken : base.gatewayToken,
      mode: parsed.mode === 'free' || parsed.mode === 'normal' ? parsed.mode : base.mode,
      gatewayPort: Number.isFinite(Number(parsed.gatewayPort)) ? Number(parsed.gatewayPort) : base.gatewayPort,
      syncIntervalMinutes: Number.isFinite(Number(parsed.syncIntervalMinutes))
        ? Number(parsed.syncIntervalMinutes)
        : base.syncIntervalMinutes,
      autoStartGateway: parsed.autoStartGateway !== false,
      autoCheckUpdate: parsed.autoCheckUpdate !== false,
    };
    // 兜底校验
    if (!Number.isFinite(merged.gatewayPort) || merged.gatewayPort < 1024 || merged.gatewayPort > 65535) merged.gatewayPort = 18610;
    if (!merged.gatewayToken || !merged.gatewayToken.startsWith('ft-local-')) merged.gatewayToken = base.gatewayToken;
    if (!Number.isFinite(merged.syncIntervalMinutes) || merged.syncIntervalMinutes < 1) merged.syncIntervalMinutes = 15;
    this.cache = merged;
    // 首次启动立即落盘，保证本地网关 Token 在重启后保持稳定（同时清理旧版本遗留的后端配置项）
    this.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [SETTINGS_KEY, JSON.stringify(merged)]);
    return { ...merged };
  }

  update(patch: Partial<AppSettings>): AppSettings {
    const current = this.get();
    const next: AppSettings = {
      transientCooldownEnabled: (patch.transientCooldownEnabled ?? current.transientCooldownEnabled) !== false,
      networkCooldownSeconds: cooldownSeconds(patch.networkCooldownSeconds, current.networkCooldownSeconds),
      serverCooldownSeconds: cooldownSeconds(patch.serverCooldownSeconds, current.serverCooldownSeconds),
      gatewayToken: patch.gatewayToken ?? current.gatewayToken,
      mode: patch.mode ?? current.mode,
      gatewayPort: patch.gatewayPort ?? current.gatewayPort,
      syncIntervalMinutes: patch.syncIntervalMinutes ?? current.syncIntervalMinutes,
      autoStartGateway: patch.autoStartGateway ?? current.autoStartGateway,
      autoCheckUpdate: patch.autoCheckUpdate ?? current.autoCheckUpdate,
    };
    next.mode = next.mode === 'free' ? 'free' : 'normal';
    next.gatewayPort = Number.isFinite(Number(next.gatewayPort)) ? Math.min(65535, Math.max(1024, Math.round(Number(next.gatewayPort)))) : 18610;
    next.syncIntervalMinutes = Math.min(1440, Math.max(1, Math.round(Number(next.syncIntervalMinutes) || 15)));
    next.gatewayToken = (next.gatewayToken || '').trim() || generateGatewayToken();
    if (!next.gatewayToken.startsWith('ft-local-')) next.gatewayToken = `ft-local-${next.gatewayToken}`;
    next.autoStartGateway = next.autoStartGateway !== false;
    next.autoCheckUpdate = next.autoCheckUpdate !== false;
    this.cache = next;
    this.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [SETTINGS_KEY, JSON.stringify(next)]);
    return { ...next };
  }

  getRaw(key: string): string | null {
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]);
    return row?.value ?? null;
  }

  setRaw(key: string, value: string): void {
    this.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
  }
}
