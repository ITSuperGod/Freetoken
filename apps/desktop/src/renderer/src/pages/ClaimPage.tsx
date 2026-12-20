import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ChevronUp,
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
import {
  getPlatformClaimGuide,
  recommendedModelsForPlatform,
  SIGNUP_FREE_PLATFORM_SLUGS,
  type ClaimGuideTone,
  type PlatformClaimGuide,
} from '@shared/claim-guides';
import { formatRelativeTime } from '@/lib/format';
import { claimList, claimSorts, matchesClaim, type ClaimSort } from '@/lib/claim-list';
import {
  intelScore,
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

const GUIDE_BADGE_VARIANT: Record<ClaimGuideTone, 'ok' | 'accent' | 'violet' | 'warn'> = {
  accent: 'accent',
  ok: 'ok',
  violet: 'violet',
  warn: 'warn',
};

function probeConsoleUrl(provider: IntelProvider, guide: PlatformClaimGuide): string {
  return provider.console_url || provider.website || guide.keyPageUrl || '';
}

function parseModelTokens(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,，;；、]+/)) {
    const id = part.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function guidePlaybook(name: string, guide: PlatformClaimGuide): ClaimPlaybook {
  return {
    platform: name,
    kind: 'manual',
    steps: [],
    guide: [...guide.steps],
    adapter_version: '1',
    last_tested_at: null,
    success_rate: null,
  };
}

function formatQuotaNumber(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

export function ClaimPage() {
  const qc = useQueryClient();
  const focusOfferId = useUiStore((s) => s.claimFocusOfferId);
  const claimAutoStart = useUiStore((s) => s.claimAutoStart);
  const clearFocus = useUiStore((s) => s.clearClaimFocus);
  const gotoRequest = useUiStore((s) => s.claimGotoRequest);
  const clearClaimGoto = useUiStore((s) => s.clearClaimGoto);
  const sideCollapsed = useUiStore((s) => s.claimSideCollapsed);
  const toggleClaimSide = useUiStore((s) => s.toggleClaimSide);
  const tutorialOpen = useUiStore((s) => s.tutorialOpen);
  const { data: intel, isPending: intelPending } = useQuery({
    queryKey: queryKeys.intel,
    queryFn: () => api.intel.state(),
    staleTime: 10_000,
  });
  const { data: session, isPending: sessionPending } = useQuery({
    queryKey: queryKeys.claimSession,
    queryFn: () => api.claim.session(),
  });
  const { data: claimLogs = [] } = useQuery({ queryKey: queryKeys.claimLogs, queryFn: () => api.claim.logs(30), refetchInterval: 10_000 });
  const { data: passkeys = [] } = useQuery({ queryKey: queryKeys.passkeys, queryFn: () => api.passkeys.list(), staleTime: 5000 });
  const { data: gatewayStatus } = useQuery({ queryKey: queryKeys.gatewayStatus, queryFn: () => api.gateway.status(), refetchInterval: 8000 });

  const snapshot = intel?.snapshot ?? null;
  const providers: IntelProvider[] = snapshot?.providers ?? [];
  const offers: Offer[] = snapshot?.offers ?? [];

  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<ClaimSort>('recommended');
  const [scope, setScope] = useState('all');
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { listRef.current?.scrollTo(0, 0); }, [search, sort, scope]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedPlatformSlug, setSelectedPlatformSlug] = useState<string | null>(null);
  const [showAllPlatforms, setShowAllPlatforms] = useState(false);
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
  const keyInputRef = useRef<HTMLInputElement | null>(null);
  const [keyBusy, setKeyBusy] = useState<'save' | 'check' | 'import' | 'models' | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [manualModels, setManualModels] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [keyEditOpen, setKeyEditOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const boundsRef = useRef({ x: 0, y: 0, width: 0, height: 0 });
  const [boundsReady, setBoundsReady] = useState(false);
  const autoStartRef = useRef(false);

  // 进入领取页且没有活动会话时，自动恢复上次打开的平台页面（Cookie / 登录状态保存在持久化分区）
  const restoreTriedRef = useRef(false);
  useEffect(() => {
    if (restoreTriedRef.current || sessionPending || !boundsReady) return;
    restoreTriedRef.current = true;
    if (session) return;
    if (focusOfferId !== null || gotoRequest || claimAutoStart || autoStartRef.current || starting) return;
    void api.claim
      .restore(boundsRef.current)
      .then((info) => {
        if (!info) return;
        const current = qc.getQueryData<ClaimSessionInfo | null>(queryKeys.claimSession);
        if (current && current.id !== info.id) return;
        qc.setQueryData(queryKeys.claimSession, info);
        setStepStates({});
      })
      .catch(() => undefined);
  }, [sessionPending, session, boundsReady, focusOfferId, claimAutoStart, qc]);

  // 会话打开/恢复后，让右侧面板与浏览器里的平台保持一致
  const syncedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!session?.id || intelPending) return;
    if (syncedSessionRef.current === session.id) return;
    syncedSessionRef.current = session.id;
    if (focusOfferId !== null || gotoRequest || autoStartRef.current) return;
    if (session.offerId != null && offers.some((o) => o.id === session.offerId)) {
      setSelectedId(session.offerId);
      setSelectedPlatformSlug(null);
      setPlaybookIndex(0);
      setManualOpen(false);
      return;
    }
    if (session.providerSlug) {
      if (providers.some((p) => p.slug === session.providerSlug)) {
        setSelectedId(null);
        setSelectedPlatformSlug(session.providerSlug);
        setPlaybookIndex(0);
        setManualOpen(false);
      }
    }
  }, [session?.id, session?.offerId, session?.providerSlug, offers, providers, intelPending]);

  // 从情报卡片跳转过来时，聚焦对应活动
  useEffect(() => {
    if (focusOfferId !== null) {
      setSelectedId(focusOfferId);
      setSelectedPlatformSlug(null);
      setPlaybookIndex(0);
      if (claimAutoStart) autoStartRef.current = true;
      clearFocus();
    }
  }, [focusOfferId, claimAutoStart, clearFocus]);

  // 默认选中第一个可领取活动
  useEffect(() => {
    if (!sessionPending && !session && focusOfferId === null && !gotoRequest && selectedId === null && selectedPlatformSlug === null && offers.length > 0) {
      const first = claimList(offers, providers, '', 'recommended')[0];
      if (first) setSelectedId(first.id);
    }
  }, [offers, providers, selectedId, selectedPlatformSlug, sessionPending, session, focusOfferId, gotoRequest]);

  // 没有活动时，默认选中有「注册送免费额度 / 免费层」指引的平台，右侧直接给出登录与配置步骤
  const recommendedDefaultSlug = useMemo(() => {
    for (const slug of SIGNUP_FREE_PLATFORM_SLUGS) {
      const hit = providers.find((p) => p.slug === slug && (p.console_url || p.website));
      if (hit) return hit.slug;
    }
    return providers.find((p) => p.console_url || p.website)?.slug ?? null;
  }, [providers]);

  useEffect(() => {
    if (intelPending || sessionPending) return;
    if (selectedId !== null || selectedPlatformSlug !== null) return;
    if (offers.length > 0) return;
    if (!recommendedDefaultSlug) return;
    setSelectedPlatformSlug(recommendedDefaultSlug);
  }, [intelPending, sessionPending, selectedId, selectedPlatformSlug, offers.length, recommendedDefaultSlug]);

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
  const selectedPlatformProvider = useMemo(
    () => (selectedPlatformSlug ? providers.find((p) => p.slug === selectedPlatformSlug) ?? null : null),
    [providers, selectedPlatformSlug],
  );
  const selectedPlatformGuide = useMemo(
    () => (selectedPlatformProvider ? getPlatformClaimGuide(selectedPlatformProvider) : null),
    [selectedPlatformProvider],
  );
  const selectedOfferGuide = useMemo(
    () => (selectedProvider ? getPlatformClaimGuide(selectedProvider) : null),
    [selectedProvider],
  );
  const activePlaybook: ClaimPlaybook | null = selectedOffer?.claim_playbooks[playbookIndex] ?? null;
  const playbookSteps = useMemo<ClaimStep[]>(() => resolveClaimSteps(activePlaybook), [activePlaybook]);

  const sendBounds = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const zero = { x: 0, y: 0, width: 0, height: 0 };
    // 新手教程覆盖在页面上时隐藏内嵌浏览器，避免原生视图遮挡引导层
    if (tutorialOpen) {
      const prevHidden = boundsRef.current;
      if (prevHidden.x === 0 && prevHidden.y === 0 && prevHidden.width === 0 && prevHidden.height === 0) return;
      boundsRef.current = zero;
      void api.claim.setBounds(zero).catch(() => undefined);
      return;
    }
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
    if (next.width >= 20 && next.height >= 20) setBoundsReady(true);
    void api.claim.setBounds(next).catch(() => undefined);
  }, [tutorialOpen]);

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

  const filteredOffers = useMemo(() => claimList(offers, providers, search, sort), [offers, providers, search, sort]);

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

  const guidePlatforms = useMemo(() => {
    const order = new Map(SIGNUP_FREE_PLATFORM_SLUGS.map((slug, index) => [slug, index]));
    const q = search.trim().toLowerCase();
    const entries = providers
      .filter((p) => !!(p.console_url || p.website || p.api_base_url))
      .map((provider) => ({ provider, guide: getPlatformClaimGuide(provider) }))
      .filter(({ provider, guide }) => {
        if (!q) return true;
        return matchesClaim(q, provider, [
          guide.badge ?? '',
          guide.summary,
          ...guide.steps,
          ...guide.suggestedModels,
        ]);
      })
      .sort((a, b) => {
        if (sort === 'name') return a.provider.name.localeCompare(b.provider.name, 'zh-CN');
        const oa = order.get(a.provider.slug) ?? 999;
        const ob = order.get(b.provider.slug) ?? 999;
        if (oa !== ob) return oa - ob;
        return a.provider.name.localeCompare(b.provider.name);
      });
    if (q || scope === 'platforms' || sort === 'name') return entries;
    const featured = entries.filter((e) => e.guide.featured);
    if (showAllPlatforms) {
      const featuredEntries = entries.filter((e) => e.guide.featured);
      const rest = entries.filter((e) => !e.guide.featured);
      return [...featuredEntries, ...rest];
    }
    return featured.length > 0 ? featured : entries.slice(0, 14);
  }, [providers, search, showAllPlatforms, scope, sort]);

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
    autoStartRef.current = false;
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
        toast.info('平台页面已打开', '登录状态会自动保存；页面出现 API Key 后会自动保存并导入供应商，也可以直接粘贴到右侧');
      } else if ((input.playbook.steps?.length ?? 0) === 0) {
        toast.info('平台页面已打开', '登录状态会自动保存；按右侧指引操作，检测到 API Key 后会自动保存并导入供应商');
      } else {
        toast.info('平台页面已打开', '页面加载完成后会自动执行领取攻略；登录状态也会自动保存');
      }
    } catch (err) {
      toast.error('打开平台页面失败', err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  const offerMeta = (offer: Offer | null, provider: IntelProvider | null) => {
    const slug = provider?.slug ?? offer?.provider_slug ?? null;
    const suggested = recommendedModelsForPlatform(slug);
    const offerModels = offer?.free_models ?? [];
    return {
      platformName: provider?.name ?? offer?.provider_name ?? offer?.provider_slug ?? offer?.title,
      baseUrl: offer?.api_base_url ?? provider?.api_base_url ?? null,
      protocol: offer?.protocol ?? provider?.protocol ?? 'openai',
      models: offerModels.length > 0 ? offerModels : suggested,
      quota: offer?.quota,
    };
  };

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

  /** 打开某个平台的登录/控制台页面（使用内置平台指引）；同平台已有会话时直接跳转。 */
  const openPlatformGuide = async (provider: IntelProvider, guide: PlatformClaimGuide, preferKeyPage = false) => {
    const guideUrl = preferKeyPage ? (guide.keyPageUrl || probeConsoleUrl(provider, guide)) : probeConsoleUrl(provider, guide);
    if (!guideUrl) {
      toast.warn('没有可打开的地址', '该平台未登记控制台或官网链接，请到「手动打开平台」中输入网址');
      return;
    }
    const sameSession = !!session && session.offerId == null && session.providerSlug === provider.slug;
    if (sameSession) {
      try {
        await api.claim.goto(guideUrl);
        addressEditingRef.current = false;
      } catch (err) {
        toast.error('打开页面失败', err instanceof Error ? err.message : String(err));
      }
      return;
    }
    const models = guide.suggestedModels.length > 0 ? guide.suggestedModels : recommendedModelsForPlatform(provider.slug);
    await startSession({
      offerId: null,
      providerSlug: provider.slug,
      title: `${provider.name} · 登录领取`,
      startUrl: guideUrl,
      playbook: guidePlaybook(provider.name, guide),
      platformName: provider.name,
      baseUrl: provider.api_base_url ?? null,
      protocol: provider.protocol ?? 'openai',
      models,
    });
  };

  /** 在当前活动页内一键打开 API Key 页面（同平台会话直接导航，否则新建会话并带上指引）。 */
  const openOfferKeyPage = async (guide: PlatformClaimGuide) => {
    if (!selectedOffer) return;
    const provider = selectedProvider;
    const keyUrl = guide.keyPageUrl || provider?.console_url || provider?.website || selectedOffer.source_url || '';
    if (!keyUrl) return;
    const providerSlug = selectedOffer.provider_slug ?? provider?.slug ?? 'platform';
    const sameSession = !!session && session.providerSlug === providerSlug;
    if (sameSession) {
      try {
        await api.claim.goto(keyUrl);
        addressEditingRef.current = false;
      } catch (err) {
        toast.error('打开页面失败', err instanceof Error ? err.message : String(err));
      }
      return;
    }
    const guideOnlyPlaybook =
      activePlaybook && (activePlaybook.steps?.length ?? 0) === 0 && resolveClaimSteps(activePlaybook).length > 0
        ? activePlaybook
        : guidePlaybook(provider?.name ?? selectedOffer.title, guide);
    await startSession({
      offerId: selectedOffer.id,
      providerSlug,
      title: selectedOffer.title,
      startUrl: keyUrl,
      playbook: guideOnlyPlaybook,
      ...offerMeta(selectedOffer, provider),
    });
  };

  // 从情报页「一键开始领取」跳转过来时，自动打开平台登录页
  useEffect(() => {
    if (!autoStartRef.current || !boundsReady || intelPending || sessionPending || !selectedOffer || gotoRequest) return;
    autoStartRef.current = false;
    openSelected(!!activePlaybook);
  }, [boundsReady, intelPending, sessionPending, selectedOffer, session, activePlaybook, gotoRequest]);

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

  const focusKeyInput = () => {
    setKeyEditOpen(true);
    window.setTimeout(() => {
      keyInputRef.current?.focus();
      keyInputRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 60);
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
      const res = await api.intel.report({
        offerId: session.offerId,
        providerId: selectedProvider?.id ?? null,
        platform: session.providerSlug ?? session.title,
        kind: 'claim',
        ok,
        errorCode: ok ? null : 'claim_failed',
        note: reportNote.trim().slice(0, 500) || null,
        meta: {
          offer_title: offer?.title ?? session.title,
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
      playbook: platform
        ? guidePlaybook(
            platform.name,
            getPlatformClaimGuide({
              slug: platform.slug,
              name: platform.name,
              console_url: platform.url || null,
              website: platform.website ?? null,
              api_base_url: platform.apiBaseUrl ?? null,
              protocol: platform.protocol ?? 'openai',
            }),
          )
        : null,
      platformName: platform?.name ?? '手动登录',
      baseUrl: platform?.apiBaseUrl ?? null,
      protocol: platform?.protocol ?? 'openai',
      models: platform ? recommendedModelsForPlatform(platform.slug) : [],
    });
  };

  /** 在领取页内嵌浏览器打开任意链接（无会话则新建，同平台会话则直接跳转）。 */
  const openInternalUrl = (
    url: string,
    overrides?: { offerId?: number | null; providerSlug?: string; title?: string },
  ) => {
    if (!url) return;
    const offerId = overrides && 'offerId' in overrides ? (overrides.offerId ?? null) : (selectedOffer?.id ?? null);
    useUiStore.getState().openUrlInClaim(url, {
      offerId,
      providerSlug:
        overrides?.providerSlug ??
        selectedOffer?.provider_slug ??
        selectedProvider?.slug ??
        selectedPlatformProvider?.slug,
      title: overrides?.title ?? selectedOffer?.title ?? selectedProvider?.name ?? selectedPlatformProvider?.name,
    });
  };

  const goAddress = async () => {
    const raw = address.trim();
    if (!raw) return;
    addressEditingRef.current = false;
    if (!session) {
      await startSession({
        offerId: selectedOffer?.id ?? null,
        providerSlug: selectedOffer?.provider_slug ?? selectedProvider?.slug ?? selectedPlatformProvider?.slug ?? 'manual',
        title: selectedOffer?.title ?? selectedProvider?.name ?? selectedPlatformProvider?.name ?? '内嵌网页',
        startUrl: raw,
        playbook: selectedPlatformProvider && selectedPlatformGuide ? guidePlaybook(selectedPlatformProvider.name, selectedPlatformGuide) : null,
        ...offerMeta(selectedOffer, selectedProvider ?? selectedPlatformProvider),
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
    if (!gotoRequest || sessionPending || intelPending || !boundsReady || useUiStore.getState().claimGotoRequest !== gotoRequest) return;
    clearClaimGoto();
    const req = gotoRequest;
    const offer = req.offerId != null ? offers.find((o) => o.id === req.offerId) ?? null : null;
    const provider = offer
      ? providers.find((p) => p.slug === offer.provider_slug) ?? null
      : req.providerSlug
        ? providers.find((p) => p.slug === req.providerSlug) ?? null
        : null;
    if (req.offerId != null) {
      setSelectedId(req.offerId);
      setSelectedPlatformSlug(null);
      setPlaybookIndex(0);
    } else if (provider) {
      setSelectedId(null);
      setSelectedPlatformSlug(provider.slug);
    }
    const providerSlug = req.providerSlug ?? offer?.provider_slug ?? provider?.slug ?? 'web';
    const sameSession =
      !!session &&
      (session.providerSlug ?? 'web') === providerSlug &&
      (req.offerId == null || session.offerId === req.offerId);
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
  }, [gotoRequest, sessionPending, intelPending, boundsReady]);

  // 当前平台 slug 与已保存密钥记录（优先使用当前选中的活动/平台指引，其次已打开的会话平台）
  const sessionPlatformSlug =
    session?.providerSlug && !['manual', 'web', 'platform'].includes(session.providerSlug)
      ? session.providerSlug
      : null;
  const selectedOfferPlatformSlug = selectedOffer
    ? (selectedOffer.provider_slug ?? selectedProvider?.slug ?? null)
    : null;
  const keySlug = selectedOfferPlatformSlug ?? selectedPlatformSlug ?? sessionPlatformSlug ?? (selectedOffer ? 'platform' : null);
  const keyOffer = keySlug
    ? selectedOffer?.provider_slug === keySlug
      ? selectedOffer
      : (offers.find((o) => o.provider_slug === keySlug) ?? null)
    : null;
  const keyProvider = keySlug
    ? (providers.find((p) => p.slug === keySlug) ??
      (selectedPlatformProvider?.slug === keySlug ? selectedPlatformProvider : null) ??
      (selectedOffer?.provider_slug === keySlug ? selectedProvider : null))
    : null;
  const keyRecord: PlatformKeyRecord | null = keySlug
    ? (passkeys.find((p) => p.platformSlug === keySlug) ?? null)
    : null;
  const importBaseUrl = keySlug ? (keyRecord?.baseUrl ?? keyOffer?.api_base_url ?? keyProvider?.api_base_url ?? null) : null;
  const keyPlatformLabel = keyProvider?.name ?? keyOffer?.provider_name ?? keySlug;
  const keySuggestedModels = keySlug ? recommendedModelsForPlatform(keySlug) : [];

  const keyBaseMeta = () => {
    if (!keySlug) throw new Error('当前没有可保存密钥的平台');
    const meta = offerMeta(keyOffer, keyProvider);
    const models = meta.models.length > 0 ? meta.models : recommendedModelsForPlatform(keySlug);
    return {
      platformSlug: keySlug,
      platformName: keyProvider?.name ?? keyOffer?.provider_name ?? meta.platformName ?? keySlug,
      offerId: keyOffer?.id ?? session?.offerId ?? null,
      baseUrl: keyRecord?.baseUrl ?? meta.baseUrl,
      protocol: meta.protocol,
      models,
      quota: keyOffer?.quota,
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
    setKeyError(null);
    try {
      await api.passkeys.save({ ...keyBaseMeta(), apiKey });
      void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
      setKeyInput('');
      toast.success('平台密钥已保存', `已加密保存在本机（${keySlug}），可用于剩余额度查询与一键导入`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setKeyError(message);
      toast.error('保存密钥失败', message);
    } finally {
      setKeyBusy(null);
    }
  };

  const checkPasskey = async () => {
    if (!keySlug) return;
    setKeyBusy('check');
    setKeyError(null);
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
      const message = err instanceof Error ? err.message : String(err);
      setKeyError(message);
      toast.error('查询剩余额度失败', message);
    } finally {
      setKeyBusy(null);
    }
  };

  const fetchPasskeyModels = async () => {
    if (!keySlug) return;
    setKeyBusy('models');
    setKeyError(null);
    try {
      const res = await api.passkeys.fetchModels(keySlug);
      void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
      if (res.ok) {
        const total = res.record.models.length;
        toast.success(
          '已自动获取模型 ID',
          `${keyPlatformLabel ?? keySlug} · 本次获取 ${res.models.length} 个，当前共 ${total} 个`,
        );
      } else if (res.authFailed || res.record.status === 'expired') {
        toast.warn('平台密钥已过期', res.message || '请重新登录平台获取新的 API Key');
      } else {
        toast.warn('自动获取模型 ID 失败', res.message || '平台未返回模型列表');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setKeyError(message);
      toast.error('自动获取模型 ID 失败', message);
    } finally {
      setKeyBusy(null);
    }
  };

  const importPasskey = async (apiKeyOverride?: string) => {
    if (!keySlug) return;
    const apiKey = (apiKeyOverride ?? keyInput).trim();
    if (!keyRecord?.hasKey && !apiKey) {
      toast.warn('请先填写或从页面获取 API Key');
      return;
    }
    if (!importBaseUrl) {
      toast.warn('缺少 API Base URL', '该活动/平台未登记 API Base URL，无法一键导入供应商');
      return;
    }
    setKeyBusy('import');
    setKeyError(null);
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
        apiKey: apiKey || undefined,
      });
      setKeyInput('');
      void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
      void qc.invalidateQueries({ queryKey: queryKeys.providers });
      void qc.invalidateQueries({ queryKey: queryKeys.gatewayRuntime });
      void qc.invalidateQueries({ queryKey: queryKeys.clients });
      const fetched = res.modelsFetched;
      const modelText = fetched?.ok
        ? ` · 自动获取 ${fetched.models.length} 个模型 ID（共 ${res.provider.models.length} 个）`
        : res.provider.models.length > 0
          ? ` · 已配置 ${res.provider.models.length} 个模型 ID`
          : '';
      toast.success(
        res.created ? '已一键导入供应商' : '已更新供应商配置',
        `${res.provider.name}${modelText} · 密钥尾号 ${res.apiKeyLast4}，本地网关已同步`,
      );
      if (fetched?.authFailed) {
        toast.warn('API Key 验证失败', fetched.message || '请确认 Key 是否正确、是否已过期，或重新登录平台获取新 Key');
      } else if (fetched && !fetched.ok && res.provider.models.length === 0) {
        toast.warn(
          '模型 ID 未自动获取',
          `${fetched.message}，请在右侧点击「填入推荐模型」或手动填写模型 ID 后更新供应商配置`,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setKeyError(message);
      toast.error('一键导入失败', message);
    } finally {
      setKeyBusy(null);
    }
  };

  /** 自动获取失败或平台未提供 /models 时，手动填入/选择模型 ID 并更新供应商配置 */
  const applyManualModels = async () => {
    if (!keySlug) return;
    if (!keyRecord?.hasKey) {
      toast.warn('请先保存 API Key', '保存密钥后再填写模型 ID 并更新供应商配置');
      return;
    }
    const added = parseModelTokens(manualModels);
    if (added.length === 0) {
      toast.warn('请填写模型 ID', '多个模型 ID 用逗号分隔，例如 qwen-plus, qwen-turbo');
      return;
    }
    if (!importBaseUrl) {
      toast.warn('缺少 API Base URL', '该平台未登记 API Base URL，无法更新供应商配置');
      return;
    }
    setKeyBusy('models');
    setKeyError(null);
    try {
      const meta = keyBaseMeta();
      const models = [...new Set([...keyRecord.models, ...added])];
      const res = await api.passkeys.importToProvider({
        platformSlug: keySlug,
        platformName: meta.platformName,
        offerId: meta.offerId,
        baseUrl: importBaseUrl,
        protocol: meta.protocol,
        models,
        quota: meta.quota,
        autoFetchModels: false,
      });
      setManualModels('');
      void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
      void qc.invalidateQueries({ queryKey: queryKeys.providers });
      void qc.invalidateQueries({ queryKey: queryKeys.gatewayRuntime });
      void qc.invalidateQueries({ queryKey: queryKeys.clients });
      toast.success(
        res.created ? '已导入供应商并写入模型 ID' : '已更新供应商模型配置',
        `${res.provider.name} · 共 ${res.provider.models.length} 个模型 ID，本地网关已同步`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setKeyError(message);
      toast.error('更新模型配置失败', message);
    } finally {
      setKeyBusy(null);
    }
  };

  /** 粘贴 / 回车直接保存并导入（有 Base URL 时） */
  const submitKey = (valueOverride?: string) => {
    const apiKey = (valueOverride ?? keyInput).trim();
    if (!apiKey) return;
    if (importBaseUrl) void importPasskey(apiKey);
    else void savePasskey(apiKey);
  };

  const looksLikePastedKey = (raw: string): boolean => {
    const v = raw.trim();
    if (v.length < 16 || v.length > 512 || /\s/.test(v)) return false;
    return /^(sk-|gsk_|AIza|hf_|napi_|pplx-)/i.test(v) || /^[A-Za-z0-9._~+/=-]{24,}$/.test(v);
  };

  const removePasskey = async () => {
    if (!keySlug) return;
    try {
      await api.passkeys.remove(keySlug);
      void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
      setKeyInput('');
      setKeyError(null);
      setManualModels('');
      toast.info('已删除本地保存的平台密钥');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setKeyError(message);
      toast.error('删除密钥失败', message);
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
    session?.offerId === selectedOffer.id;
  const hasStructuredPlaybook = (activePlaybook?.steps.length ?? 0) > 0;
  const isGuideOnly = !!activePlaybook && !hasStructuredPlaybook && playbookSteps.length > 0;
  const selectedPlatformSessionOpen =
    !!session && !!selectedPlatformProvider && session.providerSlug === selectedPlatformProvider.slug;
  const keySaved = !!keyRecord?.hasKey;
  const keyImported = !!keyRecord?.providerId;
  const keyExpired = keyRecord?.status === 'expired';
  const step1Done = hasSession;
  const step2Done = keySaved || keyImported || (session?.extracted.length ?? 0) > 0;
  const step3Done = keyImported;
  const activeStage = !step1Done ? 1 : !step2Done ? 2 : 3;
  const cannotRunSelected = hasSession && !canRunOnSession;
  const showGuideCard = isGuideOnly && canRunOnSession && !isRunning && !isWaitingHuman && !isError;

  /** 重新打开当前选中活动/平台的控制台页面（供密钥过期时重新登录） */
  const reopenCurrentPlatform = () => {
    if (selectedOffer) {
      openSelected(!!activePlaybook);
      return;
    }
    if (selectedPlatformProvider && selectedPlatformGuide) {
      void openPlatformGuide(selectedPlatformProvider, selectedPlatformGuide);
    }
  };

  /** 重新打开当前平台的 API Key 页面；没有直达链接时回退到控制台 */
  const reopenKeyPage = () => {
    if (selectedOffer && selectedOfferGuide) {
      void openOfferKeyPage(selectedOfferGuide);
      return;
    }
    if (selectedPlatformProvider && selectedPlatformGuide) {
      void openPlatformGuide(selectedPlatformProvider, selectedPlatformGuide, true);
      return;
    }
    reopenCurrentPlatform();
  };

  const keyPanel = keySlug ? (
              <div className="border-b border-line px-4 py-3.5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                    <KeyRound className="h-3.5 w-3.5 text-accent" /> API Key 与一键导入
                  </span>
                  {keyRecord ? (
                    <Badge variant={KEY_STATUS_INFO[keyRecord.status].variant}>{KEY_STATUS_INFO[keyRecord.status].label}</Badge>
                  ) : (
                    <Badge variant="muted">未保存</Badge>
                  )}
                </div>
                {keyError ? (
                  <div className="mb-2 rounded-lg border border-bad/35 bg-bad/8 px-2.5 py-2 text-[11px] leading-relaxed text-bad">
                    {keyError}
                  </div>
                ) : null}

                {keyRecord ? (
                  <>
                    {keyExpired ? (
                      <div className="rounded-xl border border-bad/35 bg-bad/8 p-3">
                        <div className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-bad">
                          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{keyRecord.statusMessage ?? '保存的 API Key 已过期或失效，请重新登录平台获取新的 Key。'}</span>
                        </div>
                        <Button
                          variant="danger"
                          className="mt-2.5 w-full"
                          loading={starting}
                          onClick={reopenKeyPage}
                        >
                          <LogIn className="h-4 w-4" /> 重新登录平台获取新 Key
                        </Button>
                      </div>
                    ) : null}

                    <div className="space-y-1.5 rounded-xl border border-line bg-slate-50 px-3 py-2.5 text-[11.5px] text-muted">
                      <div className="flex items-center justify-between gap-2">
                        <span>已加密保存在本机的密钥{keyPlatformLabel ? `（${keyPlatformLabel}）` : ''}</span>
                        <span className="font-mono font-medium text-fg">····{keyRecord.keyLast4 ?? '????'}</span>
                      </div>
                      {keyRecord.baseUrl ? (
                        <div className="truncate font-mono text-[10.5px] text-faint">{keyRecord.baseUrl}</div>
                      ) : (
                        <div className="text-[11px] text-warn">
                          该活动/平台未登记 API Base URL，无法一键导入；可到「供应商」页手动添加。
                        </div>
                      )}
                      <div className="space-y-1 border-t border-line/70 pt-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-muted">模型 ID（{keyRecord.models.length}）</span>
                          <button
                            type="button"
                            disabled={!keyRecord.hasKey || keyExpired || keyBusy !== null}
                            onClick={() => void fetchPasskeyModels()}
                            className="inline-flex items-center gap-1 text-[10.5px] font-medium text-accent transition hover:underline disabled:opacity-45"
                          >
                            {keyBusy === 'models' ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            自动获取模型 ID
                          </button>
                        </div>
                        {keyRecord.models.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {keyRecord.models.slice(0, 10).map((id) => (
                              <span
                                key={id}
                                className="max-w-full truncate rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-fg/80 ring-1 ring-line/70"
                                title={id}
                              >
                                {id}
                              </span>
                            ))}
                            {keyRecord.models.length > 10 ? (
                              <span className="self-center text-[10px] text-faint">+{keyRecord.models.length - 10}</span>
                            ) : null}
                          </div>
                        ) : (
                          <div className="text-[10.5px] leading-relaxed text-faint">
                            尚未获取模型 ID；一键导入时会自动调用平台 /models 接口获取，也可点击上方手动获取。
                          </div>
                        )}
                        {keyRecord.modelsFetchedAt ? (
                          <div className="text-[10px] text-faint">
                            模型 ID 更新于 {formatRelativeTime(keyRecord.modelsFetchedAt)}
                          </div>
                        ) : null}
                        {keyRecord.modelsError ? (
                          <div className="text-[10.5px] leading-relaxed text-warn">模型获取提示：{keyRecord.modelsError}</div>
                        ) : null}
                        <div className="space-y-1 border-t border-line/70 pt-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10.5px] text-muted">手动填写模型 ID（逗号分隔）</span>
                            {keySuggestedModels.length > 0 ? (
                              <button
                                type="button"
                                disabled={keyExpired || keyBusy !== null}
                                onClick={() => setManualModels(keySuggestedModels.join(', '))}
                                className="text-[10px] font-medium text-accent transition hover:underline disabled:opacity-45"
                              >
                                填入推荐模型
                              </button>
                            ) : null}
                          </div>
                          <div className="flex gap-1.5">
                            <Input
                              value={manualModels}
                              onChange={(e) => setManualModels(e.target.value)}
                              placeholder={
                                keySuggestedModels.length > 0
                                  ? keySuggestedModels.join(', ')
                                  : '例如 qwen-plus, qwen-turbo'
                              }
                              className="h-7 flex-1 font-mono text-[10.5px]"
                              autoComplete="off"
                            />
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={keyBusy === 'models'}
                              disabled={
                                !keyRecord.hasKey ||
                                keyExpired ||
                                !manualModels.trim() ||
                                (keyBusy !== null && keyBusy !== 'models')
                              }
                              onClick={() => void applyManualModels()}
                            >
                              更新配置
                            </Button>
                          </div>
                          <div className="text-[10px] leading-relaxed text-faint">
                            自动获取失败或平台不支持 /models 时，填入模型 ID 后会写入密钥记录并更新已导入的供应商。
                          </div>
                        </div>
                      </div>
                      {keyRecord.quotaInfo ? (
                        <div className="space-y-0.5 border-t border-line/70 pt-1.5">
                          {keyRecord.quotaInfo.remaining !== null ? (
                            <div className="text-[11.5px] font-medium text-fg">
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
                      ) : keyRecord.statusMessage && !keyExpired ? (
                        <div className="border-t border-line/70 pt-1.5 text-[10.5px] leading-relaxed text-faint">
                          {keyRecord.statusMessage}
                        </div>
                      ) : null}
                      {keyRecord.lastCheckedAt ? (
                        <div className="text-[10px] text-faint">上次查询：{formatRelativeTime(keyRecord.lastCheckedAt)}</div>
                      ) : null}
                    </div>

                    {keyImported ? (
                      <div className="mt-2 rounded-lg border border-ok/35 bg-ok/8 px-3 py-2 text-[11.5px] leading-relaxed text-ok">
                        已自动保存并导入供应商、同步到本地网关，现在可以在模型路由里选择该平台的免费模型了。
                        <div className="mt-1.5 flex gap-2">
                          <Button variant="secondary" size="sm" onClick={() => useUiStore.getState().setPage('providers')}>
                            查看供应商
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => useUiStore.getState().setPage('routing')}>
                            去模型路由
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    <div className="mt-2.5 space-y-2">
                      <Button
                        variant="primary"
                        className="w-full"
                        loading={keyBusy === 'import'}
                        disabled={keyExpired || !importBaseUrl || (!keyRecord.hasKey && !keyInput.trim()) || (keyBusy !== null && keyBusy !== 'import')}
                        onClick={() => void importPasskey()}
                        title={keyExpired ? '密钥已过期，请重新登录平台或更换 API Key' : undefined}
                      >
                        <Download className="h-4 w-4" /> {keyImported ? '更新供应商配置' : '一键导入到供应商'}
                      </Button>
                      <div className="flex gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          className="flex-1"
                          loading={keyBusy === 'check'}
                          disabled={!keyRecord.hasKey || (keyBusy !== null && keyBusy !== 'check')}
                          onClick={() => void checkPasskey()}
                        >
                          <Gauge className="h-3 w-3" /> 查询剩余额度
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setKeyEditOpen((v) => !v)}>
                          {keyEditOpen ? '收起' : '更换 Key'}
                        </Button>
                      </div>
                    </div>

                    {keyEditOpen ? (
                      <div className="mt-2 flex gap-1.5">
                        <Input
                          ref={keyInputRef}
                          type="password"
                          value={keyInput}
                          onChange={(e) => setKeyInput(e.target.value)}
                          onPaste={(e) => {
                            const pasted = e.clipboardData.getData('text').trim();
                            if (pasted && looksLikePastedKey(pasted)) {
                              e.preventDefault();
                              setKeyInput(pasted);
                              window.setTimeout(() => submitKey(pasted), 30);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && keyInput.trim()) {
                              e.preventDefault();
                              submitKey();
                            }
                          }}
                          placeholder="粘贴新的 API Key（回车保存）"
                          className="h-8 flex-1 text-xs"
                          autoComplete="off"
                        />
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={keyBusy === 'save' || keyBusy === 'import'}
                          disabled={!keyInput.trim() || keyBusy === 'import'}
                          onClick={() => submitKey()}
                        >
                          保存
                        </Button>
                      </div>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void removePasskey()}
                      className="mt-2 inline-flex items-center gap-1 text-[10.5px] text-faint transition hover:text-bad"
                    >
                      <Trash2 className="h-3 w-3" /> 删除本地保存的密钥
                    </button>
                  </>
                ) : (
                  <>
                    <p className="text-[11.5px] leading-relaxed text-muted">
                      {hasSession
                        ? '页面出现 API Key 时会自动保存并导入供应商；也可以直接粘贴到下方，粘贴后自动完成。'
                        : '登录后页面出现 API Key 会自动保存并导入供应商；也可以粘贴 API Key 到下方。'}
                    </p>
                    <div className="mt-2.5">
                      <Input
                        ref={keyInputRef}
                        type="password"
                        value={keyInput}
                        onChange={(e) => setKeyInput(e.target.value)}
                        placeholder="粘贴平台 API Key（粘贴后自动保存并导入）"
                        className="h-9 w-full text-xs"
                        autoComplete="off"
                        onPaste={(e) => {
                          const pasted = e.clipboardData.getData('text').trim();
                          if (pasted && looksLikePastedKey(pasted)) {
                            e.preventDefault();
                            setKeyInput(pasted);
                            window.setTimeout(() => submitKey(pasted), 30);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && keyInput.trim()) {
                            e.preventDefault();
                            submitKey();
                          }
                        }}
                      />
                    </div>
                    <Button
                      variant="primary"
                      className="mt-2 w-full"
                      loading={keyBusy === 'import' || keyBusy === 'save'}
                      disabled={!keyInput.trim() || !importBaseUrl}
                      onClick={() => submitKey()}
                      title={importBaseUrl ? '保存密钥并创建供应商配置' : '缺少 API Base URL，无法一键导入'}
                    >
                      <Download className="h-4 w-4" /> 保存并一键导入供应商
                    </Button>
                    {!importBaseUrl ? (
                      <div className="mt-2 space-y-1.5">
                        <p className="text-[10.5px] leading-relaxed text-warn">
                          该活动/平台未登记 API Base URL，无法一键导入；请到「供应商」页手动添加。仍可先保存密钥：
                        </p>
                        <Button
                          variant="secondary"
                          className="w-full"
                          loading={keyBusy === 'save'}
                          disabled={!keyInput.trim()}
                          onClick={() => submitKey()}
                        >
                          <KeyRound className="h-3.5 w-3.5" /> 仅保存 API Key
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
  ) : null;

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
              <Badge variant="outline">{filteredOffers.length} 活动 · {guidePlatforms.length} 平台</Badge>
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
              type="search"
              aria-label="搜索平台、活动、模型或域名"
              placeholder="搜索平台、活动、模型或域名"
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && search.trim()) listRef.current?.querySelector<HTMLButtonElement>('button[data-result]')?.click();
              }}
              className="h-8 pl-7 text-xs"
            />
          </div>
          <div className="flex gap-1.5">
            <Select aria-label="搜索范围" className="h-8 w-24 text-xs" value={scope} onChange={e => setScope(e.target.value)}>
              <option value="all">全部</option><option value="offers">仅活动</option><option value="platforms">仅平台</option>
            </Select>
            <Select aria-label="列表排序" className="h-8 min-w-0 flex-1 text-xs" value={scope === 'platforms' && sort !== 'name' ? 'recommended' : sort} onChange={e => setSort(e.target.value as ClaimSort)}>
              {Object.entries(claimSorts).filter(([key]) => scope !== 'platforms' || ['name','recommended'].includes(key)).map(([key,label]) => <option key={key} value={key}>{key === 'recommended' && scope === 'platforms' ? '推荐平台优先' : label}</option>)}
            </Select>
          </div>
        </div>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2.5">
          {scope === 'platforms' ? null : offers.length > 0 ? (
            filteredOffers.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs leading-relaxed text-muted">没有匹配的活动。</p>
            ) : (
              <div className="space-y-1.5">
                {filteredOffers.map((o) => {
                  const active = !selectedPlatformSlug && o.id === selectedId;
                  const status = offerStatusInfo(o.status);
                  const playable = o.claim_playbooks.length > 0;
                  return (
                    <button
                      key={o.id}
                      data-result="offer"
                      disabled={starting}
                      type="button"
                      onClick={() => {
                        autoStartRef.current = false;
                        setSelectedId(o.id);
                        setSelectedPlatformSlug(null);
                        setPlaybookIndex(0);
                        setManualOpen(false);
                        setKeyError(null);
                        const provider = providers.find(p => p.slug === o.provider_slug) ?? null;
                        const url = o.source_url || provider?.console_url || provider?.website || o.evidence.find(ev => ev.url)?.url;
                        if (url) openInternalUrl(url, { offerId: o.id, providerSlug: o.provider_slug ?? 'platform', title: o.title });
                        else toast.warn('未登记活动网址', '请使用手动打开平台');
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
                        <span className="text-accent">{intelScore(o).score} 分</span>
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
            )
          ) : (
            <div className="mb-2.5 rounded-lg border border-ok/30 bg-ok/6 px-2.5 py-2 text-[11px] leading-relaxed text-muted">
              <span className="font-medium text-fg">暂无可领取活动？</span>{' '}
              直接从下方选择平台登录：很多平台注册即送免费额度（例如阿里云百炼），登录后创建 API Key 即可自动完成配置。
            </div>
          )}

          {/* 平台登录指引：覆盖注册送免费额度 / 免费层平台 */}
          <div className="mt-3" hidden={scope === 'offers'}>
            <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted">
                <Sparkles className="h-3 w-3 text-ok" /> 平台登录指引
                <span className="font-normal text-faint">{sort === 'name' ? '按平台名称' : '注册送额度优先'}</span>
              </span>
              <span className="text-[10px] text-faint">{guidePlatforms.length} 个</span>
            </div>
            {guidePlatforms.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs leading-relaxed text-muted">
                {search.trim() ? '没有匹配的平台，可到下方手动输入网址。' : '暂无可用的平台信息，可手动输入网址登录。'}
              </p>
            ) : (
              <div className="space-y-1">
                {guidePlatforms.map(({ provider, guide }) => {
                  const active = selectedPlatformSlug === provider.slug;
                  const record = passkeys.find((p) => p.platformSlug === provider.slug);
                  return (
                    <button
                      key={provider.slug}
                      data-result={scope === 'offers' ? undefined : 'platform'}
                      disabled={starting}
                      type="button"
                      onClick={() => {
                        autoStartRef.current = false;
                        setSelectedId(null);
                        setSelectedPlatformSlug(provider.slug);
                        setPlaybookIndex(0);
                        setManualOpen(false);
                        setKeyError(null);
                        void openPlatformGuide(provider, guide);
                      }}
                      className={cn(
                        'w-full rounded-lg border px-2.5 py-1.5 text-left transition-all',
                        active
                          ? 'border-ok/45 bg-ok/8 shadow-[0_0_0_1px_rgba(16,185,129,0.12)]'
                          : 'border-transparent bg-panel2/30 hover:border-line2 hover:bg-panel2/70',
                      )}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="min-w-0 truncate text-[12px] leading-snug font-medium text-fg">
                          {provider.name}
                        </span>
                        {record?.providerId ? (
                          <span className="inline-flex shrink-0 items-center gap-0.5 text-[9.5px] text-ok">
                            <CheckCircle2 className="h-2.5 w-2.5" /> 已配置
                          </span>
                        ) : record?.hasKey ? (
                          <span className="shrink-0 text-[9.5px] text-accent">已存 Key</span>
                        ) : null}
                      </div>
                      {guide.badge ? (
                        <span
                          className={cn(
                            'mt-1 inline-flex rounded px-1 py-0.5 text-[9.5px] font-medium',
                            guide.tone === 'ok'
                              ? 'bg-emerald-50 text-emerald-700'
                              : guide.tone === 'violet'
                                ? 'bg-violet-50 text-violet-700'
                                : guide.tone === 'warn'
                                  ? 'bg-amber-50 text-amber-700'
                                  : 'bg-blue-50 text-blue-700',
                          )}
                        >
                          {guide.badge}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {!search.trim() && providers.length > guidePlatforms.length ? (
                  <button
                    type="button"
                    onClick={() => setShowAllPlatforms((v) => !v)}
                    className="mt-1.5 inline-flex w-full items-center justify-center gap-1 rounded-md py-1 text-[10.5px] text-muted transition hover:bg-panel2 hover:text-accent"
                  >
                    {showAllPlatforms ? (
                      <>
                        <ChevronUp className="h-3 w-3" /> 收起，仅看推荐平台
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3 w-3" /> 查看全部 {providers.length} 个平台
                      </>
                    )}
                  </button>
                ) : null}
              </div>
            )}
          </div>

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
            <Button
              variant="danger"
              size="sm"
              title="关闭当前内嵌页面并清除自动恢复记录；平台登录状态仍保留在本地分区"
              onClick={() => void stopSession()}
            >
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
                <div className="w-full max-w-md text-center">
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10">
                    <KeyRound className="h-5 w-5 text-accent" />
                  </div>
                  <h3 className="text-[15px] font-semibold text-fg">打开平台页面，自动领取并导入</h3>
                  <ol className="mx-auto mt-4 max-w-sm space-y-2 text-left">
                    {[
                      { n: 1, title: '打开并登录平台', desc: '点一次按钮打开平台页面；登录状态自动保存，下次进入自动恢复上次页面' },
                      { n: 2, title: '按指引创建 API Key', desc: '右侧直接给出登录与 API Key 创建步骤；很多平台注册即送免费额度，登录、验证码由你亲自完成' },
                      { n: 3, title: '自动保存并导入供应商', desc: '页面出现 API Key 后自动加密保存、创建/更新供应商并同步本地网关；也可直接粘贴 Key' },
                    ].map((s) => (
                      <li key={s.n} className="flex items-start gap-2.5 rounded-lg border border-line bg-slate-50 px-3 py-2">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/12 text-[11px] font-semibold text-accent">
                          {s.n}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-fg">{s.title}</div>
                          <div className="mt-0.5 text-[11px] leading-relaxed text-muted">{s.desc}</div>
                        </div>
                      </li>
                    ))}
                  </ol>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <Button
                      variant="primary"
                      loading={starting}
                      disabled={!selectedOffer && !selectedPlatformProvider}
                      onClick={() => {
                        if (selectedOffer) openSelected(!!activePlaybook);
                        else if (selectedPlatformProvider && selectedPlatformGuide) {
                          void openPlatformGuide(selectedPlatformProvider, selectedPlatformGuide);
                        }
                      }}
                    >
                      <Sparkles className="h-3.5 w-3.5" /> 打开平台页面
                    </Button>
                    {selectedOffer?.source_url ? (
                      <Button variant="ghost" onClick={() => openInternalUrl(selectedOffer.source_url!)}>
                        <ExternalLink className="h-3.5 w-3.5" /> 先看活动原文
                      </Button>
                    ) : selectedPlatformProvider && selectedPlatformGuide?.keyPageUrl ? (
                      <Button
                        variant="ghost"
                        onClick={() =>
                          void openPlatformGuide(selectedPlatformProvider, selectedPlatformGuide, true)
                        }
                      >
                        <ExternalLink className="h-3.5 w-3.5" /> 直接打开 API Key 页面
                      </Button>
                    ) : null}
                  </div>
                  {selectedOffer ? (
                    <p className="mt-3 text-[11px] text-faint">
                      当前选中：{providerDisplayName(selectedOffer, providers)} · {selectedOffer.title}
                    </p>
                  ) : selectedPlatformProvider && selectedPlatformGuide ? (
                    <p className="mt-3 text-[11px] text-faint">
                      当前平台：{selectedPlatformProvider.name}
                      {selectedPlatformGuide.badge ? ` · ${selectedPlatformGuide.badge}` : ''}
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
                          : isFinished && isGuideOnly
                            ? '按指引操作 · 自动检测 Key'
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

      {/* 右栏：简化领取向导 */}
      <aside data-tour="claim-guide" className="flex w-[356px] shrink-0 flex-col overflow-y-auto border-l border-line bg-white">
        {selectedOffer ? (
          <>
            {/* 活动信息 + 三步进度 */}
            <div className="border-b border-line px-4 py-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] text-faint">{providerDisplayName(selectedOffer, providers)}</div>
                  <h3 className="mt-0.5 text-[13.5px] leading-snug font-semibold text-fg">{selectedOffer.title}</h3>
                </div>
                <Badge variant={offerStatusInfo(selectedOffer.status).variant}>{offerStatusInfo(selectedOffer.status).label}</Badge>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Badge variant="accent">{formatQuota(selectedOffer)}</Badge>
                <Badge variant="outline">{offerKindLabel(selectedOffer.kind)}</Badge>
                {selectedOffer.source_url ? (
                  <button
                    type="button"
                    onClick={() => openInternalUrl(selectedOffer.source_url!)}
                    className="ml-auto inline-flex items-center gap-1 text-[11px] text-accent/80 hover:text-accent hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" /> 活动原文
                  </button>
                ) : null}
              </div>

              {/* 三步进度 */}
              <ol className="mt-3 grid grid-cols-3 gap-1.5">
                {[
                  { n: 1, label: '打开平台', done: step1Done, active: activeStage === 1 },
                  { n: 2, label: '获取 Key', done: step2Done, active: activeStage === 2 },
                  { n: 3, label: '自动导入', done: step3Done, active: activeStage === 3 },
                ].map((s) => (
                  <li
                    key={s.n}
                    className={cn(
                      'rounded-lg border px-2 py-1.5',
                      s.done
                        ? 'border-ok/35 bg-ok/8'
                        : s.active
                          ? 'border-accent/50 bg-accent/10'
                          : 'border-line bg-slate-50',
                    )}
                  >
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                      {s.done ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-ok" />
                      ) : (
                        <span
                          className={cn(
                            'flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px]',
                            s.active ? 'bg-accent text-white' : 'bg-panel2 text-muted',
                          )}
                        >
                          {s.n}
                        </span>
                      )}
                      <span className={cn('truncate', s.done ? 'text-ok' : s.active ? 'text-accent' : 'text-muted')}>
                        {s.label}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            </div>

            {/* 主操作卡片：纯指引自动加载，结构化攻略自动执行，API Key 自动保存并导入 */}
            <div className="space-y-3 border-b border-line px-4 py-3.5">
              {!hasSession ? (
                <div>
                  <p className="text-xs leading-relaxed text-muted">
                    点击下方按钮，在中间的内嵌浏览器中打开{' '}
                    <span className="font-medium text-fg">{providerDisplayName(selectedOffer, providers)}</span>{' '}
                    的登录页。登录、验证码、短信验证都由你亲自完成；登录状态会自动保存，下次进入自动恢复上次页面。
                  </p>
                  <Button
                    variant="primary"
                    className="mt-3 w-full"
                    loading={starting}
                    onClick={() => openSelected(!!activePlaybook)}
                  >
                    <Sparkles className="h-4 w-4" /> 打开平台页面
                  </Button>
                  <p className="mt-1.5 text-center text-[10.5px] text-faint">
                    页面出现 API Key 后会自动保存并导入供应商
                  </p>
                </div>
              ) : showGuideCard ? (
                <div className="rounded-xl border border-accent/35 bg-accent/6 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-accent">
                    <Sparkles className="h-3.5 w-3.5" /> 按指引操作即可
                    {playbookSteps.length > 0 ? (
                      <span className="ml-auto font-normal text-faint">{playbookSteps.length} 条指引</span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">
                    登录状态会自动保存。在中间页面按下面步骤操作，页面出现 API Key 时会自动加密保存并导入供应商，无需再点确认。
                  </p>
                  {playbookSteps.length > 0 ? (
                    <ol className="mt-2.5 space-y-1.5">
                      {playbookSteps.map((step, i) => (
                        <li
                          key={i}
                          className="flex items-start gap-2 rounded-lg bg-white/80 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-fg/85 ring-1 ring-line/60"
                        >
                          <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent/12 text-[9.5px] font-semibold text-accent">
                            {i + 1}
                          </span>
                          <span>{step.value || stepActionLabel(step.action)}</span>
                        </li>
                      ))}
                    </ol>
                  ) : null}
                  <div className="mt-2.5 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-[10.5px] text-faint">
                      {keyImported ? (
                        <>
                          <CheckCircle2 className="h-3 w-3 text-ok" /> 已自动导入供应商
                        </>
                      ) : keySaved ? (
                        <>
                          <CheckCircle2 className="h-3 w-3 text-ok" /> 已保存密钥，等待导入
                        </>
                      ) : (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin text-accent" /> 自动监听页面 API Key…
                        </>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => openSelected(!!activePlaybook)}
                      className="inline-flex items-center gap-1 text-[11px] text-muted transition hover:text-accent"
                    >
                      <RotateCcw className="h-3 w-3" /> 重新打开页面
                    </button>
                  </div>
                </div>
              ) : isWaitingHuman ? (
                <div className="rounded-xl border border-warn/40 bg-warn/8 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-warn">
                    <Clock3 className="h-3.5 w-3.5" /> 需要你操作
                    {playbookSteps.length > 0 && session?.currentStep != null ? (
                      <span className="ml-auto font-normal text-faint">
                        {Math.min(session.currentStep + 1, playbookSteps.length)} / {playbookSteps.length}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-2 text-[12.5px] leading-relaxed font-medium text-fg">{session?.humanMessage}</p>
                  <Button variant="primary" className="mt-3 w-full" onClick={() => void continueHuman()}>
                    <CheckCircle2 className="h-4 w-4" /> 我已完成，继续
                  </Button>
                  <Input
                    value={humanInput}
                    onChange={(e) => setHumanInput(e.target.value)}
                    placeholder="如有需要记录的提取值可填此（可选）"
                    className="mt-2 h-8 text-xs"
                  />
                  <div className="mt-2 flex gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="flex-1"
                      onClick={() => void api.claim.cancel().catch(() => undefined)}
                    >
                      <Square className="h-3 w-3" /> 中止流程（保留页面与登录）
                    </Button>
                  </div>
                </div>
              ) : isRunning ? (
                <div className="rounded-xl border border-accent/40 bg-accent/8 p-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-accent">
                    <Loader2 className="h-4 w-4 animate-spin" /> 正在自动执行攻略…
                    {playbookSteps.length > 0 && session?.currentStep != null ? (
                      <span className="ml-auto font-normal text-faint">
                        {Math.min(session.currentStep + 1, playbookSteps.length)} / {playbookSteps.length}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">
                    遇到需要手动操作的步骤会自动暂停并提示你。中止会保留当前页面和登录状态。
                  </p>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-2.5 w-full"
                    onClick={() => void api.claim.cancel().catch(() => undefined)}
                  >
                    <Square className="h-3 w-3" /> 中止攻略
                  </Button>
                </div>
              ) : isError ? (
                <div className="rounded-xl border border-bad/40 bg-bad/8 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-bad">
                    <AlertTriangle className="h-3.5 w-3.5" /> 攻略执行失败
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-bad/90">{session?.error}</p>
                  <div className="mt-2.5 flex gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      className="flex-1"
                      loading={acting}
                      disabled={playbookSteps.length === 0 || !canRunOnSession}
                      onClick={() => void runPlaybook()}
                    >
                      <RotateCcw className="h-3 w-3" /> 重试攻略
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => openSelected(!!activePlaybook)}>
                      重新打开页面
                    </Button>
                  </div>
                </div>
              ) : isFinished ? (
                <div className="rounded-xl border border-ok/35 bg-ok/8 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-ok">
                    <CheckCircle2 className="h-4 w-4" /> 攻略已自动执行完毕
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">
                    {keyImported
                      ? 'API Key 已自动保存并导入供应商，本地网关已同步。'
                      : keyExpired
                        ? '保存的 API Key 已过期，请重新登录平台并在下方更新 Key。'
                        : '请在中间页面获取 API Key；页面出现后会自动保存并导入供应商，也可以直接粘贴到下方。'}
                  </p>
                  <div className="mt-2.5 flex gap-2">
                    <Button variant="secondary" size="sm" className="flex-1" onClick={focusKeyInput}>
                      <KeyRound className="h-3 w-3" /> {keySaved ? '查看 / 更换 Key' : '手动填写 Key'}
                    </Button>
                    <Button variant="ghost" size="sm" loading={starting} onClick={() => openSelected(!!activePlaybook)}>
                      <RotateCcw className="h-3 w-3" /> 重新打开页面
                    </Button>
                  </div>
                </div>
              ) : (
                <div>
                  {cannotRunSelected ? (
                    <p className="mb-2 rounded-lg border border-warn/30 bg-warn/8 px-2.5 py-2 text-[11.5px] leading-relaxed text-warn">
                      当前内嵌页面打开的不是所选活动的平台。请先重新打开该平台的页面。
                    </p>
                  ) : (
                    <p className="text-[11.5px] leading-relaxed text-muted">
                      {hasStructuredPlaybook && canRunOnSession
                        ? '页面已打开，将自动执行攻略；遇到需要你登录/验证的步骤会暂停提示。'
                        : '在中间页面登录平台并进入控制台，页面出现 API Key 后会自动保存并导入供应商；也可以直接粘贴到下方。'}
                    </p>
                  )}
                  <div className="mt-3 flex flex-col gap-2">
                    {hasStructuredPlaybook && canRunOnSession && !cannotRunSelected ? (
                      <>
                        <Button variant="primary" loading={acting} onClick={() => void runPlaybook()}>
                          <Play className="h-4 w-4" /> 立即执行攻略
                        </Button>
                        <button
                          type="button"
                          onClick={() => openSelected(!!activePlaybook)}
                          className="inline-flex items-center justify-center gap-1 text-[11px] text-muted transition hover:text-accent"
                        >
                          <RotateCcw className="h-3 w-3" /> 重新打开平台页面
                        </button>
                      </>
                    ) : (
                      <Button variant="primary" loading={starting} onClick={() => openSelected(!!activePlaybook)}>
                        <Sparkles className="h-4 w-4" /> 重新打开平台页面
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 平台登录指引：注册送免费额度、创建 Key 与自动配置步骤 */}
            {selectedOfferGuide && !showGuideCard ? (
              <div className="border-b border-line px-4 py-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                    <Sparkles className="h-3.5 w-3.5 text-ok" /> 平台登录与 Key 配置指引
                  </span>
                  {selectedOfferGuide.badge ? (
                    <Badge variant={GUIDE_BADGE_VARIANT[selectedOfferGuide.tone]}>{selectedOfferGuide.badge}</Badge>
                  ) : null}
                </div>
                <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{selectedOfferGuide.summary}</p>
                <ol className="mt-2.5 space-y-1.5">
                  {selectedOfferGuide.steps.map((step, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2 rounded-lg border border-line/70 bg-slate-50 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-fg/85"
                    >
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent/12 text-[9.5px] font-semibold text-accent">
                        {i + 1}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
                {selectedOfferGuide.tip ? (
                  <p className="mt-2 rounded-lg bg-accent/6 px-2.5 py-1.5 font-mono text-[10.5px] leading-relaxed text-accent">
                    {selectedOfferGuide.tip}
                  </p>
                ) : null}
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={starting}
                    onClick={() => void openOfferKeyPage(selectedOfferGuide)}
                  >
                    <ExternalLink className="h-3 w-3" /> 打开 API Key 页面
                  </Button>
                  {session && selectedOffer.provider_slug && session.providerSlug === selectedOffer.provider_slug ? (
                    <span className="inline-flex items-center gap-1 self-center text-[10.5px] text-ok">
                      <CheckCircle2 className="h-3 w-3" /> 登录页已打开
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}

            {keyPanel}

            {/* 高级选项：默认收起，避免干扰主流程 */}
            <div className="px-4 py-3">
              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                className="flex w-full items-center justify-between rounded-lg px-1 py-1.5 text-[11.5px] font-medium text-muted transition hover:bg-panel2 hover:text-fg"
              >
                <span className="inline-flex items-center gap-1.5">
                  <ListChecks className="h-3.5 w-3.5" /> 详细攻略步骤、日志与结果回报
                </span>
                {advancedOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>

              {advancedOpen ? (
                <div className="mt-2.5 space-y-3">
                  {/* 攻略选择与完整步骤 */}
                  <div>
                    <div className="mb-1.5 text-[11.5px] font-semibold text-fg">领取攻略</div>
                    {selectedOffer.claim_playbooks.length > 1 ? (
                      <Select
                        value={String(playbookIndex)}
                        onChange={(e) => {
                          setPlaybookIndex(Number(e.target.value));
                          setStepStates({});
                        }}
                        className="mb-2 h-7 w-full text-[11px]"
                      >
                        {selectedOffer.claim_playbooks.map((pb, i) => (
                          <option key={pb.id ?? i} value={i}>
                            {pb.platform || `攻略 ${i + 1}`}（{resolveClaimSteps(pb).length} 步）
                          </option>
                        ))}
                      </Select>
                    ) : null}
                    {activePlaybook ? (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="violet">{playbookKindLabel(activePlaybook.kind)}</Badge>
                          <span className="text-[11px] text-muted">{playbookSteps.length} 步</span>
                          {activePlaybook.success_rate != null ? (
                            <span className="text-[11px] text-muted">
                              · 成功率 {Math.round(activePlaybook.success_rate * 100)}%
                            </span>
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
                                            : [
                                                step.url || step.selector,
                                                step.value && step.action === 'fill' ? `填写 ${step.value}` : '',
                                                step.saveAs ? `→ ${step.saveAs}` : '',
                                              ]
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
                      </div>
                    ) : (
                      <p className="text-[11px] leading-relaxed text-muted">
                        该活动暂无自动攻略，打开平台页面后按页面提示手动领取即可。
                      </p>
                    )}
                  </div>

                  {/* 提取到的值 */}
                  {session && session.extracted.length > 0 ? (
                    <div>
                      <div className="mb-1.5 text-[11.5px] font-semibold text-fg">从页面提取到的信息</div>
                      <div className="space-y-1">
                        {session.extracted.map((e, i) => (
                          <div key={i} className="rounded-md border border-accent/25 bg-accent/6 px-2.5 py-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <div className="text-[10px] text-faint">{e.label}</div>
                              <button
                                type="button"
                                className="text-[10px] text-accent hover:underline"
                                onClick={() => {
                                  setKeyInput(e.value);
                                  focusKeyInput();
                                }}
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

                  {/* 结果回报 */}
                  <div className="rounded-lg border border-line bg-slate-50 px-3 py-2.5">
                    <div className="mb-1 text-[11.5px] font-semibold text-fg">领取结果回报</div>
                    <p className="mb-1.5 text-[10.5px] leading-relaxed text-muted">
                      领取完成后回报结果，帮助后端判断活动是否仍有效（不含账号密码或 Cookie）。
                    </p>
                    <Textarea
                      value={reportNote}
                      onChange={(e) => setReportNote(e.target.value)}
                      rows={2}
                      maxLength={300}
                      placeholder="备注（可选）：例如已领取 100 万 tokens"
                      className="text-xs"
                    />
                    <div className="mt-1.5 flex gap-1.5">
                      <Button
                        variant="success"
                        size="sm"
                        className="flex-1"
                        loading={reporting}
                        disabled={!hasSession}
                        onClick={() => void report(true)}
                      >
                        <ThumbsUp className="h-3 w-3" /> 领取成功
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        className="flex-1"
                        loading={reporting}
                        disabled={!hasSession}
                        onClick={() => void report(false)}
                      >
                        <ThumbsDown className="h-3 w-3" /> 上报失效
                      </Button>
                    </div>
                    {!hasSession ? (
                      <p className="mt-1.5 text-[10.5px] text-faint">打开平台页面并完成登录后即可回报结果。</p>
                    ) : null}
                  </div>

                  {/* 会话日志 */}
                  {session && session.logs.length > 0 ? (
                    <div>
                      <div className="mb-1.5 text-[11px] font-semibold text-muted">执行日志</div>
                      <div className="max-h-[150px] space-y-0.5 overflow-y-auto rounded-lg border border-line bg-slate-50 px-2.5 py-2 font-mono text-[10.5px] leading-relaxed">
                        {[...session.logs].reverse().map((l, i) => (
                          <div key={i} className="flex gap-1.5">
                            <span className="shrink-0 text-faint">
                              {new Date(l.at).toLocaleTimeString('zh-CN', { hour12: false })}
                            </span>
                            <span
                              className={cn(
                                'min-w-0 break-words',
                                l.level === 'error' ? 'text-bad' : l.level === 'warn' ? 'text-warn' : 'text-muted',
                              )}
                            >
                              {l.message}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </>
        ) : selectedPlatformProvider && selectedPlatformGuide ? (
          <>
            {/* 平台信息 + 三步进度 */}
            <div className="border-b border-line px-4 py-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] text-faint">平台登录指引</div>
                  <h3 className="mt-0.5 text-[13.5px] leading-snug font-semibold text-fg">
                    {selectedPlatformProvider.name}
                  </h3>
                </div>
                {selectedPlatformGuide.badge ? (
                  <Badge variant={GUIDE_BADGE_VARIANT[selectedPlatformGuide.tone]}>{selectedPlatformGuide.badge}</Badge>
                ) : (
                  <Badge variant="outline">登录领取</Badge>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {selectedPlatformProvider.api_base_url ? (
                  <Badge variant="outline">Base URL 已内置</Badge>
                ) : (
                  <Badge variant="warn">未登记 Base URL</Badge>
                )}
                {selectedPlatformProvider.protocol ? (
                  <Badge variant="outline">{selectedPlatformProvider.protocol}</Badge>
                ) : null}
                {keyImported ? (
                  <Badge variant="ok">已导入供应商</Badge>
                ) : keySaved ? (
                  <Badge variant="accent">已保存 Key</Badge>
                ) : null}
              </div>
              <p className="mt-2.5 text-[11.5px] leading-relaxed text-muted">{selectedPlatformGuide.summary}</p>

              <ol className="mt-3 grid grid-cols-3 gap-1.5">
                {[
                  { n: 1, label: '打开平台', done: selectedPlatformSessionOpen, active: !selectedPlatformSessionOpen },
                  {
                    n: 2,
                    label: '获取 Key',
                    done: keySaved,
                    active: selectedPlatformSessionOpen && !keySaved,
                  },
                  {
                    n: 3,
                    label: '自动导入',
                    done: keyImported,
                    active: selectedPlatformSessionOpen && keySaved && !keyImported,
                  },
                ].map((s) => (
                  <li
                    key={s.n}
                    className={cn(
                      'rounded-lg border px-2 py-1.5',
                      s.done
                        ? 'border-ok/35 bg-ok/8'
                        : s.active
                          ? 'border-accent/50 bg-accent/10'
                          : 'border-line bg-slate-50',
                    )}
                  >
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                      {s.done ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-ok" />
                      ) : (
                        <span
                          className={cn(
                            'flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px]',
                            s.active ? 'bg-accent text-white' : 'bg-panel2 text-muted',
                          )}
                        >
                          {s.n}
                        </span>
                      )}
                      <span className={cn('truncate', s.done ? 'text-ok' : s.active ? 'text-accent' : 'text-muted')}>
                        {s.label}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            </div>

            {/* 打开平台 + 步骤指引 */}
            <div className="space-y-3 border-b border-line px-4 py-3.5">
              <div className="flex flex-col gap-2">
                <Button
                  variant="primary"
                  className="w-full"
                  loading={starting}
                  onClick={() => void openPlatformGuide(selectedPlatformProvider, selectedPlatformGuide)}
                >
                  <Sparkles className="h-4 w-4" /> 打开平台登录 / 控制台
                </Button>
                {selectedPlatformGuide.keyPageUrl ? (
                  <Button
                    variant="secondary"
                    className="w-full"
                    loading={starting}
                    onClick={() => void openPlatformGuide(selectedPlatformProvider, selectedPlatformGuide, true)}
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> 直接打开 API Key 页面
                  </Button>
                ) : null}
              </div>

              {selectedPlatformGuide.tip ? (
                <p className="rounded-lg bg-accent/6 px-2.5 py-2 font-mono text-[10.5px] leading-relaxed text-accent">
                  {selectedPlatformGuide.tip}
                </p>
              ) : null}

              <div className="rounded-xl border border-accent/35 bg-accent/6 p-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-accent">
                  <ListChecks className="h-3.5 w-3.5" /> 按步骤操作即可
                  <span className="ml-auto font-normal text-faint">{selectedPlatformGuide.steps.length} 步</span>
                </div>
                <ol className="mt-2.5 space-y-1.5">
                  {selectedPlatformGuide.steps.map((step, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2 rounded-lg bg-white/80 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-fg/85 ring-1 ring-line/60"
                    >
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent/12 text-[9.5px] font-semibold text-accent">
                        {i + 1}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-[10.5px] text-faint">
                    {selectedPlatformSessionOpen ? (
                      keyImported ? (
                        <>
                          <CheckCircle2 className="h-3 w-3 text-ok" /> 已自动导入供应商
                        </>
                      ) : keySaved ? (
                        <>
                          <CheckCircle2 className="h-3 w-3 text-ok" /> 已保存密钥，等待导入
                        </>
                      ) : (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin text-accent" /> 自动监听页面 API Key…
                        </>
                      )
                    ) : (
                      <>
                        <KeyRound className="h-3 w-3 text-faint" /> 打开页面后自动监听 API Key
                      </>
                    )}
                  </span>
                  {selectedPlatformSessionOpen ? (
                    <button
                      type="button"
                      onClick={() => void openPlatformGuide(selectedPlatformProvider, selectedPlatformGuide)}
                      className="inline-flex items-center gap-1 text-[11px] text-muted transition hover:text-accent"
                    >
                      <RotateCcw className="h-3 w-3" /> 回到控制台
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="space-y-1 rounded-lg border border-line bg-slate-50 px-2.5 py-2 text-[10.5px] text-muted">
                <div className="flex items-center justify-between gap-2">
                  <span>API Base URL（自动配置）</span>
                  <span
                    className="min-w-0 truncate font-mono text-[10px] text-fg/80"
                    title={selectedPlatformProvider.api_base_url ?? ''}
                  >
                    {selectedPlatformProvider.api_base_url || '未登记'}
                  </span>
                </div>
                {selectedPlatformGuide.suggestedModels.length > 0 ? (
                  <div className="flex items-start justify-between gap-2">
                    <span className="shrink-0">推荐模型（自动兜底）</span>
                    <span className="min-w-0 truncate text-right font-mono text-[10px] text-fg/80">
                      {selectedPlatformGuide.suggestedModels.join(', ')}
                    </span>
                  </div>
                ) : null}
                <div className="text-[10px] leading-relaxed text-faint">
                  粘贴或检测到 API Key 后会加密保存、创建/更新供应商并同步本地网关；若自动获取模型 ID 失败，可在下方填写模型 ID 后更新配置。
                </div>
              </div>
            </div>

            {keyPanel}
          </>
        ) : (
          <div className="flex h-full items-center justify-center p-5">
            <EmptyState
              icon={<KeyRound className="h-7 w-7" />}
              title="选择一个活动或平台开始领取"
              description="从左侧列表选择免费额度活动，或选择「平台登录指引」中的平台（如阿里云百炼注册送免费额度），也可以手动打开平台登录页。"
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
