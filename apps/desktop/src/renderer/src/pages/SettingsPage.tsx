import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  KeyRound,
  RefreshCw,
  Save,
  ServerCog,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wifi,
} from 'lucide-react';
import type { AppSettings } from '@shared/api';
import { RELEASES_PAGE_URL } from '@shared/release';
import { api, queryKeys } from '@/lib/api';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { toast, useUiStore } from '@/stores/ui';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Field, Input, Switch } from '@/components/ui';
import { cn } from '@/lib/utils';

function generateLocalToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `ft-local-${hex}`;
}

export function SettingsPage() {
  const qc = useQueryClient();
  const { data: loaded, isLoading } = useQuery({ queryKey: queryKeys.settings, queryFn: () => api.settings.get() });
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
  const { data: status } = useQuery({ queryKey: queryKeys.gatewayStatus, queryFn: () => api.gateway.status(), refetchInterval: 5000 });
  const { data: intelState } = useQuery({ queryKey: queryKeys.intel, queryFn: () => api.intel.state(), staleTime: 10_000 });
  const setUpdateDialogOpen = useUiStore((s) => s.setUpdateDialogOpen);
  const openTutorial = useUiStore((s) => s.openTutorial);

  const [form, setForm] = useState<AppSettings | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [startingUpdate, setStartingUpdate] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (loaded && !form) setForm(loaded);
  }, [loaded, form]);

  const dirty = useMemo(() => {
    if (!loaded || !form) return false;
    return (Object.keys(loaded) as Array<keyof AppSettings>).some((k) => {
      if (k === 'mode') return false; // 模式在「模型路由」页切换
      return loaded[k] !== form[k];
    });
  }, [loaded, form]);

  const save = useMutation({
    mutationFn: (patch: Partial<AppSettings>) => api.settings.update(patch),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.settings, next);
      setForm(next);
      void qc.invalidateQueries({ queryKey: queryKeys.gatewayStatus });
      void qc.invalidateQueries({ queryKey: queryKeys.clients });
      toast.success('设置已保存');
    },
    onError: (err) => toast.error('保存设置失败', err instanceof Error ? err.message : String(err)),
  });

  if (isLoading || !form) {
    return (
      <div className="space-y-4">
        <div className="h-16 animate-pulse rounded-xl bg-panel" />
        <div className="h-64 animate-pulse rounded-xl bg-panel" />
      </div>
    );
  }

  const patch = (p: Partial<AppSettings>) => setForm((f) => (f ? { ...f, ...p } : f));

  const validate = (): string | null => {
    if ([form.networkCooldownSeconds, form.serverCooldownSeconds].some(v => !Number.isInteger(v) || v < 1 || v > 300)) {
      return '冷却时间需为 1–300 秒的整数';
    }
    const port = Number(form.gatewayPort);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return '本地网关端口需为 1024–65535 之间的整数';
    const min = Number(form.syncIntervalMinutes);
    if (!Number.isFinite(min) || min < 1 || min > 1440) return '自动同步间隔需为 1–1440 分钟';
    if (!/^ft-local-[a-f0-9]{8,}$/i.test(form.gatewayToken.trim())) {
      return '本地网关 Token 应以 ft-local- 开头并包含至少 8 位十六进制字符';
    }
    return null;
  };

  const doSave = () => {
    const err = validate();
    if (err) {
      toast.error('请检查设置', err);
      return;
    }
    save.mutate({
      transientCooldownEnabled: form.transientCooldownEnabled,
      networkCooldownSeconds: form.networkCooldownSeconds,
      serverCooldownSeconds: form.serverCooldownSeconds,
      gatewayToken: form.gatewayToken.trim(),
      mode: form.mode,
      gatewayPort: Number(form.gatewayPort),
      syncIntervalMinutes: Number(form.syncIntervalMinutes),
      autoStartGateway: form.autoStartGateway,
      autoCheckUpdate: form.autoCheckUpdate,
    });
  };

  const checkUpdates = async () => {
    setCheckingUpdate(true);
    try {
      const result = await api.app.checkUpdate(true);
      qc.setQueryData(queryKeys.update, result);
      if (result.error) {
        toast.warn('检查更新失败', result.error);
      } else if (result.hasUpdate && result.latest) {
        setUpdateDialogOpen(true);
      } else {
        toast.success('已是最新版本', `当前版本 v${result.currentVersion}`);
      }
    } catch (err) {
      toast.error('检查更新失败', err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const startHotUpdate = async () => {
    setStartingUpdate(true);
    try {
      const next = await api.app.startUpdateDownload({ autoInstall: true });
      qc.setQueryData(queryKeys.updateDownload, next);
      setUpdateDialogOpen(true);
    } catch (err) {
      toast.error('启动更新失败', err instanceof Error ? err.message : String(err));
    } finally {
      setStartingUpdate(false);
    }
  };

  const testBackend = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      // 情报后端地址已内置，这里直接触发一次强制同步来测试连通性
      const state = await api.intel.syncNow(true);
      qc.setQueryData(queryKeys.intel, state);
      if (state.error) {
        setTestResult({ ok: false, message: state.error });
      } else {
        setTestResult({
          ok: true,
          message: `连接成功：快照版本 ${state.snapshot?.version ?? '—'}，活动 ${state.snapshot?.offers.length ?? 0} 条，平台 ${state.snapshot?.providers.length ?? 0} 个`,
        });
      }
    } catch (e) {
      setTestResult({ ok: false, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };

  const restartGateway = async () => {
    setRestarting(true);
    try {
      // 若端口/Token 有未保存修改，先保存
      if (dirty) {
        const err = validate();
        if (err) {
          toast.error('请先修正设置', err);
          return;
        }
        await api.settings.update({
          transientCooldownEnabled: form.transientCooldownEnabled,
          networkCooldownSeconds: form.networkCooldownSeconds,
          serverCooldownSeconds: form.serverCooldownSeconds,
          gatewayToken: form.gatewayToken.trim(),
          gatewayPort: Number(form.gatewayPort),
          syncIntervalMinutes: Number(form.syncIntervalMinutes),
          autoStartGateway: form.autoStartGateway,
          autoCheckUpdate: form.autoCheckUpdate,
        });
        setForm(await api.settings.get());
        void qc.invalidateQueries({ queryKey: queryKeys.settings });
      }
      const next = await api.gateway.restart();
      toast.info('本地网关正在重启…', `监听端口 ${next.port}`);
      window.setTimeout(() => {
        void qc.invalidateQueries({ queryKey: queryKeys.gatewayStatus });
      }, 800);
    } catch (e) {
      toast.error('重启本地网关失败', e instanceof Error ? e.message : String(e));
    } finally {
      setRestarting(false);
    }
  };

  const copy = (text: string, label: string) => {
    void navigator.clipboard.writeText(text).then(
      () => toast.success(`已复制${label}`),
      () => toast.error('复制失败'),
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div data-tour="settings-top">
          <h1 className="text-xl font-bold tracking-tight text-fg">设置</h1>
          <p className="mt-1 text-xs text-muted">
            Ftoken 桌面端会自动从官方情报服务同步免费额度情报；本地路由、供应商与客户端配置完全离线可用。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {dirty ? <Badge variant="warn">有未保存修改</Badge> : <Badge variant="ok"><CheckCircle2 className="h-3 w-3" /> 已保存</Badge>}
          <Button variant="primary" loading={save.isPending} disabled={!dirty} onClick={doSave}>
            <Save className="h-3.5 w-3.5" /> 保存设置
          </Button>
        </div>
      </div>

      {/* 情报服务 */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-accent" /> 情报服务
            </CardTitle>
            <p className="mt-1 text-[11.5px] text-muted">
              免费额度情报由 Ftoken 官方后端自动收集与更新，桌面端自动同步，无需手动配置。
            </p>
          </div>
          <Badge variant={intelState?.source === 'remote' ? 'ok' : intelState?.error ? 'warn' : 'muted'}>
            {intelState?.source === 'remote' ? '已连接远端' : intelState?.error ? '离线' : '内置/缓存'}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-3.5">
          <div className="rounded-lg border border-line bg-slate-50 px-3 py-2.5 text-xs text-muted">
            免费额度情报由 Ftoken 官方情报服务统一收集与更新，桌面端会自动同步；该服务仅管理员可管理，客户端不展示其地址。
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" loading={testing} onClick={() => void testBackend()}>
              <Wifi className="h-3.5 w-3.5" /> 测试连接
            </Button>
            <Button
              variant="ghost"
              loading={intelState?.syncing}
              onClick={async () => {
                const next = await api.intel.syncNow(false);
                qc.setQueryData(queryKeys.intel, next);
                if (next.error) toast.warn('同步失败', next.error);
                else toast.success('情报已是最新');
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" /> 立即同步情报
            </Button>
            <span className="text-[11px] text-faint">
              上次成功同步：{intelState?.lastSyncAt ? formatRelativeTime(intelState.lastSyncAt) : '尚未同步'}
            </span>
          </div>
          {testResult ? (
            <div
              className={cn(
                'rounded-lg border px-3 py-2.5 text-xs leading-relaxed',
                testResult.ok ? 'border-ok/35 bg-ok/8 text-ok' : 'border-warn/35 bg-warn/8 text-warn',
              )}
            >
              {testResult.message}
            </div>
          ) : null}
          {intelState?.error && !testResult ? (
            <div className="rounded-lg border border-warn/30 bg-warn/8 px-3 py-2.5 text-xs leading-relaxed text-warn">
              最近一次同步失败：{intelState.error}
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="自动同步间隔（分钟）" hint="1–1440；应用运行时定时拉取快照与增量事件">
              <Input
                value={String(form.syncIntervalMinutes)}
                onChange={(e) => patch({ syncIntervalMinutes: Number(e.target.value) || 0 })}
                inputMode="numeric"
                className="w-40"
              />
            </Field>
            <div className="rounded-lg border border-line bg-panel2/40 px-3 py-2.5 text-[11px] leading-relaxed text-muted">
              离线提示：后端不可达时，桌面端会使用内置的初始情报快照与本地缓存；你提交的链接分析与领取结果会进入上报队列，待恢复连接后自动补报。
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 本地网关 */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2">
              <ServerCog className="h-4 w-4 text-accent" /> 本地网关
            </CardTitle>
            <p className="mt-1 text-[11.5px] text-muted">
              网关只监听本机回环地址 127.0.0.1，所有客户端都通过 Bearer Token 或 x-api-key 鉴权。修改端口或 Token 后需要重启网关（会同步更新客户端配置预览）。
            </p>
          </div>
          <Badge variant={status?.running ? 'ok' : 'bad'}>
            <span className={cn('inline-block h-1.5 w-1.5 rounded-full', status?.running ? 'bg-ok' : 'bg-bad')} />
            {status?.running ? '运行中' : '未运行'}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-[160px_minmax(0,1fr)]">
            <Field label="监听端口" hint="1024–65535">
              <Input
                value={String(form.gatewayPort)}
                onChange={(e) => patch({ gatewayPort: Number(e.target.value) || 0 })}
                inputMode="numeric"
                className="font-mono text-xs"
              />
            </Field>
            <Field label="本地访问 Token（客户端 API Key）" hint="形如 ft-local-<36位十六进制>">
              <div className="flex gap-1.5">
                <Input
                  type={showKey ? 'text' : 'password'}
                  value={form.gatewayToken}
                  onChange={(e) => patch({ gatewayToken: e.target.value })}
                  className="font-mono text-xs"
                  autoComplete="off"
                />
                <Button variant="secondary" size="sm" className="h-9 shrink-0" onClick={() => setShowKey((v) => !v)}>
                  {showKey ? '隐藏' : '显示'}
                </Button>
                <Button variant="secondary" size="sm" className="h-9 shrink-0" onClick={() => copy(form.gatewayToken, ' Token')}>
                  <Copy className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-9 shrink-0"
                  onClick={() => patch({ gatewayToken: generateLocalToken() })}
                  title="生成新的随机 Token（保存后重启网关，并需要重新写入客户端配置）"
                >
                  <Sparkles className="h-3.5 w-3.5" /> 重新生成
                </Button>
              </div>
            </Field>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-panel2/40 px-3 py-2.5">
            <div>
              <div className="text-xs font-medium text-fg">开机启动应用时自动启动本地网关</div>
              <div className="mt-0.5 text-[11px] text-muted">关闭后可在「模型路由」页或下方按钮手动启动/重启</div>
            </div>
            <Switch checked={form.autoStartGateway} onChange={(v) => patch({ autoStartGateway: v })} label="自动启动网关" />
          </div>
          <div className="space-y-3 rounded-lg border border-line bg-panel2/40 p-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-fg">模型故障冷却</div>
                <p className="mt-1 text-[11px] text-muted">同一模型连续 3 次网络或 5xx 错误后暂停。上游限流、额度和凭据限制始终生效。</p>
              </div>
              <Switch checked={form.transientCooldownEnabled} onChange={v => patch({ transientCooldownEnabled: v })} label="模型故障冷却" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="网络故障（秒）" hint="1–300 秒，默认 5 秒">
                <Input type="number" min={1} max={300} disabled={!form.transientCooldownEnabled} value={form.networkCooldownSeconds || ''} onChange={e => patch({ networkCooldownSeconds: Number(e.target.value) })} />
              </Field>
              <Field label="服务端故障（秒）" hint="默认 30 秒，继续失败时递增，最长 300 秒">
                <Input type="number" min={1} max={300} disabled={!form.transientCooldownEnabled} value={form.serverCooldownSeconds || ''} onChange={e => patch({ serverCooldownSeconds: Number(e.target.value) })} />
              </Field>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" loading={restarting} onClick={() => void restartGateway()}>
              <RefreshCw className="h-3.5 w-3.5" /> 保存并重启网关
            </Button>
            <span className="text-[11px] text-faint">
              当前：http://127.0.0.1:{status?.port ?? form.gatewayPort}/v1
              {status?.startedAt ? ` · 启动于 ${formatRelativeTime(status.startedAt)}` : ''}
            </span>
          </div>
          {status?.lastError ? (
            <div className="rounded-lg border border-bad/30 bg-bad/8 px-3 py-2 text-[11.5px] text-bad">网关错误：{status.lastError}</div>
          ) : null}
        </CardContent>
      </Card>

      {/* 版本管理与更新 */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-accent" /> 版本管理与更新
            </CardTitle>
            <p className="mt-1 text-[11.5px] text-muted">
              从 GitHub Releases 获取最新版本信息；启动后自动检查一次并每 6 小时检查一次。新版本优先使用文件级差异热更新：只下载并替换变更文件，下载优先走镜像加速站并自动回退 GitHub 直连，校验后自动重启生效。
            </p>
          </div>
          <Badge variant={updateState?.hasUpdate ? 'warn' : 'muted'}>当前 v{info?.version ?? '0.6.7'}</Badge>
        </CardHeader>
        <CardContent className="space-y-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" loading={checkingUpdate} onClick={() => void checkUpdates()}>
              <RefreshCw className="h-3.5 w-3.5" /> 检查更新
            </Button>
            <Button variant="ghost" onClick={() => void api.app.openExternal(RELEASES_PAGE_URL)}>
              <ExternalLink className="h-3.5 w-3.5" /> 查看全部 Releases
            </Button>
            <span className="text-[11px] text-faint">
              {updateState?.checkedAt ? `上次检查：${formatRelativeTime(updateState.checkedAt)}` : '尚未检查更新'}
            </span>
          </div>
          {updateState?.error ? (
            <div className="rounded-lg border border-warn/30 bg-warn/8 px-3 py-2.5 text-xs leading-relaxed text-warn">
              检查更新失败：{updateState.error}。可稍后重试，或直接打开 Releases 页面手动下载。
            </div>
          ) : null}
          {updateState?.hasUpdate && updateState.latest ? (
            <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                    发现新版本 <span className="font-mono text-blue-700">v{updateState.latest.version}</span>
                    <Badge variant="accent">可更新</Badge>
                    {updateState.latest.deltaManifestAsset && updateState.latest.deltaBundleAsset ? (
                      <Badge variant="muted">文件级差异更新 · 镜像加速</Badge>
                    ) : null}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    发布于 {formatDateTime(updateState.latest.publishedAt)}
                    {updateState.latest.recommendedAsset ? ` · ${updateState.latest.recommendedAsset.name}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button variant="secondary" size="sm" onClick={() => setUpdateDialogOpen(true)}>
                    查看更新说明
                  </Button>
                  {downloadState?.canInstall && updateState.latest.recommendedAsset && /\.exe$/i.test(updateState.latest.recommendedAsset.name) ? (
                    <Button variant="primary" size="sm" loading={startingUpdate} onClick={() => void startHotUpdate()}>
                      <Download className="h-3 w-3" /> 立即更新
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        const url = updateState.latest?.downloadUrl;
                        if (url) void api.app.openExternal(url);
                      }}
                    >
                      <ExternalLink className="h-3 w-3" /> 立即下载
                    </Button>
                  )}
                </div>
              </div>
              {updateState.latest.body.trim() ? (
                <div className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-blue-200/70 bg-white/80 px-2.5 py-2 text-[11.5px] leading-relaxed text-slate-600">
                  {updateState.latest.body.length > 1200 ? `${updateState.latest.body.slice(0, 1200)}…` : updateState.latest.body}
                </div>
              ) : null}
            </div>
          ) : null}
          {updateState && !updateState.hasUpdate && !updateState.error ? (
            <div className="rounded-lg border border-line bg-panel2/40 px-3 py-2.5 text-xs text-muted">
              {updateState.latestVersion
                ? `已是最新版本（GitHub 最新版本 v${updateState.latestVersion}，当前 v${updateState.currentVersion}）`
                : 'GitHub 仓库尚未发布正式 Release；有新版本发布后会在这里提示。'}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-panel2/40 px-3 py-2.5">
            <div>
              <div className="text-xs font-medium text-fg">自动检查更新并在发现新版本时弹窗提示</div>
              <div className="mt-0.5 text-[11px] text-muted">
                关闭后仅保留手动「检查更新」；修改后请点击右上角「保存设置」生效。安装版 Windows 支持文件级差异热更新（仅替换变更文件，优先镜像加速并自动回退直连），本地配置和数据会保留。
              </div>
            </div>
            <Switch
              checked={form.autoCheckUpdate}
              onChange={(v) => patch({ autoCheckUpdate: v })}
              label="自动检查更新"
            />
          </div>
        </CardContent>
      </Card>

      {/* 数据与安全 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-ok" /> 安全与隐私
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-[11.5px] leading-relaxed text-muted">
            <p>· 供应商 API Key 使用操作系统安全存储（Windows DPAPI / macOS Keychain）加密后保存在本地 SQLite，渲染进程永远拿不到明文，仅在主进程与网关子进程之间传递。</p>
            <p>· 本地网关只绑定 127.0.0.1，不对外网开放；所有 /v1 接口都校验本地 Token。</p>
            <p>· 领取流程使用独立沙箱 WebContentsView 与按平台隔离的持久化分区，不读取或上传账号密码；验证码/人机验证需你手动完成，绝不绕过平台风控。</p>
            <p>· 情报后端只接收链接分析请求与匿名的领取成功/失败回报，不包含密钥、Cookie 或对话内容。</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Database className="h-4 w-4 text-accent" /> 本地数据与关于
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            <div className="rounded-lg border border-line bg-slate-50 px-3 py-2">
              <div className="text-[10.5px] text-faint">数据目录（SQLite + 本地配置）</div>
              <div className="mt-0.5 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate font-mono text-[11px] text-fg/85">{info?.userDataDir ?? '—'}</span>
                {info?.userDataDir ? (
                  <button
                    type="button"
                    onClick={() => void api.app.showItemInFolder(info.dbPath)}
                    className="rounded p-1 text-faint transition hover:bg-panel2 hover:text-accent"
                    title="在文件夹中显示数据库"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            </div>
            <div className="rounded-lg border border-line bg-slate-50 px-3 py-2">
              <div className="text-[10.5px] text-faint">客户端配置文件默认位置</div>
              <div className="mt-0.5 space-y-0.5 font-mono text-[11px] text-fg/85">
                <div>~/.config/opencode/opencode.json</div>
                <div>~/.claude/settings.json</div>
                <div>~/.codex/config.toml</div>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-faint">
              <span>
                Ftoken v{info?.version ?? '0.4.0'} · {info?.platform ?? 'win32'} · {info?.isPackaged ? '安装版' : '开发模式'}
              </span>
              <Button variant="ghost" size="sm" onClick={() => void api.app.openExternal('https://opencode.ai/docs/config/')}>
                <ExternalLink className="h-3 w-3" /> OpenCode 配置文档
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 快速开始提示 */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-accent2" /> 快速上手
          </CardTitle>
          <Button variant="secondary" size="sm" onClick={openTutorial}>
            <KeyRound className="h-3.5 w-3.5" /> 打开新手教程
          </Button>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-2 text-[12px] leading-relaxed text-muted sm:grid-cols-2 lg:grid-cols-4">
            <li className="rounded-lg border border-line bg-slate-50 px-3 py-2.5">
              <div className="flex items-center gap-1.5 font-semibold text-fg"><KeyRound className="h-3.5 w-3.5 text-accent" /> 1. 发现与领取</div>
              <p className="mt-1">在「情报中心」查看免费额度活动，到「登录领取」打开平台登录页并完成领取。</p>
            </li>
            <li className="rounded-lg border border-line bg-slate-50 px-3 py-2.5">
              <div className="flex items-center gap-1.5 font-semibold text-fg"><ServerCog className="h-3.5 w-3.5 text-accent" /> 2. 接入供应商</div>
              <p className="mt-1">在「供应商」填入平台 Base URL、API Key 与模型，勾选哪些模型免费并登记免费额度。</p>
            </li>
            <li className="rounded-lg border border-line bg-slate-50 px-3 py-2.5">
              <div className="flex items-center gap-1.5 font-semibold text-fg"><Sparkles className="h-3.5 w-3.5 text-accent" /> 3. 配置客户端</div>
              <p className="mt-1">在「客户端配置」一键写入 OpenCode / Claude Code / Codex，指向本地网关虚拟模型 ft-auto / ft-free。</p>
            </li>
            <li className="rounded-lg border border-line bg-slate-50 px-3 py-2.5">
              <div className="flex items-center gap-1.5 font-semibold text-fg"><RefreshCw className="h-3.5 w-3.5 text-accent" /> 4. 自动切换与统计</div>
              <p className="mt-1">在「模型路由」切换普通/免费模式并预演路由；在「用量统计」查看 token 与费用折线图。</p>
            </li>
          </ol>
        </CardContent>
      </Card>
    </div>
  );
}
