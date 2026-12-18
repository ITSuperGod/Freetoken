import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDatabase } from '../src/main/db';

describe('AppDatabase data directory migration', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('renames legacy freetoken.sqlite to ftoken.sqlite without losing data', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ftoken-db-'));
    dirs.push(dir);
    const first = await AppDatabase.open(dir);
    first.run('INSERT INTO settings (key, value) VALUES (?, ?)', ['legacy-check', 'ok']);
    first.flush();
    first.close();

    const newDbPath = path.join(dir, 'ftoken.sqlite');
    const legacyDbPath = path.join(dir, 'freetoken.sqlite');
    fs.renameSync(newDbPath, legacyDbPath);

    const reopened = await AppDatabase.open(dir);
    expect(reopened.filePath).toBe(newDbPath);
    expect(fs.existsSync(newDbPath)).toBe(true);
    expect(fs.existsSync(legacyDbPath)).toBe(false);
    expect(reopened.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', ['legacy-check'])?.value).toBe('ok');
    reopened.close();
  });
});
