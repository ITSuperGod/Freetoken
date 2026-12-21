import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, safeStorage } from 'electron';
import type { AppInfo } from '@shared/api';
import { ClaimService } from './claim-service';
import { recommendedModelsForPlatform } from '../shared/claim-guides';
import { ClientConfigService } from './client-configs';
import { AppDatabase } from './db';
import { GatewayManager } from './gateway-manager';
import { IntelService } from './intel-service';
import { registerIpc } from './ipc';
import { mergeModelIds } from './model-catalog';
import { PasskeyService } from './passkeys';
import { ProviderService } from './providers';
import { BenefitService } from './benefits';
import { SecretStore } from './secrets';
import { SettingsService } from './settings';
import { UpdateService } from './update-service';
import { UsageService } from './usage-service';

app.setName('Ftoken');
const appDataRoot = app.getPath('appData');
const legacyUserDataDir = path.join(appDataRoot, 'FreeToken');
const userDataDir = path.join(appDataRoot, 'Ftoken');
// 从旧品牌 FreeToken 升级时迁移本地数据，避免用户配置、供应商与用量记录丢失
if (!fs.existsSync(userDataDir) && fs.existsSync(legacyUserDataDir)) {
  try {
    fs.cpSync(legacyUserDataDir, userDataDir, { recursive: true });
  } catch (err) {
    console.error('[main] failed to migrate legacy user data:', err);
  }
}
app.setPath('userData', userDataDir);

let mainWindow: BrowserWindow | null = null;
let cleanup: (() => void) | null = null;
let pendingInstaller: string | null = null;

const logDir = path.join(userDataDir, 'logs');
const logFile = path.join(logDir, 'main.log');

/** 记录主进程生命周期与异常日志，便于排查“进程突然关闭”等问题。 */
function writeMainLog(message: unknown): void {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    try {
      if (fs.statSync(logFile).size > 512 * 1024) {
        fs.renameSync(logFile, `${logFile}.1`);
      }
    } catch {
      // 日志文件不存在或轮转失败时忽略
    }
    const detail = message instanceof Error ? (message.stack ?? message.message) : String(message);
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${detail}\n`, 'utf8');
  } catch {
    // 日志写入失败不影响应用运行
  }
}

process.on('uncaughtException', (err) => {
  writeMainLog(`[uncaughtException] ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  console.error('[main] uncaughtException:', err);
});

process.on('unhandledRejection', (reason) => {
  writeMainLog(`[unhandledRejection] ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
  console.error('[main] unhandledRejection:', reason);
});

app.on('child-process-gone', (_event, details) => {
  if (details.type === 'Utility' && /gateway/i.test(details.serviceName ?? '')) return;
  writeMainLog(`[child-process-gone] type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`);
});

if (!app.requestSingleInstanceLock()) {
  writeMainLog('[main] another instance is already running, quitting this instance');
  app.quit();
} else {
  app.on('second-instance', () => {
    writeMainLog('[main] second-instance activated, focusing existing window');
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app
    .whenReady()
    .then(bootstrap)
    .catch((err) => {
      writeMainLog(`[main] bootstrap failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      console.error('[main] bootstrap failed:', err);
      app.quit();
    });
}

async function bootstrap(): Promise<void> {
  const db = await AppDatabase.open(userDataDir);
  const settings = new SettingsService(db);
  const secrets = new SecretStore(db, {
    isAvailable: () => {
      try {
        return safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (cipher) => safeStorage.decryptString(cipher),
  });
  const providers = new ProviderService(db, secrets);
  const passkeys = new PasskeyService(db, secrets);
  const usage = new UsageService(db);

  const appInfo: AppInfo = {
    version: app.getVersion(),
    name: 'Ftoken',
    platform: process.platform,
    userDataDir,
    dbPath: db.filePath,
    isPackaged: app.isPackaged,
  };

  const broadcast = (channel: string, payload: unknown): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.send(channel, payload);
      } catch {
        // 窗口正在关闭
      }
    }
  };

  const gateway = new GatewayManager({
    db,
    settings,
    providers,
    usage,
    onEvent: (payload) => broadcast('gateway:event', payload),
    onUsageChanged: () => broadcast('usage:changed', { at: Date.now() }),
  });

  const claim = new ClaimService({
    db,
    getWindow: () => mainWindow,
    onEvent: (event) => broadcast('claim:event', event),
    onCredential: async (input) => {
      const record = passkeys.capture({
        providerSlug: input.providerSlug,
        platformName: input.platformName,
        offerId: input.offerId,
        baseUrl: input.baseUrl,
        protocol: input.protocol,
        models: input.models,
        quota: input.quota,
        label: input.label,
        value: input.value,
        url: input.url,
      });
      if (!record || !record.hasKey) return null;
      let imported = false;
      let providerName: string | null = null;
      let providerId: string | null = null;
      let modelsFetched = 0;
      let modelCount = 0;
      let currentRecord = record;
      const baseUrl = record.baseUrl ?? input.baseUrl ?? null;
      if (baseUrl) {
        try {
          const fetched = await passkeys.fetchModels(record.platformSlug, { timeoutMs: 6_000 });
          if (fetched.ok) modelsFetched = fetched.models.length;
          currentRecord = fetched.record;
        } catch (err) {
          console.warn('[claim] auto model fetch failed:', err instanceof Error ? err.message : err);
        }
        try {
          const result = passkeys.importToProvider(
            {
              platformSlug: record.platformSlug,
              platformName: record.platformName || input.platformName || record.platformSlug,
              offerId: record.offerId ?? input.offerId ?? null,
              baseUrl,
              protocol: record.protocol || input.protocol || 'openai',
              models: mergeModelIds(
                input.models,
                recommendedModelsForPlatform(record.platformSlug ?? input.providerSlug),
                currentRecord.models,
              ),
              quota: input.quota,
            },
            providers,
          );
          gateway.applyConfig();
          imported = true;
          providerName = result.provider.name;
          providerId = result.provider.id;
          modelCount = result.provider.models.length;
        } catch (err) {
          console.warn('[claim] auto import failed:', err instanceof Error ? err.message : err);
        }
      }
      return {
        platformSlug: record.platformSlug,
        keyLast4: record.keyLast4,
        imported,
        providerName,
        providerId,
        modelsFetched,
        modelCount,
      };
    },
  });

  const bundledSnapshotPath = app.isPackaged
    ? path.join(process.resourcesPath, 'intel-snapshot.json')
    : path.join(app.getAppPath(), 'resources', 'intel-snapshot.json');

  const intel = new IntelService({
    db,
    settings,
    bundledSnapshotPath,
    appVersion: app.getVersion(),
    onUpdate: (state) => broadcast('intel:update', { type: 'state', state }),
  });

  const updates = new UpdateService({
    settings,
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform,
    updatesDir: path.join(userDataDir, 'updates'),
    appDir: app.getAppPath(),
    onUpdate: (result) => broadcast('app:update', { type: 'update', result }),
    onDownload: (state) => broadcast('app:update', { type: 'download', state }),
    onInstall: (request, version) => {
      writeMainLog(`[update] installing ${request.kind} v${version}`);
      if (request.kind === 'installer') {
        pendingInstaller = request.filePath;
        app.quit();
        return;
      }
      // 差异文件已经替换完成，直接重启进入新版本
      app.relaunch();
      app.quit();
    },
  });

  const clients = new ClientConfigService({
    db,
    settings,
    getCustomAliases: () => providers.aliasList(),
  });

  const benefits = new BenefitService(secrets, (rows) => {
    providers.benefits = rows;
    gateway.applyConfig();
  });
  const refreshBenefits = () => { void benefits.run({ op: 'list' }).catch(() => undefined); };
  refreshBenefits();
  setInterval(refreshBenefits, 300_000).unref();
  registerIpc({
    benefits,
    appInfo,
    getWindow: () => mainWindow,
    settings,
    intel,
    providers,
    passkeys,
    gateway,
    usage,
    clients,
    claim,
    updates,
  });

  createWindow(claim);

  if (settings.get().autoStartGateway) {
    gateway.start();
  } else {
    gateway.addLog('info', '自动启动已关闭：可在「模型路由」页手动启动本地网关', 'main');
  }
  intel.startSchedule();
  updates.start();

  cleanup = () => {
    updates.dispose();
    intel.dispose();
    claim.dispose();
    gateway.shutdownNow();
    db.close();
  };

  let quitting = false;
  app.on('before-quit', (event) => {
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    writeMainLog('[main] before-quit: flushing data and shutting down');
    const finish = (): void => {
      try {
        cleanup?.();
      } finally {
        cleanup = null;
        const installer = pendingInstaller;
        pendingInstaller = null;
        if (installer) launchInstaller(installer);
        app.exit(0);
      }
    };
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 2000));
    Promise.race([claim.flushStorage().catch(() => undefined), timeout]).then(finish, finish);
  });
}

/** 启动 NSIS 静默更新：--updated 跳过旧数据删除，--force-run 安装完成后自动拉起新版本。 */
function launchInstaller(installerPath: string): void {
  if (!fs.existsSync(installerPath)) {
    console.error('[main] installer not found:', installerPath);
    return;
  }
  try {
    const child = spawn(installerPath, ['/S', '--updated', '--force-run'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', (err) => console.error('[main] failed to launch installer:', err));
    child.unref();
  } catch (err) {
    console.error('[main] failed to spawn installer:', err);
  }
}

function createWindow(claim: ClaimService): void {
  const windowIcon = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.ico')
    : path.join(__dirname, '../../build/icon.ico');
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    title: 'Ftoken',
    icon: fs.existsSync(windowIcon) ? windowIcon : undefined,
    backgroundColor: '#f4f6fb',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  mainWindow = win;

  win.on('ready-to-show', () => {
    win.show();
  });

  const reapply = (): void => {
    // 等待窗口自身完成布局后重新贴合嵌入式浏览器
    setTimeout(() => {
      try {
        claim.reapplyBounds();
      } catch (err) {
        writeMainLog(`[claim] reapplyBounds failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }, 60);
  };
  win.on('resize', reapply);
  win.on('maximize', reapply);
  win.on('unmaximize', reapply);
  win.on('restore', reapply);

  // 页面内的 target=_blank / 外链点击交给渲染进程，在「登录领取」内嵌浏览器中打开
  const openUrlInApp = (url: string): void => {
    if (!/^https?:\/\//i.test(url)) return;
    try {
      win.webContents.send('app:open-url', { url });
    } catch {
      // 窗口正在关闭
    }
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    openUrlInApp(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const current = win.webContents.getURL();
    if (url !== current) {
      event.preventDefault();
      openUrlInApp(url);
    }
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    writeMainLog(`[main] renderer gone: reason=${details.reason} exitCode=${details.exitCode}`);
    // 渲染进程意外崩溃时自动恢复界面，而不是留下空白窗口或直接退出
    if (details.reason !== 'clean-exit' && !win.isDestroyed()) {
      try {
        win.webContents.reload();
      } catch {
        // ignore
      }
    }
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) {
      writeMainLog(`[main] renderer failed to load ${validatedURL}: ${errorCode} ${errorDescription}`);
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

app.on('window-all-closed', () => {
  writeMainLog('[main] window-all-closed: quitting application');
  app.quit();
});
