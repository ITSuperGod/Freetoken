import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArrowRight,
  CalendarClock,
  Clock3,
  Flame,
  Gauge,
  Link2,
  ListFilter,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import type { IntelEvent, IntelProvider, Offer } from '@freetoken/core';
import { OFFER_KINDS } from '@freetoken/core';
import { api, queryKeys } from '@/lib/api';
import { formatClock, formatDateTime, formatRelativeTime } from '@/lib/format';
import {
  deadlineInfo,
  filterAndSortOffers,
  formatQuota,
  offerKindLabel,
  offerStatusInfo,
  providerDisplayName,
  type OfferFilterState,
  type OfferSort,
} from '@/lib/intel';
import { toast, useUiStore } from '@/stores/ui';
import { Badge, Button, Card, CardContent, EmptyState, Input, Select } from '@/components/ui';
import { AnalysisDialog } from './AnalysisDialog';
import { origins } from '@/lib/provider-models';
import { intelScore, offerOrigins } from '@/lib/intel';
import { OfferDetailDialog } from './intel/OfferDetailDialog';

export function IntelPage() {
  const qc = useQueryClient();
  const openClaimForOffer = useUiStore((s) => s.openClaimForOffer);
  const { data: state, isLoading } = useQuery({
    queryKey: queryKeys.intel,
    queryFn: () => api.intel.state(),
    staleTime: 10_000,
  });

  const [analyzeOpen, setAnalyzeOpen] = useState(false);
  const [detailOffer, setDetailOffer] = useState<Offer | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [filter, setFilter] = useState<OfferFilterState>({
    search: '',
    kind: '',
    provider: '',
    status: '',
    onlyPlayable: false,
    sort: 'recommended',
  });

  const snapshot = state?.snapshot ?? null;
  const providers: IntelProvider[] = snapshot?.providers ?? [];
  const offers: Offer[] = snapshot?.offers ?? [];
  const events: IntelEvent[] = state?.events ?? [];

  const offersFiltered = useMemo(() => filterAndSortOffers(offers, providers, filter), [offers, providers, filter]);

  const stats = useMemo(() => {
    const now = Date.now();
    const verified = offers.filter((o) => o.status === 'verified' || o.status === 'active').length;
    const expiringSoon = offers.filter((o) => {
      if (!o.ends_at) return false;
      const t = Date.parse(o.ends_at);
      return Number.isFinite(t) && t > now && t - now < 7 * 86_400_000;
    }).length;
    const freeModels = new Set(offers.flatMap((o) => o.free_models)).size;
    const playable = offers.filter((o) => o.claim_playbooks.length > 0).length;
    return { verified, expiringSoon, freeModels, playable };
  }, [offers]);

  const providerOptions = useMemo(() => {
    const slugs = new Set<string>();
    for (const o of offers) if (o.provider_slug) slugs.add(o.provider_slug);
    return [...slugs]
      .map((slug) => ({
        slug,
        name: providers.find((p) => p.slug === slug)?.name ?? slug,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [offers, providers]);

  const doSync = async () => {
    setSyncing(true);
    try {
      const next = await api.intel.syncNow(true);
      qc.setQueryData(queryKeys.intel, next);
      if (next.error) toast.warn('同步未完全成功', next.error);
      else toast.success('情报已更新', `当前 ${next.snapshot?.offers.length ?? 0} 个活动 · 快照 ${next.snapshot?.version ?? '—'}`);
    } catch (err) {
      toast.error('同步失败', err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const patchFilter = (patch: Partial<OfferFilterState>) => setFilter((f) => ({ ...f, ...patch }));

  const sourceLabel =
    state?.source === 'remote' ? '远端同步' : state?.source === 'bundled' ? '内置初始数据' : state?.source === 'cache' ? '本地缓存' : '未知来源';

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-16 animate-pulse rounded-xl bg-panel" />
        <div className="grid grid-cols-4 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-panel" />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-44 animate-pulse rounded-xl bg-panel" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* 顶部栏 */}
      <div data-tour="intel-top" className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-fg">情报中心</h1>
            {state?.syncing ? (
              <Badge variant="accent">
                <RefreshCw className="h-3 w-3 animate-spin" /> 同步中
              </Badge>
            ) : state?.error ? (
              <Badge variant="warn" title={state.error}>
                <WifiOff className="h-3 w-3" /> 离线模式
              </Badge>
            ) : (
              <Badge variant="ok">
                <span className="live-dot h-1.5 w-1.5 rounded-full bg-ok" /> 已连接
              </Badge>
            )}
            <Badge variant="outline">{sourceLabel}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted">
            自动发现各平台免费 Token 活动与免费模型；点击卡片查看原文证据和领取攻略，一键进入登录领取。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => setAnalyzeOpen(true)}>
            <Link2 className="h-3.5 w-3.5" /> 分析链接
          </Button>
          <Button variant="primary" loading={syncing || state?.syncing} onClick={() => void doSync()}>
            <RefreshCw className="h-3.5 w-3.5" /> 立即同步
          </Button>
        </div>
      </div>

      {state?.error ? (
        <div className="flex items-start gap-2.5 rounded-xl border border-warn/30 bg-warn/8 px-4 py-3 text-xs leading-relaxed text-warn">
          <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div>
            <span className="font-medium">未连接到情报后端，当前使用本地缓存/内置数据。</span>
            <span className="ml-1 text-warn/80">{state.error}</span>
            <span className="ml-1 text-faint">（本地网关与已有情报仍可正常使用）</span>
          </div>
        </div>
      ) : null}

      {/* 统计卡片 */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          icon={<Flame className="h-4 w-4 text-accent" />}
          label="有效活动"
          value={stats.verified}
          sub={`共收录 ${offers.length} 条`}
        />
        <StatCard
          icon={<Sparkles className="h-4 w-4 text-ok" />}
          label="免费模型"
          value={stats.freeModels}
          sub={`${stats.playable} 个活动带自动领取攻略`}
        />
        <StatCard
          icon={<CalendarClock className="h-4 w-4 text-warn" />}
          label="7 天内截止"
          value={stats.expiringSoon}
          sub="抓紧领取，过期不候"
        />
        <StatCard
          icon={<Server className="h-4 w-4 text-accent2" />}
          label="已收录平台"
          value={providers.length}
          sub={`最后同步 ${state?.lastSyncAt ? formatRelativeTime(state.lastSyncAt) : '尚未同步'}`}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-3">
          {/* 筛选栏 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
              <Input
                value={filter.search}
                onChange={(e) => patchFilter({ search: e.target.value })}
                placeholder="搜索活动、平台、免费模型…"
                className="pl-8"
              />
            </div>
            <Select value={filter.kind} onChange={(e) => patchFilter({ kind: e.target.value })} className="w-[132px]">
              <option value="">全部类型</option>
              {OFFER_KINDS.map((k) => (
                <option key={k} value={k}>
                  {offerKindLabel(k)}
                </option>
              ))}
            </Select>
            <Select aria-label="模型归属" value={filter.origin ?? ''} onChange={e => patchFilter({ origin: e.target.value })} className="w-[120px]">
              <option value="">全部归属</option>{origins.map(o => <option key={o}>{o}</option>)}
            </Select>
            <Select value={filter.provider} onChange={(e) => patchFilter({ provider: e.target.value })} className="w-[150px]">
              <option value="">全部平台</option>
              {providerOptions.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Select value={filter.status} onChange={(e) => patchFilter({ status: e.target.value })} className="w-[124px]">
              <option value="">全部状态</option>
              <option value="verified">已验证</option>
              <option value="reported">有不可用反馈</option>
              <option value="stale">待复核/已过期</option>
            </Select>
            <Select value={filter.sort} onChange={(e) => patchFilter({ sort: e.target.value as OfferSort })} className="w-[132px]">
              <option value="recommended">推荐排序</option>
              <option value="score">情报评分 ↓</option>
              <option value="verified">最近验证</option>
              <option value="deadline">截止时间</option>
              <option value="confidence">置信度</option>
            </Select>
            <button
              type="button"
              onClick={() => patchFilter({ onlyPlayable: !filter.onlyPlayable })}
              className={[
                'inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors',
                filter.onlyPlayable
                  ? 'border-accent/50 bg-accent/12 text-accent'
                  : 'border-line bg-slate-50 text-muted hover:text-fg',
              ].join(' ')}
              title="只显示带自动领取攻略或来源链接的活动"
            >
              <ListFilter className="h-3.5 w-3.5" /> 可领取
            </button>
          </div>

          {/* 活动列表 */}
          {offersFiltered.length === 0 ? (
            <EmptyState
              icon={<Gauge className="h-8 w-8" />}
              title={offers.length === 0 ? '暂无已审核的免费额度活动' : '没有符合筛选条件的活动'}
              description={
                offers.length === 0
                  ? '后端会定时用 DeepSeek Search 自动发现并提取活动；你也可以点击「分析链接」手动提交一条活动页面，审核通过后即出现在这里。'
                  : '试试清空搜索关键字或切换筛选条件。'
              }
              action={
                offers.length === 0 ? (
                  <div className="flex gap-2">
                    <Button variant="primary" onClick={() => setAnalyzeOpen(true)}>
                      <Link2 className="h-3.5 w-3.5" /> 分析活动链接
                    </Button>
                    <Button variant="secondary" onClick={() => void doSync()}>
                      <RefreshCw className="h-3.5 w-3.5" /> 同步后端情报
                    </Button>
                  </div>
                ) : undefined
              }
            />
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {offersFiltered.map((offer) => (
                <OfferCard
                  key={offer.id}
                  offer={offer}
                  providers={providers}
                  onDetail={() => setDetailOffer(offer)}
                  onClaim={() => openClaimForOffer(offer.id, { autoStart: true })}
                />
              ))}
            </div>
          )}
        </div>

        {/* 右侧：最近动态 */}
        <aside className="min-w-0 space-y-3">
          <Card>
            <div className="flex items-center justify-between px-4 pt-4 pb-2">
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-fg">
                <Activity className="h-3.5 w-3.5 text-accent" /> 最近动态
              </h3>
              <span className="text-[11px] text-faint">{events.length} 条</span>
            </div>
            <CardContent className="max-h-[540px] overflow-y-auto pr-3">
              {events.length === 0 ? (
                <p className="py-6 text-center text-xs leading-relaxed text-muted">
                  暂无增量动态。后端审核通过新活动或用户上报失效时会出现在这里。
                </p>
              ) : (
                <ol className="relative space-y-3 border-l border-line/80 pl-3.5">
                  {events.map((ev) => (
                    <EventItem key={ev.id} event={ev} />
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>

          <Card>
            <div className="px-4 pt-4 pb-1.5">
              <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-fg">
                <ShieldCheck className="h-3.5 w-3.5 text-ok" /> 情报说明
              </h3>
            </div>
            <CardContent className="space-y-2 text-[11.5px] leading-relaxed text-muted">
              <p>· 每条活动都附带逐字校验的原文证据，审核通过后才会进入快照；过期或多次被上报失效的活动会自动标记「待复核」。</p>
              <p>· 领取流程不会绕过验证码或风控：遇到登录、短信/邮箱验证、人机验证时会暂停并提示你在内嵌浏览器中手动完成。</p>
              <p>
                · 快照版本：<code className="break-all font-mono text-faint">{snapshot?.version ?? '—'}</code>
              </p>
              <p>
                · 生成时间：<span className="text-faint">{snapshot?.generated_at ? formatDateTime(snapshot.generated_at) : '—'}</span>
              </p>
            </CardContent>
          </Card>
        </aside>
      </div>

      <AnalysisDialog open={analyzeOpen} onClose={() => setAnalyzeOpen(false)} />
      <OfferDetailDialog
        offer={detailOffer ? offers.find(o => o.id === detailOffer.id) ?? detailOffer : null}
        providers={providers}
        onClose={() => setDetailOffer(null)}
        onClaim={(offer) => {
          setDetailOffer(null);
          openClaimForOffer(offer.id, { autoStart: true });
        }}
      />
    </div>
  );
}

function StatCard({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: number | string; sub: string }) {
  return (
    <Card className="px-4 py-3.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted">{label}</span>
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-panel2">{icon}</span>
      </div>
      <div className="mt-1.5 text-2xl font-bold tracking-tight text-fg">{value}</div>
      <div className="mt-0.5 text-[11px] text-faint">{sub}</div>
    </Card>
  );
}

function OfferCard({
  offer,
  providers,
  onDetail,
  onClaim,
}: {
  offer: Offer;
  providers: IntelProvider[];
  onDetail: () => void;
  onClaim: () => void;
}) {
  const statusInfo = offerStatusInfo(offer.status);
  const deadline = deadlineInfo(offer.ends_at);
  const providerName = providerDisplayName(offer, providers);
  const playbook = offer.claim_playbooks[0] ?? null;
  const dimmed = offer.status === 'expired' || offer.status === 'archived';
  const rating = intelScore(offer);

  return (
    <Card
      className={[
        'group flex flex-col overflow-hidden transition-all hover:border-line2 hover:shadow-[0_16px_40px_-20px_rgba(56,189,248,0.35)]',
        dimmed ? 'opacity-65' : '',
      ].join(' ')}
    >
      <div className="flex-1 cursor-pointer px-4 pt-4 pb-3" onClick={onDetail}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={statusInfo.variant}>{statusInfo.label}</Badge>
              <Badge variant="outline">{offerKindLabel(offer.kind)}</Badge>
              <Badge variant="accent" title={rating.explanation}>情报 {rating.score} 分</Badge>
              {offerOrigins(offer).map(o => <Badge key={o} variant="outline">{o}</Badge>)}
              {offer.feedback?.failed ? <Badge variant="warn">30 天内 {offer.feedback.failed} 次不可用</Badge> : null}
              {offer.feedback?.ratings ? <Badge variant="muted">★ {offer.feedback.stars} · {offer.feedback.ratings} 评</Badge> : null}
              {deadline ? (
                <Badge variant={deadline.expired ? 'muted' : deadline.urgent ? 'bad' : 'warn'}>
                  <CalendarClock className="h-3 w-3" /> {deadline.text}
                </Badge>
              ) : null}
            </div>
            <h3 className="mt-2 text-[14.5px] leading-snug font-semibold tracking-tight text-fg group-hover:text-accent">
              {offer.title}
            </h3>
            <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-muted">
              <span className="font-medium text-fg/80">{providerName}</span>
              {offer.last_verified_at ? (
                <>
                  <span className="text-faint">·</span>
                  <span className="inline-flex items-center gap-1 text-faint">
                    <Clock3 className="h-3 w-3" /> {formatRelativeTime(offer.last_verified_at)}验证
                  </span>
                </>
              ) : null}
            </div>
          </div>
          <div className="shrink-0 rounded-lg border border-accent/25 bg-accent/8 px-2.5 py-1.5 text-right">
            <div className="text-[10px] text-faint">免费额度</div>
            <div className="mt-0.5 max-w-[130px] text-[11.5px] leading-tight font-semibold text-accent">{formatQuota(offer)}</div>
          </div>
        </div>

        {offer.summary ? <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-muted">{offer.summary}</p> : null}

        {offer.free_models.length > 0 ? (
          <div className="mt-2.5 flex flex-wrap gap-1">
            {offer.free_models.slice(0, 5).map((m) => (
              <code key={m} className="rounded border border-line bg-slate-50 px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                {m}
              </code>
            ))}
            {offer.free_models.length > 5 ? (
              <span className="px-1 py-0.5 text-[10.5px] text-faint">+{offer.free_models.length - 5}</span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-line bg-slate-50 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2 text-[11px] text-faint">
          {offer.evidence.length > 0 ? (
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="h-3 w-3 text-ok/80" /> {offer.evidence.length} 条证据
            </span>
          ) : null}
          {playbook ? <span className="truncate">攻略：{playbook.platform || '浏览器引导'}</span> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button variant="ghost" size="sm" onClick={onDetail}>
            详情
          </Button>
          <Button variant="primary" size="sm" onClick={onClaim}>
            去领取 <ArrowRight className="h-3 w-3" />
          </Button>
        </div>
      </div>
    </Card>
  );
}

const EVENT_ICON: Record<string, { icon: React.ReactNode; color: string }> = {
  offer_approved: { icon: <Sparkles className="h-3 w-3" />, color: 'text-ok border-ok/40 bg-ok/15' },
  offer_created: { icon: <Sparkles className="h-3 w-3" />, color: 'text-ok border-ok/40 bg-ok/15' },
  offer_updated: { icon: <RefreshCw className="h-3 w-3" />, color: 'text-accent border-accent/40 bg-accent/15' },
  offer_flagged: { icon: <Clock3 className="h-3 w-3" />, color: 'text-warn border-warn/40 bg-warn/15' },
};

function EventItem({ event }: { event: IntelEvent }) {
  const conf = EVENT_ICON[event.type] ?? {
    icon: <Activity className="h-3 w-3" />,
    color: 'text-muted border-line2 bg-panel2',
  };
  return (
    <li className="relative">
      <span className={`absolute top-0.5 -left-[23px] flex h-[18px] w-[18px] items-center justify-center rounded-full border ${conf.color}`}>
        {conf.icon}
      </span>
      <div className="text-[12px] leading-snug font-medium text-fg">{event.title}</div>
      <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-faint">
        <span>{formatDateTime(event.created_at)}</span>
        {event.created_at ? <span>· {formatClock(Date.parse(event.created_at))}</span> : null}
      </div>
    </li>
  );
}
