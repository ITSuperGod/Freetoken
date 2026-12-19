import type { PageId } from '../stores/ui';

export type TutorialPlacement = 'top' | 'bottom' | 'left' | 'right';

export type TutorialIconKey =
  | 'welcome'
  | 'stats'
  | 'intel'
  | 'claim'
  | 'providers'
  | 'routing'
  | 'clients'
  | 'settings'
  | 'help';

export interface TutorialIntroStep {
  id: 'welcome';
  kind: 'intro';
  icon: TutorialIconKey;
  eyebrow: string;
  title: string;
  description: string;
}

export interface TutorialSpotlightStep {
  id: string;
  kind: 'spotlight';
  page: PageId;
  /** 页面中对应元素的 data-tour 值 */
  target: string;
  placement: TutorialPlacement;
  icon: TutorialIconKey;
  eyebrow: string;
  title: string;
  description: string;
  bullets: string[];
  tip?: string;
}

export interface TutorialFinishStep {
  id: 'finish';
  kind: 'finish';
  icon: TutorialIconKey;
  eyebrow: string;
  title: string;
  description: string;
}

export type TutorialStep = TutorialIntroStep | TutorialSpotlightStep | TutorialFinishStep;

/** 新手教程步骤：覆盖从发现免费额度到接入客户端的完整主流程。 */
export const TUTORIAL_STEPS: [TutorialStep, ...TutorialStep[]] = [
  {
    id: 'welcome',
    kind: 'intro',
    icon: 'welcome',
    eyebrow: '新手教程',
    title: '欢迎使用 Ftoken',
    description: '免费大模型额度情报、CC Switch 式配置管理与本地智能路由网关，一个桌面端全部搞定。',
  },
  {
    id: 'stats',
    kind: 'spotlight',
    page: 'stats',
    target: 'stats-overview',
    placement: 'bottom',
    icon: 'stats',
    eyebrow: '用量与费用',
    title: '用量总览：所有请求一目了然',
    description: '接入客户端后，每次经由本地网关的请求都会自动记录在这里。',
    bullets: [
      '按 24 小时 / 7 天 / 30 天查看 tokens 与估算费用趋势',
      '区分成功与失败请求，快速定位限流、冷却或上游异常',
      '还没有数据时会显示三步接入指引，照着做即可开始统计',
    ],
    tip: '费用按供应商登记的模型单价估算，免费模型自动记为 0。',
  },
  {
    id: 'intel',
    kind: 'spotlight',
    page: 'intel',
    target: 'intel-top',
    placement: 'bottom',
    icon: 'intel',
    eyebrow: '发现免费额度',
    title: '情报中心：找免费 Token 活动',
    description: '自动汇总各平台免费额度、免费模型与限时活动，点击卡片可查看原文证据和领取方式。',
    bullets: [
      '按类型、平台、状态筛选，或只看带领取攻略的活动',
      '标出截止时间与可信度，7 天内截止的活动会重点提醒',
      '发现新活动？点「分析链接」粘贴活动页，Ftoken 会提取关键信息并提交审核',
    ],
    tip: '情报会自动同步；离线或后端不可达时也能使用内置快照与本地缓存。',
  },
  {
    id: 'claim',
    kind: 'spotlight',
    page: 'claim',
    target: 'claim-guide',
    placement: 'left',
    icon: 'claim',
    eyebrow: '登录与配置 Key',
    title: '登录领取：人机验证由你完成，配置交给 Ftoken',
    description: '在中间的内嵌浏览器里登录平台，右侧会展示对应平台的分步指引和 API Key 配置卡片。',
    bullets: [
      '没有活动也能直接选平台：内置阿里云百炼、硅基流动、智谱等注册送额度/免费层指引',
      '验证码、短信验证由你亲自完成；登录状态自动保存，下次进入自动恢复',
      '页面出现 API Key 会自动加密保存、导入供应商并同步本地网关，也可在右侧手动粘贴',
      '模型 ID 自动获取失败时，可一键填入推荐模型或手动填写兜底',
    ],
    tip: '内嵌浏览器支持左上角前进/后退、鼠标横向拖动或 Shift+滚轮左右滑动。',
  },
  {
    id: 'providers',
    kind: 'spotlight',
    page: 'providers',
    target: 'providers-top',
    placement: 'bottom',
    icon: 'providers',
    eyebrow: '管理上游平台',
    title: '供应商：统一管理平台、Key 与模型',
    description: '每个平台就是一个供应商，保存 Base URL、API Key、模型列表与免费额度。',
    bullets: [
      '列表顺序就是普通模式下 ft-auto 的优先顺序，可上下调整或随时停用',
      '勾选模型「免费」后才会参与免费模式路由，还可登记单价与剩余额度',
      '点击供应商右侧刷新按钮，可重新调用 /models 自动补全模型 ID',
    ],
    tip: 'API Key 使用操作系统安全存储加密，渲染页面永远拿不到明文。',
  },
  {
    id: 'routing',
    kind: 'spotlight',
    page: 'routing',
    target: 'routing-top',
    placement: 'bottom',
    icon: 'routing',
    eyebrow: '本地智能路由',
    title: '模型路由与本地网关',
    description: '客户端只请求虚拟模型（ft-auto / ft-free），由本机 127.0.0.1 网关转发到真实上游。',
    bullets: [
      '普通模式按供应商顺序使用，遇到 429 / 5xx 自动切换下一个可用目标',
      '免费模式只走勾选了「免费」的模型；全部不可用时返回 429，绝不静默消耗付费额度',
      '可在「路由预演」输入模型名，查看候选顺序、冷却状态与最终选中的目标',
    ],
    tip: '左下角状态卡片实时显示网关是否运行与当前模式，点击可回到本页。',
  },
  {
    id: 'clients',
    kind: 'spotlight',
    page: 'clients',
    target: 'clients-top',
    placement: 'bottom',
    icon: 'clients',
    eyebrow: '接入编程客户端',
    title: '客户端配置：一键写入，自动备份',
    description: '类似 CC Switch，把常用 AI 编程客户端一键指向 Ftoken 本地网关。',
    bullets: [
      '支持 OpenCode / Claude Code / Codex CLI / Gemini CLI',
      '写入前自动备份原配置为 *.freetoken-*.bak，可先预览差异再应用',
      '随时可一键移除 Ftoken 配置并恢复原来的设置',
    ],
    tip: '客户端使用虚拟模型 ft-auto 或 ft-free，之后在模型路由页切换模式即可全局生效。',
  },
  {
    id: 'settings',
    kind: 'spotlight',
    page: 'settings',
    target: 'settings-top',
    placement: 'bottom',
    icon: 'settings',
    eyebrow: '本机与安全',
    title: '设置：本机数据与自动更新',
    description: '情报同步、本地网关端口与 Token、版本更新和隐私说明都集中在这里。',
    bullets: [
      '密钥与配置保存在本机 SQLite，可在「本地数据与关于」查看数据目录',
      '本地网关只监听 127.0.0.1，并校验本地 Token，不对公网开放',
      '启动后自动检查 GitHub Releases，发现新版本会弹窗展示更新说明',
    ],
    tip: '页面下方的「快速上手」卡片也可以随时打开这份新手教程。',
  },
  {
    id: 'help',
    kind: 'spotlight',
    page: 'settings',
    target: 'tutorial-button',
    placement: 'right',
    icon: 'help',
    eyebrow: '随时重看',
    title: '把教程放在手边',
    description: '记住左下角的「新手教程」按钮，随时可以重新观看完整引导。',
    bullets: [
      '点击左下角「新手教程」即可从第一步重新开始',
      '也可以在「设置 → 快速上手」点击「新手教程」打开',
      '引导中可随时上一步/下一步，按 Esc 可退出',
    ],
    tip: '退出或完成后会记住状态，不会在每次启动时重复弹出。',
  },
  {
    id: 'finish',
    kind: 'finish',
    icon: 'welcome',
    eyebrow: '准备就绪',
    title: '教程完成，开始使用 Ftoken',
    description: '记住这条主线：情报中心找活动 → 登录领取配好 Key → 供应商管理模型 → 客户端一键接入。',
  },
];

export const TUTORIAL_STORAGE_KEY = 'ftoken.tutorial.v1';
const SEEN_VALUE = 'done';

export interface TutorialStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): TutorialStorage | null {
  try {
    return (globalThis as { localStorage?: TutorialStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

/** 是否已经看过（或跳过）新手教程 */
export function hasSeenTutorial(storage: TutorialStorage | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(TUTORIAL_STORAGE_KEY) === SEEN_VALUE;
  } catch {
    return false;
  }
}

/** 记录教程已完成/已跳过，后续启动不再自动弹出 */
export function markTutorialSeen(storage: TutorialStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(TUTORIAL_STORAGE_KEY, SEEN_VALUE);
  } catch {
    // localStorage 不可用时忽略，仅影响下次是否自动弹出
  }
}

export interface TutorialRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface TutorialSize {
  width: number;
  height: number;
}

export interface TutorialPoint {
  left: number;
  top: number;
}

const VIEWPORT_MARGIN = 16;
const TARGET_GAP = 14;

/**
 * 计算引导提示卡片相对高亮目标的位置：
 * 优先使用 preferred 方向，若该方向放不下则依次尝试其它方向，并始终限制在视口内。
 */
export function computeTooltipPosition(
  target: TutorialRect,
  tooltip: TutorialSize,
  viewport: TutorialSize,
  preferred: TutorialPlacement,
  margin: number = VIEWPORT_MARGIN,
  gap: number = TARGET_GAP,
): TutorialPoint {
  const maxLeft = Math.max(margin, viewport.width - tooltip.width - margin);
  const maxTop = Math.max(margin, viewport.height - tooltip.height - margin);
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

  const centerX = target.left + target.width / 2 - tooltip.width / 2;
  const centerY = target.top + target.height / 2 - tooltip.height / 2;

  const candidates: Record<TutorialPlacement, { point: TutorialPoint; fits: boolean }> = {
    bottom: {
      point: { left: clamp(centerX, margin, maxLeft), top: target.top + target.height + gap },
      fits: target.top + target.height + gap + tooltip.height <= viewport.height - margin,
    },
    top: {
      point: { left: clamp(centerX, margin, maxLeft), top: target.top - gap - tooltip.height },
      fits: target.top - gap - tooltip.height >= margin,
    },
    right: {
      point: { left: target.left + target.width + gap, top: clamp(centerY, margin, maxTop) },
      fits: target.left + target.width + gap + tooltip.width <= viewport.width - margin,
    },
    left: {
      point: { left: target.left - gap - tooltip.width, top: clamp(centerY, margin, maxTop) },
      fits: target.left - gap - tooltip.width >= margin,
    },
  };

  const order: TutorialPlacement[] =
    preferred === 'bottom'
      ? ['bottom', 'top', 'right', 'left']
      : preferred === 'top'
        ? ['top', 'bottom', 'left', 'right']
        : preferred === 'right'
          ? ['right', 'left', 'bottom', 'top']
          : ['left', 'right', 'top', 'bottom'];

  for (const placement of order) {
    const candidate = candidates[placement];
    if (candidate.fits) {
      return {
        left: Math.round(clamp(candidate.point.left, margin, maxLeft)),
        top: Math.round(clamp(candidate.point.top, margin, maxTop)),
      };
    }
  }

  const fallback = candidates[preferred].point;
  return {
    left: Math.round(clamp(fallback.left, margin, maxLeft)),
    top: Math.round(clamp(fallback.top, margin, maxTop)),
  };
}
