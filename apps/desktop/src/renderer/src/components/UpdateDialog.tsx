import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Download, ExternalLink, Loader2, PartyPopper, RefreshCw, ShieldCheck } from 'lucide-react';
import type { UpdateCheckResult, UpdateDownloadPhase, UpdateDownloadState } from '@shared/api';
import { api, queryKeys } from '@/lib/api';
import { formatBytes, formatDateTime } from '@/lib/format';
import { toast, useUiStore } from '@/stores/ui';
import { Badge, Button, Dialog } from '@/components/ui';

function clampPercent(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

/** 新版本弹窗：展示更新说明，并支持应用内下载、校验、自动重启安装（热更新）。 */
export function UpdateDialog() {
  const qc = useQueryClient();
  const open = useUiStore((s) => s.updateDialogOpen);
  const setOpen = useUiStore((s) => s.setUpdateDialogOpen);
  const { data: state } = useQuery<UpdateCheckResult | null>({
    queryKey: queryKeys.update,
    queryFn: () => api.app.updateState(),
    staleTime: Infinity,
  });
  const { data: download } = useQuery<UpdateDownloadState>({
    queryKey: queryKeys.updateDownload,
    queryFn: () => api.app.updateDownloadState(),
    staleTime: Infinity,
  });
  const [acting, setActing] = useState(false);

  const release = state?.latest;
  const asset = release?.recommendedAsset ?? null;
  const sameVersion = !!release && !!download && download.version === release.version;
  const active = sameVersion ? download : null;
  const phase: UpdateDownloadPhase = active?.phase ?? 'idle';
  const percent = clampPercent(active?.percent);
  const canHotUpdate = download?.canInstall === true && !!asset && /\.exe$/i.test(asset.name);
  const busy = phase === 'downloading' || phase === 'verifying' || phase === 'installing';

  if (!state?.hasUpdate || !release) return null;

  const openUrl = async (url: string): Promise<void> => {
    try {
      await api.app.openExternal(url);
    } catch (err) {
      toast.error('打开链接失败', err instanceof Error ? err.message : String(err));
    }
  };

  const startUpdate = async (): Promise<void> => {
    setActing(true);
    try {
      const next = await api.app.startUpdateDownload({ autoInstall: true });
      qc.setQueryData(queryKeys.updateDownload, next);
    } catch (err) {
      toast.error('启动更新失败', err instanceof Error ? err.message : String(err));
    } finally {
      setActing(false);
    }
  };

  const cancelDownload = async (): Promise<void> => {
    setActing(true);
    try {
      const next = await api.app.cancelUpdateDownload();
      qc.setQueryData(queryKeys.updateDownload, next);
    } catch (err) {
      toast.error('取消下载失败', err instanceof Error ? err.message : String(err));
    } finally {
      setActing(false);
    }
  };

  const installReady = async (): Promise<void> => {
    setActing(true);
    try {
      const next = await api.app.installUpdate();
      qc.setQueryData(queryKeys.updateDownload, next);
    } catch (err) {
      toast.error('启动安装失败', err instanceof Error ? err.message : String(err));
    } finally {
      setActing(false);
    }
  };

  const handleClose = (): void => {
    // 下载/校验/安装过程中自动安装将在完成后重启应用，避免误关弹窗
    if (busy) return;
    setOpen(false);
  };

  const renderFooter = () => {
    if (!download) {
      return (
        <Button variant="primary" loading>
          准备更新…
        </Button>
      );
    }
    if (phase === 'downloading' || phase === 'verifying') {
      return (
        <>
          <span className="mr-auto text-[11px] text-faint">下载完成后将自动校验并重启安装</span>
          <Button variant="ghost" loading={acting} onClick={() => void cancelDownload()}>
            取消下载
          </Button>
        </>
      );
    }
    if (phase === 'installing') {
      return (
        <span className="mr-auto flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" /> 正在重启并安装更新，请稍候…
        </span>
      );
    }
    if (phase === 'ready') {
      return (
        <>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            稍后安装
          </Button>
          <Button variant="primary" loading={acting} onClick={() => void installReady()}>
            <RefreshCw className="h-3.5 w-3.5" /> 重启并安装
          </Button>
        </>
      );
    }
    if (phase === 'error') {
      return (
        <>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            稍后提醒
          </Button>
          <Button variant="secondary" onClick={() => void openUrl(release.htmlUrl)}>
            <ExternalLink className="h-3.5 w-3.5" /> 查看 Release 页面
          </Button>
          {canHotUpdate ? (
            <Button variant="primary" loading={acting} onClick={() => void startUpdate()}>
              <RefreshCw className="h-3.5 w-3.5" /> 重试更新
            </Button>
          ) : (
            <Button variant="primary" onClick={() => void openUrl(release.downloadUrl)}>
              <Download className="h-3.5 w-3.5" /> 手动下载
            </Button>
          )}
        </>
      );
    }
    return (
      <>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          稍后提醒
        </Button>
        <Button variant="secondary" onClick={() => void openUrl(release.htmlUrl)}>
          <ExternalLink className="h-3.5 w-3.5" /> 查看 Release 页面
        </Button>
        {canHotUpdate ? (
          <Button variant="primary" loading={acting} onClick={() => void startUpdate()}>
            <Download className="h-3.5 w-3.5" /> 立即更新
          </Button>
        ) : (
          <Button variant="primary" onClick={() => void openUrl(release.downloadUrl)}>
            <Download className="h-3.5 w-3.5" /> {asset ? '下载安装包' : '前往下载'}
          </Button>
        )}
      </>
    );
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      width="max-w-xl"
      title={
        <span className="flex items-center gap-2">
          <PartyPopper className="h-4 w-4 text-accent" /> 发现新版本 v{release.version}
        </span>
      }
      description={`当前版本 v${state.currentVersion}，GitHub 已发布新版本，建议更新后使用。`}
      footer={renderFooter()}
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-blue-200 bg-gradient-to-r from-blue-50 to-indigo-50 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <span className="font-mono">v{state.currentVersion}</span>
              <span className="text-slate-400">→</span>
              <span className="font-mono text-blue-700">v{release.version}</span>
            </div>
            <Badge variant="accent">GitHub Release</Badge>
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500">
            {release.name && release.name !== release.tagName ? `${release.name} · ` : ''}
            发布于 {formatDateTime(release.publishedAt)}
          </div>
        </div>

        <div>
          <div className="mb-1.5 text-xs font-semibold text-fg">更新内容</div>
          <div className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-slate-50 px-3 py-2.5 text-[12px] leading-relaxed text-slate-700">
            {release.body.trim() || '该版本没有填写更新说明，可前往 Release 页面查看详情。'}
          </div>
        </div>

        <div
          className={
            phase === 'error'
              ? 'rounded-lg border border-red-200 bg-red-50/60 px-3 py-3'
              : 'rounded-lg border border-line bg-white px-3 py-3'
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-fg">
              {phase === 'error' ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
              ) : phase === 'ready' || phase === 'installing' ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-ok" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-ok" />
              )}
              <span className="truncate">{asset ? asset.name : 'GitHub Release 下载'}</span>
            </div>
            {canHotUpdate ? <Badge variant="accent">应用内更新</Badge> : null}
          </div>

          {phase === 'idle' ? (
            <div className="mt-1.5 text-[11px] leading-relaxed text-faint">
              {canHotUpdate
                ? `应用内直接下载并校验安装包（${asset && asset.size > 0 ? `约 ${formatBytes(asset.size)}` : '大小以 Release 为准'}），完成后自动重启并覆盖安装；本地配置与数据会保留，无需手动打开浏览器。`
                : asset
                  ? '当前环境不支持应用内自动更新；将在系统浏览器中打开下载链接，安装新版本会保留本地配置与数据。'
                  : '该版本未提供安装包资源；将在系统浏览器中打开 GitHub Release 页面。'}
            </div>
          ) : null}

          {phase === 'downloading' && active ? (
            <div className="mt-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-3 text-[11px]">
                <span className="font-medium text-slate-700">正在下载安装包…</span>
                <span className="font-mono text-blue-700">{active.percent !== null ? `${percent.toFixed(0)}%` : formatBytes(active.receivedBytes)}</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full rounded-full bg-blue-600 transition-all duration-200 ${active.percent === null ? 'animate-pulse' : ''}`}
                  style={{ width: active.percent !== null ? `${Math.max(2, percent)}%` : '40%' }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-faint">
                <span>
                  {formatBytes(active.receivedBytes)}
                  {active.totalBytes > 0 ? ` / ${formatBytes(active.totalBytes)}` : ''}
                </span>
                <span>下载完成后将自动校验 SHA-256 并重启安装</span>
              </div>
            </div>
          ) : null}

          {phase === 'verifying' ? (
            <div className="mt-2.5 space-y-1.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div className="h-full w-full animate-pulse rounded-full bg-blue-600" />
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-600">
                <Loader2 className="h-3 w-3 animate-spin text-accent" /> 正在校验安装包大小与 SHA-256…
              </div>
            </div>
          ) : null}

          {phase === 'ready' ? (
            <div className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
              安装包已下载并通过校验，即将重启并自动安装 v{release.version}。
            </div>
          ) : null}

          {phase === 'installing' ? (
            <div className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
              应用即将关闭并静默安装 v{release.version}，安装完成后会自动重新打开；本地配置与数据会保留。
            </div>
          ) : null}

          {phase === 'error' && active ? (
            <div className="mt-1.5 text-[11px] leading-relaxed text-red-600">
              {active.error || '下载或安装更新失败，请重试。'}
            </div>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
