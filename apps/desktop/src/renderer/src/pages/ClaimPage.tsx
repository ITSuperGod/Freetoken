import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  CircleStop,
  Clock3,
  CornerDownLeft,
  Download,
  ExternalLink,
  Gauge,
  Globe,
  History,
  Home,
  KeyRound,
  ListChecks,
  Loader2,
  LogIn,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import type { ClaimPlaybook, ClaimStep, IntelProvider, Offer } from '@freetoken/core';
import { resolveClaimSteps } from '@freetoken/core';
import type { ClaimSessionInfo, ClaimStepEvent, PlatformKeyRecord, PlatformKeyStatus } from '@shared/api';
import { api, queryKeys } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import {
  formatQuota,
  offerKindLabel,
  offerStatusInfo,
  playbookKindLabel,
  providerDisplayName,
  stepActionLabel,
} from '@/lib/intel';
import { toast, useUiStore } from '@/stores/ui';
import { Badge, Button, EmptyState, Input, Select, Textarea } from '@/components/ui';
import { cn } from '@/lib/utils';

interface PlatformEntry {
  slug: string;
  name: string;
  url: string;
  website?: string | null;
  apiBaseUrl?: string | null;
  protocol?: string;
  offers: number;
}

const KEY_STATUS_INFO: Record<PlatformKeyStatus, { label: string; variant: 'ok' | 'warn' | 'bad' | 'accent' | 'muted' }> = {
  valid: { label: '有效', variant: 'ok' },
  saved: { label: '已保存', variant: 'accent' },
  expired: { label: '已过期', variant: 'bad' },
  error: { label: '查询失败', variant: 'warn' },
  unknown: { label: '待验证', variant: 'muted' },
};

function formatQuotaNumber(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

export function ClaimPage() {
  const qc = useQueryClient();
  const focusOfferId = useUiStore((s) => s.claimFocusOfferId);
  const clearFocus = useUiStore((s) => s.clearClaimFocus);
  const gotoRequest = useUiStore((s) => s.claimGotoRequest);
  const clearClaimGoto = useUiStore((s) => s.clearClaimGoto);
  const sideCollapsed = useUiStore((s) => s.claimSideCollapsed);
  const toggleClaimSide = useUiStore((s) => s.toggleClaimSide);
  const { data: intel } = useQuery({ queryKey: queryKeys.intel, queryFn: () => api.intel.state(), staleTime: 10_000 });
  const { data: session } = useQuery({ queryKey: queryKeys.claimSession, queryFn: () => api.claim.session() });
  const { data: claimLogs = [] } = useQuery({ queryKey: queryKeys.claimLogs, queryFn: () => api.claim.logs(30), refetchInterval: 10_000 });
  const { data: passkeys = [] } = useQuery({ queryKey: queryKeys.passkeys, queryFn: () => api.passkeys.list(), staleTime: 5000 });
  const { data: gatewayStatus } = useQuery({ queryKey: queryKeys.gatewayStatus, queryFn: () => api.gateway.status(), refetchInterval: 8000 });

  const snapshot = intel?.snapshot ?? null;
  const providers: IntelProvider[] = snapshot?.providers ?? [];
  const offers: Offer[] = snapshot?.offers ?? [];

  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [playbookIndex, setPlaybookIndex] = useState(0);
  const [stepStates, setStepStates] = useState<Record<number, ClaimStepEvent>>({});
  const [starting, setStarting] = useState(false);
  const [acting, setActing] = useState(false);
  const [humanInput, setHumanInput] = useState('');
  const [reporting, setReporting] = useState(false);
  const [reportNote, setReportNote] = useState('');
  const [customPlatform, setCustomPlatform] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [address, setAddress] = useState('');
  const addressEditingRef = useRef(false);
  const [keyInput, setKeyInput] = useState('');
  const [keyBusy, setKeyBusy] = useState<'save' | 'check' | 'import' | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const boundsRef = useRef({ x: 0, y: 0, width: 0, height: 0 });

  // 从情报卡片跳转过来时，聚焦对应活动
  useEffect(() => {
    if (focusOfferId !== null) {
      setSelectedId(focusOfferId);
      setPlaybookIndex(0);
      clearFocus();
    }
  }, [focusOfferId, clearFocus]);

  // 默认选中第一个可领取活动
  useEffect(() => {
    if (selectedId === null && offers.length > 0) {
      const first = offers.find((o) => o.claim_playbooks.length > 0 && o.status !== 'expired') ?? offers[0];
      if (first) setSelectedId(first.id);
    }
  }, [offers, selectedId]);

  // 订阅 is handled globally, but we also need step events locally:
  useEffect(() => {
    const off = api.events.on('claim:event', (raw) => {
      const payload = raw as { type: string; step?: ClaimStepEvent };
      if (payload?.type === 'state' && payload.step) {
        const step = payload.step;
        setStepStates((s) => ({ ...s, [step.index]: step }));
      }
    });
    return () => off();
  }, []);

  const selectedOffer = useMemo(() => offers.find((o) => o.id === selectedId) ?? null, [offers, selectedId]);
  const selectedProvider = selectedOffer ? providers.find((p) => p.slug === selectedOffer.provider_slug) ?? null : null;
  const activePlaybook: ClaimPlaybook | null = selectedOffer?.claim_playbooks[playbookIndex] ?? null;
  const playbookSteps = useMemo<ClaimStep[]>(() => resolveClaimSteps(activePlaybook), [activePlaybook]);

  const sendBounds = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const next = {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
    const prev = boundsRef.current;
    if (prev.x === next.x && prev.y === next.y && prev.width === next.width && prev.height === next.height) return;
    boundsRef.current = next;
    void api.claim.setBounds(next).catch(() => undefined);
  }, []);

  // 容器尺寸/位置变化时同步内嵌浏览器区域；离开页面时隐藏
  useLayoutEffect(() => {
    sendBounds();
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      requestAnimationFrame(sendBounds);
    });
    ro.observe(el);
    window.addEventListener('resize', sendBounds);
    const t = window.setTimeout(sendBounds, 80);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', sendBounds);
      window.clearTimeout(t);
    };
  }, [sendBounds, session?.id, manualOpen, sideCollapsed]);

  // 地址栏跟随内嵌页面 URL（用户正在编辑时不覆盖输入）
  useEffect(() => {
    if (session?.url && !addressEditingRef.current) setAddress(session.url);
  }, [session?.url]);

  useEffect(() => {
    return () => {
      // 离开页面时把内嵌视图移出可视区域（保留会话，下次进入恢复）
      void api.claim.setBounds({ x: 0, y: 0, width: 0, height: 0 }).catch(() => undefined);
    };
  }, []);

  // 会话 id 变更时重置步骤状态
  useEffect(() => {
    setStepStates({});
    setHumanInput('');
    setReportNote('');
  }, [session?.id]);

  const filteredOffers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return offers
      .filter((o) => {
        if (!q) return true;
        const name = providerDisplayName(o, providers).toLowerCase();
        return [o.title, name, o.provider_slug ?? '', ...o.free_models].join(' ').toLowerCase().includes(q);
      })
      .sort((a, b) => {
        const pa = a.claim_playbooks.length > 0 ? 0 : 1;
        const pb = b.claim_playbooks.length > 0 ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return (b.id ?? 0) - (a.id ?? 0);
      });
  }, [offers, providers, search]);

  const platforms: PlatformEntry[] = useMemo(() => {
    const withOffer = new Map<string, number>();
    for (const o of offers) {
      if (o.provider_slug) withOffer.set(o.provider_slug, (withOffer.get(o.provider_slug) ?? 0) + 1);
    }
    return providers
      .map((p) => ({
        slug: p.slug,
        name: p.name,
        url: p.console_url || p.website || '',
        website: p.website,
        apiBaseUrl: p.api_base_url,
        protocol: p.protocol,
        offers: withOffer.get(p.slug) ?? 0,
      }))
      .filter((p) => !!p.url)
      .sort((a, b) => b.offers - a.offers || a.name.localeCompare(b.name));
  }, [providers, offers]);

  const startSession = async (input: {
    offerId: number | null;
    providerSlug: string;
    title: string;
    startUrl: string;
    playbook: ClaimPlaybook | null;
    platformName?: string;
    baseUrl?: string | null;
    protocol?: string;
    models?: string[];
    quota?: Offer['quota'];
  }) => {
    if (!input.startUrl.trim()) {
      toast.warn('没有可打开的地址', '该平台未登记官网/控制台链接，请到「手动打开平台」中输入网址');
      return;
    }
    setStarting(true);
    try {
      sendBounds();
      const rect = boundsRef.current.width >= 20 ? boundsRef.current : { x: 280, y: 140, width: 760, height: 560 };
      const info = await api.claim.start(
        {
          offerId: input.offerId,
          providerSlug: input.providerSlug,
          title: input.title,
          startUrl: input.startUrl,
          playbook: input.playbook,
          partitionKey: input.providerSlug,
          platformName: input.platformName,
          baseUrl: input.baseUrl ?? null,
          protocol: input.protocol,
          models: input.models,
          quota: input.quota,
        },
        rect,
      );
      qc.setQueryData(queryKeys.claimSession, info);
      setStepStates({});
      setManualOpen(false);
      if (!input.playbook || resolveClaimSteps(input.playbook).length === 0) {
        toast.info('已打开平台页面', '登录后按页面提示手动领取；遇到验证码/短信验证请手动完成');
      } else {
        toast.info('已打开平台登录页', '请先完成平台登录，然后点击右侧「我已登录，开始执行攻略」');
      }
    } catch (err) {
      toast.error('打开平台页面失败', err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  const offerMeta = (offer: Offer | null, provider: IntelProvider | null) => ({
    platformName: provider?.name ?? offer?.provider_name ?? offer?.provider_slug ?? offer?.title,
    baseUrl: offer?.api_base_url ?? provider?.api_base_url ?? null,
    protocol: offer?.protocol ?? provider?.protocol ?? 'openai',
    models: offer?.free_models ?? [],
    quota: offer?.quota,
  });

  const openSelected = (withPlaybook: boolean) => {
    if (!selectedOffer) return;
    const startUrl =
      selectedProvider?.console_url ||
      selectedProvider?.website ||
      selectedOffer.source_url ||
      selectedOffer.api_base_url ||
      '';
    void startSession({
      offerId: selectedOffer.id,
      providerSlug: selectedOffer.provider_slug ?? selectedProvider?.slug ?? 'platform',
      title: selectedOffer.title,
      startUrl,
      playbook: withPlaybook ? activePlaybook : null,
      ...offerMeta(selectedOffer, selectedProvider),
    });
  };

  const runPlaybook = async () => {
    if (!activePlaybook || !session) return;
    const steps = resolveClaimSteps(activePlaybook);
    if (steps.length === 0) {
      toast.warn('该活动暂无可用攻略', '请按页面提示手动领取');
      return;
    }
    setStepStates({});
    setActing(true);
    try {
      await api.claim.runPlaybook({ playbook: { ...activePlaybook, steps }, variables: {} });
    } catch (err) {
      toast.error('启动攻略失败', err instanceof Error ? err.message : String(err));
    } finally {
      setActing(false);
    }
  };

  const continueHuman = async () => {
    try {
      await api.claim.continue({ value: humanInput.trim() || undefined });
      setHumanInput('');
    } catch (err) {
      toast.error('继续失败', err instanceof Error ? err.message : String(err));
    }
  };

  const stopSession = async () => {
    await api.claim.stop().catch(() => undefined);
    qc.setQueryData(queryKeys.claimSession, null);
    setStepStates({});
  };

  const report = async (ok: boolean) => {
    if (!session) return;
    setReporting(true);
    try {
      const offer = offers.find((o) => o.id === session.offerId) ?? null;
      const extractedText = session.extracted.map((e) => `${e.label}=${e.value}`).join('; ');
      const res = await api.intel.report({
        offerId: session.offerId,
        providerId: selectedProvider?.id ?? null,
        platform: session.providerSlug ?? session.title,
        kind: 'claim',
        ok,
        errorCode: ok ? null : 'claim_failed',
        note: [reportNote.trim(), extractedText].filter(Boolean).join(' | ').slice(0, 500) || null,
        meta: {
          offer_title: offer?.title ?? session.title,
          session_id: session.id,
          extracted: session.extracted,
          human_only: !session.playbookName,
        },
      });
      if (res.localOnly) {
        toast.warn(ok ? '已记录领取成功（离线）' : '已记录领取失败（离线）', '后端暂不可达，结果已加入补报队列，恢复联网后自动上报');
      } else {
        toast.success(ok ? '已上报领取成功' : '已上报领取失败', `报告 #${res.id} · 帮助其他用户判断活动是否有效`);
      }
      void qc.invalidateQueries({ queryKey: queryKeys.claimLogs });
      setReportNote('');
      if (ok) {
        // 成功后关闭内嵌视图，避免残留
        await stopSession();
      }
    } catch (err) {
      toast.error('上报告失败', err instanceof Error ? err.message : String(err));
    } finally {
      setReporting(false);
    }
  };

  const openManual = async () => {
    const platform = platforms.find((p) => p.slug === customPlatform);
    const url = customUrl.trim() || platform?.url || '';
    if (!url) {
      toast.warn('请选择平台或填写网址');
      return;
    }
    await startSession({
      offerId: null,
      providerSlug: platform?.slug ?? 'manual',
      title: platform?.name ?? '手动登录',
      startUrl: url,
      playbook: null,
      platformName: platform?.name ?? '手动登录',
      baseUrl: platform?.apiBaseUrl ?? null,
      protocol: platform?.protocol ?? 'openai',
      models: [],
    });
  };

  /** 在领取页内嵌浏览器打开任意链接（无会话则新建，同平台会话则直接跳转）。 */
  const openInternalUrl = (url: string) => {
    if (!url) return;
    useUiStore.getState().openUrlInClaim(url, {
      offerId: selectedOffer?.id ?? null,
      providerSlug: selectedOffer?.provider_slug ?? selectedProvider?.slug,
      title: selectedOffer?.title ?? selectedProvider?.name,
    });
  };

  const goAddress = async () => {
    const raw = address.trim();
    if (!raw) return;
    if (!session) {
      await startSession({
        offerId: selectedOffer?.id ?? null,
        providerSlug: selectedOffer?.provider_slug ?? selectedProvider?.slug ?? 'manual',
        title: selectedOffer?.title ?? selectedProvider?.name ?? '内嵌网页',
        startUrl: raw,
        playbook: null,
        ...offerMeta(selectedOffer, selectedProvider),
      });
      return;
    }
    try {
      await api.claim.goto(raw);
      addressEditingRef.current = false;
    } catch (err) {
      toast.error('打开网址失败', err instanceof Error ? err.message : String(err));
    }
  };

  // 站内链接/情报原文等一键跳转请求：在内嵌浏览器中打开（跨平台时切换独立会话）
  useEffect(() => {
    if (!gotoRequest) return;
    clearClaimGoto();
    const req = gotoRequest;
    const offer = req.offerId != null ? offers.find((o) => o.id === req.offerId) ?? null : null;
    const provider = offer ? providers.find((p) => p.slug === offer.provider_slug) ?? null : null;
    if (req.offerId != null) {
      setSelectedId(req.offerId);
      setPlaybookIndex(0);
    }
    const providerSlug = req.providerSlug ?? offer?.provider_slug ?? provider?.slug ?? 'web';
    const sameSession =
      !!session &&
      (session.providerSlug ?? 'web') === providerSlug &&
      (req.offerId == null || session.offerId === req.offerId || session.offerId == null);
    if (sameSession) {
      void api.claim.goto(req.url).catch((err) => {
        toast.error('打开链接失败', err instanceof Error ? err.message : String(err));
      });
      return;
    }
    void startSession({
      offerId: req.offerId ?? null,
      providerSlug,
      title: req.title ?? offer?.title ?? provider?.name ?? '内嵌网页',
      startUrl: req.url,
      playbook: null,
      ...offerMeta(offer, provider),
    });
  }, [gotoRequest]);

  // 当前平台 slug 与已保存密钥记录
  const keySlug = selectedOffer
    ? selectedOffer.provider_slug ??
      selectedProvider?.slug ??
      (session?.providerSlug && session.providerSlug !== 'manual' && session.providerSlug !== 'web'
        ? session.providerSlug
        : 'platform')
    : session?.providerSlug && session.providerSlug !== 'manual'
      ? session.providerSlug
      : null;
  const keyRecord: PlatformKeyRecord | null = keySlug
    ? passkeys.find((p) => p.platformSlug === keySlug) ?? null
    : null;
  const importBaseUrl = keySlug
    ? keyRecord?.baseUrl ?? selectedOffer?.api_base_url ?? selectedProvider?.api_base_url ?? null
    : null;

  const keyBaseMeta = () => {
    if (!keySlug) throw new Error('当前没有可保存密钥的平台');
    const meta = offerMeta(selectedOffer, selectedProvider);
    return {
      platformSlug: keySlug,
      platformName: selectedProvider?.name ?? selectedOffer?.provider_name ?? meta.platformName,
      offerId: selectedOffer?.id ?? session?.offerId ?? null,
      baseUrl: keyRecord?.baseUrl ?? meta.baseUrl,
      protocol: meta.protocol,
      models: meta.models,
      quota: meta.quota,
    };
  };

  const savePasskey = async (apiKeyOverride?: string) => {
    if (!keySlug) return;
    const apiKey = (apiKeyOverride ?? keyInput).trim();
    if (!apiKey) {
      toast.warn('请填写或从页面提取 API Key');
      return;
    }
    setKeyBusy('save');
    try {
      await api.passkeys.save({ ...keyBaseMeta(), apiKey });
      void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
      setKeyInput('');
      toast.success('平台密钥已保存', `已加密保存在本机（${keySlug}），可用于剩余额度查询与一键导入`);
    } catch (err) {
      toast.error('保存密钥失败', err instanceof Error ? err.message : String(err));
    } finally {
      setKeyBusy(null);
    }
  };

  const checkPasskey = async () => {
    if (!keySlug) return;
    setKeyBusy('check');
    try {
      const record = await api.passkeys.check(keySlug);
      void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
      if (record.status === 'expired') {
        toast.warn('平台密钥已过期', record.statusMessage ?? '请重新登录平台获取新的 API Key');
      } else if (record.status === 'valid') {
        toast.success('密钥有效', record.quotaInfo?.message ?? record.statusMessage ?? '查询成功');
      } else {
        toast.info('额度查询完成', record.statusMessage ?? record.quotaInfo?.message ?? '平台未返回余额');
      }
    } catch (err) {
      toast.error('查询剩余额度失败', err instanceof Error ? err.message : String(err));
    } finally {
      setKeyBusy(null);
    }
  };

  const importPasskey = async () => {
    if (!keySlug) return;
    if (!importBaseUrl) {
      toast.warn('缺少 API Base URL', '该活动/平台未登记 API Base URL，无法一键导入供应商');
      return;
    }
    setKeyBusy('import');
    try {
      const meta = keyBaseMeta();
      const res = await api.passkeys.importToProvider({
        platformSlug: keySlug,
        platformName: meta.platformName,
        offerId: meta.offerId,
        baseUrl: importBaseUrl,
        protocol: meta.protocol,
        models: meta.models,
        quota: meta.quota,
        apiKey: keyInput.trim() || undefined,
      });
      setKeyInput('');
      void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
      void qc.invalidateQueries({ queryKey: queryKeys.providers });
      void qc.invalidateQueries({ queryKey: queryKeys.gatewayRuntime });
      void qc.invalidateQueries({ queryKey: queryKeys.clients });
      toast.success(res.created ? '已一键导入供应商' : '已更新供应商配置', `${res.provider.name} · 密钥尾号 ${res.apiKeyLast4}，本地网关已同步`);
    } catch (err) {
      toast.error('一键导入失败', err instanceof Error ? err.message : String(err));
    } finally {
      setKeyBusy(null);
    }
  };

  const removePasskey = async () => {
    if (!keySlug) return;
    try {
      await api.passkeys.remove(keySlug);
      void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
      setKeyInput('');
      toast.info('已删除本地保存的平台密钥');
    } catch (err) {
      toast.error('删除密钥失败', err instanceof Error ? err.message : String(err));
    }
  };

  const hasSession = !!session;
  const isWaitingHuman = session?.status === 'waiting_human';
  const isRunning = session?.status === 'running';
  const isFinished = session?.status === 'finished';
  const isError = session?.status === 'error';
  const canRunOnSession =
    hasSession &&
    !!selectedOffer &&
    (session?.offerId === selectedOffer.id ||
      (session?.providerSlug != null && session.providerSlug === selectedOffer.provider_slug));

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden">
      {/* 左栏：活动与平台（支持收起/展开） */}
      {sideCollapsed ? (
        <aside className="flex w-11 shrink-0 flex-col items-center gap-2.5 border-r border-line bg-white py-3">
          <button
            type="button"
            onClick={toggleClaimSide}
            className="rounded-md p-1.5 text-muted transition hover:bg-panel2 hover:text-fg"
            title="展开活动列表"
          >
            <ChevronsRight className="h-4 w-4" />
          </button>
          <KeyRound className="h-4 w-4 text-accent" />
          <span
            className="mt-1 text-[10.5px] font-medium tracking-widest text-muted"
            style={{ writingMode: 'vertical-rl' }}
          >
            登录领取
          </span>
        </aside>
      ) : (
      <aside className="flex w-[292px] shrink-0 flex-col border-r border-line bg-white">
        <div className="space-y-2.5 border-b border-line px-3.5 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-1.5 text-[13px] font-semibold text-fg">
              <KeyRound className="h-3.5 w-3.5 text-accent" /> 登录领取
            </h2>
            <div className="flex items-center gap-1">
              <Badge variant="outline">{offers.length} 个活动</Badge>
              <button
                type="button"
                onClick={toggleClaimSide}
                className="rounded-md p-1 text-muted transition hover:bg-panel2 hover:text-fg"
                title="收起左栏"
              >
                <ChevronsLeft className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索平台或活动…"
              className="h-8 pl-7 text-xs"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2.5 py-2.5">
          {filteredOffers.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs leading-relaxed text-muted">
              {offers.length === 0
                ? '暂无可领取的活动。可以先到「情报中心」同步或分析活动链接。'
                : '没有匹配的活动。'}
            </p>
          ) : (
            <div className="space-y-1.5">
              {filteredOffers.map((o) => {
                const active = o.id === selectedId;
                const status = offerStatusInfo(o.status);
                const playable = o.claim_playbooks.length > 0;
                return (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(o.id);
                      setPlaybookIndex(0);
                      setManualOpen(false);
                    }}
                    className={cn(
                      'w-full rounded-lg border px-2.5 py-2 text-left transition-all',
                      active
                        ? 'border-accent/45 bg-accent/10 shadow-[0_0_0_1px_rgba(56,189,248,0.12)]'
                        : 'border-transparent bg-panel2/40 hover:border-line2 hover:bg-panel2/70',
                    )}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <span className="min-w-0 text-[12.5px] leading-snug font-medium text-fg">
                        {providerDisplayName(o, providers)}
                      </span>
                      <Badge variant={status.variant} className="shrink-0 px-1 py-0 text-[9.5px]">
                        {status.label}
                      </Badge>
                    </div>
                    <div className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-muted">{o.title}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-faint">
                      <span className="rounded bg-panel2 px-1 py-0.5">{offerKindLabel(o.kind)}</span>
                      {playable ? (
                        <span className="inline-flex items-center gap-0.5 text-accent/90">
                          <ListChecks className="h-2.5 w-2.5" /> {o.claim_playbooks.length} 个攻略
                        </span>
                      ) : (
                        <span>仅手动</span>
                      )}
                      <span className="truncate">{formatQuota(o)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* 手动打开任意平台 */}
          <div className="mt-3 rounded-lg border border-line/80 bg-panel2/30 px-2.5 py-2">
            <button
              type="button"
              onClick={() => setManualOpen((v) => !v)}
              className="flex w-full items-center justify-between text-[11.5px] font-medium text-muted hover:text-fg"
            >
              <span className="inline-flex items-center gap-1.5">
                <Globe className="h-3.5 w-3.5" /> 手动打开平台登录
              </span>
              {manualOpen ? <X className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            {manualOpen ? (
              <div className="mt-2 space-y-2">
                <Select
                  value={customPlatform}
                  onChange={(e) => setCustomPlatform(e.target.value)}
                  className="h-8 text-xs"
                >
                  <option value="">选择平台（可选）</option>
                  {platforms.map((p) => (
                    <option key={p.slug} value={p.slug}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                <Input
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="或直接输入登录/控制台网址"
                  className="h-8 text-xs"
                />
                <Button variant="secondary" size="sm" className="w-full" loading={starting} onClick={() => void openManual()}>
                  <Globe className="h-3 w-3" /> 打开网页
                </Button>
                <p className="text-[10.5px] leading-relaxed text-faint">
                  按平台隔离持久化 Cookie（persist:platform-&lt;slug&gt;），登录一次后下次无需重复登录。
                </p>
              </div>
            ) : null}
          </div>
        </div>

        {/* 最近领取日志 */}
        <div className="max-h-[172px] shrink-0 overflow-y-auto border-t border-line px-3 py-2.5">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-muted">
            <History className="h-3 w-3" /> 最近领取记录
          </div>
          {claimLogs.length === 0 ? (
            <p className="text-[10.5px] text-faint">还没有领取上报记录</p>
          ) : (
            <ul className="space-y-1">
              {claimLogs.slice(0, 8).map((l) => (
                <li key={l.id} className="flex items-center gap-1.5 text-[10.5px]">
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', l.ok ? 'bg-ok' : 'bg-bad/80')} />
                  <span className="min-w-0 flex-1 truncate text-muted">{l.platform}</span>
                  <span className="shrink-0 text-faint">{formatRelativeTime(l.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
      )}

      {/* 中间：内嵌浏览器区域 */}
      <section className="flex min-w-0 flex-1 flex-col bg-slate-50">
        {/* 浏览器工具栏 */}
        <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line bg-white px-3">
          <button
            type="button"
            disabled={!session?.canGoBack}
            onClick={() => void api.claim.navigate('back')}
            className="rounded-md p-1.5 text-muted transition hover:bg-panel2 hover:text-fg disabled:opacity-30"
            title="后退"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!session?.canGoForward}
            onClick={() => void api.claim.navigate('forward')}
            className="rounded-md p-1.5 text-muted transition hover:bg-panel2 hover:text-fg disabled:opacity-30"
            title="前进"
          >
            <ArrowRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!session}
            onClick={() => void api.claim.navigate(session?.loading ? 'stop' : 'reload')}
            className="rounded-md p-1.5 text-muted transition hover:bg-panel2 hover:text-fg disabled:opacity-30"
            title={session?.loading ? '停止加载' : '刷新'}
          >
            <RefreshCw className={cn('h-4 w-4', session?.loading && 'animate-spin')} />
          </button>
          <button
            type="button"
            disabled={!session}
            onClick={() => void api.claim.navigate('home')}
            className="rounded-md p-1.5 text-muted transition hover:bg-panel2 hover:text-fg disabled:opacity-30"
            title="回到起始页"
          >
            <Home className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!session}
            onClick={() => void api.claim.scroll('left')}
            className="rounded-md p-1.5 text-muted transition hover:bg-panel2 hover:text-fg disabled:opacity-30"
            title="向左滑动页面"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={!session}
            onClick={() => void api.claim.scroll('right')}
            className="rounded-md p-1.5 text-muted transition hover:bg-panel2 hover:text-fg disabled:opacity-30"
            title="向右滑动页面"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <form
            className="mx-1 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line bg-slate-50 px-2.5 transition focus-within:border-accent/60 focus-within:bg-white"
            onSubmit={(e) => {
              e.preventDefault();
              void goAddress();
            }}
          >
            {session?.loading ? (
              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-accent" />
            ) : session ? (
              <span className="h-2 w-2 shrink-0 rounded-full bg-ok/80" />
            ) : (
              <Globe className="h-3 w-3 shrink-0 text-faint" />
            )}
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              onFocus={() => {
                addressEditingRef.current = true;
              }}
              onBlur={() => {
                addressEditingRef.current = false;
                if (!session) setAddress('');
              }}
              placeholder={session ? '输入网址后回车，在当前内嵌浏览器中打开' : '输入网址后回车，在内嵌浏览器中打开'}
              className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-muted outline-none placeholder:text-faint"
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="submit"
              className="rounded p-0.5 text-muted transition hover:bg-panel2 hover:text-accent"
              title="在当前内嵌浏览器中打开（回车）"
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
            </button>
          </form>
          {hasSession ? (
            <Button variant="danger" size="sm" onClick={() => void stopSession()}>
              <X className="h-3 w-3" /> 关闭页面
            </Button>
          ) : null}
        </div>

        {/* 内嵌浏览器占位容器：WebContentsView 会按该区域坐标叠加显示 */}
        <div className="relative min-h-0 flex-1 p-3">
          <div
            ref={containerRef}
            className="relative h-full w-full overflow-hidden rounded-xl border border-line bg-white"
          >
            {!hasSession ? (
              <div className="flex h-full items-center justify-center p-6">
                <div className="max-w-md text-center">
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10">
                    <KeyRound className="h-5 w-5 text-accent" />
                  </div>
                  <h3 className="text-[15px] font-semibold text-fg">登录平台账号，一键领取免费额度</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-muted">
                    左侧选择一个活动后点击下方按钮，会用独立会话（Cookie 持久化）在内嵌浏览器中打开平台登录页。登录、短信/邮箱验证、人机验证都由你亲自完成，FreeToken 不会绕过平台风控。
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <Button
                      variant="primary"
                      loading={starting}
                      disabled={!selectedOffer}
                      onClick={() => openSelected(!!activePlaybook)}
                    >
                      <Sparkles className="h-3.5 w-3.5" /> 打开平台登录页
                    </Button>
                    {selectedOffer?.source_url ? (
                      <Button variant="secondary" onClick={() => openInternalUrl(selectedOffer.source_url!)}>
                        <ExternalLink className="h-3.5 w-3.5" /> 先看活动原文
                      </Button>
                    ) : null}
                  </div>
                  {selectedOffer ? (
                    <p className="mt-3 text-[11px] text-faint">
                      当前选中：{providerDisplayName(selectedOffer, providers)} · {selectedOffer.title}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : (
              // 会话已打开：WebContentsView 覆盖在此区域上；在后面放一个浅色底占位（加载前可见）
              <div className="flex h-full w-full items-center justify-center bg-white/95 text-xs text-slate-500">
                {session?.loading ? '页面加载中…' : ''}
              </div>
            )}
          </div>

          {/* 底部提示条 */}
          <div className="mt-2 flex h-7 items-center justify-between px-1 text-[11px] text-faint">
            <div className="flex min-w-0 items-center gap-2">
              {hasSession ? (
                <>
                  <Badge
                    variant={
                      isWaitingHuman
                        ? 'warn'
                        : isRunning
                          ? 'accent'
                          : isError
                            ? 'bad'
                            : isFinished
                              ? 'ok'
                              : 'muted'
                    }
                  >
                    {isWaitingHuman
                      ? '等待你手动操作'
                      : isRunning
                        ? '攻略执行中'
                        : isError
                          ? '攻略执行失败'
                          : isFinished
                            ? '攻略执行完毕'
                            : '页面已打开'}
                  </Badge>
                  <span className="truncate">
                    {session?.title}
                    {session?.playbookName ? ` · ${session.playbookName}` : ' · 手动领取模式'}
                  </span>
                </>
              ) : (
                <span>内嵌浏览器使用独立沙箱与持久化分区，关闭页面后登录状态仍会保留。页面支持左右按钮、鼠标横向拖动或 Shift+滚轮左右滑动。</span>
              )}
            </div>
            <span className="shrink-0">本地网关：{gatewayStatus?.running ? '运行中' : '未运行'}</span>
          </div>
        </div>
      </section>

      {/* 右栏：攻略与上报 */}
      <aside className="flex w-[336px] shrink-0 flex-col overflow-y-auto border-l border-line bg-white">
        {selectedOffer ? (
          <>
            <div className="border-b border-line px-4 py-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] text-faint">{providerDisplayName(selectedOffer, providers)}</div>
                  <h3 className="mt-0.5 text-[13.5px] leading-snug font-semibold text-fg">{selectedOffer.title}</h3>
                </div>
                <Badge variant={offerStatusInfo(selectedOffer.status).variant}>{offerStatusInfo(selectedOffer.status).label}</Badge>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Badge variant="accent">{formatQuota(selectedOffer)}</Badge>
                <Badge variant="outline">{offerKindLabel(selectedOffer.kind)}</Badge>
              </div>
              {selectedOffer.free_models.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1">
                  {selectedOffer.free_models.slice(0, 6).map((m) => (
                    <code key={m} className="rounded border border-line bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-muted">
                      {m}
                    </code>
                  ))}
                </div>
              ) : null}
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                <Button variant="primary" size="sm" loading={starting} onClick={() => openSelected(!!activePlaybook)}>
                  {hasSession ? <RotateCcw className="h-3 w-3" /> : <Sparkles className="h-3 w-3" />}
                  {hasSession && session?.offerId === selectedOffer.id ? '重新打开平台登录页' : '打开平台登录页'}
                </Button>
                {selectedOffer.source_url ? (
                  <Button variant="ghost" size="sm" onClick={() => openInternalUrl(selectedOffer.source_url!)}>
                    <ExternalLink className="h-3 w-3" /> 活动原文
                  </Button>
                ) : null}
              </div>
            </div>

            {/* 攻略选择 */}
            <div className="border-b border-line px-4 py-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                  <ListChecks className="h-3.5 w-3.5 text-accent" /> 领取攻略
                </span>
                {selectedOffer.claim_playbooks.length > 1 ? (
                  <Select
                    value={String(playbookIndex)}
                    onChange={(e) => {
                      setPlaybookIndex(Number(e.target.value));
                      setStepStates({});
                    }}
                    className="h-7 w-[150px] text-[11px]"
                  >
                    {selectedOffer.claim_playbooks.map((pb, i) => (
                      <option key={pb.id ?? i} value={i}>
                        {pb.platform || `攻略 ${i + 1}`}（{resolveClaimSteps(pb).length} 步）
                      </option>
                    ))}
                  </Select>
                ) : null}
              </div>

              {activePlaybook ? (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="violet">{playbookKindLabel(activePlaybook.kind)}</Badge>
                    <span className="text-[11px] text-muted">{playbookSteps.length} 步</span>
                    {activePlaybook.success_rate != null ? (
                      <span className="text-[11px] text-muted">· 成功率 {Math.round(activePlaybook.success_rate * 100)}%</span>
                    ) : null}
                  </div>

                  {activePlaybook.guide.length > 0 ? (
                    <ul className="space-y-1 rounded-lg border border-line bg-slate-50 px-2.5 py-2 text-[11.5px] leading-relaxed text-muted">
                      {activePlaybook.guide.map((g, i) => (
                        <li key={i} className="flex gap-1.5">
                          <span className="text-faint">{i + 1}.</span>
                          <span>{g}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {hasSession && playbookSteps.length > 0 && !isRunning && !isWaitingHuman ? (
                    <div className="rounded-lg border border-accent/30 bg-accent/6 px-2.5 py-2 text-[11px] leading-relaxed text-muted">
                      <span className="font-medium text-fg">先登录，再执行：</span>
                      请先在上方内置浏览器完成平台账号登录（含验证码/短信验证），登录成功后点击下方「我已登录，开始执行攻略」。
                    </div>
                  ) : null}

                  {playbookSteps.length > 0 ? (
                    <ol className="space-y-1">
                      {playbookSteps.map((step, i) => {
                        const st = stepStates[i];
                        const isCurrent = session?.currentStep === i;
                        return (
                          <li
                            key={i}
                            className={cn(
                              'flex items-start gap-2 rounded-md border px-2 py-1.5 text-[11.5px]',
                              st?.status === 'error'
                                ? 'border-bad/40 bg-bad/10'
                                : st?.status === 'waiting_human' || (isCurrent && isWaitingHuman)
                                  ? 'border-warn/40 bg-warn/10'
                                  : st?.status === 'ok'
                                    ? 'border-ok/25 bg-ok/6'
                                    : st?.status === 'running' || isCurrent
                                      ? 'border-accent/40 bg-accent/10'
                                      : 'border-line/70 bg-slate-50',
                            )}
                          >
                            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-panel2 font-mono text-[9.5px] text-muted">
                              {i + 1}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-fg">{stepActionLabel(step.action)}</span>
                                {st?.status === 'ok' ? (
                                  <CheckCircle2 className="h-3 w-3 text-ok" />
                                ) : st?.status === 'running' ? (
                                  <Loader2 className="h-3 w-3 animate-spin text-accent" />
                                ) : st?.status === 'waiting_human' ? (
                                  <Clock3 className="h-3 w-3 text-warn" />
                                ) : st?.status === 'error' ? (
                                  <AlertTriangle className="h-3 w-3 text-bad" />
                                ) : null}
                              </div>
                              <div className="mt-0.5 break-all text-[11px] text-muted">
                                {step.action === 'human'
                                  ? step.value || '人工完成登录/验证后点击继续'
                                  : step.action === 'wait'
                                    ? `等待 ${step.timeoutMs ?? step.value ?? 1000} ms`
                                    : step.action === 'assertText'
                                      ? `检查「${step.value ?? ''}」${step.selector ? ` @ ${step.selector}` : ''}`
                                      : [step.url || step.selector, step.value && step.action === 'fill' ? `填写 ${step.value}` : '', step.saveAs ? `→ ${step.saveAs}` : '']
                                          .filter(Boolean)
                                          .join(' · ') || stepActionLabel(step.action)}
                              </div>
                              {st?.status === 'error' && st.message ? (
                                <div className="mt-1 text-[11px] leading-relaxed text-bad">{st.message}</div>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  ) : null}

                  <div className="flex gap-2">
                    {isRunning || isWaitingHuman ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="flex-1"
                        onClick={() => void api.claim.cancel().catch(() => undefined)}
                        title="中止攻略执行（保持当前页面和登录状态）"
                      >
                        <Square className="h-3 w-3" /> 中止攻略
                      </Button>
                    ) : (
                      <Button
                        variant="violet"
                        size="sm"
                        className="flex-1"
                        loading={acting}
                        disabled={!canRunOnSession || playbookSteps.length === 0}
                        onClick={() => void runPlaybook()}
                        title={
                          !hasSession
                            ? '请先打开平台登录页并完成登录'
                            : '请确认已登录平台账号，然后执行攻略；需要人工操作的步骤会暂停提示'
                        }
                      >
                        <Play className="h-3 w-3" />{' '}
                        {isFinished || isError ? '重新执行攻略' : '我已登录，开始执行攻略'}
                      </Button>
                    )}
                    {hasSession && isRunning ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                          // 通过关闭并重新打开来中止流程
                          await stopSession();
                        }}
                        title="关闭内嵌页面以中止执行"
                      >
                        <CircleStop className="h-3.5 w-3.5" />
                      </Button>
                    ) : null}
                  </div>
                  {!hasSession ? (
                    <p className="text-[10.5px] text-faint">先点击上方「打开平台登录页」，完成登录后再执行攻略。</p>
                  ) : canRunOnSession ? (
                    <p className="text-[10.5px] text-faint">
                      攻略有 {playbookSteps.length} 步：结构化步骤会自动执行，文字攻略会按步骤提示你操作，完成后点击「我已完成，继续」。
                    </p>
                  ) : (
                    <p className="text-[10.5px] text-faint">当前内嵌页面不是所选活动的平台，请先为当前活动打开登录页。</p>
                  )}
                </div>
              ) : (
                <p className="text-[11.5px] leading-relaxed text-muted">
                  该活动暂无结构化自动攻略。你可以打开平台页面后按上方「活动原文」的说明手动领取，领取后在这里回报结果帮助其他用户。
                </p>
              )}
            </div>

            {/* 人工操作提示 */}
            {isWaitingHuman && session?.humanMessage ? (
              <div className="border-b border-warn/30 bg-warn/8 px-4 py-3">
                <div className="flex items-start gap-2">
                  <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-warn">需要你手动操作</div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-fg/90">{session.humanMessage}</p>
                    <div className="mt-2.5 flex gap-1.5">
                      <Input
                        value={humanInput}
                        onChange={(e) => setHumanInput(e.target.value)}
                        placeholder="如攻略要求记录提取值可填此（可选）"
                        className="h-8 flex-1 text-xs"
                      />
                      <Button variant="primary" size="sm" onClick={() => void continueHuman()}>
                        我已完成，继续
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {/* 错误提示 */}
            {isError && session?.error ? (
              <div className="border-b border-bad/30 bg-bad/8 px-4 py-3">
                <div className="flex items-start gap-2 text-[11.5px] leading-relaxed text-bad">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{session.error}</span>
                </div>
              </div>
            ) : null}

            {/* 提取到的值 */}
            {session && session.extracted.length > 0 ? (
              <div className="border-b border-line px-4 py-3">
                <div className="mb-1.5 text-xs font-semibold text-fg">从页面提取到的信息</div>
                <div className="space-y-1">
                  {session.extracted.map((e, i) => (
                    <div key={i} className="rounded-md border border-accent/25 bg-accent/6 px-2.5 py-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[10px] text-faint">{e.label}</div>
                        <button
                          type="button"
                          className="text-[10px] text-accent hover:underline"
                          onClick={() => setKeyInput(e.value)}
                        >
                          填入密钥框
                        </button>
                      </div>
                      <div className="font-mono text-[11px] break-all text-accent">{e.value}</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* 平台密钥：本地保存、剩余额度查询与一键导入 */}
            {keySlug ? (
              <div className="border-b border-line px-4 py-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                    <KeyRound className="h-3.5 w-3.5 text-accent" /> 平台密钥与一键导入
                  </span>
                  {keyRecord ? (
                    <Badge variant={KEY_STATUS_INFO[keyRecord.status].variant}>
                      {KEY_STATUS_INFO[keyRecord.status].label}
                    </Badge>
                  ) : (
                    <Badge variant="muted">未保存</Badge>
                  )}
                </div>

                {keyRecord ? (
                  <>
                    <div className="space-y-1 rounded-lg border border-line bg-slate-50 px-2.5 py-2 text-[11px] text-muted">
                      <div className="flex items-center justify-between gap-2">
                        <span>已加密保存的密钥</span>
                        <span className="font-mono text-fg">····{keyRecord.keyLast4 ?? '????'}</span>
                      </div>
                      {keyRecord.baseUrl ? (
                        <div className="truncate font-mono text-[10.5px] text-faint">{keyRecord.baseUrl}</div>
                      ) : (
                        <div className="text-[10.5px] text-warn">尚未登记 API Base URL，导入前需补充</div>
                      )}
                      {keyRecord.quotaInfo ? (
                        <div className="space-y-0.5 border-t border-line/70 pt-1">
                          {keyRecord.quotaInfo.remaining !== null ? (
                            <div className="text-[11px] font-medium text-fg">
                              剩余额度：{formatQuotaNumber(keyRecord.quotaInfo.remaining)}{' '}
                              {keyRecord.quotaInfo.unit ?? keyRecord.quotaInfo.currency ?? ''}
                              {keyRecord.quotaInfo.total !== null
                                ? ` / ${formatQuotaNumber(keyRecord.quotaInfo.total)}`
                                : ''}
                              {keyRecord.quotaInfo.used !== null
                                ? `（已用 ${formatQuotaNumber(keyRecord.quotaInfo.used)}）`
                                : ''}
                            </div>
                          ) : null}
                          {keyRecord.quotaInfo.message ? (
                            <div className="text-[10.5px] leading-relaxed text-faint">{keyRecord.quotaInfo.message}</div>
                          ) : null}
                        </div>
                      ) : keyRecord.statusMessage ? (
                        <div
                          className={cn(
                            'text-[10.5px] leading-relaxed',
                            keyRecord.status === 'expired' ? 'text-bad' : 'text-faint',
                          )}
                        >
                          {keyRecord.statusMessage}
                        </div>
                      ) : null}
                      {keyRecord.lastCheckedAt ? (
                        <div className="text-[10px] text-faint">
                          上次查询：{formatRelativeTime(keyRecord.lastCheckedAt)}
                        </div>
                      ) : null}
                    </div>

                    {keyRecord.status === 'expired' ? (
                      <div className="mt-2 rounded-lg border border-bad/30 bg-bad/8 px-2.5 py-2 text-[11px] leading-relaxed text-bad">
                        <div className="flex items-start gap-1.5">
                          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{keyRecord.statusMessage ?? '平台密钥已过期或失效，请重新登录平台获取新的 API Key。'}</span>
                        </div>
                        <Button
                          variant="danger"
                          size="sm"
                          className="mt-2 w-full"
                          loading={starting}
                          onClick={() => openSelected(!!activePlaybook)}
                        >
                          <LogIn className="h-3 w-3" /> 重新登录平台
                        </Button>
                      </div>
                    ) : null}

                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={keyBusy === 'check'}
                        disabled={!keyRecord.hasKey || keyBusy === 'import'}
                        onClick={() => void checkPasskey()}
                        title="使用本地保存的密钥查询平台剩余额度或验证密钥是否仍有效"
                      >
                        <Gauge className="h-3 w-3" /> 查询剩余额度
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        loading={keyBusy === 'import'}
                        disabled={!importBaseUrl || (!keyRecord.hasKey && !keyInput.trim()) || keyBusy === 'check'}
                        onClick={() => void importPasskey()}
                        title={importBaseUrl ? '使用已保存的密钥一键创建/更新供应商配置' : '缺少 API Base URL，无法导入'}
                      >
                        <Download className="h-3 w-3" /> {keyRecord.providerId ? '更新供应商配置' : '一键导入到供应商'}
                      </Button>
                    </div>
                    {keyRecord.providerId ? (
                      <p className="mt-1 text-[10.5px] leading-relaxed text-faint">
                        已关联供应商配置，本地网关会自动同步；可到「供应商」页测试模型连通性。
                      </p>
                    ) : null}
                    {!importBaseUrl ? (
                      <p className="mt-1 text-[10.5px] leading-relaxed text-warn">
                        该活动/平台未登记 API Base URL，无法一键导入；请到「供应商」页手动添加。
                      </p>
                    ) : null}

                    <div className="mt-2 flex gap-1.5">
                      <Input
                        type="password"
                        value={keyInput}
                        onChange={(e) => setKeyInput(e.target.value)}
                        placeholder="粘贴新的 API Key 可更新密钥"
                        className="h-8 flex-1 text-xs"
                        autoComplete="off"
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        loading={keyBusy === 'save'}
                        disabled={!keyInput.trim() || keyBusy === 'import'}
                        onClick={() => void savePasskey()}
                      >
                        更新密钥
                      </Button>
                    </div>
                    <button
                      type="button"
                      onClick={() => void removePasskey()}
                      className="mt-1.5 inline-flex items-center gap-1 text-[10.5px] text-faint transition hover:text-bad"
                    >
                      <Trash2 className="h-3 w-3" /> 删除本地保存的密钥
                    </button>
                  </>
                ) : (
                  <>
                    <p className="text-[11px] leading-relaxed text-muted">
                      登录并在攻略中提取到 API Key 后会自动加密保存在本机，后续可随时查询剩余额度或一键导入供应商。也可以在下方手动粘贴保存。
                    </p>
                    <div className="mt-2 flex gap-1.5">
                      <Input
                        type="password"
                        value={keyInput}
                        onChange={(e) => setKeyInput(e.target.value)}
                        placeholder="粘贴平台 API Key"
                        className="h-8 flex-1 text-xs"
                        autoComplete="off"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={keyBusy === 'save'}
                        disabled={!keyInput.trim() || keyBusy === 'import'}
                        onClick={() => void savePasskey()}
                      >
                        保存
                      </Button>
                    </div>
                    <div className="mt-2">
                      <Button
                        variant="primary"
                        size="sm"
                        className="w-full"
                        loading={keyBusy === 'import'}
                        disabled={!importBaseUrl || !keyInput.trim() || keyBusy === 'save'}
                        onClick={() => void importPasskey()}
                        title={importBaseUrl ? '保存密钥并一键创建供应商配置' : '缺少 API Base URL，无法导入'}
                      >
                        <Download className="h-3 w-3" /> 保存密钥并一键导入供应商
                      </Button>
                    </div>
                    {!importBaseUrl ? (
                      <p className="mt-1 text-[10.5px] leading-relaxed text-warn">
                        该活动/平台未登记 API Base URL，无法一键导入；请到「供应商」页手动添加。
                      </p>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}

            {/* 结果上报 */}
            <div className="px-4 py-3.5">
              <div className="mb-1.5 text-xs font-semibold text-fg">领取结果回报</div>
              <p className="mb-2 text-[11px] leading-relaxed text-muted">
                领取完成后回报结果：多次失败反馈会提醒后端复核该活动是否失效。上报只包含活动 ID、平台、成功/失败与备注，不包含任何账号密码或 Cookie。
              </p>
              <Textarea
                value={reportNote}
                onChange={(e) => setReportNote(e.target.value)}
                rows={2}
                maxLength={300}
                placeholder="备注（可选）：例如已领取 100 万 tokens / 需要实名后可用"
                className="text-xs"
              />
              <div className="mt-2 flex gap-2">
                <Button
                  variant="success"
                  size="sm"
                  className="flex-1"
                  loading={reporting}
                  disabled={!hasSession}
                  onClick={() => void report(true)}
                >
                  <ThumbsUp className="h-3.5 w-3.5" /> 领取成功
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  className="flex-1"
                  loading={reporting}
                  disabled={!hasSession}
                  onClick={() => void report(false)}
                >
                  <ThumbsDown className="h-3.5 w-3.5" /> 上报失效
                </Button>
              </div>
              {!hasSession ? <p className="mt-1.5 text-[10.5px] text-faint">打开平台页面后即可上报结果。</p> : null}
            </div>

            {/* 会话日志 */}
            {session && session.logs.length > 0 ? (
              <div className="mt-auto border-t border-line px-4 py-3">
                <div className="mb-1.5 text-[11px] font-semibold text-muted">执行日志</div>
                <div className="max-h-[150px] space-y-0.5 overflow-y-auto font-mono text-[10.5px] leading-relaxed">
                  {[...session.logs].reverse().map((l, i) => (
                    <div key={i} className="flex gap-1.5">
                      <span className="shrink-0 text-faint">
                        {new Date(l.at).toLocaleTimeString('zh-CN', { hour12: false })}
                      </span>
                      <span className={cn('min-w-0 break-words', l.level === 'error' ? 'text-bad' : l.level === 'warn' ? 'text-warn' : 'text-muted')}>
                        {l.message}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        ) : (
          <div className="flex h-full items-center justify-center p-5">
            <EmptyState
              icon={<KeyRound className="h-7 w-7" />}
              title="选择一个活动开始领取"
              description="从左侧列表选择免费额度活动，或手动打开平台登录页。"
              className="border-0"
            />
          </div>
        )}
      </aside>
    </div>
  );
}

// 保留类型引用
export type { ClaimSessionInfo };
