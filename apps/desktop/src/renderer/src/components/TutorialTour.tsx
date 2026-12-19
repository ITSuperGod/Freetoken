import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Cable,
  ChartColumnBig,
  Check,
  CheckCircle2,
  GraduationCap,
  KeyRound,
  Radar,
  Route,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import {
  TUTORIAL_STEPS,
  computeTooltipPosition,
  markTutorialSeen,
  type TutorialIconKey,
  type TutorialPoint,
  type TutorialRect,
  type TutorialStep,
} from '@/lib/tutorial';
import { toast, useUiStore, type PageId } from '@/stores/ui';
import { Button } from '@/components/ui';
import logoUrl from '@/assets/logo.png';

function stepIcon(icon: TutorialIconKey, className: string): ReactNode {
  switch (icon) {
    case 'welcome':
      return <Sparkles className={className} />;
    case 'stats':
      return <ChartColumnBig className={className} />;
    case 'intel':
      return <Radar className={className} />;
    case 'claim':
      return <KeyRound className={className} />;
    case 'providers':
      return <Server className={className} />;
    case 'routing':
      return <Route className={className} />;
    case 'clients':
      return <Cable className={className} />;
    case 'settings':
      return <Settings className={className} />;
    case 'help':
      return <GraduationCap className={className} />;
    default:
      return <Sparkles className={className} />;
  }
}

const INTRO_CARDS: Array<{ icon: ReactNode; title: string; desc: string }> = [
  {
    icon: <Radar className="h-4 w-4" />,
    title: '发现免费额度',
    desc: '情报中心汇总免费模型与限时活动，也能提交活动链接分析。',
  },
  {
    icon: <KeyRound className="h-4 w-4" />,
    title: '自动配好 Key',
    desc: '内嵌浏览器登录平台，检测到 API Key 自动加密保存并导入供应商。',
  },
  {
    icon: <Route className="h-4 w-4" />,
    title: '本地智能网关',
    desc: '普通 / 免费模式自动路由与故障切换，只监听本机 127.0.0.1。',
  },
  {
    icon: <Cable className="h-4 w-4" />,
    title: '接入常用客户端',
    desc: 'OpenCode / Claude Code / Codex / Gemini CLI 一键写入并自动备份。',
  },
];

const FINISH_ITEMS = [
  { title: '发现额度', desc: '情报中心查看免费活动与免费模型' },
  { title: '登录领取', desc: '内置指引打开平台，自动保存并导入 API Key' },
  { title: '管理供应商', desc: '维护模型、免费标记、额度与优先级' },
  { title: '接入客户端', desc: '一键写入配置，用量与费用自动统计' },
];

export function TutorialTour() {
  const open = useUiStore((s) => s.tutorialOpen);
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<TutorialRect | null>(null);
  const [tooltipPos, setTooltipPos] = useState<TutorialPoint | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const initialPageRef = useRef<PageId | null>(null);

  const step: TutorialStep = useMemo(() => TUTORIAL_STEPS[stepIndex] ?? TUTORIAL_STEPS[0], [stepIndex]);
  const total = TUTORIAL_STEPS.length;

  // 记录打开教程前的页面，跳过/完成时返回
  useEffect(() => {
    if (open) initialPageRef.current = useUiStore.getState().page;
  }, [open]);

  const close = useCallback(
    (options?: { restorePage?: boolean; toPage?: PageId; completed?: boolean }) => {
      markTutorialSeen();
      const state = useUiStore.getState();
      const initial = initialPageRef.current;
      state.closeTutorial();
      setStepIndex(0);
      setTargetRect(null);
      setTooltipPos(null);
      if (options?.toPage) state.setPage(options.toPage);
      else if (options?.restorePage && initial) state.setPage(initial);
      if (options?.completed) {
        toast.success('新手教程完成', '可随时点击左下角「新手教程」重新观看');
      }
    },
    [],
  );

  const goTo = useCallback((index: number) => {
    setStepIndex(Math.max(0, Math.min(TUTORIAL_STEPS.length - 1, index)));
    setTargetRect(null);
    setTooltipPos(null);
  }, []);

  // 步骤对应的页面：切换到真实页面，让用户直接看到对应功能
  useEffect(() => {
    if (!open) return;
    if (step.kind === 'spotlight') {
      const state = useUiStore.getState();
      if (state.page !== step.page) state.setPage(step.page);
    }
  }, [open, step]);

  // 键盘操作：左右方向键切换，Esc 跳过
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        close({ restorePage: true });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (stepIndex < total - 1) goTo(stepIndex + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (stepIndex > 0) goTo(stepIndex - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, stepIndex, total, close, goTo]);

  // 测量高亮目标位置（页面切换/入场动画/窗口缩放时持续跟踪）
  useEffect(() => {
    if (!open || step.kind !== 'spotlight') {
      setTargetRect(null);
      return;
    }
    const target = step.target;
    const startedAt = performance.now();
    let cancelled = false;
    let raf = 0;
    let scrollRaf = 0;
    let scrolledIntoView = false;

    const readRect = (): TutorialRect | null => {
      const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return null;
      if (!scrolledIntoView) {
        scrolledIntoView = true;
        if (r.top < 0 || r.bottom > window.innerHeight) {
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      }
      return {
        top: Math.round(r.top),
        left: Math.round(r.left),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    };

    const apply = (allowRetry: boolean) => {
      if (cancelled) return;
      const next = readRect();
      if (next) {
        setTargetRect((prev) =>
          prev &&
          prev.top === next.top &&
          prev.left === next.left &&
          prev.width === next.width &&
          prev.height === next.height
            ? prev
            : next,
        );
        if (allowRetry && performance.now() - startedAt < 650) {
          raf = requestAnimationFrame(() => apply(true));
        }
      } else if (allowRetry && performance.now() - startedAt < 1200) {
        raf = requestAnimationFrame(() => apply(true));
      }
    };

    apply(true);

    const remeasure = () => {
      if (cancelled) return;
      cancelAnimationFrame(scrollRaf);
      scrollRaf = requestAnimationFrame(() => apply(false));
    };
    window.addEventListener('resize', remeasure);
    window.addEventListener('scroll', remeasure, true);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      cancelAnimationFrame(scrollRaf);
      window.removeEventListener('resize', remeasure);
      window.removeEventListener('scroll', remeasure, true);
    };
  }, [open, step]);

  // 根据目标位置与卡片尺寸计算提示卡片位置
  useLayoutEffect(() => {
    if (!open || step.kind !== 'spotlight' || !targetRect) {
      setTooltipPos(null);
      return;
    }
    const el = tooltipRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const next = computeTooltipPosition(
      targetRect,
      { width: rect.width || 340, height: rect.height || 300 },
      { width: window.innerWidth, height: window.innerHeight },
      step.placement,
    );
    setTooltipPos((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
  }, [open, step, targetRect]);

  if (!open) return null;

  // ---------- 欢迎页 ----------
  if (step.kind === 'intro') {
    return (
      <div
        className="animate-fade fixed inset-0 z-[75] flex items-center justify-center bg-slate-900/50 p-6 backdrop-blur-[3px]"
        role="dialog"
        aria-modal="true"
        aria-label="新手教程"
      >
        <div className="animate-in-up flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-white shadow-[0_30px_90px_-24px_rgba(15,23,42,0.45)]">
          <div className="relative overflow-hidden border-b border-line bg-gradient-to-br from-blue-50 via-white to-indigo-50 px-6 pt-6 pb-5">
            <div className="pointer-events-none absolute -top-20 -right-16 h-52 w-52 rounded-full bg-blue-200/45 blur-3xl" />
            <div className="pointer-events-none absolute -bottom-24 left-20 h-40 w-40 rounded-full bg-indigo-200/35 blur-3xl" />
            <button
              type="button"
              onClick={() => close({ restorePage: true })}
              className="absolute top-4 right-4 rounded-md p-1.5 text-slate-400 transition hover:bg-white/80 hover:text-slate-700"
              title="跳过教程（Esc）"
              aria-label="跳过教程"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="relative flex items-start gap-4">
              <div className="h-14 w-14 shrink-0 overflow-hidden rounded-2xl shadow-sm shadow-blue-900/25 ring-1 ring-blue-900/10">
                <img src={logoUrl} alt="Ftoken" className="h-full w-full object-cover" draggable={false} />
              </div>
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-600/10 px-2.5 py-0.5 text-[10.5px] font-semibold tracking-wide text-blue-700">
                  <Sparkles className="h-3 w-3" /> {step.eyebrow} · 约 2 分钟
                </div>
                <h2 className="mt-2 text-[22px] leading-tight font-bold tracking-tight text-slate-900">{step.title}</h2>
                <p className="mt-1.5 max-w-lg text-[12.5px] leading-relaxed text-slate-600">{step.description}</p>
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-5">
            <div className="grid gap-2.5 sm:grid-cols-2">
              {INTRO_CARDS.map((card, i) => (
                <div
                  key={card.title}
                  className="flex items-start gap-3 rounded-xl border border-line bg-slate-50/80 px-3.5 py-3 transition hover:border-blue-200 hover:bg-blue-50/40"
                >
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-blue-600 shadow-sm ring-1 ring-line">
                    {card.icon}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-900">
                      <span className="font-mono text-[10px] text-blue-500">0{i + 1}</span>
                      {card.title}
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{card.desc}</p>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3.5 py-3">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              <div className="text-[11.5px] leading-relaxed text-emerald-900/85">
                <span className="font-semibold text-emerald-800">数据与安全：</span>
                API Key 与配置只保存在本机并通过系统安全存储加密；验证码和人机验证由你亲自完成，Ftoken 不会绕过平台风控。
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-line bg-slate-50 px-6 py-3.5">
            <span className="text-[11px] text-faint">共 {total} 步 · 可随时按 Esc 退出</span>
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={() => close({ restorePage: true })}>
                跳过教程
              </Button>
              <Button variant="primary" onClick={() => goTo(1)}>
                开始引导 <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ---------- 完成页 ----------
  if (step.kind === 'finish') {
    return (
      <div
        className="animate-fade fixed inset-0 z-[75] flex items-center justify-center bg-slate-900/50 p-6 backdrop-blur-[3px]"
        role="dialog"
        aria-modal="true"
        aria-label={step.title}
      >
        <div className="animate-in-up w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-white shadow-[0_30px_90px_-24px_rgba(15,23,42,0.45)]">
          <div className="relative overflow-hidden border-b border-line bg-gradient-to-br from-emerald-50 via-white to-blue-50 px-6 pt-7 pb-6 text-center">
            <div className="pointer-events-none absolute -top-20 -left-14 h-44 w-44 rounded-full bg-emerald-200/35 blur-3xl" />
            <button
              type="button"
              onClick={() => close({ restorePage: true, completed: true })}
              className="absolute top-4 right-4 rounded-md p-1.5 text-slate-400 transition hover:bg-white/80 hover:text-slate-700"
              title="关闭"
              aria-label="关闭"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="relative mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-sm shadow-emerald-600/25">
              <Check className="h-6 w-6" />
            </div>
            <div className="relative mt-3 text-[10.5px] font-semibold tracking-wide text-emerald-700">{step.eyebrow}</div>
            <h2 className="relative mt-1 text-[19px] font-bold tracking-tight text-slate-900">{step.title}</h2>
            <p className="relative mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-muted">{step.description}</p>
          </div>

          <div className="px-6 py-5">
            <div className="grid gap-2 sm:grid-cols-2">
              {FINISH_ITEMS.map((item) => (
                <div key={item.title} className="flex items-start gap-2 rounded-lg border border-line bg-slate-50/80 px-3 py-2">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  <div className="min-w-0">
                    <div className="text-[12px] font-semibold text-slate-900">{item.title}</div>
                    <div className="mt-0.5 text-[11px] leading-relaxed text-muted">{item.desc}</div>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 grid gap-2 sm:grid-cols-3">
              <Button variant="primary" className="w-full" onClick={() => close({ toPage: 'claim', completed: true })}>
                <KeyRound className="h-3.5 w-3.5" /> 去登录领取
              </Button>
              <Button variant="secondary" className="w-full" onClick={() => close({ toPage: 'intel', completed: true })}>
                <Radar className="h-3.5 w-3.5" /> 逛情报中心
              </Button>
              <Button variant="secondary" className="w-full" onClick={() => close({ toPage: 'clients', completed: true })}>
                <Cable className="h-3.5 w-3.5" /> 配置客户端
              </Button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-line bg-slate-50 px-6 py-3">
            <Button variant="ghost" size="sm" onClick={() => goTo(stepIndex - 1)}>
              <ArrowLeft className="h-3.5 w-3.5" /> 上一步
            </Button>
            <span className="hidden text-[11px] text-faint sm:inline">可随时点击左下角「新手教程」重新观看</span>
            <Button variant="ghost" size="sm" onClick={() => close({ restorePage: true, completed: true })}>
              完成，返回
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // ---------- 页面高亮步骤 ----------
  const showSpotlight = !!targetRect;
  const progress = ((stepIndex + 1) / total) * 100;

  return (
    <div key={step.id}>
      {/* 拦截页面点击，避免引导过程中误操作 */}
      <div className="fixed inset-0 z-[65]" aria-hidden="true" />

      {showSpotlight && targetRect ? (
        <div
          className="pointer-events-none fixed z-[70] rounded-[14px] border-2 border-blue-400/95 bg-blue-500/5 shadow-[0_0_0_9999px_rgba(15,23,42,0.62)] transition-[top,left,width,height] duration-200 ease-out"
          style={{
            top: targetRect.top - 8,
            left: targetRect.left - 8,
            width: targetRect.width + 16,
            height: targetRect.height + 16,
          }}
          aria-hidden="true"
        />
      ) : (
        <div className="fixed inset-0 z-[68] bg-slate-900/55" aria-hidden="true" />
      )}

      <div
        ref={tooltipRef}
        className="animate-fade fixed z-[80] w-[340px] rounded-2xl border border-line bg-white p-4 shadow-[0_24px_70px_-18px_rgba(15,23,42,0.45)]"
        style={{
          left: tooltipPos?.left ?? -9999,
          top: tooltipPos?.top ?? -9999,
          visibility: tooltipPos ? 'visible' : 'hidden',
        }}
        role="dialog"
        aria-modal="true"
        aria-label={step.title}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-blue-700 ring-1 ring-blue-100">
            {stepIcon(step.icon, 'h-3 w-3')} {step.eyebrow}
          </span>
          <button
            type="button"
            onClick={() => close({ restorePage: true })}
            className="rounded p-1 text-faint transition hover:bg-slate-100 hover:text-fg"
            title="跳过教程（Esc）"
            aria-label="跳过教程"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <h3 className="mt-2.5 text-[15px] leading-snug font-semibold tracking-tight text-slate-900">{step.title}</h3>
        <p className="mt-1.5 text-[12px] leading-relaxed text-muted">{step.description}</p>

        <ul className="mt-3 space-y-1.5">
          {step.bullets.map((bullet, i) => (
            <li key={i} className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-slate-700">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
              <span>{bullet}</span>
            </li>
          ))}
        </ul>

        {step.tip ? (
          <div className="mt-3 rounded-lg border border-blue-100 bg-blue-50/70 px-2.5 py-2 text-[11px] leading-relaxed text-blue-800">
            <span className="font-semibold">小提示：</span>
            {step.tip}
          </div>
        ) : null}

        <div className="mt-3.5 h-1 w-full overflow-hidden rounded-full bg-slate-100">
          <div className="h-full rounded-full bg-blue-600 transition-all duration-300" style={{ width: `${progress}%` }} />
        </div>

        <div className="mt-2.5 flex items-center justify-between gap-2">
          <span className="text-[10.5px] text-faint">
            {stepIndex + 1} / {total}
          </span>
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" disabled={stepIndex === 0} onClick={() => goTo(stepIndex - 1)}>
              <ArrowLeft className="h-3 w-3" /> 上一步
            </Button>
            <Button variant="primary" size="sm" onClick={() => goTo(stepIndex + 1)}>
              下一步 <ArrowRight className="h-3 w-3" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
