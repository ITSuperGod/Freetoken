import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CirclePlus,
  Download,
  KeyRound,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Server,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { ModelConfig, ModelQuotaConfig, ProviderConfig, ProviderProtocol } from '@freetoken/core';
import { api, queryKeys } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import {
  defaultProviderExpanded,
  filterModels,
  modelOrigin,
  origins,
  PROVIDER_MODEL_PAGE_SIZE,
  providerMatchesQuery,
  serializeModelTags,
  tagsEditPatch,
  withFreeFlag,
  type ModelFilter,
} from '@/lib/provider-models';
import { cn } from '@/lib/utils';
import { toast } from '@/stores/ui';
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Field,
  Input,
  Label,
  SegmentedControl,
  Select,
  Switch,
  Textarea,
} from '@/components/ui';

const PROTOCOLS: Array<{ value: ProviderProtocol; label: string; hint: string }> = [
  { value: 'openai', label: 'OpenAI 兼容（/v1/chat/completions）', hint: '绝大多数平台适用' },
  { value: 'anthropic', label: 'Anthropic 兼容（仅登记）', hint: 'V1 网关仅转发 OpenAI 兼容上游' },
  { value: 'openai-responses', label: 'OpenAI Responses（仅登记）', hint: 'V1 网关暂不转发该上游协议' },
  { value: 'gemini', label: 'Gemini（仅登记）', hint: 'V1 网关暂不转发该上游协议' },
];

const RESET_PERIODS: Array<{ value: NonNullable<ModelQuotaConfig['resetPeriod']>; label: string }> = [
  { value: 'daily', label: '每日重置' },
  { value: 'monthly', label: '每月重置' },
  { value: 'one_time', label: '一次性' },
  { value: 'permanent', label: '永久' },
  { value: 'rolling', label: '滚动窗口' },
  { value: 'unknown', label: '未知' },
];

const TAG_PRESETS = ['free', 'fast', 'smart', 'reasoning'];
const EXPANDED_STORAGE_KEY = 'ftoken.providers.expanded.v1';

type ProbeEntry = { ok: boolean; message: string; latencyMs: number } | 'loading';
type ProbeMap = Record<string, ProbeEntry>;

function loadExpandedMap(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(EXPANDED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'boolean') result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function persistExpandedMap(map: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 存储不可用时不持久化折叠状态
  }
}

interface ModelDraft {
  key: string;
  id: string;
  label: string;
  free: boolean;
  tags: string;
  enabled: boolean;
  inputPer1m: string;
  outputPer1m: string;
  cacheReadPer1m: string;
  currency: string;
  contextWindow: string;
  quotaEnabled: boolean;
  quotaValue: string;
  quotaUnit: string;
  quotaResetPeriod: string;
  quotaResetTz: string;
  quotaSoftLimit: string;
}

interface ProviderDraft {
  id?: string;
  name: string;
  slug: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  apiKey: string;
  hasApiKey: boolean;
  apiKeyLast4: string | null;
  clearKey: boolean;
  enabled: boolean;
  notes: string;
  limits?: ProviderConfig['limits'];
  headersText: string;
  models: ModelDraft[];
  priority: number;
}

let modelKeySeq = 1;
function newModelKey(): string {
  return `m_${modelKeySeq++}_${Math.random().toString(36).slice(2, 6)}`;
}

function emptyModel(patch: Partial<ModelDraft> = {}): ModelDraft {
  return {
    key: newModelKey(),
    id: '',
    label: '',
    free: false,
    tags: '',
    enabled: true,
    inputPer1m: '',
    outputPer1m: '',
    cacheReadPer1m: '',
    currency: 'CNY',
    contextWindow: '',
    quotaEnabled: false,
    quotaValue: '',
    quotaUnit: 'tokens',
    quotaResetPeriod: 'daily',
    quotaResetTz: 'Asia/Shanghai',
    quotaSoftLimit: '0.98',
    ...patch,
  };
}

function modelToDraft(m: ModelConfig): ModelDraft {
  const q = m.quota;
  const num = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
  return {
    key: newModelKey(),
    id: m.id,
    label: m.label ?? '',
    free: m.free === true,
    tags: (m.tags ?? []).join(', '),
    enabled: m.enabled !== false,
    inputPer1m: num(m.inputPer1m),
    outputPer1m: num(m.outputPer1m ?? m.outputPricePer1m),
    cacheReadPer1m: num(m.cacheReadPer1m),
    currency: m.currency ?? 'CNY',
    contextWindow: num(m.contextWindow),
    quotaEnabled: !!q && (q.value != null || !!q.unit || !!q.resetPeriod),
    quotaValue: num(q?.value),
    quotaUnit: q?.unit ?? 'tokens',
    quotaResetPeriod: q?.resetPeriod ?? 'daily',
    quotaResetTz: q?.resetTz ?? 'Asia/Shanghai',
    quotaSoftLimit: q?.softLimitRatio != null ? String(q.softLimitRatio) : '0.98',
  };
}

function providerToDraft(p: ProviderConfig): ProviderDraft {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug ?? '',
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    apiKey: '',
    hasApiKey: p.hasApiKey === true || p.apiKey !== '',
    apiKeyLast4: p.apiKeyLast4 ?? null,
    clearKey: false,
    enabled: p.enabled,
    notes: p.notes ?? '',
    limits: p.limits,
    headersText: p.headers && Object.keys(p.headers).length > 0 ? JSON.stringify(p.headers, null, 2) : '',
    models: p.models.length > 0 ? p.models.map(modelToDraft) : [emptyModel()],
    priority: p.priority,
  };
}

function parseNum(s: string): number | null {
  const t = s.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function ProvidersPage() {
  const qc = useQueryClient();
  const { data: providers = [], isLoading } = useQuery({
    queryKey: queryKeys.providers,
    queryFn: () => api.providers.list(),
  });
  const { data: intelState } = useQuery({ queryKey: queryKeys.intel, queryFn: () => api.intel.state(), staleTime: 30_000 });
  const { data: passkeys = [] } = useQuery({ queryKey: queryKeys.passkeys, queryFn: () => api.passkeys.list(), staleTime: 5000 });

  const [editing, setEditing] = useState<ProviderDraft | null>(null);
  const [removing, setRemoving] = useState<ProviderConfig | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importingOfferId, setImportingOfferId] = useState<number | null>(null);
  const [refreshingModelsId, setRefreshingModelsId] = useState<string | null>(null);
  const [probes, setProbes] = useState<ProbeMap>({});
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>(loadExpandedMap);
  const [providerSearch, setProviderSearch] = useState('');

  const isProviderExpanded = (p: ProviderConfig): boolean => expandedMap[p.id] ?? defaultProviderExpanded(p.models.length);
  const setProviderExpanded = (id: string, value: boolean): void => {
    setExpandedMap((prev) => {
      const next = { ...prev, [id]: value };
      persistExpandedMap(next);
      return next;
    });
  };
  const setAllExpanded = (value: boolean): void => {
    const next: Record<string, boolean> = {};
    for (const p of providers) next[p.id] = value;
    setExpandedMap(next);
    persistExpandedMap(next);
  };
  const visibleProviders = useMemo(
    () => providers.filter((p) => providerMatchesQuery(p, providerSearch)),
    [providers, providerSearch],
  );
  const totalModelCount = useMemo(() => providers.reduce((sum, p) => sum + p.models.length, 0), [providers]);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.providers });
    void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
    void qc.invalidateQueries({ queryKey: queryKeys.gatewayRuntime });
    void qc.invalidateQueries({ queryKey: queryKeys.clients });
  };

  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.providers.reorder(ids),
    onSuccess: (list) => {
      qc.setQueryData(queryKeys.providers, list);
      void qc.invalidateQueries({ queryKey: queryKeys.gatewayRuntime });
    },
    onError: (err) => toast.error('调整顺序失败', err instanceof Error ? err.message : String(err)),
  });

  const toggleEnabled = useMutation({
    mutationFn: (p: ProviderConfig) =>
      api.providers.save({
        ...p,
        enabled: !p.enabled,
        apiKey: undefined,
      }),
    onSuccess: () => {
      invalidate();
    },
    onError: (err) => toast.error('更新失败', err instanceof Error ? err.message : String(err)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.providers.remove(id),
    onSuccess: () => {
      setRemoving(null);
      toast.success('供应商已删除');
      invalidate();
    },
    onError: (err) => toast.error('删除失败', err instanceof Error ? err.message : String(err)),
  });

  const move = (index: number, dir: -1 | 1) => {
    const next = [...providers];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    reorder.mutate(next.map((p) => p.id));
  };

  const probe = async (p: ProviderConfig, modelId: string) => {
    const key = `${p.id}:${modelId}`;
    setProbes((s) => ({ ...s, [key]: 'loading' }));
    try {
      const res = await api.providers.probe({ providerId: p.id, modelId });
      setProbes((s) => ({ ...s, [key]: { ok: res.ok, message: res.message, latencyMs: res.latencyMs } }));
      if (res.ok) toast.success('连接成功', `${p.name} / ${modelId} · ${res.latencyMs}ms`);
      else toast.warn('连接测试失败', `${p.name} / ${modelId}：${res.message}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setProbes((s) => ({ ...s, [key]: { ok: false, message: msg, latencyMs: 0 } }));
      toast.error('连接测试失败', msg);
    }
  };

  /** 调用上游 /models 接口自动获取模型 ID，并合并进供应商配置。 */
  const refreshModels = async (p: ProviderConfig) => {
    setRefreshingModelsId(p.id);
    try {
      const res = await api.providers.refreshModels(p.id);
      invalidate();
      if (!res.ok) {
        toast.warn('自动获取模型 ID 失败', `${p.name}：${res.message}`);
        return;
      }
      const total = res.provider?.models.length ?? p.models.length + res.added.length;
      toast.success(
        res.added.length > 0 ? '已自动获取模型 ID' : '模型 ID 已是最新',
        `${p.name} · 获取 ${res.models.length} 个，新增 ${res.added.length} 个，当前共 ${total} 个`,
      );
    } catch (err) {
      toast.error('自动获取模型 ID 失败', err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshingModelsId(null);
    }
  };

  const snapshot = intelState?.snapshot ?? null;
  const importCandidates = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.offers.filter((o) => !!o.api_base_url);
  }, [snapshot]);

  const openImport = (offer: (typeof importCandidates)[number]) => {
    const provider = snapshot?.providers.find((x) => x.slug === offer.provider_slug || x.name === offer.provider_name);
    const protocol: ProviderProtocol = offer.protocol === 'anthropic' ? 'anthropic' : offer.protocol === 'gemini' ? 'gemini' : 'openai';
    const models = new Set<string>(offer.free_models);
    if (models.size === 0 && provider?.api_base_url) models.add('');
    setImportOpen(false);
    setEditing({
      name: provider?.name ?? offer.provider_name ?? offer.provider_slug ?? offer.title,
      slug: offer.provider_slug ?? provider?.slug ?? '',
      protocol,
      baseUrl: offer.api_base_url ?? '',
      apiKey: '',
      hasApiKey: false,
      apiKeyLast4: null,
      clearKey: false,
      enabled: true,
      notes: `来自情报：${offer.title}`,
      headersText: '',
      priority: Math.max(0, ...providers.map((p) => p.priority)) + 1,
      models: [...models].map((id, i) => {
        const lower = id.toLowerCase();
        const tags = TAG_PRESETS.filter((t) => (t === 'free' ? true : lower.includes(t)));
        return emptyModel({
          id,
          free: true,
          tags: [...new Set([...tags, ...(i === 0 && models.size <= 3 ? ['fast'] : [])])].join(', '),
          quotaEnabled: offer.quota.reset_period
            ? true
            : false,
          quotaValue: offer.quota.value != null ? String(offer.quota.value) : '',
          quotaUnit: offer.quota.unit ?? 'tokens',
          quotaResetPeriod: RESET_PERIODS.some((r) => r.value === offer.quota.reset_period) ? offer.quota.reset_period! : 'daily',
          quotaResetTz: offer.quota.reset_tz ?? 'Asia/Shanghai',
        });
      }),
    });
  };

  const savedPasskeyFor = (offer: (typeof importCandidates)[number]) => {
    const slug = offer.provider_slug ?? '';
    if (!slug) return null;
    return passkeys.find((p) => p.platformSlug === slug && p.hasKey) ?? null;
  };

  /** 已登录并保存了平台密钥时，一键创建/更新供应商配置（无需手动粘贴 API Key）。 */
  const quickImport = async (offer: (typeof importCandidates)[number]) => {
    const saved = savedPasskeyFor(offer);
    if (!saved || !offer.api_base_url) {
      openImport(offer);
      return;
    }
    const provider = snapshot?.providers.find((x) => x.slug === offer.provider_slug || x.name === offer.provider_name);
    const protocol: ProviderProtocol = offer.protocol === 'anthropic' ? 'anthropic' : offer.protocol === 'gemini' ? 'gemini' : 'openai';
    setImportingOfferId(offer.id);
    try {
      const res = await api.passkeys.importToProvider({
        platformSlug: saved.platformSlug,
        platformName: provider?.name ?? offer.provider_name ?? offer.provider_slug ?? offer.title,
        offerId: offer.id,
        baseUrl: offer.api_base_url,
        protocol,
        models: offer.free_models,
        quota: offer.quota,
      });
      invalidate();
      const fetched = res.modelsFetched;
      const modelText = fetched?.ok
        ? ` · 自动获取 ${fetched.models.length} 个模型 ID（共 ${res.provider.models.length} 个）`
        : ` · ${res.provider.models.length} 个模型`;
      toast.success(
        res.created ? '已一键导入供应商' : '已更新供应商配置',
        `${res.provider.name}${modelText} · 密钥尾号 ${res.apiKeyLast4}，已同步到本地网关`,
      );
      if (fetched && !fetched.ok && res.provider.models.length === 0) {
        toast.warn('模型 ID 未自动获取', `${fetched.message}；请点击编辑进入供应商，再点「自动获取模型 ID」或手动填写`);
      }
    } catch (err) {
      toast.error('一键导入失败', err instanceof Error ? err.message : String(err));
    } finally {
      setImportingOfferId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div data-tour="providers-top">
          <h1 className="text-xl font-bold tracking-tight text-fg">供应商</h1>
          <p className="mt-1 text-xs text-muted">
            管理上游模型平台（API Key 使用系统安全存储加密保存，仅主进程与本地网关可见）。列表顺序即普通模式下「ft-auto」的优先顺序；点击供应商右侧刷新按钮可自动获取模型 ID；免费模式只会使用勾选了「免费」的模型。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => setImportOpen(true)}>
            <Download className="h-3.5 w-3.5" /> 从情报导入
          </Button>
          <Button
            variant="primary"
            onClick={() =>
              setEditing({
                name: '',
                slug: '',
                protocol: 'openai',
                baseUrl: '',
                apiKey: '',
                hasApiKey: false,
                apiKeyLast4: null,
                clearKey: false,
                enabled: true,
                notes: '',
                headersText: '',
                priority: Math.max(0, ...providers.map((p) => p.priority)) + 1,
                models: [emptyModel({ free: true, tags: 'fast, free' })],
              })
            }
          >
            <Plus className="h-3.5 w-3.5" /> 添加供应商
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
          <Input
            value={providerSearch}
            onChange={(e) => setProviderSearch(e.target.value)}
            placeholder="搜索供应商名称、slug、地址或备注…"
            className="h-8 pr-8 pl-8 text-xs"
          />
          {providerSearch ? (
            <button
              type="button"
              onClick={() => setProviderSearch('')}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-faint transition hover:bg-panel2 hover:text-fg"
              title="清除搜索"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        <Button variant="secondary" size="sm" disabled={providers.length === 0} onClick={() => setAllExpanded(true)}>
          全部展开
        </Button>
        <Button variant="secondary" size="sm" disabled={providers.length === 0} onClick={() => setAllExpanded(false)}>
          全部收起
        </Button>
        <span className="ml-auto text-[11px] text-faint">
          共 {providers.length} 个供应商 · {totalModelCount} 个模型
        </span>
      </div>

      {isLoading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-xl bg-panel" />
          ))}
        </div>
      ) : providers.length === 0 ? (
        <EmptyState
          icon={<Server className="h-8 w-8" />}
          title="还没有接入任何供应商"
          description="添加任意 OpenAI 兼容平台的 Base URL、API Key 和模型即可。免费领取到的平台往往提供免费额度和 OpenAI 兼容接口，可以在这里填好后由本地网关统一路由。"
          action={
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => setImportOpen(true)}>
                <Download className="h-3.5 w-3.5" /> 从情报导入
              </Button>
              <Button
                variant="secondary"
                onClick={() =>
                  setEditing({
                    name: '',
                    slug: '',
                    protocol: 'openai',
                    baseUrl: '',
                    apiKey: '',
                    hasApiKey: false,
                    apiKeyLast4: null,
                    clearKey: false,
                    enabled: true,
                    notes: '',
                    headersText: '',
                    priority: 100,
                    models: [emptyModel({ free: true, tags: 'fast, free' })],
                  })
                }
              >
                <Plus className="h-3.5 w-3.5" /> 手动添加
              </Button>
            </div>
          }
        />
      ) : visibleProviders.length === 0 ? (
        <EmptyState
          icon={<Search className="h-7 w-7" />}
          title="没有匹配的供应商"
          description={`没有找到包含「${providerSearch.trim()}」的供应商名称、slug、地址或备注。`}
          action={
            <Button variant="secondary" size="sm" onClick={() => setProviderSearch('')}>
              清除搜索
            </Button>
          }
        />
      ) : (
        <div className="space-y-2.5">
          {visibleProviders.map((p) => {
            const index = providers.findIndex((item) => item.id === p.id);
            const freeModels = p.models.filter((m) => m.free === true && m.enabled !== false);
            const freeCount = freeModels.length;
            const expanded = isProviderExpanded(p);
            return (
              <Card key={p.id} className={p.enabled ? '' : 'opacity-65'}>
                <div className="flex flex-wrap items-start gap-3 px-4 py-3.5">
                  <div className="flex flex-col items-center gap-0.5 pt-0.5">
                    <button
                      type="button"
                      disabled={index === 0 || reorder.isPending}
                      onClick={() => move(index, -1)}
                      className="rounded p-0.5 text-faint transition hover:bg-panel2 hover:text-fg disabled:opacity-25"
                      title="上移（提升优先级）"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <span className="w-6 rounded bg-panel2 py-0.5 text-center font-mono text-[10px] text-muted">{index + 1}</span>
                    <button
                      type="button"
                      disabled={index === providers.length - 1 || reorder.isPending}
                      onClick={() => move(index, 1)}
                      className="rounded p-0.5 text-faint transition hover:bg-panel2 hover:text-fg disabled:opacity-25"
                      title="下移（降低优先级）"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setProviderExpanded(p.id, !expanded)}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition hover:bg-panel2 hover:text-fg"
                        title={expanded ? '折叠模型列表，查看下一个供应商' : '展开并搜索该供应商的模型'}
                        aria-label={expanded ? '折叠供应商' : '展开供应商'}
                        aria-expanded={expanded}
                      >
                        <ChevronRight className={cn('h-4 w-4 transition-transform', expanded && 'rotate-90')} />
                      </button>
                      <span className="text-[14px] font-semibold tracking-tight text-fg">{p.name}</span>
                      <Badge variant={p.protocol === 'openai' ? 'accent' : 'warn'}>{p.protocol}</Badge>
                      {p.enabled ? <Badge variant="ok">已启用</Badge> : <Badge variant="muted">已停用</Badge>}
                      <Badge variant="outline">{p.models.length} 个模型</Badge>
                      {freeCount > 0 ? <Badge variant="violet">{freeCount} 个免费模型</Badge> : null}
                      <span className="text-[11px] text-faint">优先级 {p.priority}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted">
                      <span className="inline-flex items-center gap-1 break-all font-mono text-[11px]">
                        {p.baseUrl}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <KeyRound className="h-3 w-3 text-faint" />
                        {p.hasApiKey ? (
                          <span className="font-mono">已保存 ····{p.apiKeyLast4 ?? '????'}</span>
                        ) : (
                          <span className="text-warn">未设置密钥</span>
                        )}
                      </span>
                      {p.slug ? <span className="text-faint">slug: {p.slug}</span> : null}
                    </div>

                    {!expanded ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-faint">
                          模型 {p.models.length} 个 · 免费 {freeCount} 个
                        </span>
                        {freeModels.slice(0, 6).map((m) => (
                          <span
                            key={m.id}
                            className="max-w-[260px] truncate rounded border border-accent/25 bg-accent/8 px-1.5 py-0.5 font-mono text-[10.5px] text-fg"
                            title={m.id}
                          >
                            {m.id}
                          </span>
                        ))}
                        {freeModels.length > 6 ? <span className="text-faint">+{freeModels.length - 6}</span> : null}
                        {freeModels.length === 0 ? <span className="text-faint">点击左侧箭头展开搜索并勾选免费模型</span> : null}
                      </div>
                    ) : (
                      <ProviderModelSection provider={p} probes={probes} onProbe={probe} />
                    )}
                    {p.notes ? <p className="mt-2 text-[11.5px] text-faint">{p.notes}</p> : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <Switch
                      checked={p.enabled}
                      onChange={() => toggleEnabled.mutate(p)}
                      disabled={toggleEnabled.isPending}
                      label="启用供应商"
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title={p.hasApiKey ? '自动获取模型 ID' : '请先设置 API Key 后再自动获取模型 ID'}
                      disabled={!p.hasApiKey || refreshingModelsId !== null}
                      loading={refreshingModelsId === p.id}
                      onClick={() => void refreshModels(p)}
                    >
                      {refreshingModelsId === p.id ? null : <RefreshCw className="h-3.5 w-3.5" />}
                    </Button>
                    <Button variant="ghost" size="icon-sm" title="编辑" onClick={() => setEditing(providerToDraft(p))}>
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button variant="ghost" size="icon-sm" title="删除" onClick={() => setRemoving(p)}>
                      <Trash2 className="h-3.5 w-3.5 text-bad/80" />
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {editing ? (
        <ProviderEditor
          key={editing.id ?? 'new'}
          draft={editing}
          onClose={() => setEditing(null)}
          onSaved={(list) => {
            qc.setQueryData(queryKeys.providers, list);
            setEditing(null);
            invalidate();
          }}
        />
      ) : null}

      {/* 从情报导入 */}
      <Dialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        width="max-w-2xl"
        title="从情报导入供应商"
        description="在「登录领取」页登录并保存过平台密钥的活动可直接一键导入；其它活动会打开预填表单，补上 API Key 即可保存。"
      >
        {importCandidates.length === 0 ? (
          <EmptyState
            icon={<Activity className="h-7 w-7" />}
            title="暂无可导入的情报"
            description="当前情报快照里没有带 API Base URL 的活动。可以先在「情报中心」同步或分析一条平台价格/活动页面。"
          />
        ) : (
          <div className="space-y-2">
            {importCandidates.map((o) => {
              const saved = savedPasskeyFor(o);
              const importing = importingOfferId === o.id;
              return (
                <div
                  key={o.id}
                  className="flex items-start gap-2 rounded-lg border border-line bg-slate-50 px-2.5 py-2 transition hover:border-accent/40 hover:bg-panel2/60"
                >
                  <button
                    type="button"
                    onClick={() => openImport(o)}
                    className="flex min-w-0 flex-1 items-start justify-between gap-3 rounded-md px-1 py-0.5 text-left"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13px] font-medium text-fg">{o.provider_name ?? o.provider_slug ?? o.title}</span>
                        <Badge variant="outline">{o.protocol ?? 'openai'}</Badge>
                        {o.free_models.length > 0 ? <Badge variant="violet">{o.free_models.length} 个免费模型</Badge> : null}
                        {saved ? (
                          <Badge variant="accent">已保存密钥 ····{saved.keyLast4 ?? '????'}</Badge>
                        ) : null}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-accent">{o.api_base_url}</div>
                      <div className="mt-0.5 truncate text-[11px] text-faint">{o.title}</div>
                    </div>
                    <CirclePlus className="mt-1 h-4 w-4 shrink-0 text-accent" />
                  </button>
                  {saved ? (
                    <Button
                      variant="primary"
                      size="sm"
                      className="mt-0.5 shrink-0"
                      loading={importing}
                      disabled={importingOfferId !== null && !importing}
                      onClick={() => void quickImport(o)}
                    >
                      <Download className="h-3 w-3" /> {saved.providerId ? '更新供应商' : '一键导入'}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Dialog>

      {/* 删除确认 */}
      <Dialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        width="max-w-md"
        title="删除供应商"
        description={removing ? `确定删除「${removing.name}」吗？其保存的 API Key、模型配置和运行状态会一并移除，且无法恢复。` : ''}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRemoving(null)}>
              取消
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing.id)}>
              <Trash2 className="h-3.5 w-3.5" /> 确认删除
            </Button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-muted">
          提示：如果只是想临时停用，可以关闭列表右侧的开关；删除不会影响目标客户端配置文件（可到「客户端配置」页移除）。
        </p>
      </Dialog>
    </div>
  );
}

// ============================================================
// 供应商卡片内嵌模型搜索与分页
// ============================================================

function ProviderModelSection({
  provider: p,
  probes,
  onProbe,
}: {
  provider: ProviderConfig;
  probes: ProbeMap;
  onProbe: (p: ProviderConfig, modelId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [freeOnly, setFreeOnly] = useState(false);
  const [limit, setLimit] = useState(PROVIDER_MODEL_PAGE_SIZE);
  const [origin, setOrigin] = useState('');

  useEffect(() => {
    setLimit(PROVIDER_MODEL_PAGE_SIZE);
  }, [query, freeOnly, origin]);

  const freeTotal = useMemo(() => p.models.filter((m) => m.free === true).length, [p.models]);
  const filtered = useMemo(
    () => filterModels(p.models, { query, filter: freeOnly ? 'free' : 'all', origin }),
    [p.models, query, freeOnly, origin],
  );
  const visible = filtered.slice(0, limit);
  const hasFilter = query.trim() !== '' || freeOnly || !!origin;

  if (p.models.length === 0) {
    return (
      <div className="mt-2.5 text-[11.5px] text-faint">
        尚未登记模型 —— 点击编辑添加，或点右侧刷新按钮自动获取模型 ID 后才能被路由
      </div>
    );
  }

  return (
    <div className="mt-2.5 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs min-w-[200px]">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`搜索 ${p.models.length} 个模型 ID / 标签…`}
            className="h-7 pr-7 pl-7 text-[11.5px]"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-faint transition hover:bg-panel2 hover:text-fg"
              title="清除模型搜索"
            >
              <X className="h-3 w-3" />
            </button>
          ) : null}
        </div>
        <Select className="h-7 w-28 text-xs" value={origin} onChange={e => setOrigin(e.target.value)} aria-label="模型归属">
          <option value="">全部归属</option>{origins.map(o => <option key={o}>{o}</option>)}
        </Select>
        <button
          type="button"
          onClick={() => setFreeOnly((v) => !v)}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] transition',
            freeOnly
              ? 'border-violet-300 bg-violet-50 font-medium text-violet-700'
              : 'border-line bg-white text-muted hover:border-line2 hover:text-fg',
          )}
          title="只显示勾选了「免费」的模型"
        >
          仅看免费 · {freeTotal}
        </button>
        <span className="text-[10.5px] text-faint">
          显示 {visible.length} / {filtered.length}
          {hasFilter ? `（共 ${p.models.length} 个）` : ''}
        </span>
      </div>

      {filtered.length === 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-line bg-panel2/30 px-3 py-3 text-[11.5px] text-faint">
          <span>没有匹配的模型。</span>
          <button
            type="button"
            className="font-medium text-accent transition hover:underline"
            onClick={() => {
              setQuery('');
              setFreeOnly(false);
              setOrigin('');
            }}
          >
            清除筛选
          </button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            {visible.map((m) => {
              const probeState = probes[`${p.id}:${m.id}`];
              const isFree = m.free === true;
              return (
                <div
                  key={m.id}
                  className={[
                    'group inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11.5px]',
                    m.enabled === false
                      ? 'border-line bg-panel2/40 text-faint line-through'
                      : isFree
                        ? 'border-accent/30 bg-accent/8 text-fg'
                        : 'border-line bg-slate-50 text-fg/90',
                  ].join(' ')}
                >
                  <span className="font-mono text-[11px]">{m.id}</span><Badge variant="outline">{modelOrigin(m.id)}</Badge>
                  {isFree ? <Badge variant="ok" className="px-1 py-0 text-[9.5px]">免费</Badge> : null}
                  {(m.tags ?? [])
                    .filter((t) => t !== 'free')
                    .map((t) => (
                      <span key={t} className="rounded bg-panel2 px-1 text-[9.5px] text-muted">
                        {t}
                      </span>
                    ))}
                  {m.inputPer1m != null || m.outputPer1m != null ? (
                    <span className="text-[10px] text-faint">
                      {m.inputPer1m != null ? `${formatMoney(m.inputPer1m, m.currency ?? 'CNY')}/M入` : ''}
                      {m.outputPer1m != null ? ` ${formatMoney(m.outputPer1m, m.currency ?? 'CNY')}/M出` : ''}
                    </span>
                  ) : null}
                  {m.quota?.value != null ? (
                    <span className="text-[10px] text-faint">额度 {m.quota.value} {m.quota.unit}</span>
                  ) : null}
                  {probeState && probeState !== 'loading' ? (
                    probeState.ok ? (
                      <span title={`${probeState.message} (${probeState.latencyMs}ms)`}>
                        <CheckCircle2 className="h-3 w-3 text-ok" />
                      </span>
                    ) : (
                      <span title={probeState.message}>
                        <XCircle className="h-3 w-3 text-bad" />
                      </span>
                    )
                  ) : null}
                  <button
                    type="button"
                    disabled={!p.enabled || probeState === 'loading'}
                    onClick={() => onProbe(p, m.id)}
                    className="rounded p-0.5 text-faint opacity-0 transition group-hover:opacity-100 hover:text-accent disabled:opacity-30"
                    title="测试该模型连通性"
                  >
                    <PlugZap className={`h-3 w-3 ${probeState === 'loading' ? 'animate-pulse text-accent' : ''}`} />
                  </button>
                </div>
              );
            })}
          </div>
          {filtered.length > visible.length ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setLimit((n) => n + PROVIDER_MODEL_PAGE_SIZE)}>
                显示更多（还有 {filtered.length - visible.length} 个）
              </Button>
              <button
                type="button"
                className="text-[11px] text-faint transition hover:text-accent"
                onClick={() => setLimit(filtered.length)}
              >
                显示全部结果
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

// ============================================================
// 供应商编辑对话框
// ============================================================

function ProviderEditor({
  draft: initial,
  onClose,
  onSaved,
}: {
  draft: ProviderDraft;
  onClose: () => void;
  onSaved: (list: ProviderConfig[]) => void;
}) {
  const [draft, setDraft] = useState<ProviderDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelFetchNote, setModelFetchNote] = useState<string | null>(null);
  const [modelQuery, setModelQuery] = useState('');
  const [modelFilter, setModelFilter] = useState<ModelFilter>('all');
  const [modelOriginFilter, setModelOriginFilter] = useState('');
  const [modelLimit, setModelLimit] = useState(PROVIDER_MODEL_PAGE_SIZE);
  const autoFetchTriedRef = useRef(false);

  const isEdit = !!draft.id;
  const freeModelCount = useMemo(() => draft.models.filter((m) => m.free).length, [draft.models]);
  const enabledModelCount = useMemo(() => draft.models.filter((m) => m.enabled).length, [draft.models]);
  const filteredModels = useMemo(
    () => filterModels(draft.models, { query: modelQuery, filter: modelFilter, origin: modelOriginFilter }),
    [draft.models, modelQuery, modelFilter, modelOriginFilter],
  );
  const visibleModels = filteredModels.slice(0, modelLimit);
  const patch = (p: Partial<ProviderDraft>) => setDraft((d) => ({ ...d, ...p }));
  const patchModel = (key: string, p: Partial<ModelDraft>) =>
    setDraft((d) => ({ ...d, models: d.models.map((m) => (m.key === key ? { ...m, ...p } : m)) }));
  const addModel = () => {
    setModelQuery('');
    setModelFilter('all');
    setModelOriginFilter('');
    setModelLimit((n) => Math.max(n, draft.models.length + 1));
    setDraft((d) => ({ ...d, models: [...d.models, emptyModel()] }));
  };
  const removeModel = (key: string) => setDraft((d) => ({ ...d, models: d.models.filter((m) => m.key !== key) }));
  const bulkSetFree = (free: boolean) => {
    const keys = new Set(filteredModels.map((m) => m.key));
    if (keys.size === 0) return;
    setDraft((d) => ({
      ...d,
      models: d.models.map((m) => (keys.has(m.key) ? { ...m, ...withFreeFlag(free, m.tags) } : m)),
    }));
    toast.success(free ? '已标记为免费' : '已取消免费', `已修改 ${keys.size} 个模型，点击「保存修改」后生效`);
  };

  /** 调用平台 /models 接口自动获取模型 ID 并合并到当前草稿。 */
  const autoFetchModels = async (silent = false) => {
    const baseUrl = draft.baseUrl.trim();
    if (!/^https?:\/\//i.test(baseUrl)) {
      if (!silent) setError('请先填写以 http:// 或 https:// 开头的 API Base URL');
      return;
    }
    let headers: Record<string, string> | undefined;
    if (draft.headersText.trim() !== '') {
      try {
        const parsed = JSON.parse(draft.headersText) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('必须是 JSON 对象');
        headers = Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
      } catch (e) {
        const message = `自定义 Headers 不是合法的 JSON 对象：${e instanceof Error ? e.message : String(e)}`;
        if (!silent) setError(message);
        return;
      }
    }
    if (!draft.apiKey.trim() && !draft.hasApiKey && !draft.slug.trim() && !draft.id) {
      if (!silent) setError('请先填写 API Key，或先登录平台保存平台密钥');
      return;
    }
    setFetchingModels(true);
    setModelFetchNote(null);
    try {
      const res = await api.providers.fetchModels({
        providerId: draft.id,
        slug: draft.slug.trim() || undefined,
        baseUrl,
        protocol: draft.protocol,
        apiKey: draft.apiKey.trim() || undefined,
        headers,
      });
      if (!res.ok) {
        const message = res.authFailed ? `${res.message}，请检查或更换 API Key` : res.message;
        setModelFetchNote(message);
        if (res.authFailed) setError(message);
        else if (!silent) toast.warn('自动获取模型 ID 失败', res.message);
        return;
      }
      const existing = new Set(draft.models.map((m) => m.id.trim()).filter(Boolean));
      const addedCount = res.models.filter((id) => !existing.has(id)).length;
      setDraft((d) => {
        const ids = new Set(d.models.map((m) => m.id.trim()).filter(Boolean));
        const baseModels = d.models.filter((m) => m.id.trim() !== '');
        const rows = res.models.filter((id) => !ids.has(id)).map((id) => emptyModel({ id }));
        return { ...d, models: [...baseModels, ...rows] };
      });
      if (addedCount > 0) {
        setModelQuery('');
        setModelFilter('all');
        setModelOriginFilter('');
        setModelLimit(PROVIDER_MODEL_PAGE_SIZE);
      }
      setError(null);
      setModelFetchNote(`已从接口获取 ${res.models.length} 个模型 ID，新增 ${addedCount} 个，保存后生效`);
      toast.success('已自动获取模型 ID', `获取 ${res.models.length} 个，新增 ${addedCount} 个`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setModelFetchNote(message);
      if (!silent) toast.error('自动获取模型 ID 失败', message);
    } finally {
      setFetchingModels(false);
    }
  };

  // 从情报导入 / 编辑空模型供应商时，若已有可用密钥或平台标识，自动尝试获取模型 ID
  useEffect(() => {
    if (autoFetchTriedRef.current) return;
    autoFetchTriedRef.current = true;
    const baseUrl = initial.baseUrl.trim();
    if (!/^https?:\/\//i.test(baseUrl)) return;
    if (initial.models.some((m) => m.id.trim() !== '')) return;
    if (!initial.hasApiKey && !initial.apiKey.trim() && !initial.slug.trim() && !initial.id) return;
    void autoFetchModels(true);
    // 仅在打开编辑框时尝试一次
  }, []);

  // 搜索/筛选变化时重置分页窗口
  useEffect(() => {
    setModelLimit(PROVIDER_MODEL_PAGE_SIZE);
  }, [modelQuery, modelFilter, modelOriginFilter]);

  const save = async () => {
    setError(null);
    const name = draft.name.trim();
    const baseUrl = draft.baseUrl.trim();
    if (!name) return setError('请填写供应商名称');
    if (!/^https?:\/\//i.test(baseUrl)) return setError('API Base URL 需要以 http:// 或 https:// 开头');
    if (!isEdit && draft.apiKey.trim() === '') return setError('新建供应商需要填写 API Key');
    if (!isEdit && draft.models.every((m) => !m.id.trim())) return setError('至少登记一个模型 ID');

    let headers: Record<string, string> | undefined;
    if (draft.headersText.trim() !== '') {
      try {
        const parsed = JSON.parse(draft.headersText) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('必须是 JSON 对象');
        headers = Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
      } catch (e) {
        return setError(`自定义 Headers 不是合法的 JSON 对象：${e instanceof Error ? e.message : String(e)}`);
      }
    }

    const models: ModelConfig[] = [];
    for (const m of draft.models) {
      const id = m.id.trim();
      if (!id) continue;
      const tags = serializeModelTags(m.tags, m.free === true);
      const free = m.free === true;
      const quota: ModelQuotaConfig | null = m.quotaEnabled
        ? {
            value: parseNum(m.quotaValue),
            unit: m.quotaUnit.trim() || 'tokens',
            resetPeriod: (RESET_PERIODS.some((r) => r.value === m.quotaResetPeriod)
              ? m.quotaResetPeriod
              : 'unknown') as NonNullable<ModelQuotaConfig['resetPeriod']>,
            resetTz: m.quotaResetTz.trim() || undefined,
            softLimitRatio: parseNum(m.quotaSoftLimit) ?? undefined,
          }
        : null;
      const model: ModelConfig = {
        id,
        label: m.label.trim() || undefined,
        free,
        enabled: m.enabled,
        tags,
        currency: m.currency || 'CNY',
        inputPer1m: parseNum(m.inputPer1m),
        outputPer1m: parseNum(m.outputPer1m),
        cacheReadPer1m: parseNum(m.cacheReadPer1m),
        contextWindow: parseNum(m.contextWindow),
        quota,
      };
      models.push(model);
    }
    if (models.length === 0) return setError('至少登记一个模型 ID');
    const seen = new Set<string>();
    for (const m of models) {
      if (seen.has(m.id)) return setError(`模型 ID 重复：${m.id}`);
      seen.add(m.id);
    }

    setSaving(true);
    try {
      const apiKey: string | null | undefined =
        draft.clearKey && isEdit ? null : draft.apiKey.trim() !== '' ? draft.apiKey.trim() : undefined;
      const list = await api.providers.save({
        id: draft.id ?? '',
        name,
        slug: draft.slug.trim() || undefined,
        protocol: draft.protocol,
        baseUrl,
        apiKey,
        models,
        priority: draft.priority,
        enabled: draft.enabled,
        headers,
        notes: draft.notes.trim() || undefined,
        limits: draft.limits,
        createdAt: isEdit ? undefined : new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      toast.success(
        isEdit ? '供应商已更新' : '供应商已添加',
        `${name} · ${models.length} 个模型 · ${models.filter((m) => m.free === true).length} 个免费模型`,
      );
      onSaved(list);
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
      width="max-w-4xl"
      title={isEdit ? `编辑供应商 · ${initial.name}` : '添加供应商'}
      description="填写平台提供的 OpenAI 兼容接口地址、密钥和模型清单。密钥仅保存在本机，不会上传到情报后端。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            {isEdit ? '保存修改' : '添加供应商'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error ? <div className="rounded-lg border border-bad/35 bg-bad/10 px-3 py-2 text-xs text-bad">{error}</div> : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="供应商名称" className="sm:col-span-1">
            <Input value={draft.name} onChange={(e) => patch({ name: e.target.value })} placeholder="例如：DeepSeek 官方 / 某免费平台" />
          </Field>
          <Field label="API 协议" hint="V1 网关仅转发 openai 协议">
            <Select value={draft.protocol} onChange={(e) => patch({ protocol: e.target.value as ProviderProtocol })}>
              {PROTOCOLS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <Field label="API Base URL" hint="通常以 /v1 结尾；本地网关会自动拼接 /chat/completions">
          <Input
            value={draft.baseUrl}
            onChange={(e) => patch({ baseUrl: e.target.value })}
            placeholder="https://api.example.com/v1"
            className="font-mono text-xs"
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="API Key"
            hint={
              isEdit && draft.hasApiKey
                ? `已保存 ····${draft.apiKeyLast4 ?? '????'}，留空表示保持不变`
                : '新建供应商必填'
            }
          >
            <Input
              type="password"
              value={draft.apiKey}
              onChange={(e) => patch({ apiKey: e.target.value, clearKey: false })}
              placeholder={isEdit && draft.hasApiKey ? '留空保持现有密钥；输入新值可替换' : 'sk-...'}
              disabled={draft.clearKey}
              autoComplete="off"
            />
            {isEdit && draft.hasApiKey ? (
              <label className="mt-1.5 inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-muted">
                <input
                  type="checkbox"
                  checked={draft.clearKey}
                  onChange={(e) => patch({ clearKey: e.target.checked, apiKey: '' })}
                  className="accent-bad"
                />
                清除已保存的密钥
              </label>
            ) : null}
          </Field>
          <Field label="情报平台标识（可选）" hint="对应情报里的 provider_slug，便于展示与对齐">
            <Input value={draft.slug} onChange={(e) => patch({ slug: e.target.value })} placeholder="例如 deepseek" className="font-mono text-xs" />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="col-span-full space-y-3 rounded-lg border border-line bg-panel2/40 p-3">
            <div className="text-xs font-semibold text-fg">上游调用保护 · 本地网关</div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="套餐用途">
                <Select value={draft.limits?.plan ?? 'api'} onChange={e => patch({ limits: { ...draft.limits, plan: e.target.value as 'api' | 'free' | 'restricted' } })}>
                  <option value="api">官方 API</option><option value="free">免费额度（标记）</option><option value="restricted">限定用途 · 禁止转发及测试</option>
                </Select>
              </Field>
              <Field label="共享限额组（可选）">
                <Input placeholder="同一账号填相同组名，勿填密钥" value={draft.limits?.account ?? ''} onChange={e => patch({ limits: { ...draft.limits, account: e.target.value } })} />
              </Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
              {(['concurrency', 'rpm', 'tpm'] as const).map(key => (
                <Field key={key} label={{ concurrency: '最大并发', rpm: '每分钟请求 RPM', tpm: '每分钟 Token TPM' }[key]}>
                  <Input type="number" min={1} step={1} placeholder={key === 'concurrency' ? '默认 2' : '按套餐填写'} value={draft.limits?.[key] ?? ''}
                    onChange={e => patch({ limits: { ...draft.limits, [key]: e.target.value === '' ? undefined : Number(e.target.value) } })} />
                </Field>
              ))}
            </div>
            <p className="text-[11px] leading-relaxed text-muted">默认按供应商共享，同组取最严限额。RPM、TPM 留空不限；TPM 预留输入估算和指定输出上限，完成后按用量校正。超限排队最多 65 秒。套餐标记不会更改模型免费标签。</p>
          </div>
          <Field label="自定义 Headers（可选，JSON 对象）" hint="会附加到每个上游请求">
            <Textarea
              value={draft.headersText}
              onChange={(e) => patch({ headersText: e.target.value })}
              rows={2}
              placeholder='{"HTTP-Referer": "https://..."}'
              className="font-mono text-[11.5px]"
            />
          </Field>
          <Field label="备注（可选）">
            <Textarea value={draft.notes} onChange={(e) => patch({ notes: e.target.value })} rows={2} placeholder="例如：新用户赠送额度、实名后解锁" />
          </Field>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-panel2/40 px-3 py-2.5">
          <div>
            <div className="text-xs font-medium text-fg">启用该供应商</div>
            <div className="mt-0.5 text-[11px] text-muted">停用后不会参与任何路由，但保留配置和密钥</div>
          </div>
          <Switch checked={draft.enabled} onChange={(v) => patch({ enabled: v })} label="启用" />
        </div>

        {/* 模型列表 */}
        <div>
          <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-fg">
                <span>模型（{draft.models.length}）</span>
                <Badge variant="outline">已启用 {enabledModelCount}</Badge>
                <Badge variant={freeModelCount > 0 ? 'violet' : 'muted'}>免费 {freeModelCount}</Badge>
              </div>
              <div className="mt-0.5 text-[11px] text-muted">
                模型 ID 必须是上游真实 ID；可点击「自动获取模型 ID」调用平台 /models 接口自动填充；免费模式只会路由勾选了「免费」的模型；标签 fast / smart / reasoning 用于 ft-fast / ft-smart / ft-reasoning 虚拟模型。
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="secondary"
                size="sm"
                loading={fetchingModels}
                disabled={!draft.baseUrl.trim() || fetchingModels}
                onClick={() => void autoFetchModels(false)}
                title="调用平台 /models 接口自动获取模型 ID"
              >
                <RefreshCw className="h-3 w-3" /> 自动获取模型 ID
              </Button>
              <Button variant="secondary" size="sm" onClick={addModel}>
                <Plus className="h-3 w-3" /> 添加模型
              </Button>
            </div>
          </div>
          {modelFetchNote ? (
            <div className="mb-2 rounded-lg border border-line bg-panel2/50 px-2.5 py-1.5 text-[11px] leading-relaxed text-muted">
              {modelFetchNote}
            </div>
          ) : null}

          {draft.models.length > 0 ? (
            <div className="mb-2 space-y-2 rounded-lg border border-line bg-panel2/30 px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-full max-w-xs min-w-[190px] flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
                  <Input
                    value={modelQuery}
                    onChange={(e) => setModelQuery(e.target.value)}
                    placeholder={`搜索 ${draft.models.length} 个模型 ID / 显示名 / 标签…`}
                    className="h-8 pr-8 pl-8 text-xs"
                  />
                  {modelQuery ? (
                    <button
                      type="button"
                      onClick={() => setModelQuery('')}
                      className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-faint transition hover:bg-panel2 hover:text-fg"
                      title="清除模型搜索"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
                <Select className="h-8 w-28 text-xs" value={modelOriginFilter} onChange={e => setModelOriginFilter(e.target.value)} aria-label="按模型归属筛选">
                  <option value="">全部归属</option>{origins.map(o => <option key={o}>{o}</option>)}
                </Select>
                <SegmentedControl
                  value={modelFilter}
                  options={[
                    { value: 'all', label: `全部 ${draft.models.length}` },
                    { value: 'free', label: `免费 ${freeModelCount}` },
                    { value: 'enabled', label: `已启用 ${enabledModelCount}` },
                    { value: 'disabled', label: `已停用 ${draft.models.length - enabledModelCount}` },
                  ]}
                  onChange={(value) => setModelFilter(value)}
                  className="flex-wrap"
                />
                <span className="ml-auto text-[11px] text-faint">
                  筛选结果 {filteredModels.length} / {draft.models.length}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                <span>批量操作当前结果（{filteredModels.length} 个）：</span>
                <button
                  type="button"
                  disabled={filteredModels.length === 0}
                  onClick={() => bulkSetFree(true)}
                  className="rounded-md border border-violet-200 bg-violet-50 px-2 py-0.5 font-medium text-violet-700 transition hover:bg-violet-100 disabled:opacity-40"
                >
                  设为免费
                </button>
                <button
                  type="button"
                  disabled={filteredModels.length === 0}
                  onClick={() => bulkSetFree(false)}
                  className="rounded-md border border-line bg-white px-2 py-0.5 font-medium text-muted transition hover:border-line2 hover:text-fg disabled:opacity-40"
                >
                  取消免费
                </button>
                <span className="text-faint">修改后需点击底部「{isEdit ? '保存修改' : '添加供应商'}」才会写入配置</span>
              </div>
            </div>
          ) : null}

          {filteredModels.length === 0 && draft.models.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-line bg-panel2/30 px-3 py-4 text-xs text-faint">
              <span>没有匹配的模型。</span>
              <button
                type="button"
                className="font-medium text-accent transition hover:underline"
                onClick={() => {
                  setModelQuery('');
                  setModelFilter('all');
                  setModelOriginFilter('');
                }}
              >
                清除搜索与筛选
              </button>
            </div>
          ) : (
            <div className="max-h-[44vh] space-y-2 overflow-y-auto pr-1">
              {visibleModels.map((m, i) => (
                <ModelRow
                  key={m.key}
                  index={i}
                  model={m}
                  onChange={(p) => patchModel(m.key, p)}
                  onRemove={() => removeModel(m.key)}
                />
              ))}
              {filteredModels.length > visibleModels.length ? (
                <div className="flex flex-wrap items-center justify-center gap-2 py-1">
                  <Button variant="ghost" size="sm" onClick={() => setModelLimit((n) => n + PROVIDER_MODEL_PAGE_SIZE)}>
                    显示更多（还有 {filteredModels.length - visibleModels.length} 个）
                  </Button>
                  <button
                    type="button"
                    className="text-[11px] text-faint transition hover:text-accent"
                    onClick={() => setModelLimit(filteredModels.length)}
                  >
                    显示全部结果
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

function ModelRow({
  index,
  model,
  onChange,
  onRemove,
}: {
  index: number;
  model: ModelDraft;
  onChange: (patch: Partial<ModelDraft>) => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(index === 0 && model.id === '' ? false : model.quotaEnabled);
  const [advanced, setAdvanced] = useState(false);

  return (
    <div className="rounded-xl border border-line bg-slate-50">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
        <Input
          value={model.id}
          onChange={(e) => onChange({ id: e.target.value })}
          placeholder="上游模型 ID，如 deepseek-chat / glm-4-flash"
          className="h-8 min-w-[180px] flex-1 font-mono text-xs"
        />
        <Input
          value={model.label}
          onChange={(e) => onChange({ label: e.target.value })}
          placeholder="显示名（可选）"
          className="h-8 w-[130px] text-xs"
        />
        <Input
          value={model.tags}
          onChange={(e) => onChange(tagsEditPatch(e.target.value, model.tags))}
          placeholder="标签：fast, smart"
          className="h-8 w-[142px] font-mono text-[11px]"
          title="逗号分隔：free / fast / smart / reasoning 或自定义标签"
        />
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-line px-2 py-1.5 text-[11.5px] text-muted">
          <input
            type="checkbox"
            checked={model.free}
            onChange={(e) => onChange(withFreeFlag(e.target.checked, model.tags))}
            className="accent-[#2563eb]"
          />
          免费
        </label>
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-line px-2 py-1.5 text-[11.5px] text-muted" title="停用后不参与路由">
          <input
            type="checkbox"
            checked={model.enabled}
            onChange={(e) => onChange({ enabled: e.target.checked })}
            className="accent-[#2563eb]"
          />
          启用
        </label>
        <button
          type="button"
          onClick={() => setAdvanced((v) => !v)}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[11.5px] text-muted transition hover:bg-panel2 hover:text-fg"
        >
          价格与额度 {advanced ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="rounded p-1.5 text-faint transition hover:bg-bad/15 hover:text-bad"
          title="移除该模型"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {advanced ? (
        <div className="space-y-3 border-t border-line px-3 py-3">
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-muted">计费单价（每 100 万 tokens，用于成本估算；免费模型可留空）</div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <div>
                <Label className="mb-1 text-[10.5px]">输入价格</Label>
                <Input
                  value={model.inputPer1m}
                  onChange={(e) => onChange({ inputPer1m: e.target.value })}
                  placeholder="0"
                  className="h-8 text-xs"
                  inputMode="decimal"
                />
              </div>
              <div>
                <Label className="mb-1 text-[10.5px]">输出价格</Label>
                <Input
                  value={model.outputPer1m}
                  onChange={(e) => onChange({ outputPer1m: e.target.value })}
                  placeholder="0"
                  className="h-8 text-xs"
                  inputMode="decimal"
                />
              </div>
              <div>
                <Label className="mb-1 text-[10.5px]">缓存读取</Label>
                <Input
                  value={model.cacheReadPer1m}
                  onChange={(e) => onChange({ cacheReadPer1m: e.target.value })}
                  placeholder="可选"
                  className="h-8 text-xs"
                  inputMode="decimal"
                />
              </div>
              <div>
                <Label className="mb-1 text-[10.5px]">货币</Label>
                <Select value={model.currency} onChange={(e) => onChange({ currency: e.target.value })} className="h-8 text-xs">
                  <option value="CNY">CNY ¥</option>
                  <option value="USD">USD $</option>
                </Select>
              </div>
              <div>
                <Label className="mb-1 text-[10.5px]">上下文窗口</Label>
                <Input
                  value={model.contextWindow}
                  onChange={(e) => onChange({ contextWindow: e.target.value })}
                  placeholder="128000"
                  className="h-8 text-xs"
                  inputMode="numeric"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1.5 inline-flex cursor-pointer items-center gap-2 text-[11.5px] font-medium text-muted">
              <input
                type="checkbox"
                checked={model.quotaEnabled}
                onChange={(e) => {
                  onChange({ quotaEnabled: e.target.checked });
                  setOpen(e.target.checked);
                }}
                className="accent-[#2563eb]"
              />
              配置免费额度（用于免费模式自动切换：用完后自动换下一个免费模型）
            </label>
            {model.quotaEnabled || open ? (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <div>
                  <Label className="mb-1 text-[10.5px]">额度总量</Label>
                  <Input
                    value={model.quotaValue}
                    onChange={(e) => onChange({ quotaValue: e.target.value })}
                    placeholder="如 1000000"
                    className="h-8 text-xs"
                    inputMode="decimal"
                    disabled={!model.quotaEnabled}
                  />
                </div>
                <div>
                  <Label className="mb-1 text-[10.5px]">单位</Label>
                  <Select
                    value={model.quotaUnit}
                    onChange={(e) => onChange({ quotaUnit: e.target.value })}
                    className="h-8 text-xs"
                    disabled={!model.quotaEnabled}
                  >
                    <option value="tokens">tokens</option>
                    <option value="requests">requests 请求数</option>
                    <option value="credits">credits 额度点</option>
                  </Select>
                </div>
                <div>
                  <Label className="mb-1 text-[10.5px]">重置周期</Label>
                  <Select
                    value={model.quotaResetPeriod}
                    onChange={(e) => onChange({ quotaResetPeriod: e.target.value })}
                    className="h-8 text-xs"
                    disabled={!model.quotaEnabled}
                  >
                    {RESET_PERIODS.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label className="mb-1 text-[10.5px]">重置时区</Label>
                  <Input
                    value={model.quotaResetTz}
                    onChange={(e) => onChange({ quotaResetTz: e.target.value })}
                    placeholder="Asia/Shanghai"
                    className="h-8 text-xs"
                    disabled={!model.quotaEnabled}
                  />
                </div>
                <div>
                  <Label className="mb-1 text-[10.5px]">软上限比例</Label>
                  <Input
                    value={model.quotaSoftLimit}
                    onChange={(e) => onChange({ quotaSoftLimit: e.target.value })}
                    placeholder="0.98"
                    className="h-8 text-xs"
                    inputMode="decimal"
                    disabled={!model.quotaEnabled}
                  />
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
