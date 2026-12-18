import { create } from 'zustand';

export type PageId = 'intel' | 'providers' | 'clients' | 'routing' | 'stats' | 'claim' | 'settings';

export interface ToastItem {
  id: number;
  kind: 'success' | 'error' | 'info' | 'warn';
  title: string;
  description?: string;
}

interface UiState {
  page: PageId;
  setPage: (page: PageId) => void;
  /** 领取页当前选中的活动（从情报卡片跳转时携带） */
  claimFocusOfferId: number | null;
  openClaimForOffer: (offerId: number) => void;
  clearClaimFocus: () => void;
  /** 链接分析结果抽屉（分析提交后从任意页面弹出） */
  analyzeSubmissionId: number | null;
  analyzePreview: unknown | null;
  setAnalyzeSubmission: (id: number | null) => void;
  sideCollapsed: boolean;
  toggleSide: () => void;
  toasts: ToastItem[];
  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: number) => void;
}

let toastSeq = 1;

export const useUiStore = create<UiState>((set) => ({
  page: 'intel',
  setPage: (page) => set({ page }),
  claimFocusOfferId: null,
  openClaimForOffer: (offerId) => set({ claimFocusOfferId: offerId, page: 'claim' }),
  clearClaimFocus: () => set({ claimFocusOfferId: null }),
  analyzeSubmissionId: null,
  analyzePreview: null,
  setAnalyzeSubmission: (id) => set((s) => ({ ...s, analyzeSubmissionId: id })),
  sideCollapsed: false,
  toggleSide: () => set((s) => ({ sideCollapsed: !s.sideCollapsed })),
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
