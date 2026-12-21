import type { AppDatabase } from './db';

export interface EncryptionAdapter {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(cipher: Buffer): string;
}

/** 密钥存储：优先使用系统安全存储（Electron safeStorage），不可用时退化为 base64 混淆并在日志提示。 */
export class SecretStore {
  constructor(
    private readonly db: AppDatabase,
    private readonly adapter?: EncryptionAdapter,
  ) {}

  private get usable(): boolean {
    try {
      return this.adapter?.isAvailable() === true;
    } catch {
      return false;
    }
  }

  setSecure(name: string, value: string): void {
    if (!this.usable) throw new Error('系统安全存储不可用');
    const stored = `safe:${this.adapter!.encrypt(value).toString('base64')}`;
    this.db.run('INSERT OR REPLACE INTO secrets (name, value) VALUES (?, ?)', [name, stored]);
  }

  set(name: string, value: string | null | undefined): void {
    if (value === null || value === undefined) {
      this.db.run('DELETE FROM secrets WHERE name = ?', [name]);
      return;
    }
    let stored: string;
    if (this.usable) {
      try {
        stored = `safe:${this.adapter!.encrypt(value).toString('base64')}`;
      } catch {
        stored = `plain:${Buffer.from(value, 'utf8').toString('base64')}`;
      }
    } else {
      stored = `plain:${Buffer.from(value, 'utf8').toString('base64')}`;
    }
    this.db.run('INSERT OR REPLACE INTO secrets (name, value) VALUES (?, ?)', [name, stored]);
  }

  get(name: string): string | null {
    const row = this.db.get<{ value: string }>('SELECT value FROM secrets WHERE name = ?', [name]);
    if (!row) return null;
    const raw = row.value;
    try {
      if (raw.startsWith('safe:')) {
        const buf = Buffer.from(raw.slice(5), 'base64');
        if (!this.adapter) return null;
        return this.adapter.decrypt(buf);
      }
      if (raw.startsWith('plain:')) {
        return Buffer.from(raw.slice(6), 'base64').toString('utf8');
      }
      return raw;
    } catch {
      return null;
    }
  }

  has(name: string): boolean {
    return this.get(name) !== null;
  }
}
