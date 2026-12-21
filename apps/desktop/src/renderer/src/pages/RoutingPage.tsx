import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  Ban,
  Check,
  CircleDollarSign,
  Copy,
  Gauge,
  KeyRound,
  ListTree,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Route,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wind,
  X,
} from 'lucide-react';
import type {
  CustomAlias,
  GatewayRuntimeSnapshot,
  RoutingMode,
  TargetRuntimeState,
} from '@freetoken/core';
import { BUILTIN_VIRTUAL_MODELS } from '@freetoken/core';
import { api, queryKeys } from '@/lib/api';
import { formatClock, formatRelativeTime } from '@/lib/format';
import { toast } from '@/stores/ui';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  Field,
  Input,
  Label,
  SegmentedControl,
  Select,
  Switch,
} from '@/components/ui';
import { cn } from '@/lib/utils';

const COOLDOWN_LABELS: Record<string, string> = {
  rate_limit: '被限流',
  quota: '额度耗尽',
  server_error: '上游错误',
  network: '网络异常',
  not_found: '模型不存在',
  auth: '鉴权失败',
};

export function RoutingPage() {
  const qc = useQueryClient();
  const { data: settings } = useQuery({ queryKey: queryKeys.settings, queryFn: () => api.settings.get() });
  const { data: status } = useQuery({ queryKey: queryKeys.gatewayStatus, queryFn: () => api.gateway.status(), refetchInterval: 5000 });
  const { data: runtime } = useQuery({ queryKey: queryKeys.gatewayRuntime, queryFn: () => api.gateway.runtime(), refetchInterval: 5000 });
  const { data: logs = [] } = useQuery({ queryKey: queryKeys.gatewayLogs, queryFn: () => api.gateway.logs(), refetchInterval: 3000 });
  const { data: providers = [] } = useQuery({ queryKey: queryKeys.providers, queryFn: () => api.providers.list() });
  const { data: aliases = [] } = useQuery({ queryKey: queryKeys.aliases, queryFn: () => api.aliases.list() });

  const [testModel, setTestModel] = useState('ft-auto');
  const [testMode, setTestMode] = useState<'auto' | RoutingMode>('auto');
  const [previewKey, setPreviewKey] = useState(0);
  const [quotaTarget, setQuotaTarget] = useState<TargetRuntimeState | null>(null);
  const [aliasEditing, setAliasEditing] = useState<CustomAlias | null>(null);
  const [restarting, setRestarting] = useState(false);

  const preview = useQuery({
    queryKey: ['gateway', 'preview', testModel, testMode, testMode === 'auto' ? status?.mode : null, previewKey],
    queryFn: () => api.gateway.preview({ model: testModel, mode: testMode === 'auto' ? undefined : testMode }),
  });

  const order = useMutation({
    mutationFn: (input: Parameters<typeof api.gateway.saveRouteOrder>[0]) => api.gateway.saveRouteOrder(input),
    onSettled: () => qc.invalidateQueries({ queryKey: ['gateway', 'preview'] }),
    onError: (err) => toast.error('调整顺序失败', err.message),
  });
  const changeOrder = (from?: number, to?: number) => {
    const data = preview.data;
    if (!data || order.isPending || preview.isFetching) return;
    const keys = from === undefined || to === undefined ? null : swap(data.candidates.map((c) => c.key), from, to);
    order.mutate({ model: data.requestedModel, mode: data.effectiveMode, keys });
  };

  const setMode = useMutation({
    mutationFn: (mode: RoutingMode) => api.gateway.setMode(mode),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.gatewayStatus, next);
      void qc.invalidateQueries({ queryKey: queryKeys.settings });
      void qc.invalidateQueries({ queryKey: queryKeys.gatewayRuntime });
      setPreviewKey((k) => k + 1);
      toast.success(`已切换到${next.mode === 'free' ? '免费模式' : '普通模式'}`);
    },
    onError: (err) => toast.error('切换模式失败', err instanceof Error ? err.message : String(err)),
  });

  const resetTarget = useMutation({
    mutationFn: (key: string) => api.gateway.resetTarget(key, { clearQuotaUsed: false }),
    onSuccess: (snap) => {
      qc.setQueryData(queryKeys.gatewayRuntime, snap);
      setPreviewKey((k) => k + 1);
      toast.success('已重置该目标状态');
    },
    onError: (err) => toast.error('重置失败', err instanceof Error ? err.message : String(err)),
  });

  const resetAll = useMutation({
    mutationFn: () => api.gateway.resetAll(),
    onSuccess: (snap) => {
      qc.setQueryData(queryKeys.gatewayRuntime, snap);
      setPreviewKey((k) => k + 1);
      toast.success('已重置全部冷却与失败计数');
    },
    onError: (err) => toast.error('重置失败', err instanceof Error ? err.message : String(err)),
  });

  const removeAlias = useMutation({
    mutationFn: (id: string) => api.aliases.remove(id),
    onSuccess: (list) => {
      qc.setQueryData(queryKeys.aliases, list);
      setPreviewKey((k) => k + 1);
      toast.success('已删除自定义虚拟模型');
    },
    onError: (err) => toast.error('删除失败', err instanceof Error ? err.message : String(err)),
  });

  const restart = async () => {
    setRestarting(true);
    try {
      const next = await api.gateway.restart();
      toast.info('本地网关正在重启…', `监听端口 ${next.port}`);
      window.setTimeout(() => {
        void qc.invalidateQueries({ queryKey: queryKeys.gatewayStatus });
      }, 800);
    } catch (err) {
      toast.error('重启失败', err instanceof Error ? err.message : String(err));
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

  const mode: RoutingMode = status?.mode ?? settings?.mode ?? 'normal';
  const port = status?.port ?? settings?.gatewayPort ?? 18610;
  const token = status?.token ?? settings?.gatewayToken ?? '';
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  const targets = runtime?.targets ?? [];
  const providerName = (id: string) => providers.find((p) => p.id === id)?.name ?? id;
  const targetOptions = useMemo(
    () => providers.flatMap((p) => p.models.map((m) => ({ value: `${p.id}:${m.id}`, label: `${p.name} / ${m.id}${m.free ? '（免费）' : ''}` }))),
    [providers],
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div data-tour="routing-top">
          <h1 className="text-xl font-bold tracking-tight text-fg">模型路由与本地网关</h1>
          <p className="mt-1 text-xs text-muted">
            客户端只认识虚拟模型 ID（如 ft-auto / ft-free）；网关把它映射到真实上游模型并在响应中还原别名。普通模式按供应商顺序路由，免费模式只在免费模型间自动切换，绝不在未提示的情况下回退到付费模型。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" loading={restarting} onClick={() => void restart()}>
            <Power className="h-3.5 w-3.5" /> 重启网关
          </Button>
        </div>
      </div>

      {/* 模式切换 + 网关状态 */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-2">
                <Route className="h-4 w-4 text-accent" /> 路由模式
              </CardTitle>
              <p className="mt-1 text-[11.5px] text-muted">切换后立即生效，无需重启网关；也可在客户端用 ft-free / ft-normal 单独锁定模式。</p>
            </div>
            <span className={cn('mt-1 h-2.5 w-2.5 shrink-0 rounded-full', status?.running ? 'live-dot bg-ok' : 'bg-bad/80')} />
          </CardHeader>
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-2">
              <ModeCard
                active={mode === 'normal'}
                disabled={setMode.isPending}
                onClick={() => mode !== 'normal' && setMode.mutate('normal')}
                icon={<Gauge className="h-5 w-5" />}
                title="普通模式"
                subtitle="Normal"
                tint="accent"
                points={['按供应商列表顺序依次使用', '429/5xx 自动切换下一个可用目标', '适合用你自己付费/赠送额度的顺序']}
              />
              <ModeCard
                active={mode === 'free'}
                disabled={setMode.isPending}
                onClick={() => mode !== 'free' && setMode.mutate('free')}
                icon={<Sparkles className="h-5 w-5" />}
                title="免费模式"
                subtitle="Free only"
                tint="ok"
                points={['只路由勾选了「免费」的模型', '额度耗尽/被限流自动换下一个免费模型', '全部不可用时返回 429 free_exhausted，绝不静默用付费模型']}
              />
            </div>
            {runtime?.freeExhausted && mode === 'free' ? (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-warn/35 bg-warn/8 px-3 py-2.5 text-xs leading-relaxed text-warn">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  当前所有免费模型均处于冷却/耗尽状态（free_exhausted）。客户端请求会收到带 retry-after 的 429，直到有模型恢复；不会回退到付费模型。
                </span>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>网关接入信息</CardTitle>
            <Badge variant={status?.running ? 'ok' : 'bad'}>{status?.running ? '运行中' : '未运行'}</Badge>
          </CardHeader>
          <CardContent className="space-y-2.5">
            <CopyRow label="Base URL (OpenAI 兼容)" value={baseUrl} onCopy={() => copy(baseUrl, ' Base URL')} />
            <CopyRow label="Anthropic Base URL" value={`http://127.0.0.1:${port}`} onCopy={() => copy(`http://127.0.0.1:${port}`, ' Anthropic Base URL')} />
            <CopyRow label="Local Token" value={token} onCopy={() => copy(token, ' Token')} />
            <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-[11px] text-faint">
              <span>监听：127.0.0.1:{port}（仅本机）</span>
              <span>启动：{status?.startedAt ? formatClock(status.startedAt) : '—'}</span>
            </div>
            <div className="rounded-lg border border-line bg-slate-50 px-3 py-2 font-mono text-[10.5px] leading-relaxed text-muted">
              <div># 快速验证</div>
              <div className="break-all text-fg/80">
                curl {`http://127.0.0.1:${port}/v1/models`} -H "Authorization: Bearer {token.slice(0, 10)}…"
              </div>
            </div>
            {status?.lastError ? (
              <div className="rounded-lg border border-bad/30 bg-bad/8 px-3 py-2 text-[11.5px] text-bad">{status.lastError}</div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {/* 路由预览 */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2">
              <ListTree className="h-4 w-4 text-accent" /> 路由预演
            </CardTitle>
            <p className="mt-1 text-[11.5px] text-muted">
              用 ↑ ↓ 调整候选优先级，按模型和生效模式自动保存，立即用于新请求。冷却、额度限制和已有会话的绑定仍然生效。
            </p>
          </div>
          <Button variant="ghost" size="icon-sm" title="重新计算" onClick={() => setPreviewKey((k) => k + 1)}>
            <RefreshCw className={cn('h-3.5 w-3.5', preview.isFetching && 'animate-spin')} />
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[220px] flex-1">
              <Label>请求模型 ID</Label>
              <Input
                value={testModel}
                onChange={(e) => setTestModel(e.target.value)}
                placeholder="ft-auto"
                className="font-mono text-xs"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setPreviewKey((k) => k + 1);
                }}
              />
            </div>
            <div>
              <Label>模拟模式</Label>
              <SegmentedControl
                value={testMode}
                onChange={(v) => setTestMode(v)}
                options={[
                  { value: 'auto', label: '跟随当前' },
                  { value: 'normal', label: '普通' },
                  { value: 'free', label: '免费' },
                ]}
              />
            </div>
            <Button variant="primary" onClick={() => setPreviewKey((k) => k + 1)}>
              <Play className="h-3.5 w-3.5" /> 预演
            </Button>
          </div>

          {preview.isLoading ? (
            <div className="h-20 animate-pulse rounded-lg bg-panel2/50" />
          ) : preview.data ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
                <Badge variant="outline">原文：{preview.data.requestedModel || '（空）'}</Badge>
                <span>→ 规范化为</span>
                <Badge variant="accent">
                  <code className="font-mono">{preview.data.canonicalModel || '—'}</code>
                </Badge>
                <Badge variant="violet">{preview.data.kind}</Badge>
                <span>· 生效模式：{preview.data.effectiveMode === 'free' ? '免费' : '普通'}</span>
                {preview.data.customOrder && <Badge variant="accent">自定义顺序</Badge>}
                <Button className="ml-auto" variant="ghost" size="sm" disabled={!preview.data.customOrder || order.isPending || preview.isFetching} onClick={() => changeOrder()}>
                  <RotateCcw className="h-3.5 w-3.5" /> {order.isPending ? '保存中…' : '恢复默认顺序'}
                </Button>
              </div>
              {preview.data.error ? (
                <div className="flex items-start gap-2 rounded-lg border border-bad/35 bg-bad/10 px-3 py-2.5 text-xs text-bad">
                  <Ban className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div>
                    <div className="font-medium">{preview.data.error.code}</div>
                    <div className="mt-0.5">{preview.data.error.message}</div>
                  </div>
                </div>
              ) : preview.data.candidates.length === 0 ? (
                <div className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-muted">
                  没有候选目标。请确认已启用供应商、填写了模型，并检查模式过滤条件。
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-line">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] text-muted">
                      <tr>
                        <th className="w-10 px-3 py-2 font-medium">#</th>
                        <th className="w-20 whitespace-nowrap px-2 py-2 text-center font-medium">调整顺序</th>
                        <th className="px-3 py-2 font-medium">目标（供应商 / 模型）</th>
                        <th className="px-3 py-2 font-medium">属性</th>
                        <th className="px-3 py-2 font-medium">当前状态</th>
                        <th className="px-3 py-2 text-right font-medium">结果</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line/70">
                      {preview.data.candidates.map((c, i) => (
                        <tr key={c.key} className={cn(c.selected && 'bg-accent/6')}>
                          <td className="px-3 py-2 font-mono text-[11px] text-faint">{i + 1}</td>
                          <td className="px-2 py-2">
                            <div className="flex justify-center gap-1">
                              {([-1, 1] as const).map((step) => {
                                const Icon = step < 0 ? ArrowUp : ArrowDown;
                                const label = step < 0 ? '上移' : '下移';
                                return <button key={step} type="button" title={label} aria-label={`${label} ${c.providerName} / ${c.modelId}`}
                                  className="rounded-md border border-line p-1.5 text-muted enabled:hover:border-accent enabled:hover:text-accent disabled:opacity-25"
                                  disabled={order.isPending || preview.isFetching || i + step < 0 || i + step >= (preview.data?.candidates.length ?? 0)}
                                  onClick={() => changeOrder(i, i + step)}><Icon className="h-3.5 w-3.5" /></button>;
                              })}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-medium text-fg">{c.providerName}</div>
                            <div className="font-mono text-[11px] text-muted">{c.modelId}</div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-1">
                              {c.isFree ? <Badge variant="ok">免费</Badge> : <Badge variant="muted">付费/普通</Badge>}
                              {c.tags
                                .filter((t) => t !== 'free')
                                .map((t) => (
                                  <Badge key={t} variant="outline">
                                    {t}
                                  </Badge>
                                ))}
                              {c.protocol !== 'openai' ? <Badge variant="warn">{c.protocol}</Badge> : null}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            {c.available ? (
                              <span className="inline-flex items-center gap-1 text-ok">
                                <BadgeCheck className="h-3.5 w-3.5" /> 可用
                              </span>
                            ) : (
                              <div>
                                <span className="inline-flex items-center gap-1 text-warn">
                                  <Ban className="h-3.5 w-3.5" /> {c.reason ?? '不可用'}
                                </span>
                                {c.until ? <div className="mt-0.5 text-[10.5px] text-faint">至 {formatClock(c.until)}</div> : null}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {c.selected ? (
                              <Badge variant="accent">
                                <Check className="h-3 w-3" /> 将被选中
                              </Badge>
                            ) : (
                              <span className="text-faint">备选</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>上游调用保护</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-xs">
          <p className="text-muted">在供应商编辑页设置限额。以下按共享组显示近 60 秒请求与 Token（含预留），并发占用持续到响应结束。</p>
          {!runtime?.protection?.length && <p className="text-faint">网关首次调用后显示统计。</p>}
          {runtime?.protection?.map(s => (
            <div key={s.providerIds.join(':')} className="flex flex-wrap items-center gap-3 rounded-lg bg-panel2 px-3 py-2 tabular-nums">
              <strong className="mr-auto">{s.providerIds.map(providerName).join(' / ')}</strong>
              <span>并发 {s.active}/{s.concurrency}</span><span>RPM {s.rpm}/{s.rpmLimit ?? '∞'}</span><span>TPM {s.tpm.toLocaleString()}/{s.tpmLimit?.toLocaleString() ?? '∞'}</span>
              <span>排队 {s.queued}</span>
              {s.reason && <Badge variant="warn">{s.reason}</Badge>}
              {s.waitSeconds > 0 ? <span>预计等待 {s.waitSeconds} 秒</span> : s.queued > 0 && <span>等待请求完成</span>}
            </div>
          ))}
        </CardContent>
      </Card>

      {/* 目标运行状态 */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-accent" /> 目标运行状态
              <span className="text-[11px] font-normal text-faint">{targets.length} 个已记录目标</span>
            </CardTitle>
            <p className="mt-1 text-[11.5px] text-muted">
              冷却、失败计数、凭据失效与免费额度账本持久化在本地数据库；重启应用后仍然生效，可在此查看原因并手动重置。
            </p>
          </div>
          <Button variant="ghost" size="sm" loading={resetAll.isPending} disabled={!targets.length && !runtime?.protection?.length} onClick={() => resetAll.mutate()}>
            <RotateCcw className="h-3.5 w-3.5" /> 全部重置
          </Button>
        </CardHeader>
        <CardContent>
          {targets.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-xs text-muted">
              暂无运行状态记录。当网关开始转发请求（成功或失败）后，这里会显示每个模型的健康状态、冷却原因和免费额度消耗。
            </div>
          ) : (
            <div className="space-y-2">
              {targets.map((t) => {
                const now = Date.now();
                const cooling = t.cooldownUntil !== null && t.cooldownUntil > now;
                const expiredCooldown = t.cooldownUntil !== null && t.cooldownUntil <= now;
                const quota = t.quota;
                const pct = quota && quota.limit && quota.limit > 0 ? Math.min(100, (quota.used / quota.limit) * 100) : null;
                const healthy = !cooling && !t.credentialInvalid && !(quota?.exhausted ?? false);
                return (
                  <div key={t.key} className="rounded-xl border border-line bg-slate-50 px-3.5 py-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] font-medium text-fg">{providerName(t.providerId)}</span>
                          <span className="font-mono text-[11.5px] text-muted">{t.modelId}</span>
                          {healthy ? (
                            <Badge variant="ok">健康</Badge>
                          ) : t.credentialInvalid ? (
                            <Badge variant="bad">
                              <KeyRound className="h-2.5 w-2.5" /> 凭据失效
                            </Badge>
                          ) : quota?.exhausted ? (
                            <Badge variant="warn">额度耗尽</Badge>
                          ) : cooling ? (
                            <Badge variant="warn">
                              {COOLDOWN_LABELS[t.cooldownReason ?? ''] ?? t.cooldownReason ?? '冷却中'}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-faint">
                          <span>最近成功：{formatRelativeTime(t.lastSuccessAt)}</span>
                          <span>最近使用：{formatRelativeTime(t.lastUsedAt)}</span>
                          <span>连续失败：{t.failureCount}</span>
                          {cooling && t.cooldownUntil ? (
                            <span className="text-warn">冷却至 {formatClock(t.cooldownUntil)}（{formatRelativeTime(t.cooldownUntil)}）</span>
                          ) : null}
                          {expiredCooldown ? <span>冷却已到期</span> : null}
                          {t.credentialInvalid && t.credentialInvalidAt ? (
                            <span className="text-bad">凭据失效于 {formatRelativeTime(t.credentialInvalidAt)}（需更新 API Key 后手动重置）</span>
                          ) : null}
                        </div>
                        {t.lastError ? (
                          <div className="mt-1.5 rounded-md border border-line/80 bg-panel2/50 px-2.5 py-1.5 text-[11px] leading-relaxed text-muted">
                            <span className="text-faint">最近错误：</span>
                            {t.lastError.status ? <span className="font-mono text-bad/90">HTTP {t.lastError.status} </span> : null}
                            {t.lastError.message || '无详细信息'}
                            <span className="ml-1 text-faint">（{formatRelativeTime(t.lastError.at)}）</span>
                          </div>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setQuotaTarget(t)}
                          title="编辑免费额度账本"
                        >
                          <CircleDollarSign className="h-3.5 w-3.5" /> 额度
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={resetTarget.isPending && resetTarget.variables === t.key}
                          onClick={() => resetTarget.mutate(t.key)}
                          title="清除冷却、失败计数与凭据失效标记"
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> 重置
                        </Button>
                      </div>
                    </div>

                    {quota && (quota.limit != null || quota.used > 0 || quota.exhausted) ? (
                      <div className="mt-2.5 border-t border-line/70 pt-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="text-muted">
                            额度账本（{quota.source === 'docs' ? '文档配置' : quota.source === 'observed' ? '观测累计' : 'API'} · {quota.resetPeriod}
                            {quota.resetTz ? ` ${quota.resetTz}` : ''}）
                          </span>
                          <span className="font-mono text-[11px] text-fg/85">
                            {quota.used.toLocaleString('zh-CN')} / {quota.limit != null ? quota.limit.toLocaleString('zh-CN') : '∞'} {quota.unit}
                            {quota.resetAt ? ` · 重置于 ${formatRelativeTime(quota.resetAt)}` : ''}
                          </span>
                        </div>
                        {pct !== null ? (
                          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-panel2">
                            <div
                              className={cn(
                                'h-full rounded-full transition-all',
                                quota.exhausted ? 'bg-bad' : pct >= quota.softLimitRatio * 100 ? 'bg-warn' : 'bg-accent',
                              )}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 虚拟模型 & 自定义别名 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-2">
                <Wind className="h-4 w-4 text-accent2" /> 内置虚拟模型
              </CardTitle>
              <p className="mt-1 text-[11.5px] text-muted">客户端在 model 字段里填写以下任一 ID（也接受自动/auto、freetoken/auto、ft/auto 等写法）。</p>
            </div>
          </CardHeader>
          <CardContent className="space-y-1.5">
            {BUILTIN_VIRTUAL_MODELS.map((m) => (
              <div key={m.id} className="flex items-start justify-between gap-3 rounded-lg border border-line/80 bg-slate-50 px-3 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <code className="font-mono text-xs font-semibold text-accent">{m.id}</code>
                    <span className="text-[11px] text-muted">{m.name}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-muted">{m.description}</p>
                </div>
                <button type="button" onClick={() => copy(m.id, ` ${m.id}`)} className="rounded p-1 text-faint transition hover:bg-panel2 hover:text-accent" title="复制模型 ID">
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-2">
                <Pencil className="h-4 w-4 text-accent2" /> 自定义虚拟模型
              </CardTitle>
              <p className="mt-1 text-[11.5px] text-muted">
                把一组目标模型（providerId:modelId）绑定到 ft-x-&lt;名字&gt;，例如 ft-x-coding 依次尝试 A 平台免费模型、B 平台免费模型。
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setAliasEditing({ id: 'ft-x-', label: '', targets: [] })}
            >
              <Plus className="h-3 w-3" /> 新建
            </Button>
          </CardHeader>
          <CardContent className="space-y-2">
            {aliases.length === 0 ? (
              <div className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-xs text-muted">
                还没有自定义虚拟模型。点击「新建」创建一个，例如 ft-x-coding。
              </div>
            ) : (
              aliases.map((a) => (
                <div key={a.id} className="rounded-lg border border-line/80 bg-slate-50 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="font-mono text-xs font-semibold text-accent2">{a.id}</code>
                        <span className="text-[11.5px] text-muted">{a.label}</span>
                        <Badge variant="muted">{a.targets.length} 个目标</Badge>
                      </div>
                      <ol className="mt-1.5 space-y-0.5">
                        {a.targets.map((t, i) => {
                          const [pid, ...rest] = t.split(':');
                          return (
                            <li key={t} className="flex items-center gap-1.5 text-[11px] text-muted">
                              <span className="w-3 text-right font-mono text-[10px] text-faint">{i + 1}</span>
                              <span>{providerName(pid ?? '')}</span>
                              <span className="font-mono text-faint">/</span>
                              <span className="font-mono text-fg/80">{rest.join(':')}</span>
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button variant="ghost" size="icon-sm" title="编辑" onClick={() => setAliasEditing(a)}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        title="删除"
                        loading={removeAlias.isPending && removeAlias.variables === a.id}
                        onClick={() => removeAlias.mutate(a.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-bad/80" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))
            )}
            {targetOptions.length === 0 ? (
              <p className="text-[11px] text-faint">提示：先在「供应商」页添加带模型的供应商，才能为自定义虚拟模型选择目标。</p>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {/* 网关日志 */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>网关日志</CardTitle>
            <p className="mt-1 text-[11.5px] text-muted">最近 {logs.length} 条主进程与网关事件（请求路由、重试、错误等），仅保存在内存中。</p>
          </div>
        </CardHeader>
        <CardContent>
          {logs.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted">暂无日志</p>
          ) : (
            <div className="max-h-[240px] overflow-y-auto rounded-lg border border-line bg-slate-50 p-2 font-mono text-[11px] leading-relaxed">
              {[...logs].reverse().map((l, i) => (
                <div key={`${l.at}-${i}`} className="flex gap-2 py-0.5">
                  <span className="shrink-0 text-faint">{formatClock(l.at)}</span>
                  <span
                    className={cn(
                      'w-10 shrink-0 text-[10px] uppercase',
                      l.level === 'error' ? 'text-bad' : l.level === 'warn' ? 'text-warn' : 'text-accent/80',
                    )}
                  >
                    {l.level}
                  </span>
                  <span className="w-14 shrink-0 text-[10px] text-faint">{l.source === 'gateway' ? 'gateway' : 'main'}</span>
                  <span className={cn('min-w-0 break-words whitespace-pre-wrap', l.level === 'error' ? 'text-bad/90' : 'text-fg/80')}>{l.message}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {quotaTarget ? (
        <QuotaDialog
          target={quotaTarget}
          providerName={providerName(quotaTarget.providerId)}
          onClose={() => setQuotaTarget(null)}
          onSaved={(snap) => {
            qc.setQueryData(queryKeys.gatewayRuntime, snap);
            setQuotaTarget(null);
            setPreviewKey((k) => k + 1);
          }}
        />
      ) : null}

      {aliasEditing ? (
        <AliasDialog
          alias={aliasEditing}
          providers={providers}
          targetOptions={targetOptions}
          onClose={() => setAliasEditing(null)}
          onSaved={(list) => {
            qc.setQueryData(queryKeys.aliases, list);
            setPreviewKey((k) => k + 1);
            setAliasEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function ModeCard({
  active,
  disabled,
  onClick,
  icon,
  title,
  subtitle,
  tint,
  points,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  tint: 'accent' | 'ok';
  points: string[];
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'group relative rounded-xl border p-3.5 text-left transition-all disabled:cursor-not-allowed',
        active
          ? tint === 'ok'
            ? 'border-ok/50 bg-ok/8 shadow-[0_0_0_1px_rgba(52,211,153,0.2),0_10px_30px_-18px_rgba(52,211,153,0.6)]'
            : 'border-accent/50 bg-accent/8 shadow-[0_0_0_1px_rgba(56,189,248,0.2),0_10px_30px_-18px_rgba(56,189,248,0.6)]'
          : 'border-line bg-slate-50 hover:border-line2 hover:bg-panel2/50',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span
            className={cn(
              'flex h-9 w-9 items-center justify-center rounded-lg border',
              active
                ? tint === 'ok'
                  ? 'border-ok/40 bg-ok/15 text-ok'
                  : 'border-accent/40 bg-accent/15 text-accent'
                : 'border-line bg-panel2 text-muted',
            )}
          >
            {icon}
          </span>
          <div>
            <div className="flex items-center gap-1.5 text-[14px] font-semibold text-fg">
              {title}
              {active ? <Badge variant={tint === 'ok' ? 'ok' : 'accent'}>当前</Badge> : null}
            </div>
            <div className="text-[10.5px] tracking-wide text-faint uppercase">{subtitle}</div>
          </div>
        </div>
        <span
          className={cn(
            'mt-1 flex h-4 w-4 items-center justify-center rounded-full border',
            active ? (tint === 'ok' ? 'border-ok bg-ok text-white' : 'border-accent bg-accent text-white') : 'border-line2',
          )}
        >
          {active ? <Check className="h-3 w-3" /> : null}
        </span>
      </div>
      <ul className="mt-3 space-y-1 text-[11.5px] leading-relaxed text-muted">
        {points.map((p) => (
          <li key={p} className="flex gap-1.5">
            <span className={active ? (tint === 'ok' ? 'text-ok' : 'text-accent') : 'text-faint'}>·</span>
            <span>{p}</span>
          </li>
        ))}
      </ul>
    </button>
  );
}

function CopyRow({ label, value, onCopy }: { label: string; value: string; onCopy: () => void }) {
  return (
    <div className="rounded-lg border border-line bg-slate-50 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] text-faint">{label}</span>
        <button type="button" onClick={onCopy} className="rounded p-0.5 text-faint transition hover:text-accent" title="复制">
          <Copy className="h-3 w-3" />
        </button>
      </div>
      <div className="mt-0.5 truncate font-mono text-[11.5px] text-fg/90">{value}</div>
    </div>
  );
}

function QuotaDialog({
  target,
  providerName,
  onClose,
  onSaved,
}: {
  target: TargetRuntimeState;
  providerName: string;
  onClose: () => void;
  onSaved: (snap: GatewayRuntimeSnapshot) => void;
}) {
  const q = target.quota;
  const [limit, setLimit] = useState(q?.limit != null ? String(q.limit) : '');
  const [used, setUsed] = useState(q ? String(q.used) : '0');
  const [resetPeriod, setResetPeriod] = useState(q?.resetPeriod ?? 'daily');
  const [resetTz, setResetTz] = useState(q?.resetTz ?? 'Asia/Shanghai');
  const [softLimit, setSoftLimit] = useState(q ? String(q.softLimitRatio) : '0.98');
  const [exhausted, setExhausted] = useState(q?.exhausted ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setError(null);
    const limitNum = limit.trim() === '' ? null : Number(limit);
    const usedNum = Number(used);
    const softNum = Number(softLimit);
    if (limitNum !== null && (!Number.isFinite(limitNum) || limitNum <= 0)) return setError('额度总量需为正数，留空表示不设上限');
    if (!Number.isFinite(usedNum) || usedNum < 0) return setError('已用量需为不小于 0 的数字');
    if (!Number.isFinite(softNum) || softNum <= 0 || softNum > 1) return setError('软上限比例需在 0–1 之间，例如 0.98');
    setSaving(true);
    try {
      const snap = await api.gateway.setQuota({
        providerId: target.providerId,
        modelId: target.modelId,
        limit: limitNum,
        used: usedNum,
        resetPeriod,
        resetTz: resetTz.trim() || 'UTC',
        softLimitRatio: softNum,
        exhausted,
      });
      toast.success('额度账本已更新', `${providerName} / ${target.modelId}`);
      onSaved(snap);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={true}
      onClose={onClose}
      width="max-w-lg"
      title={`额度账本 · ${providerName} / ${target.modelId}`}
      description="免费模式会依据这里的额度（以及实时观测到的用量）判断模型是否耗尽；用尽后自动切换到下一个免费模型。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            保存额度
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {error ? <div className="rounded-lg border border-bad/35 bg-bad/10 px-3 py-2 text-xs text-bad">{error}</div> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="额度上限（单位：tokens 等）" hint="留空 = 仅靠观测冷却">
            <Input value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="例如 1000000" inputMode="decimal" />
          </Field>
          <Field label="当前已用（可手动校准）">
            <Input value={used} onChange={(e) => setUsed(e.target.value)} inputMode="decimal" />
          </Field>
          <Field label="重置周期">
            <Select value={resetPeriod} onChange={(e) => setResetPeriod(e.target.value)}>
              <option value="daily">每日重置</option>
              <option value="monthly">每月重置</option>
              <option value="one_time">一次性（不重置）</option>
              <option value="permanent">永久</option>
              <option value="rolling">滚动窗口</option>
              <option value="unknown">未知</option>
            </Select>
          </Field>
          <Field label="重置时区（IANA，如 Asia/Shanghai）">
            <Input value={resetTz} onChange={(e) => setResetTz(e.target.value)} placeholder="Asia/Shanghai" className="font-mono text-xs" />
          </Field>
          <Field label="软上限比例" hint="达到即视为耗尽">
            <Input value={softLimit} onChange={(e) => setSoftLimit(e.target.value)} placeholder="0.98" inputMode="decimal" />
          </Field>
          <div className="flex items-end pb-1">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted">
              <Switch checked={exhausted} onChange={setExhausted} label="标记耗尽" />
              手动标记为已耗尽
            </label>
          </div>
        </div>
        <p className="text-[11px] leading-relaxed text-faint">
          提示：重置周期到期后，已用量会自动归零并解除「额度耗尽」标记；你也可以在「目标运行状态」里点「重置」清除冷却/失败计数。
        </p>
      </div>
    </Dialog>
  );
}

function AliasDialog({
  alias,
  providers,
  targetOptions,
  onClose,
  onSaved,
}: {
  alias: CustomAlias;
  providers: Array<{ id: string; name: string; models: Array<{ id: string; free?: boolean }> }>;
  targetOptions: Array<{ value: string; label: string }>;
  onClose: () => void;
  onSaved: (list: CustomAlias[]) => void;
}) {
  const isNew = !alias.targets.length && alias.label === '';
  const [id, setId] = useState(alias.id);
  const [label, setLabel] = useState(alias.label);
  const [targets, setTargets] = useState<string[]>(alias.targets);
  const [pick, setPick] = useState(targetOptions[0]?.value ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const addTarget = () => {
    if (!pick) return;
    setTargets((t) => (t.includes(pick) ? t : [...t, pick]));
  };

  const save = async () => {
    setError(null);
    if (!/^ft-x-[a-z0-9][a-z0-9_-]*$/.test(id.trim())) return setError('ID 需形如 ft-x-coding（小写字母/数字/-/_）');
    if (targets.length === 0) return setError('至少添加一个目标模型');
    setSaving(true);
    try {
      const list = await api.aliases.save({ id: id.trim(), label: label.trim() || id.trim(), targets });
      toast.success('自定义虚拟模型已保存', id.trim());
      onSaved(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const providerName = (pid: string) => providers.find((p) => p.id === pid)?.name ?? pid;

  return (
    <Dialog
      open={true}
      onClose={onClose}
      width="max-w-lg"
      title={isNew ? '新建自定义虚拟模型' : `编辑 ${alias.id}`}
      description="按顺序把目标模型绑定到一个虚拟模型 ID；请求时会依次尝试，不可用/限流时自动切到下一个。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {error ? <div className="rounded-lg border border-bad/35 bg-bad/10 px-3 py-2 text-xs text-bad">{error}</div> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="虚拟模型 ID" hint="ft-x- 前缀">
            <Input value={id} onChange={(e) => setId(e.target.value)} placeholder="ft-x-coding" className="font-mono text-xs" />
          </Field>
          <Field label="显示名（可选）">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="例如：代码专用免费链路" />
          </Field>
        </div>
        <div>
          <Label hint="按优先级从上到下">目标列表（{targets.length}）</Label>
          <div className="space-y-1.5">
            {targets.length === 0 ? (
              <div className="rounded-lg border border-dashed border-line px-3 py-3 text-center text-[11.5px] text-muted">还没有目标，从下方选择添加</div>
            ) : (
              targets.map((t, i) => {
                const [pid, ...rest] = t.split(':');
                return (
                  <div key={t} className="flex items-center gap-2 rounded-lg border border-line bg-slate-50 px-2.5 py-1.5 text-xs">
                    <span className="w-4 text-right font-mono text-[10px] text-faint">{i + 1}</span>
                    <span className="text-fg/85">{providerName(pid ?? '')}</span>
                    <span className="font-mono text-[11px] text-muted">{rest.join(':')}</span>
                    <div className="ml-auto flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={i === 0}
                        onClick={() => setTargets((arr) => swap(arr, i, i - 1))}
                        className="rounded px-1 text-faint hover:text-fg disabled:opacity-25"
                        title="上移"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={i === targets.length - 1}
                        onClick={() => setTargets((arr) => swap(arr, i, i + 1))}
                        className="rounded px-1 text-faint hover:text-fg disabled:opacity-25"
                        title="下移"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={() => setTargets((arr) => arr.filter((x) => x !== t))}
                        className="rounded p-1 text-faint hover:text-bad"
                        title="移除"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Select value={pick} onChange={(e) => setPick(e.target.value)} className="h-8 flex-1 text-xs" disabled={targetOptions.length === 0}>
              {targetOptions.length === 0 ? <option value="">暂无可用模型，请先添加供应商</option> : null}
              {targetOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
            <Button variant="secondary" size="sm" disabled={!pick} onClick={addTarget}>
              <Plus className="h-3 w-3" /> 添加
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

function swap<T>(arr: T[], i: number, j: number): T[] {
  const next = [...arr];
  const a = next[i];
  const b = next[j];
  if (a === undefined || b === undefined) return arr;
  next[i] = b;
  next[j] = a;
  return next;
}
