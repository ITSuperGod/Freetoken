import { useQuery } from '@tanstack/react-query';
import {
  Cable,
  ChartColumnBig,
  KeyRound,
  Radar,
  Route,
  Server,
  Settings,
  Sparkles,
} from 'lucide-react';
import { api, queryKeys } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useUiStore, type PageId } from '@/stores/ui';

interface NavItem {
  id: PageId;
  label: string;
  icon: React.ReactNode;
  hint?: string;
}

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: '发现',
    items: [
      { id: 'intel', label: '情报中心', icon: <Radar className="h-[17px] w-[17px]" /> },
      { id: 'claim', label: '登录领取', icon: <KeyRound className="h-[17px] w-[17px]" /> },
    ],
  },
  {
    title: '接入',
    items: [
      { id: 'providers', label: '供应商', icon: <Server className="h-[17px] w-[17px]" /> },
      { id: 'clients', label: '客户端配置', icon: <Cable className="h-[17px] w-[17px]" /> },
      { id: 'routing', label: '模型路由', icon: <Route className="h-[17px] w-[17px]" /> },
    ],
  },
  {
    title: '洞察',
    items: [
      { id: 'stats', label: '用量统计', icon: <ChartColumnBig className="h-[17px] w-[17px]" /> },
      { id: 'settings', label: '设置', icon: <Settings className="h-[17px] w-[17px]" /> },
    ],
  },
];

export function Sidebar() {
  const page = useUiStore((s) => s.page);
  const setPage = useUiStore((s) => s.setPage);
  const { data: status } = useQuery({
    queryKey: queryKeys.gatewayStatus,
    queryFn: () => api.gateway.status(),
    refetchInterval: 5000,
  });
  const { data: info } = useQuery({ queryKey: queryKeys.appInfo, queryFn: () => api.app.info(), staleTime: 60_000 });

  return (
    <aside className="flex h-full w-[212px] shrink-0 flex-col border-r border-line bg-[#080d19]">
      <div className="flex items-center gap-2.5 px-4 pt-5 pb-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-accent to-accent2 shadow-[0_6px_20px_-6px_rgba(56,189,248,0.7)]">
          <Sparkles className="h-4 w-4 text-white" />
        </div>
        <div className="leading-tight">
          <div className="text-[14px] font-bold tracking-tight text-fg">FreeToken</div>
          <div className="text-[10.5px] tracking-wide text-faint">免费额度 · 智能路由</div>
        </div>
      </div>

      <nav className="flex-1 space-y-4 overflow-y-auto px-2.5 py-1">
        {NAV_GROUPS.map((group) => (
          <div key={group.title}>
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold tracking-[0.14em] text-faint uppercase">{group.title}</div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const active = page === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPage(item.id)}
                    className={cn(
                      'group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[13px] font-medium transition-all',
                      active
                        ? 'bg-gradient-to-r from-accent/16 to-accent2/10 text-fg shadow-[inset_0_0_0_1px_rgba(56,189,248,0.25)]'
                        : 'text-muted hover:bg-panel2/70 hover:text-fg',
                    )}
                  >
                    {active ? <span className="absolute top-1/2 left-0 h-4 w-[3px] -translate-y-1/2 rounded-r bg-accent" /> : null}
                    <span className={cn('transition-colors', active ? 'text-accent' : 'text-faint group-hover:text-muted')}>{item.icon}</span>
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-line px-3 py-3">
        <button
          type="button"
          onClick={() => setPage('routing')}
          className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-panel2/70"
          title="查看本地网关状态"
        >
          <span
            className={cn(
              'h-2 w-2 shrink-0 rounded-full',
              status?.running ? 'live-dot bg-ok' : 'bg-bad/80',
            )}
          />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[11.5px] font-medium text-fg">
              本地网关{status?.running ? '运行中' : '未运行'}
            </div>
            <div className="truncate font-mono text-[10px] text-faint">
              127.0.0.1:{status?.port ?? 18610}
            </div>
          </div>
          <span
            className={cn(
              'rounded px-1.5 py-0.5 text-[10px] font-medium',
              status?.mode === 'free' ? 'bg-ok/15 text-ok' : 'bg-accent/12 text-accent',
            )}
          >
            {status?.mode === 'free' ? '免费' : '普通'}
          </span>
        </button>
        <div className="mt-1.5 px-1.5 text-[10px] text-faint">v{info?.version ?? '0.1.0'} · 本地数据</div>
      </div>
    </aside>
  );
}
