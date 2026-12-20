import type { IntelProvider, Offer } from '@freetoken/core';
import { deadlineInfo, intelScore, offerKindLabel, offerOrigins } from './intel';

export const claimSorts = {
  recommended: '推荐 · 有效优先', score: '情报评分最高', newest: '最新发布',
  deadline: '即将截止', playbook: '有攻略优先', name: '平台名称 A–Z',
};
export type ClaimSort = keyof typeof claimSorts;

export function matchesClaim(query: string, provider?: IntelProvider, extra: unknown[] = []) {
  const fields = [provider?.slug, provider?.name, provider?.name_en, provider?.aliases, provider?.domains,
    provider?.website, provider?.console_url, provider?.api_base_url, ...extra];
  const text = fields.flat().join(' ').normalize('NFKC').toLowerCase();
  return query.normalize('NFKC').trim().toLowerCase().split(/\s+/).every(word => text.includes(word));
}

export function claimList(offers: Offer[], providers: IntelProvider[], query: string, sort: ClaimSort) {
  const platforms = new Map(providers.map(p => [p.slug, p]));
  return offers.flatMap(o => {
    const p = platforms.get(o.provider_slug ?? '');
    if (query && !matchesClaim(query, p, [`#${o.id}`, o.title, o.provider_name, o.provider_slug, o.summary,
      o.source_url, o.free_models, offerOrigins(o), offerKindLabel(o.kind)])) return [];
    const ended = ['expired', 'archived'].includes(o.status) || deadlineInfo(o.ends_at)?.expired;
    const end = Date.parse(o.ends_at ?? '');
    return [{ o, name: p?.name ?? o.provider_name ?? o.provider_slug ?? '', rank: ended ? 2 : o.status === 'stale' ? 1 : 0,
      score: intelScore(o).score, end: Number.isFinite(end) && !ended ? end : Infinity, play: Number(!!o.claim_playbooks.length) }];
  }).sort((a, b) => {
    const latest = b.o.id - a.o.id;
    switch (sort) {
      case 'name': return a.name.localeCompare(b.name, 'zh-CN') || latest;
      case 'newest': return latest;
      case 'deadline': return a.end - b.end || a.rank - b.rank || latest;
      case 'score': return b.score - a.score || latest;
      case 'playbook': return b.play - a.play || a.rank - b.rank || latest;
      default: return a.rank - b.rank || b.score - a.score || b.play - a.play || latest;
    }
  }).map(row => row.o);
}
