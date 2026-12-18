import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import ReactECharts from 'echarts-for-react';
import type { EChartsOption } from 'echarts';
import {
  BarChart3,
  CircleDollarSign,
  Coins,
  Eraser,
  Gauge,
  Layers,
  RefreshCw,
  TrendingUp,
  Zap,
} from 'lucide-react';
import type { UsageRange } from '@shared/api';
import { api, queryKeys } from '@/lib/api';
import { formatDateTime, formatMoney, formatNumber, formatRelativeTime } from '@/lib/format';
import { toast } from '@/stores/ui';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  EmptyState,
  SegmentedControl,
} from '@/components/ui';
import { cn } from '@/lib/utils';

const RANGE_OPTIONS: Array<{ value: UsageRange; label: string }> = [
  { value: '24h', label: '最近 24 小时' },
  { value: '7d', label: '最近 7 天' },
  { value: '30d', label: '最近 30 天' },
  { value: 'all', label: '全部' },
];

const AXIS_STYLE = {
  axisLine: { lineStyle: { color: '#22314f' } },
  axisTick: { show: false },
  axisLabel: { color: '#7f8fad', fontSize: 10.5 },
  splitLine: { lineStyle: { color: 'rgba(34,49,79,0.55)', type: 'dashed' as const } },
};

const TOOLTIP_STYLE = {
  backgroundColor: 'rgba(10,16,30,0.96)',
  borderColor: '#2b3b60',
  borderWidth: 1,
  textStyle: { color: '#e8eef8', fontSize: 11.5 },
  extraCssText: 'border-radius:10px;box-shadow:0 16px 40px -12px rgba(0,0,0,.85);',
};

export function StatsPage() {
  const qc = useQueryClient();
  const [range, setRange] = useState<UsageRange>('7d');
  const [clearOpen, setClearOpen] = useState(false);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: queryKeys.usage(range),
    queryFn: () => api.usage.query(range),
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
  const hasData = (data?.summary.totalRequests ?? 0) > 0;

  const tokenOption: EChartsOption = useMemo(
    () => ({
      animationDuration: 350,
      grid: { left: 48, right: 18, top: 30, bottom: 26 },
      tooltip: {
        trigger: 'axis',
        ...TOOLTIP_STYLE,
        axisPointer: { type: 'line', lineStyle: { color: '#38bdf8', opacity: 0.35 } },
        valueFormatter: (v) => formatNumber(Number(v)),
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 10,
        itemHeight: 10,
        icon: 'roundRect',
        textStyle: { color: '#8a99b5', fontSize: 11 },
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
          lineStyle: { width: 2, color: '#38bdf8' },
          itemStyle: { color: '#38bdf8' },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(56,189,248,0.28)' },
                { offset: 1, color: 'rgba(56,189,248,0.01)' },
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
          lineStyle: { width: 2, color: '#8b5cf6' },
          itemStyle: { color: '#8b5cf6' },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(139,92,246,0.22)' },
                { offset: 1, color: 'rgba(139,92,246,0.01)' },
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
      grid: { left: 54, right: 18, top: 30, bottom: 26 },
      tooltip: {
        trigger: 'axis',
        ...TOOLTIP_STYLE,
        axisPointer: { type: 'line', lineStyle: { color: '#34d399', opacity: 0.35 } },
        valueFormatter: (v) => formatMoney(Number(v), 'CNY'),
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 10,
        itemHeight: 10,
        icon: 'roundRect',
        textStyle: { color: '#8a99b5', fontSize: 11 },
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
          lineStyle: { width: 2, color: '#34d399' },
          itemStyle: { color: '#34d399' },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(52,211,153,0.25)' },
                { offset: 1, color: 'rgba(52,211,153,0.01)' },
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
          lineStyle: { width: 2, color: '#fbbf24', type: 'dashed' },
          itemStyle: { color: '#fbbf24' },
        },
      ],
    }),
    [buckets, labels],
  );

  const reqOption: EChartsOption = useMemo(
    () => ({
      animationDuration: 350,
      grid: { left: 38, right: 12, top: 12, bottom: 22 },
      tooltip: { trigger: 'axis', ...TOOLTIP_STYLE },
      xAxis: { type: 'category', data: labels, ...AXIS_STYLE, axisLabel: { ...AXIS_STYLE.axisLabel, interval: Math.max(0, Math.floor(labels.length / 6) - 1) } },
      yAxis: { type: 'value', ...AXIS_STYLE, minInterval: 1 },
      series: [
        {
          name: '请求数',
          type: 'bar',
          barMaxWidth: 18,
          data: buckets.map((b) => b.requests),
          itemStyle: { color: 'rgba(56,189,248,0.55)', borderRadius: [4, 4, 0, 0] },
        },
        {
          name: '成功数',
          type: 'bar',
          barMaxWidth: 18,
          barGap: '-100%',
          z: 2,
          data: buckets.map((b) => b.successes),
          itemStyle: { color: '#38bdf8', borderRadius: [4, 4, 0, 0] },
        },
      ],
    }),
    [buckets, labels],
  );

  const summary = data?.summary;
  const successRate = summary && summary.totalRequests > 0 ? summary.successRequests / summary.totalRequests : 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-fg">用量统计</h1>
          <p className="mt-1 text-xs text-muted">
            统计经由本地网关的全部请求（无论来自 OpenCode、Claude Code 还是 Codex）。费用按供应商模型单价估算；免费模型费用为 0。tokens 为带金额或总量的估算值，单位以计价货币展示。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <SegmentedControl value={range} options={RANGE_OPTIONS} onChange={setRange} />
          <Button variant="ghost" size="icon" title="刷新" onClick={() => void refetch()}>
            <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
          </Button>
          <Button variant="danger" size="sm" onClick={() => setClearOpen(true)} disabled={!hasData}>
            <Eraser className="h-3.5 w-3.5" /> 清空
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <div className="grid grid-cols-4 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-24 animate-pulse rounded-xl bg-panel" />
            ))}
          </div>
          <div className="h-72 animate-pulse rounded-xl bg-panel" />
        </div>
      ) : !hasData ? (
        <EmptyState
          icon={<BarChart3 className="h-8 w-8" />}
          title="该时间范围内还没有请求记录"
          description="在「客户端配置」页把 OpenCode / Claude Code / Codex 接入本地网关后，发起对话就会自动记录每次请求的 token 用量、费用与路由耗时，并在这里以折线图展示。"
          action={
            <Button variant="secondary" onClick={() => setRange('all')}>
              查看全部时间
            </Button>
          }
        />
      ) : (
        <>
          {/* 汇总卡片 */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <SummaryCard
              icon={<Layers className="h-4 w-4 text-accent" />}
              label="总 Tokens"
              value={formatNumber(summary?.totalTokens)}
              sub={`输入 ${formatNumber(summary?.promptTokens)} · 输出 ${formatNumber(summary?.completionTokens)}`}
            />
            <SummaryCard
              icon={<Zap className="h-4 w-4 text-accent2" />}
              label="请求次数"
              value={formatNumber(summary?.totalRequests)}
              sub={`成功 ${formatNumber(summary?.successRequests)} · 成功率 ${(successRate * 100).toFixed(1)}%`}
            />
            <SummaryCard
              icon={<CircleDollarSign className="h-4 w-4 text-ok" />}
              label="估算费用"
              value={[
                summary && summary.costCny > 0 ? formatMoney(summary.costCny, 'CNY') : '',
                summary && summary.costUsd > 0 ? formatMoney(summary.costUsd, 'USD') : '',
              ]
                .filter(Boolean)
                .join(' + ') || '¥0'}
              sub={`缓存命中 tokens ${formatNumber(summary?.cachedTokens)}`}
            />
            <SummaryCard
              icon={<TrendingUp className="h-4 w-4 text-warn" />}
              label="平均每次请求"
              value={`${formatNumber(summary && summary.totalRequests > 0 ? Math.round(summary.totalTokens / summary.totalRequests) : 0)} tokens`}
              sub={`统计范围：${RANGE_OPTIONS.find((r) => r.value === range)?.label ?? range}`}
            />
          </div>

          {/* 折线图 */}
          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader>
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Coins className="h-4 w-4 text-accent" /> Token 消耗趋势
                  </CardTitle>
                  <p className="mt-0.5 text-[11.5px] text-muted">输入与输出 tokens 随时间变化</p>
                </div>
              </CardHeader>
              <CardContent>
                <ReactECharts option={tokenOption} style={{ height: 260 }} notMerge lazyUpdate opts={{ renderer: 'svg' }} />
              </CardContent>
            </Card>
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
                <ReactECharts option={costOption} style={{ height: 260 }} notMerge lazyUpdate opts={{ renderer: 'svg' }} />
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Gauge className="h-4 w-4 text-accent" /> 请求次数分布
                </CardTitle>
                <p className="mt-0.5 text-[11.5px] text-muted">柱高为总请求数，高亮部分为成功请求</p>
              </div>
            </CardHeader>
            <CardContent>
              <ReactECharts option={reqOption} style={{ height: 160 }} notMerge lazyUpdate opts={{ renderer: 'svg' }} />
            </CardContent>
          </Card>

          {/* 维度拆解 */}
          <div className="grid gap-4 xl:grid-cols-3">
            <BreakdownTable title="按供应商" rows={data?.byProvider ?? []} />
            <BreakdownTable title="按模型" rows={data?.byModel ?? []} />
            <BreakdownTable title="按路由模式" rows={data?.byMode ?? []} />
          </div>

          {/* 最近记录 */}
          <Card>
            <CardHeader>
              <div>
                <CardTitle>最近请求记录</CardTitle>
                <p className="mt-0.5 text-[11.5px] text-muted">最多展示最近 50 条（当前时间范围 {RANGE_OPTIONS.find((r) => r.value === range)?.label}）</p>
              </div>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full min-w-[860px] text-left text-xs">
                  <thead className="bg-[#0a1120] text-[11px] text-muted">
                    <tr>
                      <th className="px-3 py-2 font-medium">时间</th>
                      <th className="px-3 py-2 font-medium">请求模型 → 实际目标</th>
                      <th className="px-3 py-2 font-medium">模式</th>
                      <th className="px-3 py-2 text-right font-medium">输入 / 输出</th>
                      <th className="px-3 py-2 text-right font-medium">费用</th>
                      <th className="px-3 py-2 text-right font-medium">耗时</th>
                      <th className="px-3 py-2 text-right font-medium">状态</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/60">
                    {(data?.recent ?? []).map((r) => (
                      <tr key={r.id} className="hover:bg-panel2/40">
                        <td className="px-3 py-2 whitespace-nowrap text-muted" title={formatDateTime(r.timestamp)}>
                          {formatRelativeTime(r.timestamp)}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <code className="rounded bg-panel2 px-1.5 py-0.5 font-mono text-[10.5px] text-accent">{r.requestedModel}</code>
                            {r.canonicalModel !== r.requestedModel ? (
                              <span className="font-mono text-[10px] text-faint">→ {r.canonicalModel}</span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 text-[11px] text-muted">
                            {r.providerName} <span className="font-mono text-faint">/ {r.modelId}</span>
                            {r.attempts > 1 ? <span className="ml-1 text-warn">（切换 {r.attempts - 1} 次）</span> : null}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <Badge variant={r.mode === 'free' ? 'ok' : 'accent'}>{r.mode === 'free' ? '免费' : '普通'}</Badge>
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[11px] whitespace-nowrap">
                          <span className="text-accent">{formatNumber(r.promptTokens)}</span>
                          <span className="text-faint"> / </span>
                          <span className="text-[#c4b5fd]">{formatNumber(r.completionTokens)}</span>
                          {r.estimated ? <span className="ml-1 text-[10px] text-warn" title="上游未返回 usage，由本地估算">≈</span> : null}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[11px] whitespace-nowrap">
                          {r.cost != null ? formatMoney(r.cost, r.currency) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[11px] whitespace-nowrap text-muted">
                          {r.latencyMs >= 1000 ? `${(r.latencyMs / 1000).toFixed(2)}s` : `${r.latencyMs}ms`}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {r.status === 'ok' ? (
                            <Badge variant="ok">成功</Badge>
                          ) : (
                            <Badge variant="bad" title={r.errorCode}>
                              {r.errorCode || '失败'}
                            </Badge>
                          )}
                        </td>
                      </tr>
                    ))}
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

function SummaryCard({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: string; sub: string }) {
  return (
    <Card className="px-4 py-3.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted">{label}</span>
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-panel2">{icon}</span>
      </div>
      <div className="mt-1.5 truncate text-[21px] font-bold tracking-tight text-fg" title={value}>
        {value}
      </div>
      <div className="mt-0.5 truncate text-[11px] text-faint">{sub}</div>
    </Card>
  );
}

function BreakdownTable({
  title,
  rows,
}: {
  title: string;
  rows: Array<{ key: string; name: string; requests: number; totalTokens: number; costCny: number; costUsd: number }>;
}) {
  const maxTokens = Math.max(1, ...rows.map((r) => r.totalTokens));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted">暂无数据</p>
        ) : (
          <div className="space-y-2.5">
            {rows.map((r) => (
              <div key={r.key}>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate font-medium text-fg" title={r.name}>
                    {r.name}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-muted">
                    {formatNumber(r.totalTokens)} tokens · {r.requests} 次
                  </span>
                </div>
                <div className="mt-1 h-1 overflow-hidden rounded-full bg-panel2">
                  <div className="h-full rounded-full bg-gradient-to-r from-accent to-accent2" style={{ width: `${(r.totalTokens / maxTokens) * 100}%` }} />
                </div>
                <div className="mt-0.5 text-right font-mono text-[10.5px] text-faint">
                  {[
                    r.costCny > 0 ? formatMoney(r.costCny, 'CNY') : '',
                    r.costUsd > 0 ? formatMoney(r.costUsd, 'USD') : '',
                  ]
                    .filter(Boolean)
                    .join(' + ') || '免费'}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
