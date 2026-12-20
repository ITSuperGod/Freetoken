import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDeltaArtifacts } from './generate-delta.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const workspaceRoot = path.resolve(desktopDir, '..', '..');

// 默认使用国内镜像加速 Electron 与 electron-builder 二进制下载；外部已设置时尊重外部配置
const env = { ...process.env };
env.ELECTRON_MIRROR = env.ELECTRON_MIRROR?.trim() || 'https://npmmirror.com/mirrors/electron/';
env.ELECTRON_BUILDER_BINARIES_MIRROR =
  env.ELECTRON_BUILDER_BINARIES_MIRROR?.trim() ||
  'https://npmmirror.com/mirrors/electron-builder-binaries/';

function resolveBin(packageName, binRelative) {
  const candidates = [
    path.join(workspaceRoot, 'node_modules', packageName, binRelative),
    path.join(desktopDir, 'node_modules', packageName, binRelative),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`找不到 ${packageName} 可执行文件：${binRelative}`);
}

function runNode(scriptPath, args) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: desktopDir,
    env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log(`[package] ELECTRON_MIRROR=${env.ELECTRON_MIRROR}`);
console.log(`[package] ELECTRON_BUILDER_BINARIES_MIRROR=${env.ELECTRON_BUILDER_BINARIES_MIRROR}`);

const extraArgs = process.argv.slice(2).filter((arg) => arg !== '--');
const electronViteBin = resolveBin('electron-vite', path.join('bin', 'electron-vite.js'));
const electronBuilderBin = resolveBin('electron-builder', 'cli.js');

runNode(electronViteBin, ['build']);
runNode(electronBuilderBin, ['--win', '--x64', ...extraArgs]);

const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const releaseDir = path.join(desktopDir, 'release');
const appDir = path.join(releaseDir, 'win-unpacked', 'resources', 'app');
const artifacts = generateDeltaArtifacts({ appDir, version: pkg.version, outputDir: releaseDir });
console.log(
  `[package] ${pkg.version} 打包完成：${artifacts.fileCount} 个应用文件，差异文件包 ${artifacts.bundleName} ` +
    `(${(artifacts.bundleSize / 1024 / 1024).toFixed(2)} MB)`,
);
console.log(`[package] 差异清单：${artifacts.manifestPath}`);
