import { OFFER_KIND_LABELS, type ClaimPlaybook, type IntelProvider, type Offer } from '@freetoken/core';
import { modelOrigin } from './provider-models';

export { OFFER_KIND_LABELS };

export function offerKindLabel(kind: string): string {
  return OFFER_KIND_LABELS[kind] ?? kind ?? '其它';
}

const RESET_LABELS: Record<string, string> = {
  daily: '每日重置',
  monthly: '每月重置',
  one_time: '一次性',
  permanent: '永久有效',
  rolling: '滚动窗口',
};

export function formatQuota(offer: Pick<Offer, 'quota'>): string {
  const q = offer.quota;
  if (!q || (q.value === null && !q.unit && !q.reset_period)) return '额度以平台说明为准';
  const parts: string[] = [];
  if (q.value !== null && q.value !== undefined) {
    const unit = q.unit ?? '';
    if (unit === 'tokens') {
      if (q.value >= 1e8) parts.push(`${(q.value / 1e8).toFixed(2).replace(/\.?0+$/, '')} 亿 tokens`);
      else if (q.value >= 1e4) parts.push(`${(q.value / 1e4).toFixed(1).replace(/\.0$/, '')} 万 tokens`);
      else parts.push(`${q.value} tokens`);
    } else if (unit === 'requests') parts.push(`${q.value} 次请求`);
    else if (unit === 'credits' || unit === 'points') parts.push(`${q.value} ${unit === 'credits' ? '额度点' : '积分'}`);
    else parts.push(`${q.value} ${unit}`.trim());
  } else if (q.unit) {
    parts.push(q.unit);
  }
  if (q.reset_period) parts.push(RESET_LABELS[q.reset_period] ?? q.reset_period);
  return parts.join(' · ') || '额度以平台说明为准';
}

export function offerStatusInfo(status: string): { label: string; variant: 'ok' | 'warn' | 'bad' | 'muted' | 'accent' } {
  switch (status) {
    case 'verified':
    case 'active':
      return { label: '情报已验证', variant: 'ok' };
    case 'stale':
      return { label: '待复核', variant: 'warn' };
    case 'expired':
      return { label: '已过期', variant: 'muted' };
    case 'archived':
      return { label: '已归档', variant: 'muted' };
    case 'candidate':
      return { label: '待审核', variant: 'accent' };
    default:
      return { label: status || '未知', variant: 'muted' };
  }
}

export function deadlineInfo(endsAt: string | null | undefined): { text: string; urgent: boolean; expired: boolean } | null {
  if (!endsAt) return null;
  const end = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(endsAt) ? `${endsAt}T23:59:59.999` : endsAt);
  if (!Number.isFinite(end)) return null;
  const diff = end - Date.now();
  if (diff <= 0) return { text: '已结束', urgent: false, expired: true };
  const days = Math.ceil(diff / 86_400_000);
  if (days <= 1) return { text: '今天截止', urgent: true, expired: false };
  if (days <= 3) return { text: `剩 ${days} 天`, urgent: true, expired: false };
  return { text: `剩 ${days} 天`, urgent: false, expired: false };
}

export function providerDisplayName(offer: Offer, providers: IntelProvider[]): string {
  if (offer.provider_name) return offer.provider_name;
  const p = providers.find((x) => x.slug === offer.provider_slug);
  return p?.name ?? offer.provider_slug ?? '未知平台';
}

export function findProvider(offer: Offer, providers: IntelProvider[]): IntelProvider | null {
  return providers.find((p) => p.slug === offer.provider_slug) ?? null;
}

export function eligibilityLabel(key: string): string {
  const map: Record<string, string> = {
    phone_required: '需要手机号',
    email_required: '需要邮箱',
   实名认证: '需要实名认证',
    identity_verification: '需要实名认证',
    region: '地区限制',
    new_user: '仅新用户',
    student: '学生认证',
    payment_required: '需要绑卡/付费',
    invite: '需要邀请',
    github_account: '需要 GitHub 账号',
  };
  return map[key] ?? key;
}

export function eligibilityValueLabel(value: unknown): string {
  if (value === true) return '是';
  if (value === false) return '否';
  if (value === null || value === undefined) return '未知';
  if (Array.isArray(value)) return value.map(String).join('、');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function playbookKindLabel(kind: ClaimPlaybook['kind']): string {
  switch (kind) {
    case 'api':
      return 'API 领取';
    case 'browser':
      return '浏览器引导';
    case 'manual':
      return '手动攻略';
    default:
      return kind;
  }
}

export function stepActionLabel(action: string): string {
  const map: Record<string, string> = {
    goto: '打开页面',
    click: '点击',
    fill: '填写',
    wait: '等待',
    waitFor: '等待元素',
    assertText: '校验文字',
    extract: '提取内容',
    human: '人工操作',
  };
  return map[action] ?? action;
}

export function offerOrigins(offer: Offer) {
  if (offer.free_models.length) return [...new Set(offer.free_models.map(modelOrigin))];
  return [modelOrigin(offer.title)];
}

export function intelScore(o: Offer) {
  const f = o.feedback;
  const expired = ['expired', 'archived'].includes(o.status) || !!deadlineInfo(o.ends_at)?.expired;
  const status = ['verified', 'active'].includes(o.status) ? 30 : 0;
  const evidence = o.evidence.some(e => e.quote.trim()) ? 15 : 0;
  const confidence = Math.round(Math.max(0, Math.min(1, o.confidence ?? 0)) * 15);
  const availability = Math.round(25 * ((f?.ok ?? 0) + 1) / ((f?.ok ?? 0) + (f?.failed ?? 0) + 2));
  const stars = f?.ratings ? Math.round(15 * (f.stars - 1) / 4) : 8;
  const score = expired ? 0 : Math.max(0, status + evidence + confidence + availability + stars);
  const explanation = expired ? '已结束或归档，计 0 分' : `状态 ${status}/30 · 证据 ${evidence}/15 · 置信度 ${confidence}/15 · 可用性 ${availability}/25 · 星评 ${stars}/15`;
  return { score, explanation };
}

export type OfferSort = 'recommended' | 'verified' | 'deadline' | 'confidence' | 'score';

export interface OfferFilterState {
  origin?: string;
  search: string;
  kind: string;
  provider: string;
  status: string;
  onlyPlayable: boolean;
  sort: OfferSort;
}

export function filterAndSortOffers(offers: Offer[], providers: IntelProvider[], filter: OfferFilterState): Offer[] {
  const q = filter.search.trim().toLowerCase();
  const filtered = offers.filter((offer) => {
    if (filter.origin && !offerOrigins(offer).some(o => o === filter.origin)) return false;
    if (filter.status === 'reported' && !offer.feedback?.failed) return false;
    if (filter.kind && offer.kind !== filter.kind) return false;
    if (filter.provider && offer.provider_slug !== filter.provider) return false;
    if (filter.status === 'verified' && offer.status !== 'verified' && offer.status !== 'active') return false;
    if (filter.status === 'stale' && !['stale', 'expired', 'archived'].includes(offer.status)) return false;
    if (filter.onlyPlayable && offer.claim_playbooks.length === 0 && !offer.source_url) return false;
    if (q) {
      const name = providerDisplayName(offer, providers).toLowerCase();
      const hay = [offer.title, offer.summary ?? '', name, offer.provider_slug ?? '', ...offer.free_models].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const rank: Record<string, number> = { verified: 0, active: 0, stale: 1, expired: 2, archived: 3, candidate: 4 };
  const sorted = [...filtered];
  sorted.sort((a, b) => {
    if (filter.sort === 'score' || filter.sort === 'recommended') {
      const diff = intelScore(b).score - intelScore(a).score;
      if (diff) return diff;
    }
    if (filter.sort === 'deadline') {
      const ea = a.ends_at ? Date.parse(a.ends_at) : Number.POSITIVE_INFINITY;
      const eb = b.ends_at ? Date.parse(b.ends_at) : Number.POSITIVE_INFINITY;
      if (ea !== eb) return ea - eb;
    } else if (filter.sort === 'confidence') {
      const ca = a.confidence ?? 0;
      const cb = b.confidence ?? 0;
      if (ca !== cb) return cb - ca;
    } else if (filter.sort === 'verified') {
      const va = a.last_verified_at ? Date.parse(a.last_verified_at) : 0;
      const vb = b.last_verified_at ? Date.parse(b.last_verified_at) : 0;
      if (va !== vb) return vb - va;
    }
    const ra = rank[a.status] ?? 5;
    const rb = rank[b.status] ?? 5;
    if (filter.sort === 'recommended' && ra !== rb) return ra - rb;
    if (filter.sort === 'recommended') {
      const pa = a.claim_playbooks.length > 0 ? 0 : 1;
      const pb = b.claim_playbooks.length > 0 ? 0 : 1;
      if (pa !== pb) return pa - pb;
      const ca = a.confidence ?? 0;
      const cb = b.confidence ?? 0;
      if (ca !== cb) return cb - ca;
    }
    return (b.id ?? 0) - (a.id ?? 0);
  });
  return sorted;
}
