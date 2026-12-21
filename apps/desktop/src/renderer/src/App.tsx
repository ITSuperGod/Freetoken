import { useEffect, useRef } from 'react';
import { BenefitsPage } from './pages/BenefitsPage';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAppEvents } from '@/hooks/useAppEvents';
import { api, queryKeys } from '@/lib/api';
import { hasSeenTutorial } from '@/lib/tutorial';
import { useUiStore } from '@/stores/ui';
import { Sidebar } from '@/components/Sidebar';
import { Toaster } from '@/components/Toaster';
import { TutorialTour } from '@/components/TutorialTour';
import { UpdateDialog } from '@/components/UpdateDialog';
import { IntelPage } from '@/pages/IntelPage';
import { ClaimPage } from '@/pages/ClaimPage';
import { ProvidersPage } from '@/pages/ProvidersPage';
import { ClientsPage } from '@/pages/ClientsPage';
import { RoutingPage } from '@/pages/RoutingPage';
import { StatsPage } from '@/pages/StatsPage';
import { SettingsPage } from '@/pages/SettingsPage';

export function App() {
  useAppEvents();
  const qc = useQueryClient();
  const page = useUiStore((s) => s.page);

  // 启动时预热核心查询
  const { data: settings } = useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => api.settings.get(),
    staleTime: 30_000,
  });
  const { data: updateState } = useQuery({
    queryKey: queryKeys.update,
    queryFn: () => api.app.updateState(),
    staleTime: Infinity,
  });
  const promptedVersionRef = useRef<string | null>(null);

  // 自动检查更新（设置开启时）：主进程缓存 10 分钟，避免重复请求 GitHub
  useEffect(() => {
    if (!settings || !settings.autoCheckUpdate) return;
    let cancelled = false;
    void api.app
      .checkUpdate(false)
      .then((result) => {
        if (!cancelled) qc.setQueryData(queryKeys.update, result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [settings, qc]);

  // 首次启动自动展示新手教程；完成或跳过后记住状态，不再自动弹出
  useEffect(() => {
    if (hasSeenTutorial()) return;
    const timer = window.setTimeout(() => {
      useUiStore.getState().openTutorial();
    }, 450);
    return () => window.clearTimeout(timer);
  }, []);

  // 发现新版本时弹窗提示（同一版本在每个应用会话中只自动弹一次）
  useEffect(() => {
    if (!updateState?.hasUpdate || !updateState.latest) return;
    const version = updateState.latest.version;
    if (promptedVersionRef.current === version) return;
    promptedVersionRef.current = version;
    useUiStore.getState().setUpdateDialogOpen(true);
  }, [updateState]);
  useQuery({
    queryKey: queryKeys.intel,
    queryFn: () => api.intel.state(),
    staleTime: 10_000,
  });
  useQuery({
    queryKey: queryKeys.gatewayStatus,
    queryFn: () => api.gateway.status(),
    refetchInterval: 5000,
  });
  useQuery({
    queryKey: queryKeys.gatewayRuntime,
    queryFn: () => api.gateway.runtime(),
    refetchInterval: 5000,
  });

  return (
    <div className="flex h-full w-full overflow-hidden bg-bg text-fg">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {page === 'claim' ? (
          <ClaimPage />
        ) : (
          <div className="h-full overflow-y-auto">
            <div className="mx-auto w-full max-w-[1360px] px-6 py-5">
              <div key={page} className="animate-in-up">
                {page === 'intel' ? <IntelPage /> : null}
                {page === 'benefits' ? <BenefitsPage /> : null}
                {page === 'providers' ? <ProvidersPage /> : null}
                {page === 'clients' ? <ClientsPage /> : null}
                {page === 'routing' ? <RoutingPage /> : null}
                {page === 'stats' ? <StatsPage /> : null}
                {page === 'settings' ? <SettingsPage /> : null}
              </div>
            </div>
          </div>
        )}
      </main>
      <Toaster />
      <UpdateDialog />
      <TutorialTour />
    </div>
  );
}
