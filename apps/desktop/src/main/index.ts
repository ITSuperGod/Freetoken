import path from 'node:path';
import { app, BrowserWindow, safeStorage, shell } from 'electron';
import type { AppInfo } from '@shared/api';
import { ClaimService } from './claim-service';
import { ClientConfigService } from './client-configs';
import { AppDatabase } from './db';
import { GatewayManager } from './gateway-manager';
import { IntelService } from './intel-service';
import { registerIpc } from './ipc';
import { ProviderService } from './providers';
import { SecretStore } from './secrets';
import { SettingsService } from './settings';
import { UsageService } from './usage-service';

app.setName('FreeToken');
const userDataDir = path.join(app.getPath('appData'), 'FreeToken');
app.setPath('userData', userDataDir);

let mainWindow: BrowserWindow | null = null;
let cleanup: (() => void) | null = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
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
  const usage = new UsageService(db);

  const appInfo: AppInfo = {
    version: app.getVersion(),
    name: 'FreeToken Desktop',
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
  const claim = new ClaimService({
    db,
    getWindow: () => mainWindow,
    onEvent: (event) => broadcast('claim:event', event),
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

  const gateway = new GatewayManager({
    db,
    settings,
    providers,
    usage,
    onEvent: (payload) => broadcast('gateway:event', payload),
    onUsageChanged: () => broadcast('usage:changed', { at: Date.now() }),
  });

  const clients = new ClientConfigService({
    db,
    settings,
    getCustomAliases: () => providers.aliasList(),
  });

  registerIpc({
    appInfo,
    getWindow: () => mainWindow,
    settings,
    intel,
    providers,
    gateway,
    usage,
    clients,
    claim,
  });

  createWindow(claim);

  if (settings.get().autoStartGateway) {
    gateway.start();
  } else {
    gateway.addLog('info', '自动启动已关闭：可在「模型路由」页手动启动本地网关', 'main');
  }
  intel.startSchedule();

  cleanup = () => {
    intel.dispose();
    claim.dispose();
    gateway.shutdownNow();
    db.close();
  };

  app.on('before-quit', () => {
    cleanup?.();
    cleanup = null;
  });
}

function createWindow(claim: ClaimService): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    title: 'FreeToken',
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
    setTimeout(() => claim.reapplyBounds(), 60);
  };
  win.on('resize', reapply);
  win.on('maximize', reapply);
  win.on('unmaximize', reapply);
  win.on('restore', reapply);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const current = win.webContents.getURL();
    if (url !== current) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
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
  app.quit();
});
