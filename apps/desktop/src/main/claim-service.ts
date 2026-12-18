import crypto from 'node:crypto';
import { session, WebContentsView, type BrowserWindow } from 'electron';
import type { ClaimPlaybook, ClaimStep } from '@freetoken/core';
import { resolveClaimSteps } from '@freetoken/core';
import type {
  ClaimExtractedValue,
  ClaimLogEntry,
  ClaimSessionInfo,
  ClaimStartInput,
  ClaimStateEvent,
  PlatformKeySaveInput,
  Rect,
} from '@shared/api';
import type { AppDatabase } from './db';
import {
  isGuideOnlyPlaybook,
  looksLikeAutoCapturedKey,
  STRICT_API_KEY_RE,
} from './claim-helpers';

export interface CapturedExtraction {
  providerSlug: string;
  platformName?: string;
  offerId: number | null;
  baseUrl?: string | null;
  protocol?: string;
  models?: string[];
  quota?: PlatformKeySaveInput['quota'];
  label: string;
  value: string;
  url: string;
}

export interface CapturedExtractionResult {
  platformSlug: string;
  keyLast4: string | null;
  /** 是否已自动创建/更新供应商并同步本地网关 */
  imported?: boolean;
  providerName?: string | null;
  providerId?: string | null;
  /** 自动获取到的模型 ID 数量 */
  modelsFetched?: number;
  modelCount?: number;
}

export interface ClaimServiceOptions {
  db: AppDatabase;
  getWindow: () => BrowserWindow | null;
  onEvent: (event: ClaimStateEvent) => void;
  /** 从页面提取到疑似 API Key 时回调（保存平台密钥、自动获取模型 ID 并尝试导入供应商） */
  onCredential?: (input: CapturedExtraction) => CapturedExtractionResult | null | Promise<CapturedExtractionResult | null>;
}

interface SavedClaimSession {
  input: ClaimStartInput;
  url: string;
  savedAt: number;
}

const LAST_SESSION_KEY = 'claim_last_session';

function sanitizeKey(input: string): string {
  return input.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').slice(0, 48) || 'platform';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 在页面中检测新出现的 API Key（输入框/只读展示框/代码块/文本节点） */
const PLACEHOLDER_SOURCE = String(/(x{6,}|example|placeholder|your[_-]?key|changeme|sample|dummy)/i);
const REPEATED_SOURCE = String(/(.)\1{7,}/);
const KEY_SCAN_SCRIPT = `(() => {
  const out = [];
  const strict = ${STRICT_API_KEY_RE.toString()};
  const placeholder = ${PLACEHOLDER_SOURCE};
  const repeated = ${REPEATED_SOURCE};
  const hintRe = /(api[\\s_-]?key|apikey|secret[\\s_-]?key|access[\\s_-]?token|密钥|令牌)/i;
  const add = (label, value) => {
    const v = String(value || '').trim();
    if (!v || v.length < 12 || v.length > 512 || /\\s/.test(v)) return;
    if (placeholder.test(v) || repeated.test(v)) return;
    if (out.some((x) => x.value === v)) return;
    out.push({ label, value: v });
  };
  const looksLike = (v) => {
    const t = String(v || '').trim();
    if (t.length < 24 || t.length > 512 || /\\s/.test(t)) return false;
    if (/^https?:\\/\\//i.test(t) || /^[0-9]+$/.test(t)) return false;
    if (!/^[A-Za-z0-9._~+\\/=-]+$/.test(t)) return false;
    if (placeholder.test(t) || repeated.test(t)) return false;
    return true;
  };
  const hintOf = (el) => {
    const bits = [el.id, el.name, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('data-testid')];
    try { if (el.labels && el.labels[0]) bits.push(el.labels[0].innerText || ''); } catch {}
    try { const label = el.closest ? el.closest('label') : null; if (label) bits.push(label.innerText || ''); } catch {}
    try { if (el.parentElement) bits.push((el.parentElement.innerText || '').slice(0, 180)); } catch {}
    return bits.filter(Boolean).join(' ').slice(0, 320);
  };
  const inputs = document.querySelectorAll('input, textarea');
  for (const el of inputs) {
    try {
      const type = String(el.type || '').toLowerCase();
      if (type === 'password' || type === 'hidden' || el.disabled) continue;
      const v = String(el.value || '').trim();
      if (!v) continue;
      if (strict.test(v)) add('API Key', v);
      else if (hintRe.test(hintOf(el)) && looksLike(v)) add('API Key', v);
    } catch {}
  }
  const attrEls = document.querySelectorAll('[data-clipboard-text], [data-copy], [data-key], [data-api-key]');
  for (const el of attrEls) {
    try {
      const raw = el.getAttribute('data-clipboard-text') || el.getAttribute('data-copy') || el.getAttribute('data-key') || el.getAttribute('data-api-key') || '';
      const v = raw.trim();
      if (strict.test(v)) add('API Key', v);
    } catch {}
  }
  try {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const t = (node.nodeValue || '').trim();
        if (t.length < 12 || t.length > 512) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node;
    let scanned = 0;
    while ((node = walker.nextNode()) && scanned < 6000) {
      scanned++;
      const raw = String(node.nodeValue || '').trim();
      const tokens = raw.split(/[\\s"'<>()\\[\\]{}，。；：、]+/).filter(Boolean);
      for (const tok of tokens) {
        if (strict.test(tok)) add('API Key', tok);
      }
    }
  } catch {}
  return out.slice(0, 3);
})()`;

class StepError extends Error {}

export class ClaimService {
  private view: WebContentsView | null = null;
  private win: BrowserWindow | null = null;
  private state: ClaimSessionInfo | null = null;
  private humanResolver: ((value?: string) => void) | null = null;
  private running = false;
  private cancelRequested = false;
  /** 攻略只有文字指引时，用户确认「全部完成」后不再逐条暂停 */
  private autoCompleteHumans = false;
  private lastBounds: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private captureMeta: Omit<CapturedExtraction, 'label' | 'value' | 'url'> | null = null;
  /** 最近一次会话参数与当前地址，用于重启后自动恢复上次打开的页面（登录状态由持久化分区保存） */
  private lastInput: ClaimStartInput | null = null;
  private sessionPartitionKey: string | null = null;
  private watchedPartitions = new Set<string>();
  private cookieFlushTimers = new Map<string, NodeJS.Timeout>();
  /** 结构化攻略在页面加载完成后自动执行 */
  private autoRunPlaybook: ClaimPlaybook | null = null;
  /** 页面 API Key 自动检测 */
  private keyScanTimer: NodeJS.Timeout | null = null;
  private keyScanBusy = false;
  private keyScanTicks = 0;
  private seenPageKeys = new Set<string>();
  private capturedValues = new Set<string>();

  constructor(private readonly opts: ClaimServiceOptions) {}

  sessionInfo(): ClaimSessionInfo | null {
    return this.state ? structuredClone(this.state) : null;
  }

  isRunning(): boolean {
    return this.running;
  }

  private emit(step?: ClaimStateEvent['step'], captured?: ClaimStateEvent['captured']): void {
    try {
      this.opts.onEvent({
        type: 'state',
        session: this.sessionInfo(),
        ...(step ? { step } : {}),
        ...(captured ? { captured } : {}),
      });
    } catch {
      // ignore
    }
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    if (!this.state) return;
    this.state.logs.push({ at: Date.now(), level, message });
    if (this.state.logs.length > 100) this.state.logs.splice(0, this.state.logs.length - 100);
  }

  private syncNav(): void {
    if (!this.state || !this.view) return;
    const wc = this.view.webContents;
    try {
      this.state.url = wc.getURL() || this.state.url;
      this.state.canGoBack = wc.navigationHistory.canGoBack();
      this.state.canGoForward = wc.navigationHistory.canGoForward();
      this.state.loading = wc.isLoading();
    } catch {
      // webContents 已销毁
    }
  }

  private clampBounds(rect: Rect): Rect | null {
    const win = this.win;
    if (!win) return null;
    const size = win.getContentSize();
    const winW = size[0] ?? 0;
    const winH = size[1] ?? 0;
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 20 || height < 20) return null;
    const x = Math.min(Math.max(0, Math.round(rect.x)), Math.max(0, winW - 20));
    const y = Math.min(Math.max(0, Math.round(rect.y)), Math.max(0, winH - 20));
    return {
      x,
      y,
      width: Math.max(20, Math.min(width, winW - x)),
      height: Math.max(20, Math.min(height, winH - y)),
    };
  }

  private stopKeyScan(): void {
    if (this.keyScanTimer) {
      clearInterval(this.keyScanTimer);
      this.keyScanTimer = null;
    }
    this.keyScanBusy = false;
  }

  private loadSavedSession(): SavedClaimSession | null {
    try {
      const row = this.opts.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [LAST_SESSION_KEY]);
      if (!row) return null;
      const parsed = JSON.parse(row.value) as SavedClaimSession;
      if (!parsed || typeof parsed !== 'object' || !parsed.input || typeof parsed.input !== 'object') return null;
      const input = parsed.input;
      if (typeof input.startUrl !== 'string' || !/^https?:\/\//i.test(input.startUrl)) return null;
      return {
        input,
        url: typeof parsed.url === 'string' && parsed.url ? parsed.url : input.startUrl,
        savedAt: Number(parsed.savedAt) || 0,
      };
    } catch {
      return null;
    }
  }

  private persistSession(): void {
    if (!this.state || !this.lastInput) return;
    try {
      const payload: SavedClaimSession = {
        input: JSON.parse(JSON.stringify(this.lastInput)) as ClaimStartInput,
        url: this.state.url || this.state.startUrl,
        savedAt: Date.now(),
      };
      this.opts.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [
        LAST_SESSION_KEY,
        JSON.stringify(payload),
      ]);
    } catch {
      // 持久化失败不影响当前会话
    }
  }

  private clearSavedSession(): void {
    try {
      this.opts.db.run('DELETE FROM settings WHERE key = ?', [LAST_SESSION_KEY]);
    } catch {
      // ignore
    }
  }

  /** 监听分区 Cookie 变化并及时落盘，避免刚登录就关闭应用导致登录态丢失。 */
  private watchPartition(partitionKey: string, partition: string, ses: ReturnType<typeof session.fromPartition>): void {
    try {
      ses.setPermissionRequestHandler((_wc, permission, callback) => {
        callback(permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
      });
      ses.setPermissionCheckHandler(
        (_wc, permission) => permission === 'clipboard-read' || permission === 'clipboard-sanitized-write',
      );
    } catch {
      // ignore
    }
    if (this.watchedPartitions.has(partitionKey)) return;
    this.watchedPartitions.add(partitionKey);
    try {
      ses.cookies.on('changed', () => {
        const prev = this.cookieFlushTimers.get(partitionKey);
        if (prev) clearTimeout(prev);
        const timer = setTimeout(() => {
          this.cookieFlushTimers.delete(partitionKey);
          try {
            ses.flushStorageData();
            void ses.cookies.flushStore().catch(() => undefined);
          } catch {
            // ignore
          }
        }, 350);
        this.cookieFlushTimers.set(partitionKey, timer);
      });
    } catch {
      // ignore
    }
  }

  private flushActiveSessionSync(): void {
    if (!this.sessionPartitionKey) return;
    try {
      const ses = session.fromPartition(`persist:platform-${this.sessionPartitionKey}`);
      ses.flushStorageData();
      void ses.cookies.flushStore().catch(() => undefined);
    } catch {
      // ignore
    }
  }

  /** 退出前把分区内的 Cookie 与本地存储刷盘，确保下次打开仍保持登录状态。 */
  async flushStorage(): Promise<void> {
    const keys = new Set<string>(this.watchedPartitions);
    if (this.sessionPartitionKey) keys.add(this.sessionPartitionKey);
    await Promise.all(
      [...keys].map(async (key) => {
        try {
          const ses = session.fromPartition(`persist:platform-${key}`);
          ses.flushStorageData();
          await Promise.race([ses.cookies.flushStore(), sleep(1500)]);
        } catch {
          // ignore
        }
      }),
    );
  }

  private destroyView(emitNull = true): void {
    this.cancelRequested = true;
    this.stopKeyScan();
    if (this.humanResolver) {
      const resolve = this.humanResolver;
      this.humanResolver = null;
      resolve(undefined);
    }
    this.flushActiveSessionSync();
    const view = this.view;
    this.view = null;
    if (view) {
      try {
        if (this.win && !this.win.isDestroyed()) this.win.contentView.removeChildView(view);
      } catch {
        // ignore
      }
      try {
        view.webContents.close();
      } catch {
        // ignore
      }
    }
    this.running = false;
    this.autoCompleteHumans = false;
    this.captureMeta = null;
    this.autoRunPlaybook = null;
    this.lastInput = null;
    this.sessionPartitionKey = null;
    this.keyScanTicks = 0;
    this.seenPageKeys.clear();
    this.capturedValues.clear();
    this.state = null;
    if (emitNull) this.emit();
  }

  async start(input: ClaimStartInput, bounds: Rect, resume?: { url?: string }): Promise<ClaimSessionInfo> {
    const win = this.opts.getWindow();
    if (!win) throw new Error('主窗口不存在');
    this.destroyView(false);
    this.win = win;
    this.cancelRequested = false;

    let startUrl = (input.startUrl ?? '').trim();
    if (!/^https?:\/\//i.test(startUrl)) startUrl = `https://${startUrl}`;
    try {
      new URL(startUrl);
    } catch {
      throw new Error('平台网址格式不正确');
    }
    let targetUrl = startUrl;
    if (resume?.url && /^https?:\/\//i.test(resume.url)) {
      try {
        new URL(resume.url);
        targetUrl = resume.url;
      } catch {
        targetUrl = startUrl;
      }
    }

    const partitionKey = sanitizeKey(input.partitionKey ?? input.providerSlug ?? 'platform');
    const partition = `persist:platform-${partitionKey}`;
    const ses = session.fromPartition(partition);
    this.watchPartition(partitionKey, partition, ses);
    this.sessionPartitionKey = partitionKey;

    // 恢复会话时刷新本地存储，确保平台写入的登录态已落盘
    try {
      ses.flushStorageData();
    } catch {
      // ignore
    }

    const view = new WebContentsView({
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
      },
    });
    try {
      view.setBackgroundColor('#ffffff');
    } catch {
      // 某些平台不支持背景色
    }
    this.view = view;
    win.contentView.addChildView(view);
    const clamped = this.clampBounds(bounds);
    this.lastBounds = clamped ?? { x: 0, y: 0, width: 0, height: 0 };
    if (clamped) {
      view.setBounds(clamped);
      view.setVisible(true);
    } else {
      view.setVisible(false);
    }

    const playbook = input.playbook ?? null;
    const guideOnly = isGuideOnlyPlaybook(playbook);
    const savedInput: ClaimStartInput = JSON.parse(JSON.stringify({ ...input, playbook })) as ClaimStartInput;
    this.lastInput = savedInput;
    this.state = {
      id: `cls_${crypto.randomBytes(6).toString('hex')}`,
      offerId: input.offerId,
      providerSlug: input.providerSlug,
      title: input.title || input.providerSlug,
      startUrl,
      url: targetUrl,
      loading: true,
      canGoBack: false,
      canGoForward: false,
      // 纯文字指引不需要逐步等待确认，直接进入可操作状态；结构化攻略在页面加载后自动执行
      status: guideOnly ? 'finished' : 'ready',
      playbookName: playbook ? playbook.platform || '领取攻略' : null,
      currentStep: null,
      totalSteps: resolveClaimSteps(playbook).length,
      humanMessage: null,
      vars: {},
      extracted: [],
      error: null,
      logs: [],
    };
    this.captureMeta = {
      providerSlug: input.providerSlug || 'platform',
      platformName: input.platformName ?? input.title ?? input.providerSlug,
      offerId: input.offerId,
      baseUrl: input.baseUrl ?? null,
      protocol: input.protocol,
      models: input.models,
      quota: input.quota,
    };
    this.autoRunPlaybook = playbook && !guideOnly ? playbook : null;
    this.persistSession();
    this.log('info', `打开 ${targetUrl}`);
    if (playbook) {
      if (guideOnly) {
        this.log(
          'info',
          `已载入领取指引（${this.state.totalSteps} 条）：在页面按指引登录/创建 API Key，检测到 API Key 后会自动保存并导入供应商`,
        );
      } else {
        this.log('info', `页面加载完成后将自动执行领取攻略：${this.state.playbookName}`);
      }
    }

    const wc = view.webContents;
    const pushState = () => {
      this.syncNav();
      this.emit();
    };
    const flushAndScan = () => {
      try {
        ses.flushStorageData();
      } catch {
        // ignore
      }
      this.kickKeyScan();
    };
    wc.on('did-start-loading', () => {
      if (this.state) this.state.loading = true;
      pushState();
    });
    wc.on('did-stop-loading', () => {
      if (this.state) this.state.loading = false;
      pushState();
    });
    wc.on('did-finish-load', () => {
      if (this.view !== view) return;
      try {
        ses.flushStorageData();
        void ses.cookies.flushStore().catch(() => undefined);
      } catch {
        // ignore
      }
      this.startKeyMonitor(view);
      this.kickKeyScan();
      pushState();
      const autoPlaybook = this.autoRunPlaybook;
      if (autoPlaybook && this.state && !this.running) {
        this.autoRunPlaybook = null;
        setTimeout(() => {
          if (this.view !== view || !this.state || this.running) return;
          void this.runPlaybook({ playbook: autoPlaybook }).catch((err) => {
            console.warn('[claim] auto runPlaybook failed:', err instanceof Error ? err.message : err);
          });
        }, 1200);
      }
    });
    wc.on('did-navigate', (_e, url) => {
      if (this.state) this.state.url = url;
      if (this.state) this.log('info', `导航到 ${url}`);
      this.persistSession();
      flushAndScan();
      pushState();
    });
    wc.on('did-navigate-in-page', (_e, url) => {
      if (this.state) this.state.url = url;
      this.persistSession();
      flushAndScan();
      pushState();
    });
    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (errorCode === -3 || !isMainFrame) return; // 用户取消或子资源失败
      if (this.state) {
        this.state.loading = false;
        this.log('warn', `页面加载失败（${errorCode} ${errorDescription}）：${validatedURL}`);
      }
      pushState();
    });
    wc.on('page-title-updated', () => {
      pushState();
    });
    wc.setWindowOpenHandler(({ url }) => {
      // 链接在当前内嵌浏览器中打开，不弹出系统浏览器
      if (/^https?:\/\//i.test(url)) {
        void this.goto(url).catch(() => undefined);
      }
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, url) => {
      if (!/^https?:\/\//i.test(url)) event.preventDefault();
    });
    wc.on('dom-ready', () => {
      void this.installSwipeSupport();
      this.startKeyMonitor(view);
      flushAndScan();
    });

    void wc.loadURL(targetUrl).catch((err) => {
      if (this.state) {
        this.log('warn', `加载页面失败：${err instanceof Error ? err.message : String(err)}`);
        this.emit();
      }
    });

    this.emit();
    return this.sessionInfo()!;
  }

  /** 恢复上次打开的平台页面（Cookie / localStorage 保留在持久化分区中）。 */
  async restoreLast(bounds: Rect): Promise<ClaimSessionInfo | null> {
    if (this.view && this.state) return this.sessionInfo();
    const saved = this.loadSavedSession();
    if (!saved) return null;
    try {
      return await this.start(saved.input, bounds, { url: saved.url });
    } catch {
      return null;
    }
  }

  setBounds(rect: Rect): void {
    if (!this.view || !this.win) return;
    const clamped = this.clampBounds(rect);
    if (!clamped) {
      this.view.setVisible(false);
      this.lastBounds = { x: 0, y: 0, width: 0, height: 0 };
      return;
    }
    this.lastBounds = clamped;
    try {
      this.view.setBounds(clamped);
      this.view.setVisible(true);
    } catch {
      // ignore
    }
  }

  /** 窗口尺寸变化时由主进程调用，重新应用最近一次 bounds。 */
  reapplyBounds(): void {
    if (!this.view) return;
    if (this.lastBounds.width >= 20 && this.lastBounds.height >= 20) this.setBounds(this.lastBounds);
  }

  /** 在内嵌页面注入左右拖动、Shift+滚轮横向滑动支持（每个页面只注入一次）。 */
  private async installSwipeSupport(): Promise<void> {
    if (!this.view) return;
    const script = `(() => {
      if (window.__ftSwipeInstalled) return;
      window.__ftSwipeInstalled = true;
      let dragging = false;
      let moved = false;
      let lastX = 0;
      let lastY = 0;
      let scrollTarget = null;
      const interactive = 'input,textarea,select,option,button,a,[contenteditable="true"],[role="button"]';
      const findScroller = (target) => {
        let el = target instanceof Element ? target : null;
        while (el && el !== document.body) {
          const style = getComputedStyle(el);
          if (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 4) return el;
          el = el.parentElement;
        }
        return document.scrollingElement || document.documentElement;
      };
      document.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'touch' || e.button !== 0) return;
        const target = e.target;
        if (target instanceof Element && target.closest(interactive)) return;
        dragging = true;
        moved = false;
        lastX = e.clientX;
        lastY = e.clientY;
        scrollTarget = findScroller(target);
      }, true);
      document.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        if (!moved) {
          if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
            dragging = false;
            return;
          }
          if (Math.abs(dx) < 10) return;
          moved = true;
        }
        if (e.cancelable) e.preventDefault();
        if (scrollTarget && typeof scrollTarget.scrollBy === 'function') scrollTarget.scrollBy(-dx, 0);
        else window.scrollBy(-dx, 0);
        lastX = e.clientX;
        lastY = e.clientY;
      }, true);
      const finish = () => {
        if (moved) {
          const blocker = (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
          };
          window.addEventListener('click', blocker, { capture: true, once: true });
          setTimeout(() => window.removeEventListener('click', blocker, true), 80);
        }
        dragging = false;
        moved = false;
        scrollTarget = null;
      };
      document.addEventListener('pointerup', finish, true);
      document.addEventListener('pointercancel', finish, true);
      window.addEventListener('wheel', (e) => {
        if (e.ctrlKey) return;
        const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
        const shiftVertical = e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX);
        if (!horizontal && !shiftVertical) return;
        let el = e.target instanceof Element ? e.target : null;
        let scroller = null;
        while (el && el !== document.body) {
          const style = getComputedStyle(el);
          if (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 2) {
            scroller = el;
            break;
          }
          el = el.parentElement;
        }
        if (!scroller) scroller = document.scrollingElement || document.documentElement;
        const delta = shiftVertical ? e.deltaY : e.deltaX;
        if (scroller && Math.abs(delta) > 0) {
          scroller.scrollLeft += delta;
          e.preventDefault();
        }
      }, { passive: false });
    })()`;
    try {
      await this.view.webContents.executeJavaScript(script, true);
    } catch {
      // 页面尚未就绪或禁止注入时忽略，工具栏按钮仍可左右滑动
    }
  }

  async navigate(action: 'back' | 'forward' | 'reload' | 'stop' | 'home'): Promise<void> {
    const wc = this.view?.webContents;
    if (!wc || !this.state) return;
    try {
      switch (action) {
        case 'back':
          if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
          break;
        case 'forward':
          if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
          break;
        case 'reload':
          wc.reload();
          break;
        case 'stop':
          wc.stop();
          break;
        case 'home':
          await wc.loadURL(this.state.startUrl);
          break;
        default:
          break;
      }
    } catch {
      // ignore
    }
  }

  /** 在当前内嵌浏览器中打开链接（地址栏与站内链接统一入口）。 */
  async goto(rawUrl: string): Promise<void> {
    const wc = this.view?.webContents;
    if (!wc || !this.state) throw new Error('请先打开平台页面');
    let url = String(rawUrl ?? '').trim();
    if (!url) throw new Error('请输入网址');
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('网址格式不正确');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('只能打开 http/https 链接');
    }
    const target = parsed.toString();
    this.state.url = target;
    this.state.loading = true;
    this.persistSession();
    this.log('info', `打开链接 ${target}`);
    this.emit();
    try {
      await wc.loadURL(target);
    } catch (err) {
      if (this.state) {
        this.state.loading = false;
        this.log('warn', `加载页面失败：${err instanceof Error ? err.message : String(err)}`);
        this.emit();
      }
    }
  }

  /** 横向滑动内嵌页面（工具栏按钮调用）。优先滚动页码中心点的横向滚动容器。 */
  async scroll(direction: 'left' | 'right'): Promise<void> {
    const wc = this.view?.webContents;
    if (!wc || !this.state) return;
    const width = this.lastBounds.width >= 20 ? this.lastBounds.width : 800;
    const delta = Math.max(180, Math.round(width * 0.65)) * (direction === 'left' ? -1 : 1);
    try {
      await wc.executeJavaScript(
        `(() => {
          const overflowX = (el) => {
            if (!(el instanceof Element) || el === document.body) return false;
            const style = getComputedStyle(el);
            return /(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 2;
          };
          const candidates = [];
          try { candidates.push(...document.elementsFromPoint(window.innerWidth / 2, window.innerHeight / 2)); } catch {}
          for (const start of candidates) {
            let el = start;
            while (el) {
              if (overflowX(el)) { el.scrollBy({ left: ${delta}, behavior: 'smooth' }); return; }
              el = el.parentElement;
            }
          }
          const root = document.scrollingElement || document.documentElement;
          root.scrollBy({ left: ${delta}, behavior: 'smooth' });
          window.scrollBy({ left: ${delta}, behavior: 'smooth' });
        })()`,
        true,
      );
    } catch {
      // ignore
    }
  }

  async continue(input?: { value?: string; all?: boolean }): Promise<void> {
    if (input?.all) this.autoCompleteHumans = true;
    if (!this.humanResolver || !this.state) return;
    const resolve = this.humanResolver;
    this.humanResolver = null;
    this.state.humanMessage = null;
    if (this.state.status === 'waiting_human') this.state.status = 'running';
    this.emit();
    resolve(input?.value);
  }

  async stop(): Promise<void> {
    this.clearSavedSession();
    this.destroyView(true);
  }

  /** 中止当前正在执行的攻略（保持页面和登录会话不变）。 */
  cancelPlaybook(): void {
    if (!this.state) return;
    this.cancelRequested = true;
    this.autoCompleteHumans = false;
    if (this.humanResolver) {
      const resolve = this.humanResolver;
      this.humanResolver = null;
      resolve(undefined);
    }
    if (this.state.status === 'waiting_human' || this.state.status === 'running') {
      this.state.status = 'ready';
    }
    this.state.humanMessage = null;
    this.state.currentStep = null;
    this.state.error = null;
    this.log('warn', '已中止攻略执行');
    this.emit();
  }

  private async exec<T>(script: string): Promise<T> {
    const wc = this.view?.webContents;
    if (!wc) throw new StepError('浏览器视图已关闭');
    return (await wc.executeJavaScript(script, true)) as T;
  }

  private assertNotCancelled(): void {
    if (this.cancelRequested || !this.view) throw new StepError('已取消');
  }

  /** 启动页面 API Key 自动检测（页面 DOM 变化时快速发现新生成的密钥）。 */
  private startKeyMonitor(view: WebContentsView): void {
    if (this.keyScanTimer) return;
    this.keyScanTimer = setInterval(() => {
      if (this.view !== view) return;
      this.keyScanTicks += 1;
      // 每约 6 秒把登录态（localStorage / IndexedDB 等）刷盘，避免异常退出丢失
      if (this.keyScanTicks % 5 === 0) this.flushActiveSessionSync();
      void this.scanPageForKeys();
    }, 1200);
  }

  private kickKeyScan(): void {
    if (!this.view || !this.state) return;
    setTimeout(() => {
      void this.scanPageForKeys();
    }, 500);
  }

  /** 扫描内嵌页面，自动发现平台展示的 API Key 并保存/导入。 */
  private async scanPageForKeys(): Promise<void> {
    if (this.keyScanBusy || !this.view || !this.state) return;
    const wc = this.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    try {
      if (wc.isLoading()) return;
    } catch {
      return;
    }
    this.keyScanBusy = true;
    try {
      const found = (await wc.executeJavaScript(KEY_SCAN_SCRIPT, false)) as Array<{ label?: string; value?: string }>;
      if (!Array.isArray(found) || !this.view || !this.state) return;
      for (const item of found) {
        const value = String(item?.value ?? '').trim();
        if (!value || this.seenPageKeys.has(value)) continue;
        if (!looksLikeAutoCapturedKey(value)) continue;
        this.seenPageKeys.add(value);
        const label = String(item?.label ?? 'API Key') || 'API Key';
        this.recordExtracted(label, value);
        void this.tryCapture(label, value);
      }
    } catch {
      // 页面跳转中或脚本被限制执行，下次轮询再试
    } finally {
      this.keyScanBusy = false;
    }
  }

  private recordExtracted(label: string, value: string): void {
    if (!this.state) return;
    const existing = this.state.extracted.find((e) => e.label === label);
    if (existing) existing.value = value;
    else this.state.extracted.push({ label, value } satisfies ClaimExtractedValue);
  }

  /** 尝试把提取到的内容识别为平台 API Key 并持久化到本地密钥库。 */
  private async tryCapture(label: string, value: string): Promise<void> {
    const state = this.state;
    const meta = this.captureMeta;
    if (!state || !meta || !this.opts.onCredential) return;
    const trimmed = String(value ?? '').trim();
    if (!trimmed) return;
    if (this.capturedValues.has(trimmed)) return;
    this.capturedValues.add(trimmed);
    let url = state.url;
    try {
      url = this.view?.webContents.getURL() || url;
    } catch {
      // ignore
    }
    try {
      const saved = await this.opts.onCredential({
        ...meta,
        providerSlug: state.providerSlug || meta.providerSlug,
        label,
        value: trimmed,
        url,
      });
      if (saved) {
        const modelNote = saved.modelCount ? `，${saved.modelCount} 个模型 ID` : saved.modelsFetched ? `，自动获取 ${saved.modelsFetched} 个模型 ID` : '';
        this.log(
          'info',
          saved.imported
            ? `已自动保存平台密钥并导入供应商（${saved.platformSlug} ····${saved.keyLast4 ?? '????'}${saved.providerName ? ` → ${saved.providerName}` : ''}${modelNote}）`
            : `已自动保存平台密钥（${saved.platformSlug} ····${saved.keyLast4 ?? '????'}）`,
        );
        this.emit(undefined, {
          platformSlug: saved.platformSlug,
          label,
          keyLast4: saved.keyLast4,
          imported: saved.imported === true,
          providerName: saved.providerName ?? null,
          providerId: saved.providerId ?? null,
          modelsFetched: saved.modelsFetched,
          modelCount: saved.modelCount,
        });
      }
    } catch {
      // 保存失败不影响攻略执行
    }
  }

  private async runStep(step: ClaimStep, index: number): Promise<void> {
    this.assertNotCancelled();
    const timeoutMs = typeof step.timeoutMs === 'number' && step.timeoutMs > 0 ? step.timeoutMs : 15_000;
    const selector = step.selector ?? '';
    const value = step.value ?? '';

    switch (step.action) {
      case 'goto': {
        const url = step.url || value;
        if (!/^https?:\/\//i.test(url)) throw new StepError('goto 步骤需要有效的 http(s) 链接');
        const wc = this.view!.webContents;
        await Promise.race([
          wc.loadURL(url),
          sleep(timeoutMs || 45_000).then(() => {
            throw new StepError(`打开页面超时：${url}`);
          }),
        ]);
        break;
      }
      case 'click': {
        if (!selector) throw new StepError('click 步骤缺少 selector');
        const found = await this.exec<boolean>(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return false;
          el.scrollIntoView({ block: 'center', inline: 'center' });
          el.click();
          return true;
        })()`);
        if (!found) throw new StepError(`找不到可点击的元素：${selector}（页面结构可能已变化）`);
        break;
      }
      case 'fill': {
        if (!selector) throw new StepError('fill 步骤缺少 selector');
        const filled = await this.exec<boolean>(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return false;
          el.scrollIntoView({ block: 'center' });
          el.focus();
          if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, ${JSON.stringify(value)}); else el.value = ${JSON.stringify(value)};
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          } else if (el.isContentEditable) {
            el.textContent = ${JSON.stringify(value)};
            el.dispatchEvent(new Event('input', { bubbles: true }));
          } else {
            return false;
          }
          return true;
        })()`);
        if (!filled) throw new StepError(`找不到可填写的输入框：${selector}`);
        break;
      }
      case 'wait': {
        const ms = typeof step.timeoutMs === 'number' && step.timeoutMs > 0 ? step.timeoutMs : Number(value) > 0 ? Number(value) : 1000;
        await sleep(Math.min(ms, 120_000));
        break;
      }
      case 'waitFor': {
        if (!selector) throw new StepError('waitFor 步骤缺少 selector');
        const deadline = Date.now() + timeoutMs;
        let found = false;
        while (Date.now() < deadline) {
          this.assertNotCancelled();
          found = await this.exec<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
          if (found) break;
          await sleep(350);
        }
        if (!found) throw new StepError(`等待元素超时：${selector}（${Math.round(timeoutMs / 1000)} 秒）`);
        break;
      }
      case 'assertText': {
        const ok = await this.exec<boolean>(`(() => {
          const sel = ${JSON.stringify(selector)};
          const target = sel ? document.querySelector(sel) : document.body;
          const text = target ? (target.innerText || target.textContent || '') : '';
          return text.includes(${JSON.stringify(value)});
        })()`);
        if (!ok) {
          const snippet = await this.exec<string>(`((document.querySelector(${JSON.stringify(selector) || 'body'})?.innerText || '') + '').slice(0, 120)`);
          throw new StepError(`页面未包含预期文字「${value}」，当前内容片段：${snippet.replace(/\s+/g, ' ')}`);
        }
        break;
      }
      case 'extract': {
        if (!selector) throw new StepError('extract 步骤缺少 selector');
        const result = await this.exec<{ found: boolean; value: string }>(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return { found: false, value: '' };
          const isInput = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
          const v = isInput ? el.value : (el.innerText || el.textContent || '');
          return { found: true, value: (v || '').trim() };
        })()`);
        if (!result.found) throw new StepError(`找不到要提取的元素：${selector}`);
        const key = step.saveAs || `step${index}`;
        this.state!.vars[key] = result.value;
        this.recordExtracted(key, result.value);
        await this.tryCapture(key, result.value);
        break;
      }
      case 'human': {
        if (!this.state) throw new StepError('会话已关闭');
        const message =
          step.value ||
          '请按页面提示手动完成此步骤（例如登录、人机验证、短信/邮箱验证码、同意条款），完成后点击「我已完成，继续」。';
        if (this.autoCompleteHumans && !step.saveAs) {
          this.log('info', `已完成攻略步骤：${message}`);
          break;
        }
        this.state.status = 'waiting_human';
        this.state.humanMessage = message;
        this.log('info', `等待用户手动操作：${message}`);
        this.emit({ index, action: 'human', status: 'waiting_human', message });
        const userValue = await new Promise<string | undefined>((resolve) => {
          this.humanResolver = resolve;
        });
        this.assertNotCancelled();
        if (userValue !== undefined && step.saveAs) {
          this.state.vars[step.saveAs] = userValue;
          this.state.extracted.push({ label: step.saveAs, value: userValue });
          await this.tryCapture(step.saveAs, userValue);
        }
        break;
      }
      default:
        throw new StepError(`不支持的步骤动作：${String((step as ClaimStep).action)}`);
    }
  }

  async runPlaybook(input: { playbook: ClaimPlaybook; variables?: Record<string, string> }): Promise<void> {
    if (!this.view || !this.state) throw new Error('请先打开平台登录页面');
    if (this.running) throw new Error('已有领取流程正在执行');
    const playbook = input.playbook;
    const steps = resolveClaimSteps(playbook);
    if (!playbook || steps.length === 0) {
      throw new Error('该活动没有可执行的领取步骤，请按攻略手动操作');
    }
    this.running = true;
    this.cancelRequested = false;
    this.autoCompleteHumans = false;
    const state = this.state;
    state.playbookName = playbook.platform || '领取攻略';
    state.totalSteps = steps.length;
    state.status = 'running';
    state.error = null;
    state.humanMessage = null;
    state.extracted = [];
    Object.assign(state.vars, input.variables ?? {});
    const guideOnly = isGuideOnlyPlaybook(playbook);
    this.log(
      'info',
      guideOnly
        ? `已载入领取指引：${state.playbookName}（${steps.length} 条，按指引操作即可）`
        : `开始自动执行领取攻略：${state.playbookName}（${steps.length} 步）`,
    );
    this.emit();

    if (guideOnly) {
      // 纯文字指引：不逐条暂停等待点击，直接在页面按指引操作；API Key 出现后自动保存并导入
      for (let i = 0; i < steps.length; i++) {
        if (this.cancelRequested) break;
        this.emit({ index: i, action: 'human', status: 'ok' });
      }
      if (this.view && this.state) {
        this.state.currentStep = null;
        this.state.status = this.cancelRequested ? 'ready' : 'finished';
        if (!this.cancelRequested) {
          this.log('info', '领取指引已就绪：登录状态会自动保存，检测到 API Key 后会自动保存并导入供应商');
        }
        this.emit();
      }
      this.running = false;
      return;
    }

    let failed = false;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      if (this.cancelRequested) break;
      state.currentStep = i;
      this.log('info', `[${i + 1}/${steps.length}] ${step.action}${step.selector ? ` ${step.selector}` : ''}`);
      this.emit({ index: i, action: step.action, status: 'running' });
      try {
        await this.runStep(step, i);
        if (this.cancelRequested || !this.state) break;
        state.status = 'running';
        state.humanMessage = null;
        this.emit({ index: i, action: step.action, status: 'ok' });
      } catch (err) {
        const aborted = this.cancelRequested || !this.view;
        const message = err instanceof Error ? err.message : String(err);
        if (!aborted) {
          failed = true;
          state.status = 'error';
          state.error = `第 ${i + 1} 步（${step.action}）失败：${message}`;
          this.log('error', state.error);
        }
        this.emit({ index: i, action: step.action, status: aborted ? 'ok' : 'error', message: aborted ? '已取消' : message });
        break;
      }
    }

    if (this.view && this.state) {
      this.state.currentStep = null;
      if (this.cancelRequested) {
        this.state.status = 'ready';
        this.state.humanMessage = null;
      } else if (!failed) {
        this.state.status = 'finished';
        this.log('info', '领取流程执行完毕，请检查页面结果后再点击「领取成功」上报');
      }
      this.emit();
    }
    this.running = false;
  }

  // ---------- 本地领取/探测日志 ----------

  addClaimLog(input: { offerId: number | null; platform: string; ok: boolean; errorCode?: string | null; note?: string | null }): void {
    this.opts.db.run(
      'INSERT INTO claim_logs (offer_id, platform, ok, error_code, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [input.offerId, input.platform, input.ok ? 1 : 0, input.errorCode ?? null, input.note ?? null, Date.now()],
    );
  }

  claimLogs(limit = 50): ClaimLogEntry[] {
    const n = Math.min(200, Math.max(1, Math.round(limit)));
    const rows = this.opts.db.all<{
      id: number;
      offer_id: number | null;
      platform: string;
      ok: number;
      error_code: string | null;
      note: string | null;
      created_at: number;
    }>('SELECT * FROM claim_logs ORDER BY id DESC LIMIT ?', [n]);
    return rows.map((r) => ({
      id: r.id,
      offerId: r.offer_id,
      platform: r.platform,
      ok: r.ok === 1,
      errorCode: r.error_code,
      note: r.note,
      createdAt: r.created_at,
    }));
  }

  /** 窗口关闭时清理。 */
  dispose(): void {
    this.destroyView(false);
    this.flushActiveSessionSync();
    for (const timer of this.cookieFlushTimers.values()) clearTimeout(timer);
    this.cookieFlushTimers.clear();
  }
}
