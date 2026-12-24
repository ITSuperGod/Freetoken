import { useQuery } from '@tanstack/react-query';
import {
  Cable,
  ChartColumnBig,
  GraduationCap,
  Gift,
  KeyRound,
  Radar,
  Route,
  Server,
  Settings,
} from 'lucide-react';
import { api, queryKeys } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useUiStore, type PageId } from '@/stores/ui';
import logoUrl from '@/assets/logo.png';

interface NavItem {
  id: PageId;
  label: string;
  icon: React.ReactNode;
  hint?: string;
}

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: '概览',
    items: [{ id: 'stats', label: '用量总览', icon: <ChartColumnBig className="h-[17px] w-[17px]" /> }],
  },
  {
    title: '路由与接入',
    items: [
      { id: 'routing', label: '模型路由', icon: <Route className="h-[17px] w-[17px]" /> },
      { id: 'providers', label: '供应商', icon: <Server className="h-[17px] w-[17px]" /> },
      { id: 'clients', label: '客户端配置', icon: <Cable className="h-[17px] w-[17px]" /> },
    ],
  },
  {
    title: '免费额度',
    items: [
      { id: 'intel', label: '情报中心', icon: <Radar className="h-[17px] w-[17px]" /> },
      { id: 'claim', label: '登录领取', icon: <KeyRound className="h-[17px] w-[17px]" /> },
      { id: 'benefits', label: '福利中心', icon: <Gift className="h-[17px] w-[17px]" /> },
    ],
  },
  {
    title: '系统',
    items: [{ id: 'settings', label: '设置', icon: <Settings className="h-[17px] w-[17px]" /> }],
  },
];

export function Sidebar() {
  const page = useUiStore((s) => s.page);
  const setPage = useUiStore((s) => s.setPage);
  const setUpdateDialogOpen = useUiStore((s) => s.setUpdateDialogOpen);
  const openTutorial = useUiStore((s) => s.openTutorial);
  const { data: status } = useQuery({
    queryKey: queryKeys.gatewayStatus,
    queryFn: () => api.gateway.status(),
    refetchInterval: 5000,
  });
  const { data: info } = useQuery({ queryKey: queryKeys.appInfo, queryFn: () => api.app.info(), staleTime: 60_000 });
  const { data: updateState } = useQuery({
    queryKey: queryKeys.update,
    queryFn: () => api.app.updateState(),
    staleTime: Infinity,
  });
  const { data: downloadState } = useQuery({
    queryKey: queryKeys.updateDownload,
    queryFn: () => api.app.updateDownloadState(),
    staleTime: Infinity,
  });
  const hasUpdate = updateState?.hasUpdate === true && !!updateState.latest;
  const activeDownload =
    hasUpdate && downloadState && updateState.latest && downloadState.version === updateState.latest.version
      ? downloadState
      : null;
  const isDeltaDownload = activeDownload?.mode === 'delta';
  const updateBadge =
    activeDownload?.phase === 'preparing'
      ? '对比中'
      : activeDownload?.phase === 'downloading'
        ? `${Math.round(activeDownload.percent ?? 0)}%`
        : activeDownload?.phase === 'verifying'
          ? '校验中'
          : activeDownload?.phase === 'ready'
            ? '待安装'
            : activeDownload?.phase === 'installing'
              ? isDeltaDownload
                ? '替换中'
                : '安装中'
              : activeDownload?.phase === 'error'
                ? '失败'
                : '更新';
  const updateLabel =
    activeDownload?.phase === 'preparing'
      ? `正在计算差异更新 v${updateState?.latest?.version ?? ''}…`
      : activeDownload?.phase === 'downloading'
        ? `${isDeltaDownload ? '正在下载差异文件' : '正在下载更新'} v${updateState?.latest?.version ?? ''} ${Math.round(activeDownload.percent ?? 0)}%`
        : activeDownload?.phase === 'verifying'
          ? `${isDeltaDownload ? '正在校验差异文件' : '正在校验更新包'} v${updateState?.latest?.version ?? ''}`
          : activeDownload?.phase === 'ready'
            ? `${isDeltaDownload ? '差异更新' : '更新'} v${updateState?.latest?.version ?? ''} 已就绪`
            : activeDownload?.phase === 'installing'
              ? isDeltaDownload
                ? '正在替换更新文件…'
                : '正在安装更新…'
              : activeDownload?.phase === 'error'
                ? '更新失败，点击重试'
                : `发现新版本 v${updateState?.latest?.version ?? ''}`;

  return (
    <aside className="flex h-full w-[220px] shrink-0 flex-col border-r border-line bg-white">
      <div className="flex items-center gap-2.5 px-4 pt-5 pb-4">
        <div className="h-9 w-9 shrink-0 overflow-hidden rounded-xl shadow-sm shadow-blue-900/25 ring-1 ring-blue-900/10">
          <img src={logoUrl} alt="Ftoken" className="h-full w-full object-cover" draggable={false} />
        </div>
        <div className="leading-tight">
          <div className="text-[15px] font-bold tracking-tight text-slate-900">Ftoken</div>
          <div className="text-[10.5px] tracking-wide text-slate-400">Token 用量 · 智能路由</div>
        </div>
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-2">
        {NAV_GROUPS.map((group) => (
          <div key={group.title}>
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold tracking-[0.12em] text-slate-400 uppercase">{group.title}</div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const active = page === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPage(item.id)}
                    className={cn(
                      'group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors',
                      active
                        ? 'bg-blue-50 font-semibold text-blue-700'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                    )}
                  >
                    {active ? <span className="absolute top-1/2 left-0 h-4 w-[3px] -translate-y-1/2 rounded-r bg-accent" /> : null}
                    <span className={cn('transition-colors', active ? 'text-blue-600' : 'text-slate-400 group-hover:text-slate-600')}>{item.icon}</span>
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
          data-tour="tutorial-button"
          onClick={openTutorial}
          className="mb-2 flex w-full items-center gap-2 rounded-xl border border-line bg-slate-50 px-2.5 py-2 text-left transition-colors hover:border-blue-200 hover:bg-blue-50/60"
          title="重新观看新手教程"
        >
          <GraduationCap className="h-4 w-4 shrink-0 text-accent" />
          <span className="min-w-0 flex-1 text-[12px] font-medium text-slate-700">新手教程</span>
          <span className="shrink-0 text-[10px] text-slate-400">2 分钟</span>
        </button>
        <button
          type="button"
          onClick={() => setPage('routing')}
          className="flex w-full items-center gap-2 rounded-xl border border-line bg-slate-50 px-2.5 py-2 text-left transition-colors hover:border-blue-200 hover:bg-blue-50/60"
          title="查看本地网关状态"
        >
          <span
            className={cn(
              'h-2 w-2 shrink-0 rounded-full',
              status?.running ? 'live-dot bg-emerald-500' : 'bg-red-500',
            )}
          />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[11.5px] font-medium text-slate-800">
              本地网关{status?.running ? '运行中' : '未运行'}
            </div>
            <div className="truncate font-mono text-[10px] text-slate-400">
              127.0.0.1:{status?.port ?? 18610}
            </div>
          </div>
          <span
            className={cn(
              'rounded-md px-1.5 py-0.5 text-[10px] font-medium',
              status?.mode === 'free' ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700',
            )}
          >
            {status?.mode === 'free' ? '免费' : '普通'}
          </span>
        </button>
        {hasUpdate ? (
          <button
            type="button"
            onClick={() => setUpdateDialogOpen(true)}
            className="mb-2 flex w-full items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[10.5px] font-medium text-blue-700 transition hover:bg-blue-100"
            title="点击查看应用内热更新详情"
          >
            <span className="truncate">{updateLabel}</span>
            <span className="shrink-0 rounded bg-blue-600 px-1.5 py-0.5 text-[9.5px] font-semibold text-white">{updateBadge}</span>
          </button>
        ) : null}
        <div className="px-1 text-[10px] text-slate-400">v{info?.version ?? '0.6.4'} · 本地网关</div>
      </div>
    </aside>
  );
}
