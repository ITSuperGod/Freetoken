import { create } from 'zustand';

export type PageId = 'intel' | 'providers' | 'clients' | 'routing' | 'stats' | 'claim' | 'settings' | 'benefits';

export interface ClaimGotoRequest {
  url: string;
  offerId?: number | null;
  providerSlug?: string;
  title?: string;
}

export interface ToastItem {
  id: number;
  kind: 'success' | 'error' | 'info' | 'warn';
  title: string;
  description?: string;
}

interface UiState {
  page: PageId;
  setPage: (page: PageId) => void;
  /** 领取页当前选中的活动（从情报卡片跳转时携带）；autoStart 为 true 时自动打开登录页 */
  claimFocusOfferId: number | null;
  claimAutoStart: boolean;
  openClaimForOffer: (offerId: number, options?: { autoStart?: boolean }) => void;
  clearClaimFocus: () => void;
  /** 在「登录领取」的内嵌浏览器中打开链接（站内链接一键跳转） */
  claimGotoRequest: ClaimGotoRequest | null;
  openUrlInClaim: (url: string, options?: Omit<ClaimGotoRequest, 'url'>) => void;
  clearClaimGoto: () => void;
  /** 领取页左栏收起/展开 */
  claimSideCollapsed: boolean;
  toggleClaimSide: () => void;
  setClaimSideCollapsed: (collapsed: boolean) => void;
  /** 链接分析结果抽屉（分析提交后从任意页面弹出） */
  analyzeSubmissionId: number | null;
  analyzePreview: unknown | null;
  setAnalyzeSubmission: (id: number | null) => void;
  sideCollapsed: boolean;
  toggleSide: () => void;
  updateDialogOpen: boolean;
  setUpdateDialogOpen: (open: boolean) => void;
  /** 新手教程（首次启动自动打开，可随时重看） */
  tutorialOpen: boolean;
  openTutorial: () => void;
  closeTutorial: () => void;
  toasts: ToastItem[];
  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: number) => void;
}

let toastSeq = 1;

export const useUiStore = create<UiState>((set) => ({
  page: 'stats',
  setPage: (page) => set({ page }),
  claimFocusOfferId: null,
  claimAutoStart: false,
  openClaimForOffer: (offerId, options) =>
    set({
      claimFocusOfferId: offerId,
      claimAutoStart: options?.autoStart === true,
      page: 'claim',
    }),
  clearClaimFocus: () => set({ claimFocusOfferId: null, claimAutoStart: false }),
  claimGotoRequest: null,
  openUrlInClaim: (url, options) =>
    set({
      page: 'claim',
      claimGotoRequest: { url, ...(options ?? {}) },
      ...(options?.offerId != null ? { claimFocusOfferId: options.offerId } : {}),
    }),
  clearClaimGoto: () => set({ claimGotoRequest: null }),
  claimSideCollapsed: false,
  toggleClaimSide: () => set((s) => ({ claimSideCollapsed: !s.claimSideCollapsed })),
  setClaimSideCollapsed: (collapsed) => set({ claimSideCollapsed: collapsed }),
  analyzeSubmissionId: null,
  analyzePreview: null,
  setAnalyzeSubmission: (id) => set((s) => ({ ...s, analyzeSubmissionId: id })),
  sideCollapsed: false,
  toggleSide: () => set((s) => ({ sideCollapsed: !s.sideCollapsed })),
  updateDialogOpen: false,
  setUpdateDialogOpen: (open) => set({ updateDialogOpen: open }),
  tutorialOpen: false,
  openTutorial: () => set({ tutorialOpen: true, updateDialogOpen: false }),
  closeTutorial: () => set({ tutorialOpen: false }),
  toasts: [],
  pushToast: (toast) => {
    const id = toastSeq++;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { ...toast, id }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, toast.kind === 'error' ? 7000 : 4200);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  success: (title: string, description?: string) => useUiStore.getState().pushToast({ kind: 'success', title, description }),
  error: (title: string, description?: string) => useUiStore.getState().pushToast({ kind: 'error', title, description }),
  info: (title: string, description?: string) => useUiStore.getState().pushToast({ kind: 'info', title, description }),
  warn: (title: string, description?: string) => useUiStore.getState().pushToast({ kind: 'warn', title, description }),
};
