import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { UpdateDeltaManifest } from '../src/shared/update-delta';
import {
  applyDeltaUpdate,
  compareLocalApp,
  parseDeltaManifest,
  sha256Buffer,
  verifyStagedDelta,
  type DeltaInstallPlan,
} from '../src/main/update-delta';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ftoken-delta-test-'));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string | Buffer>): void {
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function makeDeltaArtifacts(
  version: string,
  files: Record<string, string | Buffer>,
): { manifest: UpdateDeltaManifest; bundle: Buffer; bundleName: string } {
  const entries = [];
  const chunks: Buffer[] = [];
  let offset = 0;
  for (const relative of Object.keys(files).sort()) {
    const data = Buffer.isBuffer(files[relative]) ? files[relative]! : Buffer.from(files[relative]!);
    const compressed = gzipSync(data);
    entries.push({
      path: relative,
      size: data.length,
      sha256: sha256Buffer(data),
      offset,
      length: compressed.length,
      encoding: 'gzip' as const,
    });
    chunks.push(compressed);
    offset += compressed.length;
  }
  const bundle = Buffer.concat(chunks, offset);
  const bundleName = `Ftoken-app-${version}.bin.gz`;
  return {
    bundleName,
    bundle,
    manifest: {
      format: 1,
      version,
      createdAt: '2026-12-20T00:00:00.000Z',
      bundle: { name: bundleName, size: bundle.length, sha256: sha256Buffer(bundle) },
      files: entries,
    },
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('update delta manifest and apply', () => {
  it('parses and strictly validates delta manifests', () => {
    const { manifest } = makeDeltaArtifacts('0.5.0', { 'package.json': '{}', 'out/main/index.js': 'main' });
    const parsed = parseDeltaManifest(JSON.parse(JSON.stringify(manifest)), '0.5.0');
    expect(parsed.version).toBe('0.5.0');
    expect(parsed.files.map((f) => f.path)).toEqual(['out/main/index.js', 'package.json']);
    expect(parsed.bundle.name).toBe('Ftoken-app-0.5.0.bin.gz');

    expect(() => parseDeltaManifest(JSON.parse(JSON.stringify(manifest)), '0.6.0')).toThrow('版本不匹配');

    const unsafe = JSON.parse(JSON.stringify(manifest)) as UpdateDeltaManifest;
    unsafe.files[0]!.path = '../evil.js';
    expect(() => parseDeltaManifest(unsafe, '0.5.0')).toThrow('不安全的文件路径');

    const duplicate = JSON.parse(JSON.stringify(manifest)) as UpdateDeltaManifest;
    duplicate.files[1]!.path = duplicate.files[0]!.path;
    expect(() => parseDeltaManifest(duplicate, '0.5.0')).toThrow('重复文件');

    const overlap = JSON.parse(JSON.stringify(manifest)) as UpdateDeltaManifest;
    overlap.files[1]!.offset = overlap.files[0]!.offset;
    expect(() => parseDeltaManifest(overlap, '0.5.0')).toThrow('重叠');

    const badEncoding = JSON.parse(JSON.stringify(manifest)) as unknown as Record<string, unknown>;
    (badEncoding.files as Array<Record<string, unknown>>)[0]!.encoding = 'zip';
    expect(() => parseDeltaManifest(badEncoding, '0.5.0')).toThrow('压缩格式');
  });

  it('compares the installed app directory and only selects changed files as well as stale files', () => {
    const appDir = tempDir();
    writeFiles(appDir, {
      'package.json': 'old-version',
      'out/main/index.js': 'same-main',
      'out/old.js': 'stale',
    });
    const { manifest } = makeDeltaArtifacts('0.5.0', {
      'package.json': 'new-version',
      'out/main/index.js': 'same-main',
      'out/new.js': 'added',
    });
    const comparison = compareLocalApp(appDir, manifest);
    expect(comparison.files.map((f) => f.path)).toEqual(['out/new.js', 'package.json']);
    expect(comparison.unchanged).toBe(1);
    expect(comparison.removed).toEqual(['out/old.js']);
    expect(comparison.totalFiles).toBe(3);
    expect(comparison.downloadBytes).toBe(
      manifest.files.filter((f) => f.path !== 'out/main/index.js').reduce((sum, f) => sum + f.length, 0),
    );
  });

  it('replaces changed files, adds new files and removes stale files', () => {
    const root = tempDir();
    const appDir = path.join(root, 'app');
    const stagingDir = path.join(root, 'stage');
    writeFiles(appDir, {
      'package.json': 'old-version',
      'out/main/index.js': 'old-main',
      'out/old.js': 'stale',
    });
    writeFiles(stagingDir, {
      'package.json': 'new-version',
      'out/main/index.js': 'new-main',
      'out/new.js': 'added',
    });
    const plan: DeltaInstallPlan = {
      version: '0.5.0',
      appDir,
      stagingDir,
      files: [
        { path: 'package.json', size: Buffer.byteLength('new-version'), sha256: sha256Buffer(Buffer.from('new-version')) },
        { path: 'out/main/index.js', size: Buffer.byteLength('new-main'), sha256: sha256Buffer(Buffer.from('new-main')) },
        { path: 'out/new.js', size: Buffer.byteLength('added'), sha256: sha256Buffer(Buffer.from('added')) },
      ],
      removed: ['out/old.js'],
    };
    expect(() => verifyStagedDelta(plan)).not.toThrow();
    const result = applyDeltaUpdate(plan);
    expect(result).toEqual({ appliedFiles: 3, removedFiles: 1 });
    expect(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).toBe('new-version');
    expect(fs.readFileSync(path.join(appDir, 'out/main/index.js'), 'utf8')).toBe('new-main');
    expect(fs.readFileSync(path.join(appDir, 'out/new.js'), 'utf8')).toBe('added');
    expect(fs.existsSync(path.join(appDir, 'out/old.js'))).toBe(false);
    expect(fs.existsSync(`${stagingDir}.backup`)).toBe(false);
  });

  it('rolls back overwritten, added and removed files when applying fails mid-way', () => {
    const root = tempDir();
    const appDir = path.join(root, 'app');
    const stagingDir = path.join(root, 'stage');
    writeFiles(appDir, {
      'a.txt': 'old-a',
      'b.txt': 'old-b',
      'old.js': 'keep-after-rollback',
    });
    writeFiles(stagingDir, {
      'a.txt': 'new-a',
      'b.txt': 'new-b',
      'new.js': 'new-file',
    });
    const fileEntry = (rel: string, content: string) => ({
      path: rel,
      size: Buffer.byteLength(content),
      sha256: sha256Buffer(Buffer.from(content)),
    });
    const plan: DeltaInstallPlan = {
      version: '0.5.1',
      appDir,
      stagingDir,
      files: [fileEntry('a.txt', 'new-a'), fileEntry('b.txt', 'new-b'), fileEntry('new.js', 'new-file')],
      removed: ['old.js'],
    };
    expect(() =>
      applyDeltaUpdate(plan, {
        afterOperation: (kind, rel) => {
          if (kind === 'remove' && rel === 'old.js') throw new Error('simulated failure');
        },
      }),
    ).toThrow('已回滚');
    expect(fs.readFileSync(path.join(appDir, 'a.txt'), 'utf8')).toBe('old-a');
    expect(fs.readFileSync(path.join(appDir, 'b.txt'), 'utf8')).toBe('old-b');
    expect(fs.readFileSync(path.join(appDir, 'old.js'), 'utf8')).toBe('keep-after-rollback');
    expect(fs.existsSync(path.join(appDir, 'new.js'))).toBe(false);
    expect(fs.existsSync(`${stagingDir}.backup`)).toBe(false);
  });

  it('rejects missing staged files and unsafe paths before changing anything', () => {
    const root = tempDir();
    const appDir = path.join(root, 'app');
    const stagingDir = path.join(root, 'stage');
    writeFiles(appDir, { 'a.txt': 'old-a' });
    writeFiles(stagingDir, { 'a.txt': 'new-a' });
    const plan: DeltaInstallPlan = {
      version: '0.5.1',
      appDir,
      stagingDir,
      files: [
        { path: 'a.txt', size: 5, sha256: sha256Buffer(Buffer.from('new-a')) },
        { path: 'missing.txt', size: 1, sha256: sha256Buffer(Buffer.from('x')) },
      ],
      removed: [],
    };
    expect(() => applyDeltaUpdate(plan)).toThrow('暂存文件缺失');
    expect(fs.readFileSync(path.join(appDir, 'a.txt'), 'utf8')).toBe('old-a');

    const badPlan: DeltaInstallPlan = {
      version: '0.5.1',
      appDir,
      stagingDir,
      files: [],
      removed: ['../outside.txt'],
    };
    expect(() => applyDeltaUpdate(badPlan)).toThrow('不安全的文件路径');
  });
});
