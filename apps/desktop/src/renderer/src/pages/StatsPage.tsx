import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import ReactECharts from 'echarts-for-react';
import type { EChartsOption } from 'echarts';
import {
  ArrowRight,
  BarChart3,
  Cable,
  CheckCircle2,
  CircleDollarSign,
  Clock3,
  Coins,
  Eraser,
  Gauge,
  Layers,
  RefreshCw,
  Route,
  Search,
  Server,
  Sparkles,
  Timer,
  TrendingUp,
  Zap,
} from 'lucide-react';
import type { UsageRange } from '@shared/api';
import { api, queryKeys } from '@/lib/api';
import { formatCostPair, formatDateTime, formatMoney, formatNumber, formatRelativeTime } from '@/lib/format';
import { toast, useUiStore } from '@/stores/ui';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  SegmentedControl,
} from '@/components/ui';
import { cn } from '@/lib/utils';

const RANGE_OPTIONS: Array<{ value: UsageRange; label: string }> = [
  { value: '24h', label: '24 小时' },
  { value: '7d', label: '7 天' },
  { value: '30d', label: '30 天' },
  { value: 'all', label: '全部' },
];

const COLORS = {
  blue: '#2563eb',
  violet: '#7c3aed',
  green: '#059669',
  amber: '#d97706',
  sky: '#0ea5e9',
};

const AXIS_STYLE = {
  axisLine: { lineStyle: { color: '#e2e8f0' } },
  axisTick: { show: false },
  axisLabel: { color: '#64748b', fontSize: 10.5 },
  splitLine: { lineStyle: { color: 'rgba(148,163,184,0.2)', type: 'dashed' as const } },
};

const TOOLTIP_STYLE = {
  confine: true,
  backgroundColor: '#ffffff',
  borderColor: '#e2e8f0',
  borderWidth: 1,
  textStyle: { color: '#0f172a', fontSize: 11.5 },
  extraCssText: 'border-radius:10px;box-shadow:0 14px 40px -16px rgba(15,23,42,.25);',
};

const STATUS_OPTIONS: Array<{ value: 'all' | 'ok' | 'error'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'ok', label: '成功' },
  { value: 'error', label: '失败' },
];

function formatLatency(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

export function StatsPage() {
  const qc = useQueryClient();
  const setPage = useUiStore((s) => s.setPage);
  const [range, setRange] = useState<UsageRange>('7d');
  const [clearOpen, setClearOpen] = useState(false);
  const [recentQuery, setRecentQuery] = useState('');
  const [recentStatus, setRecentStatus] = useState<'all' | 'ok' | 'error'>('all');

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: queryKeys.usage(range),
    queryFn: () => api.usage.query(range),
  });
  const { data: last24Data } = useQuery({
    queryKey: queryKeys.usage('24h'),
    queryFn: () => api.usage.query('24h'),
    enabled: range !== '24h',
  });
  const { data: gateway } = useQuery({
    queryKey: queryKeys.gatewayStatus,
    queryFn: () => api.gateway.status(),
    refetchInterval: 10_000,
  });

  const clear = useMutation({
    mutationFn: () => api.usage.clear(),
    onSuccess: () => {
      setClearOpen(false);
      void qc.invalidateQueries({ queryKey: ['usage'] });
      toast.success('用量记录已清空');
    },
    onError: (err) => toast.error('清空失败', err instanceof Error ? err.message : String(err)),
  });

  const buckets = data?.buckets ?? [];
  const labels = useMemo(() => buckets.map((b) => b.label), [buckets]);
  const summary = data?.summary;
  const hasData = (summary?.totalRequests ?? 0) > 0;
  const last24 = (range === '24h' ? data : last24Data)?.summary;

  const tokenOption: EChartsOption = useMemo(
    () => ({
      animationDuration: 350,
      grid: { left: 52, right: 18, top: 36, bottom: 28 },
      tooltip: {
        trigger: 'axis',
        ...TOOLTIP_STYLE,
        axisPointer: { type: 'line', lineStyle: { color: '#94a3b8', opacity: 0.4 } },
        valueFormatter: (v) => formatNumber(Number(v)),
      },
      legend: {
        top: 2,
        right: 4,
        itemWidth: 10,
        itemHeight: 10,
        icon: 'roundRect',
        textStyle: { color: '#64748b', fontSize: 11 },
      },
      xAxis: { type: 'category', data: labels, boundaryGap: labels.length <= 1, ...AXIS_STYLE },
      yAxis: { type: 'value', ...AXIS_STYLE, axisLabel: { ...AXIS_STYLE.axisLabel, formatter: (v: number) => formatNumber(v) } },
      series: [
        {
          name: '输入 tokens',
          type: 'line',
          smooth: 0.35,
          showSymbol: labels.length <= 1,
          symbolSize: 7,
          data: buckets.map((b) => b.promptTokens),
          lineStyle: { width: 2, color: COLORS.blue },
          itemStyle: { color: COLORS.blue },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(37,99,235,0.18)' },
                { offset: 1, color: 'rgba(37,99,235,0.01)' },
              ],
            },
          },
        },
        {
          name: '输出 tokens',
          type: 'line',
          smooth: 0.35,
          showSymbol: labels.length <= 1,
          symbolSize: 7,
          data: buckets.map((b) => b.completionTokens),
          lineStyle: { width: 2, color: COLORS.violet },
          itemStyle: { color: COLORS.violet },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(124,58,237,0.14)' },
                { offset: 1, color: 'rgba(124,58,237,0.01)' },
              ],
            },
          },
        },
      ],
    }),
    [buckets, labels],
  );

  const costOption: EChartsOption = useMemo(
    () => ({
      animationDuration: 350,
      grid: { left: 56, right: 18, top: 36, bottom: 28 },
      tooltip: {
        trigger: 'axis',
        ...TOOLTIP_STYLE,
        axisPointer: { type: 'line', lineStyle: { color: '#94a3b8', opacity: 0.4 } },
        valueFormatter: (v) => formatMoney(Number(v), 'CNY'),
      },
      legend: {
        top: 2,
        right: 4,
        itemWidth: 10,
        itemHeight: 10,
        icon: 'roundRect',
        textStyle: { color: '#64748b', fontSize: 11 },
      },
      xAxis: { type: 'category', data: labels, boundaryGap: labels.length <= 1, ...AXIS_STYLE },
      yAxis: {
        type: 'value',
        ...AXIS_STYLE,
        axisLabel: { ...AXIS_STYLE.axisLabel, formatter: (v: number) => `¥${v < 1 ? v.toFixed(3) : v.toFixed(2)}` },
      },
      series: [
        {
          name: '估算费用 (CNY)',
          type: 'line',
          smooth: 0.35,
          showSymbol: labels.length <= 1,
          symbolSize: 7,
          data: buckets.map((b) => Number(b.costCny.toFixed(6))),
          lineStyle: { width: 2, color: COLORS.green },
          itemStyle: { color: COLORS.green },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(5,150,105,0.16)' },
                { offset: 1, color: 'rgba(5,150,105,0.01)' },
              ],
            },
          },
        },
        {
          name: '估算费用 (USD)',
          type: 'line',
          smooth: 0.35,
          showSymbol: labels.length <= 1,
          symbolSize: 7,
          data: buckets.map((b) => Number(b.costUsd.toFixed(6))),
          lineStyle: { width: 2, color: COLORS.amber, type: 'dashed' },
          itemStyle: { color: COLORS.amber },
        },
      ],
    }),
    [buckets, labels],
  );

  const reqOption: EChartsOption = useMemo(
    () => ({
      animationDuration: 350,
      grid: { left: 40, right: 14, top: 20, bottom: 26 },
      tooltip: { trigger: 'axis', ...TOOLTIP_STYLE },
      xAxis: {
        type: 'category',
        data: labels,
        ...AXIS_STYLE,
        axisLabel: { ...AXIS_STYLE.axisLabel, interval: Math.max(0, Math.floor(labels.length / 6) - 1) },
      },
      yAxis: { type: 'value', ...AXIS_STYLE, minInterval: 1 },
      series: [
        {
          name: '请求数',
          type: 'bar',
          barMaxWidth: 18,
          data: buckets.map((b) => b.requests),
          itemStyle: { color: 'rgba(37,99,235,0.24)', borderRadius: [4, 4, 0, 0] },
        },
        {
          name: '成功数',
          type: 'bar',
          barMaxWidth: 18,
          barGap: '-100%',
          z: 2,
          data: buckets.map((b) => b.successes),
          itemStyle: { color: COLORS.blue, borderRadius: [4, 4, 0, 0] },
        },
      ],
    }),
    [buckets, labels],
  );

  const promptTokens = summary?.promptTokens ?? 0;
  const completionTokens = summary?.completionTokens ?? 0;
  const ioTotal = promptTokens + completionTokens;
  const promptShare = ioTotal > 0 ? promptTokens / ioTotal : 0;
  const successRate = summary && summary.totalRequests > 0 ? summary.successRequests / summary.totalRequests : 0;
  const errorRequests = summary ? summary.totalRequests - summary.successRequests : 0;
  const freeRatio = summary && summary.totalRequests > 0 ? summary.freeRequests / summary.totalRequests : 0;
  const cacheRate = promptTokens > 0 ? (summary?.cachedTokens ?? 0) / promptTokens : 0;
  const avgPerRequest = summary && summary.totalRequests > 0 ? Math.round(summary.totalTokens / summary.totalRequests) : 0;

  const modeRows = useMemo(() => {
    const rows = data?.byMode ?? [];
    const free = rows.find((r) => r.key === 'free');
    const normal = rows.find((r) => r.key === 'normal');
    const total = rows.reduce((acc, r) => acc + r.totalTokens, 0);
    const byRequests = rows.reduce((acc, r) => acc + r.requests, 0);
    const make = (name: string, row: typeof free, color: string) => {
      const share = total > 0 ? (row?.totalTokens ?? 0) / total : byRequests > 0 ? (row?.requests ?? 0) / byRequests : 0;
      return {
        name,
        color,
        requests: row?.requests ?? 0,
        tokens: row?.totalTokens ?? 0,
        share,
      };
    };
    return [make('免费模式', free, COLORS.green), make('普通模式', normal, COLORS.blue)];
  }, [data?.byMode]);

  const recent = data?.recent ?? [];
  const filteredRecent = useMemo(() => {
    const q = recentQuery.trim().toLowerCase();
    return recent.filter((r) => {
      if (recentStatus !== 'all' && r.status !== recentStatus) return false;
      if (!q) return true;
      return (
        r.requestedModel.toLowerCase().includes(q) ||
        r.modelId.toLowerCase().includes(q) ||
        r.providerName.toLowerCase().includes(q) ||
        (r.errorCode ?? '').toLowerCase().includes(q)
      );
    });
  }, [recent, recentQuery, recentStatus]);

  const gatewayOnline = !!gateway?.running;
  const gatewayLabel = gatewayOnline ? `网关运行中 · ${gateway?.mode === 'free' ? '免费模式' : '普通模式'}` : '本地网关未运行';

  return (
    <div className="space-y-5">
      {/* 页头 */}
      <div data-tour="stats-overview" className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[22px] leading-tight font-bold tracking-tight text-slate-900">用量总览</h1>
            <button
              type="button"
              onClick={() => setPage('routing')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors',
                gatewayOnline
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                  : 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100',
              )}
              title="查看模型路由与网关状态"
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', gatewayOnline ? 'live-dot bg-emerald-500' : 'bg-red-500')} />
              {gatewayLabel}
            </button>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            统计经由本地网关的全部模型请求（OpenCode / Claude Code / Codex 等）。费用按供应商登记的模型单价估算，免费模型计为 0。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl value={range} options={RANGE_OPTIONS} onChange={setRange} />
          <Button variant="secondary" size="icon" title="刷新" onClick={() => void refetch()}>
            <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-slate-500 hover:bg-red-50 hover:text-red-600"
            onClick={() => setClearOpen(true)}
            disabled={!hasData}
          >
            <Eraser className="h-3.5 w-3.5" /> 清空
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-[118px] animate-pulse rounded-xl border border-line bg-white" />
            ))}
          </div>
          <div className="grid gap-4 xl:grid-cols-3">
            <div className="h-[360px] animate-pulse rounded-xl border border-line bg-white xl:col-span-2" />
            <div className="h-[360px] animate-pulse rounded-xl border border-line bg-white" />
          </div>
        </div>
      ) : !hasData ? (
        <div className="grid gap-4 xl:grid-cols-3">
          <Card className="overflow-hidden xl:col-span-2">
            <div className="relative p-6">
              <div className="pointer-events-none absolute -top-16 -right-16 h-48 w-48 rounded-full bg-blue-100/60 blur-3xl" />
              <div className="relative">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-sm shadow-blue-600/25">
                  <BarChart3 className="h-5 w-5" />
                </div>
                <h2 className="mt-4 text-[17px] font-semibold tracking-tight text-slate-900">还没有用量记录，三步开始统计</h2>
                <p className="mt-1.5 max-w-xl text-xs leading-relaxed text-muted">
                  把常用的 AI 编程客户端指向 Ftoken 本地网关后，每次对话的输入 / 输出 tokens、估算费用、路由切换与耗时都会自动记录在这里，并实时生成趋势图。
                </p>

                <div className="mt-5 grid gap-3 sm:grid-cols-3">
                  <StepCard
                    step="1"
                    icon={<Server className="h-4 w-4" />}
                    title="添加模型供应商"
                    desc="填写 Base URL、API Key 和模型，勾选免费模型即可参与免费模式路由。"
                    action={
                      <Button variant="secondary" size="sm" onClick={() => setPage('providers')}>
                        去添加供应商 <ArrowRight className="h-3 w-3" />
                      </Button>
                    }
                  />
                  <StepCard
                    step="2"
                    icon={<Cable className="h-4 w-4" />}
                    title="接入客户端"
                    desc="一键把 OpenCode / Claude Code / Codex 配置到本地网关，原配置自动备份。"
                    action={
                      <Button variant="primary" size="sm" onClick={() => setPage('clients')}>
                        去配置客户端 <ArrowRight className="h-3 w-3" />
                      </Button>
                    }
                  />
                  <StepCard
                    step="3"
                    icon={<Sparkles className="h-4 w-4" />}
                    title="正常对话"
                    desc="在客户端使用 ft-auto 或 ft-free 发起对话，回到本页查看用量与费用。"
                    action={
                      <Button variant="ghost" size="sm" onClick={() => setPage('routing')}>
                        查看虚拟模型 <ArrowRight className="h-3 w-3" />
                      </Button>
                    }
                  />
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2">
                  <Button variant="primary" onClick={() => setPage('clients')}>
                    <Cable className="h-3.5 w-3.5" /> 立即接入客户端
                  </Button>
                  {range !== 'all' ? (
                    <Button variant="outline" onClick={() => setRange('all')}>
                      查看全部时间
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          </Card>

          <Card className="flex flex-col">
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Gauge className="h-4 w-4 text-accent" /> 本地网关
                </CardTitle>
                <p className="mt-0.5 text-[11.5px] text-muted">所有请求只经过本机回环地址，不会上传到第三方。</p>
              </div>
              <Badge variant={gatewayOnline ? 'ok' : 'bad'}>{gatewayOnline ? '运行中' : '未运行'}</Badge>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col gap-3">
              <div className="space-y-2 rounded-lg border border-line bg-slate-50 p-3 text-xs">
                <InfoRow label="OpenAI 兼容地址" value={`http://127.0.0.1:${gateway?.port ?? 18610}/v1`} />
                <InfoRow label="Anthropic 地址" value={`http://127.0.0.1:${gateway?.port ?? 18610}`} />
                <InfoRow label="当前模式" value={gateway?.mode === 'free' ? '免费模式（只用免费模型）' : '普通模式（按供应商顺序）'} />
              </div>
              <div className="space-y-2 text-xs leading-relaxed text-muted">
                <p className="flex items-start gap-1.5">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  免费模式额度耗尽或限流时自动切换下一个免费模型，全部不可用时返回 429，不会静默回退到付费模型。
                </p>
                <p className="flex items-start gap-1.5">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  还没有接入客户端时，可以先到「客户端配置」一键写入配置；也可以到「模型路由」预览虚拟模型会被路由到哪个上游。
                </p>
              </div>
              <div className="mt-auto flex flex-wrap gap-2 pt-1">
                <Button variant="secondary" size="sm" onClick={() => setPage('routing')}>
                  <Route className="h-3.5 w-3.5" /> 模型路由
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setPage('intel')}>
                  <Sparkles className="h-3.5 w-3.5" /> 发现免费额度
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      ) : (
        <>
          {/* 核心指标 */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <SummaryCard
              tint="blue"
              icon={<Layers className="h-4 w-4" />}
              label="总 Tokens"
              value={formatNumber(summary?.totalTokens)}
              sub={`输入 ${formatNumber(promptTokens)} · 输出 ${formatNumber(completionTokens)}`}
            >
              <div className="mt-3 flex h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div className="bg-blue-600" style={{ width: `${(promptShare * 100).toFixed(1)}%` }} />
                <div className="bg-violet-500" style={{ width: `${((1 - promptShare) * 100).toFixed(1)}%` }} />
              </div>
            </SummaryCard>
            <SummaryCard
              tint="emerald"
              icon={<Zap className="h-4 w-4" />}
              label="请求次数"
              value={formatNumber(summary?.totalRequests)}
              sub={`成功 ${formatNumber(summary?.successRequests)} · 失败 ${formatNumber(errorRequests)} · 成功率 ${(successRate * 100).toFixed(1)}%`}
            >
              <div className="mt-3 flex h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div className="bg-emerald-500" style={{ width: `${(successRate * 100).toFixed(1)}%` }} />
                <div className="bg-red-400" style={{ width: `${((1 - successRate) * 100).toFixed(1)}%` }} />
              </div>
            </SummaryCard>
            <SummaryCard
              tint="amber"
              icon={<CircleDollarSign className="h-4 w-4" />}
              label="估算费用"
              value={formatCostPair(summary?.costCny, summary?.costUsd, summary?.costOther)}
              sub={`免费模式 ${formatNumber(summary?.freeRequests)} 次 · 免费 Tokens ${formatNumber(summary?.freeTokens)}`}
            >
              <div className="mt-3 flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-emerald-500" style={{ width: `${(freeRatio * 100).toFixed(1)}%` }} />
                </div>
                <span className="text-[10px] font-medium text-slate-500">免费请求 {Math.round(freeRatio * 100)}%</span>
              </div>
            </SummaryCard>
            <SummaryCard
              tint="violet"
              icon={<TrendingUp className="h-4 w-4" />}
              label="平均每次请求"
              value={`${formatNumber(avgPerRequest)} tokens`}
              sub={`平均耗时 ${formatLatency(summary?.avgLatencyMs)} · 流式 ${formatNumber(summary?.streamRequests)} 次`}
            >
              <div className="mt-3 flex items-center gap-1.5 text-[10.5px] text-slate-500">
                <Clock3 className="h-3 w-3 text-slate-400" />
                统计范围：{RANGE_OPTIONS.find((r) => r.value === range)?.label ?? range}
                <span className="ml-auto font-mono text-slate-400">缓存命中率 {(cacheRate * 100).toFixed(1)}%</span>
              </div>
            </SummaryCard>
          </div>

          {/* Token 趋势 + 结构概览 */}
          <div className="grid gap-4 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader>
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Coins className="h-4 w-4 text-accent" /> Token 消耗趋势
                  </CardTitle>
                  <p className="mt-0.5 text-[11.5px] text-muted">
                    输入与输出 tokens 随时间变化 · 区间合计 {formatNumber(summary?.totalTokens)} tokens
                  </p>
                </div>
                <div className="hidden items-center gap-3 text-[11px] text-slate-500 sm:flex">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-sm bg-blue-600" /> 输入
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-sm bg-violet-600" /> 输出
                  </span>
                </div>
              </CardHeader>
              <CardContent>
                <ReactECharts option={tokenOption} style={{ height: 286 }} notMerge lazyUpdate opts={{ renderer: 'svg' }} />
              </CardContent>
            </Card>

            <Card className="flex flex-col">
              <CardHeader>
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Gauge className="h-4 w-4 text-accent" /> 用量结构
                  </CardTitle>
                  <p className="mt-0.5 text-[11.5px] text-muted">近 24 小时概况与当前区间的构成占比</p>
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-4">
                <div className="grid grid-cols-3 gap-2">
                  <MiniStat label="24h Tokens" value={formatNumber(last24?.totalTokens)} />
                  <MiniStat label="24h 请求" value={formatNumber(last24?.totalRequests)} />
                  <MiniStat label="24h 费用" value={formatCostPair(last24?.costCny, last24?.costUsd, last24?.costOther)} />
                </div>

                <div className="space-y-2.5 rounded-lg border border-line bg-slate-50/70 p-3">
                  <div className="flex items-center justify-between text-[11.5px] font-medium text-slate-700">
                    <span>Token 构成</span>
                    <span className="font-mono text-[10.5px] font-normal text-slate-400">缓存命中率 {(cacheRate * 100).toFixed(1)}%</span>
                  </div>
                  <CompositionRow label="输入 tokens" value={formatNumber(promptTokens)} share={promptShare} color="bg-blue-600" />
                  <CompositionRow label="输出 tokens" value={formatNumber(completionTokens)} share={1 - promptShare} color="bg-violet-500" />
                  <CompositionRow
                    label="缓存命中 tokens"
                    value={formatNumber(summary?.cachedTokens)}
                    share={Math.min(1, cacheRate)}
                    color="bg-sky-500"
                  />
                </div>

                <div className="space-y-2.5">
                  <div className="text-[11.5px] font-medium text-slate-700">路由模式分布</div>
                  {modeRows.map((m) => (
                    <div key={m.name}>
                      <div className="flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: m.color }} />
                          {m.name}
                        </span>
                        <span className="font-mono text-[10.5px] text-slate-500">
                          {formatNumber(m.requests)} 次 · {formatNumber(m.tokens)} tokens
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${Math.max(m.share > 0 ? 4 : 0, m.share * 100)}%`, backgroundColor: m.color }}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-auto flex flex-wrap gap-2 border-t border-line pt-3">
                  <Button variant="secondary" size="sm" onClick={() => setPage('routing')}>
                    <Route className="h-3.5 w-3.5" /> 路由设置
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setPage('clients')}>
                    <Cable className="h-3.5 w-3.5" /> 接入客户端
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* 费用趋势 + 请求分布 */}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <CircleDollarSign className="h-4 w-4 text-ok" /> 费用估算趋势
                  </CardTitle>
                  <p className="mt-0.5 text-[11.5px] text-muted">按模型登记单价 × 实际 tokens 估算（CNY 实线 / USD 虚线）</p>
                </div>
              </CardHeader>
              <CardContent>
                <ReactECharts option={costOption} style={{ height: 228 }} notMerge lazyUpdate opts={{ renderer: 'svg' }} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Timer className="h-4 w-4 text-accent" /> 请求次数分布
                  </CardTitle>
                  <p className="mt-0.5 text-[11.5px] text-muted">柱高为总请求数，深色部分为成功请求</p>
                </div>
              </CardHeader>
              <CardContent>
                <ReactECharts option={reqOption} style={{ height: 228 }} notMerge lazyUpdate opts={{ renderer: 'svg' }} />
              </CardContent>
            </Card>
          </div>

          {/* 维度拆解 */}
          <div className="grid gap-4 xl:grid-cols-3">
            <BreakdownTable title="按供应商" subtitle="Tokens 消耗与费用占比" rows={data?.byProvider ?? []} />
            <BreakdownTable title="按模型" subtitle="上游实际模型用量" rows={data?.byModel ?? []} />
            <BreakdownTable title="按路由模式" subtitle="免费 / 普通模式对比" rows={data?.byMode ?? []} />
          </div>

          {/* 最近记录 */}
          <Card>
            <CardHeader className="flex-wrap">
              <div>
                <CardTitle>最近请求记录</CardTitle>
                <p className="mt-0.5 text-[11.5px] text-muted">
                  当前时间范围 {RANGE_OPTIONS.find((r) => r.value === range)?.label}，最多展示最近 50 条
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
                  <input
                    value={recentQuery}
                    onChange={(e) => setRecentQuery(e.target.value)}
                    placeholder="搜索模型 / 供应商 / 错误码…"
                    className="h-8 w-[220px] rounded-lg border border-line2/80 bg-white pr-2.5 pl-7 text-xs text-fg outline-none transition placeholder:text-faint focus:border-accent focus:ring-2 focus:ring-accent/15"
                  />
                </div>
                <SegmentedControl value={recentStatus} options={STATUS_OPTIONS} onChange={setRecentStatus} />
              </div>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full min-w-[900px] text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] text-slate-500">
                    <tr>
                      <th className="px-3 py-2.5 font-medium">时间</th>
                      <th className="px-3 py-2.5 font-medium">请求模型 → 实际目标</th>
                      <th className="px-3 py-2.5 font-medium">模式</th>
                      <th className="px-3 py-2.5 text-right font-medium">输入 / 输出</th>
                      <th className="px-3 py-2.5 text-right font-medium">费用</th>
                      <th className="px-3 py-2.5 text-right font-medium">耗时</th>
                      <th className="px-3 py-2.5 text-right font-medium">状态</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredRecent.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-3 py-8 text-center text-xs text-muted">
                          没有匹配的请求记录
                        </td>
                      </tr>
                    ) : (
                      filteredRecent.map((r) => (
                        <tr key={r.id} className={cn('transition-colors', r.status === 'ok' ? 'hover:bg-slate-50' : 'bg-red-50/30 hover:bg-red-50/60')}>
                          <td className="px-3 py-2.5 whitespace-nowrap text-slate-500" title={formatDateTime(r.timestamp)}>
                            {formatRelativeTime(r.timestamp)}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <code className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10.5px] text-blue-700">{r.requestedModel}</code>
                              {r.canonicalModel !== r.requestedModel ? (
                                <span className="font-mono text-[10px] text-slate-400">→ {r.canonicalModel}</span>
                              ) : null}
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              {r.providerName} <span className="font-mono text-slate-400">/ {r.modelId}</span>
                              {r.attempts > 1 ? <span className="ml-1 text-amber-600">（切换 {r.attempts - 1} 次）</span> : null}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <Badge variant={r.mode === 'free' ? 'ok' : 'accent'}>{r.mode === 'free' ? '免费' : '普通'}</Badge>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-[11px] whitespace-nowrap">
                            <span className="text-blue-700">{formatNumber(r.promptTokens)}</span>
                            <span className="text-slate-300"> / </span>
                            <span className="text-violet-700">{formatNumber(r.completionTokens)}</span>
                            {r.estimated ? (
                              <span className="ml-1 text-[10px] text-amber-600" title="上游未返回 usage，由本地估算">
                                ≈
                              </span>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-[11px] whitespace-nowrap text-slate-700">
                            {r.cost != null ? formatMoney(r.cost, r.currency) : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-[11px] whitespace-nowrap text-slate-500">
                            {formatLatency(r.latencyMs)}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            {r.status === 'ok' ? (
                              <Badge variant="ok">成功</Badge>
                            ) : (
                              <Badge variant="bad" title={r.errorCode}>
                                {r.errorCode || '失败'}
                              </Badge>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      )}

      <Dialog
        open={clearOpen}
        onClose={() => setClearOpen(false)}
        width="max-w-md"
        title="清空用量记录"
        description="将删除本地数据库中的全部用量与费用记录，且无法恢复。供应商、模型路由配置和情报不受影响。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setClearOpen(false)}>
              取消
            </Button>
            <Button variant="danger" loading={clear.isPending} onClick={() => clear.mutate()}>
              <Eraser className="h-3.5 w-3.5" /> 确认清空
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-muted">建议在需要重新统计时清空，或导出数据库文件备份。</p>
      </Dialog>
    </div>
  );
}

type KpiTint = 'blue' | 'emerald' | 'amber' | 'violet';

const KPI_TINTS: Record<KpiTint, string> = {
  blue: 'bg-blue-50 text-blue-600',
  emerald: 'bg-emerald-50 text-emerald-600',
  amber: 'bg-amber-50 text-amber-600',
  violet: 'bg-violet-50 text-violet-600',
};

function SummaryCard({
  icon,
  label,
  value,
  sub,
  tint,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
  tint: KpiTint;
  children?: React.ReactNode;
}) {
  return (
    <Card className="px-4 py-3.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        <span className={cn('flex h-8 w-8 items-center justify-center rounded-lg', KPI_TINTS[tint])}>{icon}</span>
      </div>
      <div className="mt-1.5 truncate text-[22px] leading-tight font-bold tracking-tight text-slate-900" title={value}>
        {value}
      </div>
      <div className="mt-1 truncate text-[11px] text-slate-400" title={sub}>
        {sub}
      </div>
      {children}
    </Card>
  );
}

function StepCard({
  step,
  icon,
  title,
  desc,
  action,
}: {
  step: string;
  icon: React.ReactNode;
  title: string;
  desc: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex flex-col rounded-xl border border-line bg-slate-50/70 p-3.5">
      <div className="flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-600 text-[10px] font-semibold text-white">{step}</span>
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white text-blue-600 ring-1 ring-line">{icon}</span>
        <span className="text-[12.5px] font-semibold text-slate-800">{title}</span>
      </div>
      <p className="mt-2 flex-1 text-[11.5px] leading-relaxed text-slate-500">{desc}</p>
      <div className="mt-3">{action}</div>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10.5px] text-slate-400">{label}</div>
      <div className="mt-0.5 truncate font-mono text-[11px] text-slate-700" title={value}>
        {value}
      </div>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-line bg-slate-50/70 px-2.5 py-2">
      <div className="truncate text-[10px] text-slate-400">{label}</div>
      <div className="mt-0.5 truncate text-[15px] font-bold tracking-tight text-slate-900" title={value}>
        {value}
      </div>
    </div>
  );
}

function CompositionRow({ label, value, share, color }: { label: string; value: string; share: number; color: string }) {
  const pct = Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0));
  return (
    <div>
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-slate-600">{label}</span>
        <span className="font-mono text-[10.5px] text-slate-500">
          {value} <span className="text-slate-400">· {(pct * 100).toFixed(1)}%</span>
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200/70">
        <div className={cn('h-full rounded-full', color)} style={{ width: `${Math.max(pct > 0 ? 4 : 0, pct * 100)}%` }} />
      </div>
    </div>
  );
}

function BreakdownTable({
  title,
  subtitle,
  rows,
}: {
  title: string;
  subtitle?: string;
  rows: Array<{
    key: string;
    name: string;
    requests: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costCny: number;
    costUsd: number;
  }>;
}) {
  const maxTokens = Math.max(1, ...rows.map((r) => r.totalTokens));
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{title}</CardTitle>
          {subtitle ? <p className="mt-0.5 text-[11px] text-slate-400">{subtitle}</p> : null}
        </div>
        <Badge variant="muted">{rows.length} 项</Badge>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted">暂无数据</p>
        ) : (
          <div className="space-y-3">
            {rows.map((r, idx) => (
              <div key={r.key}>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-slate-100 text-[10px] font-semibold text-slate-500">
                      {idx + 1}
                    </span>
                    <span className="truncate font-medium text-slate-800" title={r.name}>
                      {r.name}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] font-medium text-slate-700">{formatNumber(r.totalTokens)} tokens</span>
                </div>
                <div className="mt-1.5 ml-7">
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-blue-600 to-blue-400"
                      style={{ width: `${Math.max(3, (r.totalTokens / maxTokens) * 100)}%` }}
                    />
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10.5px] text-slate-400">
                    <span>
                      {r.requests} 次 · 输入 {formatNumber(r.promptTokens)} / 输出 {formatNumber(r.completionTokens)}
                    </span>
                    <span className="font-mono text-slate-500">
                      {formatCostPair(r.costCny, r.costUsd) === '¥0' ? '免费' : formatCostPair(r.costCny, r.costUsd)}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
