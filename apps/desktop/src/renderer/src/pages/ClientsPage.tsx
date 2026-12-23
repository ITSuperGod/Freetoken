import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileCode2,
  FolderOpen,
  Plug,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { ClientId } from '@freetoken/core';
import { api, queryKeys } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import { toast } from '@/stores/ui';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, EmptyState, Spinner } from '@/components/ui';
import { cn } from '@/lib/utils';

const CLIENT_ICONS: Record<ClientId, string> = {
  opencode: 'OC',
  'claude-code': 'CC',
  codex: 'CX',
  'gemini-cli': 'GM',
};

export function ClientsPage() {
  const qc = useQueryClient();
  const { data: clients = [], isLoading } = useQuery({
    queryKey: queryKeys.clients,
    queryFn: () => api.clients.list(),
  });
  const { data: settings } = useQuery({ queryKey: queryKeys.settings, queryFn: () => api.settings.get() });
  const { data: status } = useQuery({
    queryKey: queryKeys.gatewayStatus,
    queryFn: () => api.gateway.status(),
    refetchInterval: 5000,
  });

  const [selected, setSelected] = useState<ClientId>('opencode');
  const [setDefaultModel, setSetDefaultModel] = useState(false);

  const preview = useQuery({
    queryKey: queryKeys.clientPreview(selected, setDefaultModel),
    queryFn: () => api.clients.preview(selected, { setDefaultModel }),
    enabled: !!selected,
  });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.clients });
    void qc.invalidateQueries({ queryKey: ['clients', 'preview'] });
  };

  const apply = useMutation({
    mutationFn: (id: ClientId) => api.clients.apply(id, { setDefaultModel }),
    onSuccess: (res, id) => {
      invalidate();
      const name = clients.find((c) => c.id === id)?.name ?? id;
      toast.success(`${name} 配置已写入`, res.backupPath ? `已备份原配置：${res.backupPath}` : `已写入 ${res.path}`);
    },
    onError: (err) => toast.error('写入配置失败', err instanceof Error ? err.message : String(err)),
  });

  const remove = useMutation({
    mutationFn: (id: ClientId) => api.clients.remove(id),
    onSuccess: (res, id) => {
      invalidate();
      const name = clients.find((c) => c.id === id)?.name ?? id;
      toast.success(`已从 ${name} 移除 Ftoken 配置`, res.backupPath ? `已备份：${res.backupPath}` : undefined);
    },
    onError: (err) => toast.error('移除失败', err instanceof Error ? err.message : String(err)),
  });

  const current = clients.find((c) => c.id === selected) ?? null;
  const gatewayBase = `http://127.0.0.1:${settings?.gatewayPort ?? status?.port ?? 18610}`;
  const token = settings?.gatewayToken ?? status?.token ?? '';
  const activeCount = clients.filter((c) => c.applied).length;

  const copy = (text: string, label: string) => {
    void navigator.clipboard.writeText(text).then(
      () => toast.success(`已复制${label}`),
      () => toast.error('复制失败'),
    );
  };

  const diffLines = useMemo(() => buildLineDiff(preview.data?.before ?? '', preview.data?.after ?? ''), [preview.data]);

  if (isLoading) return <div className="h-64 animate-pulse rounded-xl bg-panel" />;

  return (
    <div className="space-y-5">
      <div data-tour="clients-top">
        <h1 className="text-xl font-bold tracking-tight text-fg">客户端配置</h1>
        <p className="mt-1 text-xs text-muted">
          类似 CC Switch：一键把 OpenCode / Claude Code / Codex CLI 的模型配置指向本地网关的虚拟模型（ft-auto / ft-free 等），原配置会先备份；随时可一键移除恢复。
        </p>
      </div>

      {/* 网关接入信息 */}
      <Card>
        <div className="flex flex-wrap items-center gap-4 px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className={cn('h-2.5 w-2.5 rounded-full', status?.running ? 'live-dot bg-ok' : 'bg-bad/80')} />
            <div>
              <div className="text-[13px] font-semibold text-fg">本地网关 {status?.running ? '运行中' : '未运行'}</div>
              <div className="text-[11px] text-muted">
                Base URL 与 Token 会自动写入下面的客户端配置{status?.running ? '' : '（建议先到「模型路由」页启动网关）'}
              </div>
            </div>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <CopyChip label="Base URL" value={`${gatewayBase}/v1`} onCopy={() => copy(`${gatewayBase}/v1`, ' Base URL')} />
            <CopyChip label="API Token" value={token} masked onCopy={() => copy(token, ' Token')} />
          </div>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        {/* 客户端列表 */}
        <div className="space-y-2">
          {clients.map((c) => {
            const active = c.id === selected;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelected(c.id)}
                className={cn(
                  'w-full rounded-xl border px-3.5 py-3 text-left transition-all',
                  active
                    ? 'border-accent/45 bg-gradient-to-r from-accent/10 to-transparent shadow-[0_0_0_1px_rgba(56,189,248,0.15)]'
                    : 'border-line bg-panel hover:border-line2 hover:bg-panel2/60',
                )}
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className={cn(
                      'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-[11px] font-bold',
                      active ? 'bg-accent/20 text-accent' : 'bg-panel2 text-muted',
                    )}
                  >
                    {CLIENT_ICONS[c.id]}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[13px] font-semibold text-fg">{c.name}</span>
                      {c.applied ? (
                        <Badge variant="ok">
                          <CheckCircle2 className="h-2.5 w-2.5" /> 已接入
                        </Badge>
                      ) : c.exists ? (
                        <Badge variant="muted">已有配置</Badge>
                      ) : (
                        <Badge variant="outline">未配置</Badge>
                      )}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-faint">{c.configHint}</div>
                  </div>
                </div>
                {c.applied && c.appliedAt ? (
                  <div className="mt-2 text-[10.5px] text-faint">写入于 {formatRelativeTime(c.appliedAt)}</div>
                ) : null}
              </button>
            );
          })}
          <div className="rounded-lg border border-dashed border-line px-3 py-2.5 text-[11px] leading-relaxed text-faint">
            已接入 {activeCount} / {clients.length} 个客户端。写入前会备份原文件为
            <span className="font-mono"> *.freetoken-*.bak</span>；JSON 文件中的注释在写入后会丢失（备份中保留）。
          </div>
        </div>

        {/* 配置预览 */}
        {current ? (
          <Card className="min-w-0">
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2">
                  {current.name}
                  <Badge variant={current.gatewaySupport === 'direct-v1' ? 'warn' : 'accent'}>
                    {current.gatewaySupport === 'direct-v1' ? '直连参考（V1）' : '经本地网关'}
                  </Badge>
                </CardTitle>
                <p className="mt-1 text-xs leading-relaxed text-muted">{current.description}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button variant="ghost" size="icon-sm" title="在文件夹中显示配置" onClick={() => void api.app.showItemInFolder(current.path)}>
                  <FolderOpen className="h-3.5 w-3.5" />
                </Button>
                <Button variant="ghost" size="icon-sm" title="刷新预览" onClick={() => void preview.refetch()}>
                  <RefreshCw className={cn('h-3.5 w-3.5', preview.isFetching && 'animate-spin')} />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-slate-50 px-3 py-2">
                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted">{current.path}</span>
                <Badge variant={current.exists ? 'outline' : 'muted'}>{current.exists ? '文件已存在' : '将新建文件'}</Badge>
                {current.applied ? <Badge variant="ok">Ftoken 已接入</Badge> : null}
              </div>

              {!current.supportsApply ? (
                <div className="space-y-3">
                  <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/8 px-3 py-2.5 text-xs leading-relaxed text-warn">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{current.note ?? 'V1 仅提供 Gemini CLI 直连配置参考，暂不支持一键写入或经本地网关路由。'}</span>
                  </div>
                  <div className="rounded-xl border border-line bg-slate-50">
                    <div className="flex items-center justify-between border-b border-line px-3 py-2">
                      <span className="text-[11.5px] font-medium text-muted">直连配置参考（PowerShell / 环境变量）</span>
                      <Button variant="ghost" size="sm" onClick={() => copy(preview.data?.after ?? '', ' 配置参考')}>
                        <Copy className="h-3 w-3" /> 复制
                      </Button>
                    </div>
                    <pre className="max-h-[360px] overflow-auto p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-fg/85">
                      {preview.data?.after || '# 暂无内容'}
                    </pre>
                  </div>
                </div>
              ) : preview.isLoading ? (
                <div className="flex h-48 items-center justify-center gap-2 text-xs text-muted">
                  <Spinner /> 正在计算配置变更预览…
                </div>
              ) : preview.data?.error ? (
                <div className="flex items-start gap-2 rounded-lg border border-bad/35 bg-bad/10 px-3 py-2.5 text-xs leading-relaxed text-bad">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div>
                    <div className="font-medium">无法生成预览</div>
                    <div className="mt-0.5">{preview.data.error}</div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] text-muted">
                      <input
                        type="checkbox"
                        checked={setDefaultModel}
                        onChange={(e) => setSetDefaultModel(e.target.checked)}
                        className="accent-[#2563eb]"
                      />
                      同时把客户端默认模型设为 Ftoken Auto（仅 OpenCode 支持）
                    </label>
                    <div className="flex items-center gap-1.5">
                      {preview.data?.changed === false && current.applied ? (
                        <Badge variant="ok">
                          <ShieldCheck className="h-3 w-3" /> 配置已是最新
                        </Badge>
                      ) : (
                        <Badge variant="accent">有变更待写入</Badge>
                      )}
                    </div>
                  </div>

                  <div className="overflow-hidden rounded-xl border border-line bg-slate-50">
                    <div className="flex items-center justify-between border-b border-line px-3 py-1.5">
                      <span className="text-[11px] font-medium text-muted">配置差异预览（写入后的文件内容）</span>
                      <span className="font-mono text-[10.5px] text-faint">
                        +{diffLines.filter((l) => l.type === 'add').length} / -{diffLines.filter((l) => l.type === 'del').length}
                      </span>
                    </div>
                    <pre className="max-h-[380px] overflow-auto font-mono text-[11.5px] leading-[1.6]">
                      {diffLines.length === 0 ? (
                        <div className="p-3 text-muted">（文件为空，写入后将生成完整配置）</div>
                      ) : (
                        diffLines.map((line, i) => (
                          <div
                            key={i}
                            className={cn(
                              'flex px-3 whitespace-pre-wrap',
                              line.type === 'add' && 'bg-ok/10 text-ok',
                              line.type === 'del' && 'bg-bad/10 text-bad/90',
                              line.type === 'same' && 'text-fg/70',
                            )}
                          >
                            <span className="mr-2 w-4 shrink-0 text-right text-[10px] text-faint select-none">
                              {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                            </span>
                            <span className="min-w-0 break-all">{line.text || ' '}</span>
                          </div>
                        ))
                      )}
                    </pre>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="text-[11px] leading-relaxed text-faint">
                      {current.exists ? '原文件将自动备份；写入采用临时文件 + 原子替换。' : '目标文件不存在，将自动创建目录与文件。'}
                      {current.id === 'claude-code' ? ' Claude Code 通过 ANTHROPIC_BASE_URL 接入本地网关的 /v1/messages 兼容层。' : ''}
                      {current.id === 'codex' ? ' Codex 使用 /v1/responses。旧版 chat 配置会导致 Codex 启动失败，请重新写入后重启 Codex。' : ''}
                    </div>
                    <div className="flex items-center gap-2">
                      {current.applied || (preview.data?.changed ?? false) ? (
                        <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate(current.id)}>
                          <Trash2 className="h-3.5 w-3.5" /> 移除 Ftoken 配置
                        </Button>
                      ) : null}
                      <Button
                        variant="primary"
                        loading={apply.isPending}
                        disabled={preview.isLoading || (preview.data?.changed === false && current.applied)}
                        onClick={() => apply.mutate(current.id)}
                      >
                        <Wand2 className="h-3.5 w-3.5" /> {current.applied ? '重新写入配置' : '一键写入配置'}
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        ) : (
          <EmptyState icon={<Plug className="h-8 w-8" />} title="请选择一个客户端" description="从左侧选择要配置的 AI 编程客户端。" />
        )}
      </div>
    </div>
  );
}

function CopyChip({ label, value, masked, onCopy }: { label: string; value: string; masked?: boolean; onCopy: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line bg-slate-50 px-2.5 py-1.5">
      <div>
        <div className="text-[9.5px] tracking-wide text-faint uppercase">{label}</div>
        <div className="max-w-[240px] truncate font-mono text-[11px] text-fg/90">
          {masked ? `${value.slice(0, 12)}…${value.slice(-4)}` : value}
        </div>
      </div>
      <button type="button" onClick={onCopy} className="rounded p-1 text-faint transition hover:bg-panel2 hover:text-accent" title={`复制 ${label}`}>
        <Copy className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

interface DiffLine {
  type: 'same' | 'add' | 'del';
  text: string;
}

/** 简单 LCS 行级 diff，足以用于展示几十到几百行的配置文件差异。 */
function buildLineDiff(before: string, after: string): DiffLine[] {
  if (!before && !after) return [];
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  // 去掉末尾因换行产生的空行
  if (a.length > 0 && a[a.length - 1] === '') a.pop();
  if (b.length > 0 && b[b.length - 1] === '') b.pop();
  if (!before) return b.map((text) => ({ type: 'add' as const, text }));
  if (!after) return a.map((text) => ({ type: 'del' as const, text }));
  // 文件过大时避免 O(n*m) 内存爆炸，直接整段展示
  if (a.length * b.length > 400_000) {
    return [...a.map((text) => ({ type: 'del' as const, text })), ...b.map((text) => ({ type: 'add' as const, text }))];
  }
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ type: 'del', text: a[i]! });
      i++;
    } else {
      out.push({ type: 'add', text: b[j]! });
      j++;
    }
  }
  while (i < n) out.push({ type: 'del', text: a[i++]! });
  while (j < m) out.push({ type: 'add', text: b[j++]! });
  // 折叠过长的未变更上下文（只保留变更行前后各 3 行）
  const keep = new Array(out.length).fill(false);
  out.forEach((l, idx) => {
    if (l.type !== 'same') {
      for (let k = Math.max(0, idx - 3); k <= Math.min(out.length - 1, idx + 3); k++) keep[k] = true;
    }
  });
  if (!keep.some(Boolean)) return out.slice(0, 40);
  const collapsed: DiffLine[] = [];
  let skipping = false;
  out.forEach((l, idx) => {
    if (keep[idx]) {
      collapsed.push(l);
      skipping = false;
    } else if (!skipping) {
      collapsed.push({ type: 'same', text: '…' });
      skipping = true;
    }
  });
  return collapsed;
}
