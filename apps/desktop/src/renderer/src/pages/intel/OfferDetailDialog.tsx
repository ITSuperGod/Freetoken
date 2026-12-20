import { CalendarClock, ExternalLink, FileText, Globe, KeyRound, ListChecks, ShieldCheck, Sparkles } from 'lucide-react';
import type { IntelProvider, Offer } from '@freetoken/core';
import { useUiStore } from '@/stores/ui';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import {
  deadlineInfo,
  eligibilityLabel,
  eligibilityValueLabel,
  findProvider,
  formatQuota,
  offerKindLabel,
  offerStatusInfo,
  playbookKindLabel,
  providerDisplayName,
  stepActionLabel,
} from '@/lib/intel';
import { Badge, Button, Dialog, Select } from '@/components/ui';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, queryKeys } from '@/lib/api';
import { intelScore, offerOrigins } from '@/lib/intel';
import { modelOrigin } from '@/lib/provider-models';

export function OfferDetailDialog({
  offer,
  providers,
  onClose,
  onClaim,
}: {
  offer: Offer | null;
  providers: IntelProvider[];
  onClose: () => void;
  onClaim: (offer: Offer) => void;
}) {
  if (!offer) return null;
  const provider = findProvider(offer, providers);
  const statusInfo = offerStatusInfo(offer.status);
  const deadline = deadlineInfo(offer.ends_at);
  const defaultStart = offer.source_url ?? provider?.console_url ?? provider?.website ?? '';
  const openInternal = (url: string) => {
    useUiStore.getState().openUrlInClaim(url, {
      offerId: offer.id,
      providerSlug: offer.provider_slug ?? provider?.slug,
      title: offer.title,
    });
    onClose();
  };

  const eligibilityEntries = Object.entries(offer.eligibility ?? {});
  const rateLimitEntries = Object.entries(offer.rate_limits ?? {});

  return (
    <Dialog
      open={true}
      onClose={onClose}
      width="max-w-3xl"
      title={
        <span className="flex flex-wrap items-center gap-2">
          {offer.title}
          <Badge variant={statusInfo.variant}>{statusInfo.label}</Badge>
        </span>
      }
      description={`${providerDisplayName(offer, providers)} · ${offerKindLabel(offer.kind)}`}
      footer={
        <>
          {offer.source_url ? (
            <Button variant="ghost" onClick={() => openInternal(offer.source_url!)}>
              <ExternalLink className="h-3.5 w-3.5" /> 查看来源页面
            </Button>
          ) : null}
          {provider?.website ? (
            <Button variant="ghost" onClick={() => openInternal(provider.website!)}>
              <Globe className="h-3.5 w-3.5" /> 平台官网
            </Button>
          ) : null}
          <Button variant="primary" onClick={() => onClaim(offer)}>
            <KeyRound className="h-3.5 w-3.5" /> 一键开始领取
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Feedback key={offer.id} offer={offer} />
        {offer.summary ? <p className="text-[13px] leading-relaxed text-fg/90">{offer.summary}</p> : null}

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          <Fact label="免费额度" value={formatQuota(offer)} highlight />
          <Fact label="活动类型" value={offerKindLabel(offer.kind)} />
          <Fact
            label="截止时间"
            value={
              offer.ends_at
                ? `${offer.ends_at}${deadline ? `（${deadline.text}）` : ''}`
                : '长期有效 / 未注明'
            }
            tone={deadline?.expired ? 'bad' : deadline?.urgent ? 'warn' : undefined}
          />
          <Fact label="置信度" value={offer.confidence !== null ? `${Math.round((offer.confidence ?? 0) * 100)}%` : '—'} />
          <Fact label="最近验证" value={offer.last_verified_at ? formatRelativeTime(offer.last_verified_at) : '未记录'} />
          <Fact label="平台标识" value={offer.provider_slug ?? '—'} mono />
        </div>

        {offer.api_base_url ? (
          <div className="rounded-lg border border-line bg-slate-50 px-3 py-2.5">
            <div className="mb-1 text-[11px] font-medium text-muted">API Base URL（可在「供应商」中一键使用）</div>
            <div className="flex items-center justify-between gap-2">
              <code className="truncate font-mono text-xs text-accent">{offer.api_base_url}</code>
              {offer.protocol ? <Badge variant="outline">{offer.protocol}</Badge> : null}
            </div>
          </div>
        ) : null}

        {offer.free_models.length > 0 ? (
          <section>
            <SectionTitle icon={<Sparkles className="h-3.5 w-3.5" />}>免费模型（{offer.free_models.length}）</SectionTitle>
            <div className="flex flex-wrap gap-1.5">
              {offer.free_models.map((m) => (
                <code key={m} className="rounded-md border border-accent/25 bg-accent/8 px-2 py-1 font-mono text-[11.5px] text-accent">
                  {m} · {modelOrigin(m)}
                </code>
              ))}
            </div>
          </section>
        ) : null}

        {eligibilityEntries.length > 0 || rateLimitEntries.length > 0 ? (
          <div className="grid gap-4 sm:grid-cols-2">
            {eligibilityEntries.length > 0 ? (
              <section>
                <SectionTitle icon={<ShieldCheck className="h-3.5 w-3.5" />}>领取条件</SectionTitle>
                <KeyValueList entries={eligibilityEntries} keyLabel={eligibilityLabel} valueLabel={eligibilityValueLabel} />
              </section>
            ) : null}
            {rateLimitEntries.length > 0 ? (
              <section>
                <SectionTitle icon={<CalendarClock className="h-3.5 w-3.5" />}>速率 / 使用限制</SectionTitle>
                <KeyValueList entries={rateLimitEntries} keyLabel={(k) => k} valueLabel={eligibilityValueLabel} />
              </section>
            ) : null}
          </div>
        ) : null}

        <section>
          <SectionTitle icon={<FileText className="h-3.5 w-3.5" />}>原文证据（{offer.evidence.length}）</SectionTitle>
          {offer.evidence.length === 0 ? (
            <p className="text-xs text-muted">该活动暂无逐字证据摘录，领取前请以平台官网说明为准。</p>
          ) : (
            <div className="space-y-2">
              {offer.evidence.map((ev, i) => (
                <blockquote key={`${ev.url}-${i}`} className="rounded-lg border border-line bg-slate-50 px-3 py-2.5">
                  <p className="text-xs leading-relaxed text-fg/85">“{ev.quote}”</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-faint">
                    {ev.url ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-accent/80 hover:text-accent hover:underline"
                        onClick={() => openInternal(ev.url)}
                      >
                        <ExternalLink className="h-3 w-3" /> {ev.url}
                      </button>
                    ) : null}
                    {ev.fetched_at ? <span>抓取于 {formatDateTime(ev.fetched_at)}</span> : null}
                  </div>
                </blockquote>
              ))}
            </div>
          )}
        </section>

        <section>
          <SectionTitle icon={<ListChecks className="h-3.5 w-3.5" />}>领取攻略（{offer.claim_playbooks.length}）</SectionTitle>
          {offer.claim_playbooks.length === 0 ? (
            <p className="text-xs leading-relaxed text-muted">
              暂无结构化领取攻略。可以点击「去登录领取」打开平台登录页，按页面提示手动完成领取；也可以在「登录领取」页选择平台后人工操作。
            </p>
          ) : (
            <div className="space-y-3">
              {offer.claim_playbooks.map((pb) => (
                <div key={pb.id ?? pb.platform} className="rounded-lg border border-line bg-slate-50 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="violet">{playbookKindLabel(pb.kind)}</Badge>
                    <span className="text-xs font-medium text-fg">{pb.platform || '默认攻略'}</span>
                    <span className="text-[11px] text-faint">
                      {pb.steps.length} 步{pb.success_rate !== null ? ` · 成功率 ${Math.round((pb.success_rate ?? 0) * 100)}%` : ''}
                    </span>
                  </div>
                  {pb.guide.length > 0 ? (
                    <ul className="mt-2 space-y-1 text-xs leading-relaxed text-muted">
                      {pb.guide.map((g, i) => (
                        <li key={i} className="flex gap-1.5">
                          <span className="text-faint">{i + 1}.</span>
                          <span>{g}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {pb.steps.length > 0 ? (
                    <ol className="mt-2 space-y-1 border-t border-line/70 pt-2">
                      {pb.steps.map((step, i) => (
                        <li key={i} className="flex items-start gap-2 text-[11.5px] leading-relaxed">
                          <span className="mt-[3px] w-4 shrink-0 text-right font-mono text-[10px] text-faint">{i + 1}</span>
                          <Badge variant={step.action === 'human' ? 'warn' : 'outline'} className="shrink-0">
                            {stepActionLabel(step.action)}
                          </Badge>
                          <span className="min-w-0 break-all text-muted">
                            {step.action === 'human'
                              ? step.value || '人工完成登录/验证后继续'
                              : step.url || step.selector || step.value || (step.timeoutMs ? `${step.timeoutMs}ms` : '')}
                            {step.saveAs && step.action !== 'human' ? <span className="text-faint"> → 保存为 {step.saveAs}</span> : null}
                          </span>
                        </li>
                      ))}
                    </ol>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </section>

        <p className="text-[11px] leading-relaxed text-faint">
          默认打开地址：<span className="break-all text-muted">{defaultStart || '未配置'}</span>
        </p>
      </div>
    </Dialog>
  );
}

function Feedback({ offer }: { offer: Offer }) {
  const qc = useQueryClient();
  const [rating, setRating] = useState(0);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const { score, explanation } = intelScore(offer);
  const f = offer.feedback;
  async function send() {
    if (!reason || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const ok = reason === 'ok';
      const result = await api.intel.report({ offerId: offer.id, platform: offer.provider_slug ?? '', kind: 'claim', ok,
        errorCode: ok ? null : reason, meta: { source: 'intel_detail', rating: rating || undefined } });
      setMessage(result.localOnly ? '已保存到本机，联网后自动补报。' : '反馈已提交，统计将在同步后更新。');
      if (!result.localOnly) void api.intel.syncNow(true).then(s => qc.setQueryData(queryKeys.intel, s)).catch(() => undefined);
      void qc.invalidateQueries({ queryKey: queryKeys.claimLogs });
      setRating(0);
      setReason('');
    } catch {
      setMessage('反馈未提交，请同步情报后重试。');
    } finally { setBusy(false); }
  }
  return <section className="space-y-2 rounded-xl border border-line bg-panel2/40 p-3 text-xs">
    <div className="flex flex-wrap items-center gap-2"><strong className="text-accent">情报评分 {score} / 100</strong>
      {offerOrigins(offer).map(o => <Badge key={o} variant="outline">{o}</Badge>)}
      <span className="ml-auto text-muted">{f ? `近 30 天：${f.ok} 可用 · ${f.failed} 不可用 · ${f.ratings ? `★ ${f.stars}（${f.ratings} 评）` : '暂无星评'}` : '暂无社区统计'}</span>
    </div>
    <p className="text-[11px] text-muted">{explanation}。无反馈按中性分计算，可用性按成功、失败各加一次平滑。</p>
    <div className="flex flex-wrap items-center gap-2">
      <Select aria-label="反馈可用性" className="w-44" value={reason} disabled={busy} onChange={e => setReason(e.target.value)}>
        <option value="">反馈可用性…</option><option value="ok">可用 · 领取成功</option>
        {['活动已结束','链接失效','无法领取','模型不可用','额度不符','地区限制','其他'].map(r => <option key={r} value={r}>不可用 · {r}</option>)}
      </Select>
      <div aria-label="情报星评（可选）">{[1,2,3,4,5].map(n => <button key={n} type="button" aria-label={`${n} 星`} aria-pressed={rating === n} disabled={busy} onClick={() => setRating(n === rating ? 0 : n)} className={`px-0.5 text-xl ${n <= rating ? 'text-amber-500' : 'text-slate-300'}`}>★</button>)}</div>
      <Button size="sm" disabled={!reason} loading={busy} onClick={() => void send()}>提交反馈</Button>
    </div>
    <p role="status" className="text-[11px] text-muted">{message || '星评可选。再次提交会更新本机对此活动的反馈。'}</p>
  </section>;
}

function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <h4 className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-fg">
      <span className="text-accent">{icon}</span>
      {children}
    </h4>
  );
}

function Fact({
  label,
  value,
  highlight,
  tone,
  mono,
}: {
  label: string;
  value: string;
  highlight?: boolean;
  tone?: 'good' | 'warn' | 'bad';
  mono?: boolean;
}) {
  return (
    <div className="rounded-lg border border-line bg-panel2/50 px-3 py-2">
      <div className="text-[10.5px] text-faint">{label}</div>
      <div
        className={[
          'mt-0.5 text-xs font-medium leading-snug break-words',
          mono ? 'font-mono' : '',
          tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-warn' : highlight ? 'text-accent' : 'text-fg',
        ].join(' ')}
      >
        {value}
      </div>
    </div>
  );
}

function KeyValueList({
  entries,
  keyLabel,
  valueLabel,
}: {
  entries: Array<[string, unknown]>;
  keyLabel: (k: string) => string;
  valueLabel: (v: unknown) => string;
}) {
  return (
    <dl className="space-y-1.5">
      {entries.map(([k, v]) => (
        <div key={k} className="flex items-start justify-between gap-3 rounded-md border border-line/70 bg-panel2/40 px-2.5 py-1.5">
          <dt className="text-[11.5px] text-muted">{keyLabel(k)}</dt>
          <dd className="text-right text-[11.5px] font-medium text-fg">{valueLabel(v)}</dd>
        </div>
      ))}
    </dl>
  );
}
