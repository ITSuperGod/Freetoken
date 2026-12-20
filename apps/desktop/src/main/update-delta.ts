import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  UPDATE_DELTA_FORMAT,
  type UpdateDeltaFile,
  type UpdateDeltaManifest,
} from '@shared/update-delta';

const SHA256_RE = /^[0-9a-f]{64}$/i;

export class DeltaUpdateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeltaUpdateError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function normalizeSha256(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SHA256_RE.test(value.trim())) {
    throw new DeltaUpdateError(`${label} 的 SHA-256 格式不正确`);
  }
  return value.trim().toLowerCase();
}

/** 校验清单内的相对路径，禁止绝对路径、目录穿越、反斜杠与 Windows 非法字符。 */
export function assertSafeDeltaPath(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) throw new DeltaUpdateError('差异更新包含空文件路径');
  if (raw.includes('\0') || raw.includes('\\') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new DeltaUpdateError(`差异更新包含不安全的文件路径：${raw}`);
  }
  const parts = raw.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new DeltaUpdateError(`差异更新包含不安全的文件路径：${raw}`);
    }
    if (part.includes(':') || /[<>"|?*\u0000-\u001f]/.test(part) || /[ .]$/.test(part)) {
      throw new DeltaUpdateError(`差异更新包含不安全的文件路径：${raw}`);
    }
  }
  return parts.join('/');
}

function resolveInside(root: string, relativePath: string): string {
  const safe = assertSafeDeltaPath(relativePath);
  const rootResolved = path.resolve(root);
  const target = path.resolve(rootResolved, ...safe.split('/'));
  if (target !== rootResolved && !target.startsWith(`${rootResolved}${path.sep}`)) {
    throw new DeltaUpdateError(`差异更新路径越界：${relativePath}`);
  }
  return target;
}

/** 解析并严格校验差异更新清单。 */
export function parseDeltaManifest(raw: unknown, expectedVersion: string): UpdateDeltaManifest {
  if (!isRecord(raw)) throw new DeltaUpdateError('差异清单格式不正确');
  if (raw.format !== UPDATE_DELTA_FORMAT) {
    throw new DeltaUpdateError(`不支持的差异清单格式：${String(raw.format)}`);
  }
  if (typeof raw.version !== 'string' || raw.version.trim() !== expectedVersion) {
    throw new DeltaUpdateError(`差异清单版本不匹配（预期 ${expectedVersion}）`);
  }
  const bundleRaw = raw.bundle;
  if (!isRecord(bundleRaw)) throw new DeltaUpdateError('差异清单缺少文件包信息');
  const bundleName = assertSafeDeltaPath(bundleRaw.name);
  if (!bundleName.endsWith('.bin.gz')) throw new DeltaUpdateError('差异文件包名称不正确');
  if (!isNonNegativeInt(bundleRaw.size)) throw new DeltaUpdateError('差异文件包大小不正确');
  const bundleSize = bundleRaw.size;
  const bundleSha256 = normalizeSha256(bundleRaw.sha256, '差异文件包');
  const rawFiles = raw.files;
  if (!Array.isArray(rawFiles)) throw new DeltaUpdateError('差异清单缺少文件列表');

  const seen = new Set<string>();
  const files: UpdateDeltaFile[] = rawFiles.map((item, index) => {
    if (!isRecord(item)) throw new DeltaUpdateError(`差异清单第 ${index + 1} 个文件格式不正确`);
    const filePath = assertSafeDeltaPath(item.path);
    if (seen.has(filePath)) throw new DeltaUpdateError(`差异清单包含重复文件：${filePath}`);
    seen.add(filePath);
    if (!isNonNegativeInt(item.size)) throw new DeltaUpdateError(`差异文件大小不正确：${filePath}`);
    const sha256 = normalizeSha256(item.sha256, `差异文件 ${filePath}`);
    if (!isNonNegativeInt(item.offset) || !isNonNegativeInt(item.length) || item.length <= 0) {
      throw new DeltaUpdateError(`差异文件分块信息不正确：${filePath}`);
    }
    if (item.offset + item.length > bundleSize) {
      throw new DeltaUpdateError(`差异文件分块超出文件包范围：${filePath}`);
    }
    if (item.encoding !== 'gzip') {
      throw new DeltaUpdateError(`不支持的差异文件压缩格式：${String(item.encoding)}`);
    }
    return {
      path: filePath,
      size: item.size,
      sha256,
      offset: item.offset,
      length: item.length,
      encoding: 'gzip' as const,
    };
  });

  const sorted = [...files].sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!;
    if (prev.offset + prev.length > sorted[i]!.offset) {
      throw new DeltaUpdateError('差异清单中的文件分块存在重叠');
    }
  }

  return {
    format: UPDATE_DELTA_FORMAT,
    version: expectedVersion,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    bundle: { name: bundleName, size: bundleSize, sha256: bundleSha256 },
    files,
  };
}

export function sha256Buffer(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function hashFile(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

interface LocalAppFile {
  path: string;
  size: number;
}

function listLocalAppFiles(appDir: string): LocalAppFile[] {
  const root = path.resolve(appDir);
  const files: LocalAppFile[] = [];
  const walk = (dir: string, prefix: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (entry.isFile()) {
        files.push({ path: rel, size: fs.statSync(full).size });
        continue;
      }
      if (entry.isSymbolicLink()) {
        const stat = fs.statSync(full);
        if (stat.isDirectory()) walk(full, rel);
        else if (stat.isFile()) files.push({ path: rel, size: stat.size });
      }
    }
  };
  walk(root, '');
  return files;
}

export interface DeltaComparison {
  /** 新增或内容发生变化的文件（需要下载/替换） */
  files: UpdateDeltaFile[];
  /** 内容一致无需下载的文件数 */
  unchanged: number;
  /** 本地存在但新版本清单中已不存在的旧文件（需要删除） */
  removed: string[];
  totalFiles: number;
  downloadBytes: number;
}

/** 对比当前安装目录与目标版本清单，只挑出需要新增 / 替换 / 删除的文件。 */
export function compareLocalApp(appDir: string, manifest: UpdateDeltaManifest): DeltaComparison {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(appDir);
  } catch {
    throw new DeltaUpdateError('未找到当前安装目录，无法计算差异更新');
  }
  if (!stat.isDirectory()) throw new DeltaUpdateError('当前安装目录不是可替换文件目录，无法使用差异更新');

  const local = new Map(listLocalAppFiles(appDir).map((file) => [file.path, file]));
  const changed: UpdateDeltaFile[] = [];
  let unchanged = 0;
  for (const entry of manifest.files) {
    const existing = local.get(entry.path);
    if (existing && existing.size === entry.size) {
      try {
        if (hashFile(resolveInside(appDir, entry.path)) === entry.sha256) {
          unchanged += 1;
          continue;
        }
      } catch {
        // 无法读取的本地文件视为变化，后续会重新下载替换
      }
    }
    changed.push(entry);
  }
  const manifestPaths = new Set(manifest.files.map((entry) => entry.path));
  const removed = [...local.keys()].filter((filePath) => !manifestPaths.has(filePath)).sort();
  const downloadBytes = changed.reduce((sum, entry) => sum + entry.length, 0);
  return {
    files: changed,
    unchanged,
    removed,
    totalFiles: manifest.files.length,
    downloadBytes,
  };
}

/** 将单个压缩块解压、校验大小与 SHA-256，并写入暂存目录。 */
export function extractDeltaEntry(entry: UpdateDeltaFile, compressed: Buffer, stagingDir: string): void {
  let data: Buffer;
  try {
    data = gunzipSync(compressed);
  } catch {
    throw new DeltaUpdateError(`差异文件解压失败：${entry.path}`);
  }
  if (data.length !== entry.size) {
    throw new DeltaUpdateError(`差异文件大小不一致：${entry.path}`);
  }
  if (sha256Buffer(data) !== entry.sha256) {
    throw new DeltaUpdateError(`差异文件 SHA-256 校验失败：${entry.path}`);
  }
  const dest = resolveInside(stagingDir, entry.path);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, data);
}

export interface DeltaInstallFile {
  path: string;
  size: number;
  sha256: string;
}

export interface DeltaInstallPlan {
  version: string;
  appDir: string;
  stagingDir: string;
  files: DeltaInstallFile[];
  removed: string[];
}

/** 安装前再次校验暂存目录中的全部变更文件。 */
export function verifyStagedDelta(plan: Pick<DeltaInstallPlan, 'stagingDir' | 'files'>): void {
  for (const file of plan.files) {
    const source = resolveInside(plan.stagingDir, file.path);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(source);
    } catch {
      throw new DeltaUpdateError(`暂存文件缺失：${file.path}`);
    }
    if (!stat.isFile() || stat.size !== file.size) {
      throw new DeltaUpdateError(`暂存文件大小不一致：${file.path}`);
    }
    if (hashFile(source) !== file.sha256) {
      throw new DeltaUpdateError(`暂存文件 SHA-256 校验失败：${file.path}`);
    }
  }
}

function copyIntoPlace(source: string, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.ftoken-update-${process.pid}.tmp`;
  try {
    fs.copyFileSync(source, tmp);
    try {
      fs.renameSync(tmp, target);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
        fs.rmSync(target, { force: true });
        fs.renameSync(tmp, target);
      } else {
        throw err;
      }
    }
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function pruneEmptyParents(appDir: string, relativeFile: string): void {
  const root = path.resolve(appDir);
  let dir = path.dirname(resolveInside(root, relativeFile));
  while (dir !== root && dir.startsWith(`${root}${path.sep}`)) {
    try {
      if (fs.readdirSync(dir).length > 0) break;
      fs.rmdirSync(dir);
    } catch {
      break;
    }
    dir = path.dirname(dir);
  }
}

export interface ApplyDeltaHooks {
  /** 每个文件替换/删除操作完成后调用（主要用于故障注入测试回滚逻辑） */
  afterOperation?: (kind: 'file' | 'remove', relativePath: string) => void;
}

/**
 * 将暂存文件替换进当前安装目录，删除旧版本遗留文件；
 * 修改前先备份全部受影响文件，任意一步失败都会回滚到应用前状态。
 */
export function applyDeltaUpdate(
  plan: DeltaInstallPlan,
  hooks?: ApplyDeltaHooks,
): { appliedFiles: number; removedFiles: number } {
  const appDir = path.resolve(plan.appDir);
  let appStat: fs.Stats;
  try {
    appStat = fs.statSync(appDir);
  } catch {
    throw new DeltaUpdateError('未找到当前安装目录，无法应用差异更新');
  }
  if (!appStat.isDirectory()) throw new DeltaUpdateError('当前安装目录不是可替换文件目录，无法应用差异更新');

  const stagingDir = path.resolve(plan.stagingDir);
  const backupDir = `${stagingDir}.backup`;
  verifyStagedDelta({ stagingDir, files: plan.files });

  type Operation =
    | {
        kind: 'file';
        rel: string;
        target: string;
        source: string;
        existed: boolean;
        backupPath: string | null;
      }
    | {
        kind: 'remove';
        rel: string;
        target: string;
        existed: true;
        backupPath: string;
      };

  const operations: Operation[] = [];
  const plannedFiles = new Set<string>();
  for (const file of plan.files) {
    const rel = assertSafeDeltaPath(file.path);
    if (plannedFiles.has(rel)) throw new DeltaUpdateError(`安装计划包含重复文件：${rel}`);
    plannedFiles.add(rel);
    const target = resolveInside(appDir, rel);
    let existed = false;
    try {
      const stat = fs.statSync(target);
      if (!stat.isFile()) throw new DeltaUpdateError(`目标路径不是普通文件：${rel}`);
      existed = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    operations.push({
      kind: 'file',
      rel,
      target,
      source: resolveInside(stagingDir, rel),
      existed,
      backupPath: existed ? resolveInside(backupDir, rel) : null,
    });
  }
  const plannedRemoved = new Set<string>();
  for (const raw of plan.removed) {
    const rel = assertSafeDeltaPath(raw);
    if (plannedFiles.has(rel) || plannedRemoved.has(rel)) continue;
    plannedRemoved.add(rel);
    const target = resolveInside(appDir, rel);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    if (!stat.isFile()) continue;
    operations.push({
      kind: 'remove',
      rel,
      target,
      existed: true,
      backupPath: resolveInside(backupDir, rel),
    });
  }

  // 先完整备份，备份失败时尚未改动任何安装文件
  fs.rmSync(backupDir, { recursive: true, force: true });
  try {
    for (const op of operations) {
      if (!op.backupPath) continue;
      fs.mkdirSync(path.dirname(op.backupPath), { recursive: true });
      fs.copyFileSync(op.target, op.backupPath);
    }
  } catch (err) {
    fs.rmSync(backupDir, { recursive: true, force: true });
    throw new DeltaUpdateError(
      `备份当前版本文件失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const applied: Operation[] = [];
  try {
    for (const op of operations) {
      if (op.kind === 'file') {
        // 先记录再替换：即使删除旧目标后重命名失败，回滚也能恢复
        applied.push(op);
        copyIntoPlace(op.source, op.target);
        hooks?.afterOperation?.('file', op.rel);
      } else {
        try {
          fs.unlinkSync(op.target);
          applied.push(op);
          hooks?.afterOperation?.('remove', op.rel);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          // 旧版本遗留文件若暂时被占用则跳过，不阻塞本次更新
          if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw err;
        }
      }
    }
  } catch (err) {
    const rollbackErrors: string[] = [];
    for (const op of [...applied].reverse()) {
      try {
        if (op.kind === 'file') {
          if (op.existed && op.backupPath) {
            copyIntoPlace(op.backupPath, op.target);
          } else {
            fs.rmSync(op.target, { force: true });
          }
        } else {
          copyIntoPlace(op.backupPath, op.target);
        }
      } catch (rollbackErr) {
        rollbackErrors.push(
          `${op.rel}: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
        );
      }
    }
    fs.rmSync(backupDir, { recursive: true, force: true });
    const message = err instanceof Error ? err.message : String(err);
    if (rollbackErrors.length > 0) {
      throw new DeltaUpdateError(`替换更新文件失败，且部分文件回滚失败（${rollbackErrors.join('; ')}）：${message}`);
    }
    throw new DeltaUpdateError(`替换更新文件失败，已回滚到原版本：${message}`);
  }

  fs.rmSync(backupDir, { recursive: true, force: true });
  let removedFiles = 0;
  for (const op of applied) {
    if (op.kind === 'remove') {
      removedFiles += 1;
      pruneEmptyParents(appDir, op.rel);
    }
  }
  return { appliedFiles: plan.files.length, removedFiles };
}
