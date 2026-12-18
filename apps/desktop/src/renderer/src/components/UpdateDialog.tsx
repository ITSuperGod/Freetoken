import { useQuery } from '@tanstack/react-query';
import { Download, ExternalLink, PartyPopper, ShieldCheck } from 'lucide-react';
import type { UpdateCheckResult } from '@shared/api';
import { api, queryKeys } from '@/lib/api';
import { formatBytes, formatDateTime } from '@/lib/format';
import { toast, useUiStore } from '@/stores/ui';
import { Badge, Button, Dialog } from '@/components/ui';

/** 新版本弹窗：自动检查或手动检查到新 Release 时显示更新说明与下载入口。 */
export function UpdateDialog() {
  const open = useUiStore((s) => s.updateDialogOpen);
  const setOpen = useUiStore((s) => s.setUpdateDialogOpen);
  const { data: state } = useQuery<UpdateCheckResult | null>({
    queryKey: queryKeys.update,
    queryFn: () => api.app.updateState(),
    staleTime: Infinity,
  });

  const release = state?.latest;
  if (!state?.hasUpdate || !release) return null;

  const openUrl = async (url: string): Promise<void> => {
    try {
      await api.app.openExternal(url);
    } catch (err) {
      toast.error('打开链接失败', err instanceof Error ? err.message : String(err));
    }
  };

  const asset = release.recommendedAsset;

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      width="max-w-xl"
      title={
        <span className="flex items-center gap-2">
          <PartyPopper className="h-4 w-4 text-accent" /> 发现新版本 v{release.version}
        </span>
      }
      description={`当前版本 v${state.currentVersion}，GitHub 已发布新版本，建议更新后使用。`}
      footer={
        <>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            稍后提醒
          </Button>
          <Button variant="secondary" onClick={() => void openUrl(release.htmlUrl)}>
            <ExternalLink className="h-3.5 w-3.5" /> 查看 Release 页面
          </Button>
          <Button variant="primary" onClick={() => void openUrl(release.downloadUrl)}>
            <Download className="h-3.5 w-3.5" /> {asset ? '下载安装包' : '前往下载'}
          </Button>
        </>
      }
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

        <div className="rounded-lg border border-line bg-white px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                <ShieldCheck className="h-3.5 w-3.5 text-ok" />
                {asset ? asset.name : 'GitHub Release 下载'}
              </div>
              <div className="mt-0.5 text-[11px] text-faint">
                {asset && asset.size > 0 ? `${formatBytes(asset.size)} · ` : ''}
                将在系统浏览器中打开下载链接；安装新版本会保留本地配置与数据。
              </div>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void openUrl(release.downloadUrl)}>
              <Download className="h-3 w-3" /> 获取
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
