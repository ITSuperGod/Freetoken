import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from 'sql.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS secrets (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS aliases (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_records (
  id TEXT PRIMARY KEY,
  timestamp INTEGER NOT NULL,
  requested_model TEXT NOT NULL,
  canonical_model TEXT NOT NULL,
  mode TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  model_id TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL,
  completion_tokens INTEGER NOT NULL,
  total_tokens INTEGER NOT NULL,
  cached_tokens INTEGER NOT NULL,
  cost REAL,
  currency TEXT NOT NULL,
  latency_ms INTEGER NOT NULL,
  stream INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  status TEXT NOT NULL,
  error_code TEXT,
  estimated INTEGER NOT NULL DEFAULT 0,
  session_key TEXT
);
CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage_records(timestamp);
CREATE TABLE IF NOT EXISTS runtime_states (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS intel_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS intel_events (
  id INTEGER PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS claim_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  offer_id INTEGER,
  platform TEXT NOT NULL,
  ok INTEGER NOT NULL,
  error_code TEXT,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_keys (
  platform_slug TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

export class AppDatabase {
  private readonly db: Database;
  private readonly dbPath: string;
  private inTransaction = false;
  private dirty = false;
  private closed = false;

  private constructor(db: Database, dbPath: string) {
    this.db = db;
    this.dbPath = dbPath;
  }

  static async open(userDataDir: string): Promise<AppDatabase> {
    fs.mkdirSync(userDataDir, { recursive: true });
    const dbPath = path.join(userDataDir, 'ftoken.sqlite');
    const legacyDbPath = path.join(userDataDir, 'freetoken.sqlite');
    // 兼容旧版数据库文件名：首次升级时自动迁移为 ftoken.sqlite
    if (!fs.existsSync(dbPath) && fs.existsSync(legacyDbPath)) {
      try {
        fs.renameSync(legacyDbPath, dbPath);
      } catch {
        try {
          fs.copyFileSync(legacyDbPath, dbPath);
          fs.rmSync(legacyDbPath, { force: true });
        } catch {
          // 迁移失败时继续按旧数据库名打开，避免丢失数据
        }
      }
    }
    const activeDbPath = fs.existsSync(dbPath) ? dbPath : fs.existsSync(legacyDbPath) ? legacyDbPath : dbPath;
    const SQL: SqlJsStatic = await initSqlJs({
      locateFile: (file: string) => require.resolve(`sql.js/dist/${file}`),
    });
    let db: Database;
    if (fs.existsSync(activeDbPath)) {
      try {
        db = new SQL.Database(fs.readFileSync(activeDbPath));
      } catch (err) {
        // 数据库文件损坏时保留现场并从空库启动，避免应用无法打开
        const backup = `${activeDbPath}.corrupt-${Date.now()}`;
        try {
          fs.copyFileSync(activeDbPath, backup);
        } catch {
          // ignore
        }
        console.error('[db] failed to load database, starting fresh:', err);
        db = new SQL.Database();
      }
    } else {
      db = new SQL.Database();
    }
    const store = new AppDatabase(db, activeDbPath);
    store.db.run(SCHEMA);
    store.dirty = true;
    store.flush();
    return store;
  }

  get filePath(): string {
    return this.dbPath;
  }

  all<T = Record<string, SqlValue>>(sql: string, params: SqlValue[] = []): T[] {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const rows: T[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject() as T);
      return rows;
    } finally {
      stmt.free();
    }
  }

  get<T = Record<string, SqlValue>>(sql: string, params: SqlValue[] = []): T | undefined {
    const rows = this.all<T>(sql, params);
    return rows[0];
  }

  run(sql: string, params: SqlValue[] = []): void {
    this.db.run(sql, params);
    this.dirty = true;
    if (!this.inTransaction) this.flush();
  }

  exec(sql: string): void {
    this.db.run(sql);
    this.dirty = true;
    if (!this.inTransaction) this.flush();
  }

  transaction<T>(fn: () => T): T {
    if (this.inTransaction) return fn();
    this.inTransaction = true;
    this.db.run('BEGIN');
    try {
      const result = fn();
      this.db.run('COMMIT');
      this.inTransaction = false;
      this.dirty = true;
      this.flush();
      return result;
    } catch (err) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore
      }
      this.inTransaction = false;
      throw err;
    }
  }

  /** 将内存数据库原子写入磁盘（临时文件 + rename）。 */
  flush(): void {
    if (this.closed || !this.dirty) return;
    this.dirty = false;
    const data = Buffer.from(this.db.export());
    const tmp = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, this.dbPath);
  }

  close(): void {
    if (this.closed) return;
    this.flush();
    this.closed = true;
    this.db.close();
  }
}
