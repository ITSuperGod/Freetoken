import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase } from '../src/main/db';

export interface TestDb {
  db: AppDatabase;
  dir: string;
  cleanup: () => void;
}

/** 创建临时目录 + 独立的 sql.js 数据库，测试结束后清理。 */
export async function openTestDb(): Promise<TestDb> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freetoken-test-'));
  const db = await AppDatabase.open(path.join(dir, 'data'));
  return {
    db,
    dir,
    cleanup: () => {
      try {
        db.close();
      } catch {
        // ignore
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}
