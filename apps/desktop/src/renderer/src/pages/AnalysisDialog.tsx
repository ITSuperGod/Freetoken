import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock, ExternalLink, Link2, Loader2, XCircle } from 'lucide-react';
import { api, queryKeys } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { formatQuota } from '@/lib/intel';
import { toast } from '@/stores/ui';
import { Badge, Button, Dialog, Field, Input, Textarea } from '@/components/ui';

interface CandidatePayload {
  offer?: {
    summary?: string | null;
    quota?: { value?: number | null; unit?: string | null; reset_period?: string | null; reset_tz?: string | null };
    free_models?: string[];
    api_base_url?: string | null;
    eligibility?: Record<string, unknown>;
    ends_at?: string | null;
  };
  evidence?: Array<{ url?: string; quote?: string }>;
  evidence_verified?: boolean;
  platform?: { name?: string | null; slug?: string | null; is_new?: boolean };
}

export function AnalysisDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState('');
  const [note, setNote] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [submissionId, setSubmissionId] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!open) return;
    setElapsed(0);
  }, [open]);

  const analyze = useMutation({
    mutationFn: (input: { url: string; note: string }) => api.intel.analyze(input),
    onSuccess: (res) => {
      setSubmissionId(res.submission.id);
      if (res.submission.status !== 'completed' && res.submission.status !== 'failed') {
        toast.info('已提交链接分析', `任务 #${res.submission.id} 正在后台抓取与提取`);
      }
    },
    onError: (err) => {
      toast.error('提交分析失败', err instanceof Error ? err.message : String(err));
    },
  });

  const submission = useQuery({
    queryKey: ['analyze', 'submission', submissionId],
    queryFn: () => api.intel.submission(submissionId!),
    enabled: open && submissionId !== null,
    refetchInterval: (query) => {
      const st = query.state.data?.submission.status;
      if (!st) return 2500;
      return st === 'pending' || st === 'analyzing' ? 2500 : false;
    },
  });

  const status = submission.data?.submission.status;
  const polling = status === 'pending' || status === 'analyzing';

  useEffect(() => {
    if (!polling) return;
    const started = Date.now();
    const t = window.setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(t);
  }, [polling]);

  useEffect(() => {
    if (status === 'completed') {
      void qc.invalidateQueries({ queryKey: queryKeys.intel });
    }
  }, [status, qc]);

  const submit = () => {
    const trimmed = url.trim();
    if (!/^https?:\/\/.+/i.test(trimmed)) {
      setUrlError('请输入以 http:// 或 https:// 开头的完整链接');
      return;
    }
    setUrlError(null);
    setSubmissionId(null);
    analyze.mutate({ url: trimmed, note: note.trim() });
  };

  const reset = () => {
    setUrl('');
    setNote('');
    setSubmissionId(null);
    setUrlError(null);
  };

  const close = () => {
    reset();
    onClose();
  };

  const sub = submission.data?.submission;
  const candidates = submission.data?.candidates ?? [];
  const reviewUrl = submission.data?.review_url ?? '';

  return (
    <Dialog
      open={open}
      onClose={close}
      width="max-w-2xl"
      title="分析活动链接"
      description="粘贴活动/公告/价格页链接，后端会用 DeepSeek Search + Fetch 抓取原文并提取结构化情报；原文证据逐字校验后进入审核队列。"
      footer={
        <>
          {submissionId !== null ? (
            <Button variant="ghost" onClick={reset}>
              继续分析其他链接
            </Button>
          ) : null}
          <Button variant="secondary" onClick={close}>
            关闭
          </Button>
          <Button
            variant="primary"
            loading={analyze.isPending}
            onClick={submit}
            disabled={analyze.isPending || polling}
          >
            <Link2 className="h-3.5 w-3.5" /> 开始分析
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="活动 / 公告 / 文档链接" error={urlError ?? undefined} hint="例如 https://platform.xxx.com/pricing">
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://..."
            autoFocus
            disabled={analyze.isPending || polling}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !analyze.isPending && !polling) submit();
            }}
          />
        </Field>
        <Field label="补充说明（可选）" hint="≤ 250 字，例如你注意到的活动入口或免费模型名">
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={250}
            placeholder="例如：这是某平台的新用户免费额度公告页，重点看免费模型列表和有效期"
            disabled={analyze.isPending || polling}
          />
        </Field>

        {submissionId !== null && sub ? (
          <div className="rounded-xl border border-line bg-[#0a1120] p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-[13px] font-medium text-fg">
                {sub.status === 'completed' ? (
                  <CheckCircle2 className="h-4 w-4 text-ok" />
                ) : sub.status === 'failed' ? (
                  <XCircle className="h-4 w-4 text-bad" />
                ) : (
                  <Loader2 className="h-4 w-4 animate-spin text-accent" />
                )}
                任务 #{sub.id}
                {analyze.data?.submission.id === sub.id && analyze.data.submission.status === 'completed' && status === 'completed' ? (
                  <span className="text-[11px] font-normal text-faint">（已命中缓存，直接复用结果）</span>
                ) : null}
              </div>
              <StatusBadge status={sub.status} />
            </div>

            {polling ? (
              <div className="mt-3 space-y-1.5">
                <div className="text-xs text-muted">
                  正在抓取页面并提取结构化情报… 已用时 {elapsed}s（通常 10–60 秒，可关闭窗口稍后在情报流查看）
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-panel2">
                  <div className="h-full w-1/3 animate-pulse rounded-full bg-accent/70" />
                </div>
              </div>
            ) : null}

            {sub.status === 'failed' ? (
              <p className="mt-2 text-xs leading-relaxed text-bad">
                {sub.error || '分析失败，请确认链接可公开访问，或稍后重试。'}
              </p>
            ) : null}

            {sub.status === 'completed' && candidates.length === 0 ? (
              <p className="mt-2 text-xs leading-relaxed text-muted">
                已抓取并分析该链接，但没有识别出符合条件的免费额度活动。可能原因：页面不是具体活动/价格页、需要登录才能查看，或证据摘录未通过原文逐字校验。
              </p>
            ) : null}

            {candidates.map((c) => {
              const payload = (c.payload ?? {}) as CandidatePayload;
              const offer = payload.offer ?? {};
              const evidence = payload.evidence ?? [];
              const freeModels = offer.free_models ?? [];
              const quotaText = formatQuota({
                quota: {
                  value: offer.quota?.value ?? null,
                  unit: offer.quota?.unit ?? null,
                  reset_period: offer.quota?.reset_period ?? null,
                  reset_tz: offer.quota?.reset_tz ?? null,
                },
              } as never);
              return (
                <div key={c.id} className="mt-4 space-y-3 border-t border-line pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-fg">{c.title || '未命名候选'}</span>
                    <Badge variant={c.kind === 'other' ? 'muted' : 'accent'}>{c.kind === 'other' ? '未识别类型' : c.kind}</Badge>
                    <Badge variant={c.evidence_verified ? 'ok' : 'warn'}>
                      {c.evidence_verified ? '证据已校验' : '证据待校验'}
                    </Badge>
                    <Badge variant="outline">置信度 {Math.round((c.confidence ?? 0) * 100)}%</Badge>
                    {c.is_new_provider ? <Badge variant="violet">新平台</Badge> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted">
                    <span>平台：{c.provider_name || payload.platform?.name || '未识别'}</span>
                    {c.provider_slug ? <span className="font-mono text-faint">({c.provider_slug})</span> : null}
                    {payload.platform?.is_new ? <Badge variant="violet">将新建平台档案</Badge> : null}
                  </div>
                  {offer.summary ? <p className="text-xs leading-relaxed text-muted">{offer.summary}</p> : null}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <MiniBlock title="免费模型">
                      {freeModels.length === 0 ? (
                        <span className="text-[11.5px] text-faint">未提取到</span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {freeModels.map((m) => (
                            <code key={m} className="rounded border border-accent/25 bg-accent/8 px-1.5 py-0.5 font-mono text-[11px] text-accent">
                              {m}
                            </code>
                          ))}
                        </div>
                      )}
                    </MiniBlock>
                    <MiniBlock title="额度 / 配额">
                      <span className="text-xs text-fg">{quotaText}</span>
                    </MiniBlock>
                  </div>

                  {offer.api_base_url ? (
                    <div className="text-[11.5px] text-muted">
                      API Base URL：<code className="font-mono text-accent">{offer.api_base_url}</code>
                    </div>
                  ) : null}

                  {evidence.length > 0 ? (
                    <div>
                      <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted">
                        原文证据摘录（{evidence.length}）
                      </div>
                      <div className="space-y-1.5">
                        {evidence.map((ev, i) => (
                          <blockquote key={i} className="rounded-lg border border-line bg-panel2/40 px-3 py-2 text-[11.5px] leading-relaxed text-fg/85">
                            “{ev.quote}”
                          </blockquote>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}

            {sub.status === 'completed' && candidates.length > 0 ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-[11px] text-faint">
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="h-3 w-3" />
                  候选已进入后台审核队列，管理员审核通过后会自动进入下一次情报快照
                  {sub.created_at ? <span>· 提交于 {formatDateTime(sub.created_at)}</span> : null}
                </span>
                {reviewUrl ? (
                  <button
                    type="button"
                    onClick={() => void api.app.openExternal(reviewUrl)}
                    className="inline-flex items-center gap-1 text-accent/80 hover:text-accent hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" /> 打开审核后台
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

function StatusBadge({ status }: { status: string }) {
  if (status === 'completed') return <Badge variant="ok">已完成</Badge>;
  if (status === 'failed') return <Badge variant="bad">分析失败</Badge>;
  if (status === 'pending') return <Badge variant="warn">排队中</Badge>;
  if (status === 'analyzing') return <Badge variant="accent">抓取分析中</Badge>;
  return <Badge variant="muted">{status}</Badge>;
}

function MiniBlock({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-panel2/40 px-3 py-2.5">
      <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted">{title}</div>
      {children}
    </div>
  );
}
