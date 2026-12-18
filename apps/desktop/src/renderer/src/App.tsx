import { useQuery } from '@tanstack/react-query';
import { useAppEvents } from '@/hooks/useAppEvents';
import { api, queryKeys } from '@/lib/api';
import { useUiStore } from '@/stores/ui';
import { Sidebar } from '@/components/Sidebar';
import { Toaster } from '@/components/Toaster';
import { IntelPage } from '@/pages/IntelPage';
import { ClaimPage } from '@/pages/ClaimPage';
import { ProvidersPage } from '@/pages/ProvidersPage';
import { ClientsPage } from '@/pages/ClientsPage';
import { RoutingPage } from '@/pages/RoutingPage';
import { StatsPage } from '@/pages/StatsPage';
import { SettingsPage } from '@/pages/SettingsPage';

export function App() {
  useAppEvents();
  const page = useUiStore((s) => s.page);

  // 启动时预热核心查询
  useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => api.settings.get(),
    staleTime: 30_000,
  });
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
    </div>
  );
}
