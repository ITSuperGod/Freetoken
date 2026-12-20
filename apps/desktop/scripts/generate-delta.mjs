import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const FORMAT = 1;

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function listAppFiles(appDir) {
  const files = [];
  const walk = (dir, prefix) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (entry.isFile()) {
        files.push(rel);
        continue;
      }
      if (entry.isSymbolicLink()) {
        const stat = fs.statSync(full);
        if (stat.isDirectory()) walk(full, rel);
        else if (stat.isFile()) files.push(rel);
      }
    }
  };
  walk(appDir, '');
  return files;
}

/**
 * 遍历打包后的 resources/app 目录，生成文件级差异更新清单与压缩文件包。
 * 每个文件独立 gzip 为一个成员块，运行时可按偏移用 HTTP Range 只下载变更文件。
 */
export function generateDeltaArtifacts({ appDir, version, outputDir, now = () => new Date() }) {
  const appStat = fs.existsSync(appDir) ? fs.statSync(appDir) : null;
  if (!appStat || !appStat.isDirectory()) {
    throw new Error(`未找到可生成差异更新的应用目录（请确认 electron-builder 配置 asar: false）：${appDir}`);
  }
  const safeVersion = String(version).replace(/[^0-9A-Za-z._-]+/g, '-');
  const manifestName = `Ftoken-app-${safeVersion}.json`;
  const bundleName = `Ftoken-app-${safeVersion}.bin.gz`;
  const filePaths = listAppFiles(appDir);
  const files = [];
  const chunks = [];
  let offset = 0;
  for (const relativePath of filePaths) {
    const fullPath = path.join(appDir, ...relativePath.split('/'));
    const data = fs.readFileSync(fullPath);
    const compressed = gzipSync(data, { level: 9 });
    files.push({
      path: relativePath,
      size: data.length,
      sha256: sha256(data),
      offset,
      length: compressed.length,
      encoding: 'gzip',
    });
    chunks.push(compressed);
    offset += compressed.length;
  }
  const bundle = Buffer.concat(chunks, offset);
  const bundleSha256 = sha256(bundle);
  const manifest = {
    format: FORMAT,
    version: String(version),
    createdAt: now().toISOString(),
    bundle: {
      name: bundleName,
      size: bundle.length,
      sha256: bundleSha256,
    },
    files,
  };
  fs.mkdirSync(outputDir, { recursive: true });
  const manifestPath = path.join(outputDir, manifestName);
  const bundlePath = path.join(outputDir, bundleName);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(bundlePath, bundle);
  return {
    manifest,
    manifestPath,
    bundlePath,
    manifestName,
    bundleName,
    fileCount: files.length,
    bundleSize: bundle.length,
    bundleSha256,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
  const appDir = process.argv[2] || path.join(desktopDir, 'release', 'win-unpacked', 'resources', 'app');
  const outputDir = process.argv[3] || path.join(desktopDir, 'release');
  const result = generateDeltaArtifacts({ appDir, version: pkg.version, outputDir });
  console.log(
    `[delta] ${result.fileCount} files -> ${result.bundleName} (${(result.bundleSize / 1024 / 1024).toFixed(2)} MB), manifest ${result.manifestName}`,
  );
}
