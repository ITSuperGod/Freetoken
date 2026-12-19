import type { IntelEvent, IntelSnapshot, Offer } from './schema';
import { canonicalUrl } from './schema';

/** 同额度合并时，标题（含额度数字/单位）的相似度下限。 */
const DEDUPE_TITLE_SIMILARITY = 0.5;
/** 去掉数字和额度单位后仍需保留的关键词相似度，避免只因「100 万 Tokens」相同而误合并。 */
const DEDUPE_STRIPPED_SIMILARITY = 0.42;
/** 仅凭标题判断重复时要求几乎一致，避免把同平台不同类型活动误合并。 */
const DEDUPE_TITLE_ONLY_SIMILARITY = 0.85;

const REGION_MARKERS = ['新加坡', '国际站', '国际版', '海外', '中国大陆', '国内', '香港', '台湾', '美国', '欧洲', '日本', '韩国', '印度', '东南亚'];

const TITLE_PUNCTUATION = /[\s\u3000·•\-_—–:：,，。.;；!！?？'"“”‘’()（）[\]【】{}<>《》/\\|+]+/g;

export function normalizeIntelTitle(title: string): string {
  return String(title ?? '')
    .toLowerCase()
    .replace(/tokens?/g, 'token')
    .replace(TITLE_PUNCTUATION, '');
}

function digitsStripped(normalized: string): string {
  return normalized.replace(/\d+/g, '');
}

function stripQuotaPhrases(normalized: string): string {
  return normalized
    .replace(/\d+(?:\.\d+)?/g, '')
    .replace(/token|credits?|requests?|cny|usd|元|美元|万|亿|千|次|个/g, '');
}

function regionMarkers(normalized: string): string {
  return REGION_MARKERS.filter((marker) => normalized.includes(marker)).join('|');
}

function bigrams(text: string): Map<string, number> {
  const map = new Map<string, number>();
  const chars = [...text];
  if (chars.length === 1) {
    map.set(chars[0]!, 1);
    return map;
  }
  for (let i = 0; i < chars.length - 1; i++) {
    const gram = `${chars[i]!}${chars[i + 1]!}`;
    map.set(gram, (map.get(gram) ?? 0) + 1);
  }
  return map;
}

function normalizedTitleSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ga = bigrams(a);
  const gb = bigrams(b);
  let intersection = 0;
  let total = 0;
  for (const [gram, count] of ga) {
    total += count;
    const other = gb.get(gram);
    if (other) intersection += Math.min(count, other);
  }
  for (const [, count] of gb) total += count;
  return total > 0 ? (2 * intersection) / total : 0;
}

export function titleSimilarity(a: string, b: string): number {
  return normalizedTitleSimilarity(normalizeIntelTitle(a), normalizeIntelTitle(b));
}

function similarTitles(na: string, nb: string, threshold: number): boolean {
  if (!na || !nb) return false;
  if (na === nb) return true;
  // 「新人礼 01 / 新人礼 02」这类只差编号的活动视为不同活动
  if (digitsStripped(na) === digitsStripped(nb)) return false;
  // 不同地域的同一活动视为不同活动（如新加坡地域与国内站）
  if (regionMarkers(na) !== regionMarkers(nb)) return false;
  if (normalizedTitleSimilarity(na, nb) < threshold) return false;
  return normalizedTitleSimilarity(stripQuotaPhrases(na), stripQuotaPhrases(nb)) >= DEDUPE_STRIPPED_SIMILARITY;
}

function normalizeUnit(unit: unknown): string {
  return typeof unit === 'string' ? unit.trim().toLowerCase() : '';
}

function normalizeResetPeriod(period: unknown): string {
  const value = typeof period === 'string' ? period.trim().toLowerCase() : '';
  return value && value !== 'unknown' ? value : '';
}

function quotaValue(quota: Offer['quota'] | null | undefined): number | null {
  const value = quota?.value;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sameNumber(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-9;
}

function quotasMatch(a: Offer['quota'] | null | undefined, b: Offer['quota'] | null | undefined): boolean {
  const va = quotaValue(a);
  const vb = quotaValue(b);
  if (va === null || vb === null || !sameNumber(va, vb)) return false;
  const ua = normalizeUnit(a?.unit);
  const ub = normalizeUnit(b?.unit);
  if (ua && ub && ua !== ub) return false;
  const ra = normalizeResetPeriod(a?.reset_period);
  const rb = normalizeResetPeriod(b?.reset_period);
  if (ra && rb && ra !== rb) return false;
  return true;
}

function quotasConflict(a: Offer['quota'] | null | undefined, b: Offer['quota'] | null | undefined): boolean {
  const va = quotaValue(a);
  const vb = quotaValue(b);
  if ((va === null) !== (vb === null)) return true;
  if (va !== null && vb !== null && !sameNumber(va, vb)) return true;
  const ua = normalizeUnit(a?.unit);
  const ub = normalizeUnit(b?.unit);
  if (ua && ub && ua !== ub) return true;
  const ra = normalizeResetPeriod(a?.reset_period);
  const rb = normalizeResetPeriod(b?.reset_period);
  if (ra && rb && ra !== rb) return true;
  return false;
}

function canonicalSourceUrl(url: string | null | undefined): string {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  const canonical = canonicalUrl(raw);
  return /^https?:\/\//i.test(canonical) ? canonical : '';
}

function providerSlugOf(offer: Pick<Offer, 'provider_slug'>): string {
  return String(offer.provider_slug ?? '')
    .trim()
    .toLowerCase();
}

/**
 * 判断两条活动情报是否指向同一个活动。
 * 规则保持保守：只合并同平台同类型且标题/额度/来源链接高度一致的条目，
 * 不同平台仅在来源链接与标题完全相同时合并（多因抽取归属错误产生）。
 */
export function isDuplicateIntelOffer(a: Offer, b: Offer): boolean {
  if (a.kind !== b.kind) return false;
  const slugA = providerSlugOf(a);
  const slugB = providerSlugOf(b);
  const ta = normalizeIntelTitle(a.title);
  const tb = normalizeIntelTitle(b.title);
  const sameUrl = canonicalSourceUrl(a.source_url);
  const sameUrlB = canonicalSourceUrl(b.source_url);
  const urlsMatch = sameUrl !== '' && sameUrl === sameUrlB;

  if (slugA !== '' && slugA === slugB) {
    if (ta !== '' && ta === tb) return true;
    const quotaCompatible = !quotasConflict(a.quota, b.quota);
    if (quotasMatch(a.quota, b.quota) && similarTitles(ta, tb, DEDUPE_TITLE_SIMILARITY)) return true;
    if (urlsMatch && quotaCompatible && similarTitles(ta, tb, DEDUPE_TITLE_SIMILARITY)) return true;
    if (quotaCompatible && similarTitles(ta, tb, DEDUPE_TITLE_ONLY_SIMILARITY)) return true;
    return false;
  }

  // 不同平台：只有同类型、同来源页、同标题时才视为重复抽取
  return urlsMatch && ta !== '' && ta === tb;
}

function statusRank(status: string): number {
  if (status === 'verified' || status === 'active') return 0;
  if (status === 'stale') return 1;
  if (status === 'expired') return 2;
  if (status === 'archived') return 3;
  return 4;
}

function compareOfferRank(a: Offer, b: Offer): number {
  const status = statusRank(a.status) - statusRank(b.status);
  if (status !== 0) return status;
  const confidence = (b.confidence ?? -1) - (a.confidence ?? -1);
  if (confidence !== 0) return confidence;
  const evidence = (b.evidence?.length ?? 0) - (a.evidence?.length ?? 0);
  if (evidence !== 0) return evidence;
  const la = a.last_verified_at ?? '';
  const lb = b.last_verified_at ?? '';
  if (la !== lb) return la < lb ? 1 : -1;
  return a.id - b.id;
}

function laterTimestamp(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

function canonicalEvidenceUrl(url: string | null | undefined): string {
  const raw = String(url ?? '').trim();
  return raw ? canonicalUrl(raw) : '';
}

function mergeOffer(base: Offer, extra: Offer): Offer {
  const freeModels = [...(base.free_models ?? [])];
  const seenModels = new Set(freeModels);
  for (const model of extra.free_models ?? []) {
    if (model && !seenModels.has(model)) {
      seenModels.add(model);
      freeModels.push(model);
    }
  }

  const evidence = [...(base.evidence ?? [])];
  const seenEvidence = new Set(evidence.map((ev) => `${canonicalEvidenceUrl(ev.url)}\0${(ev.quote ?? '').trim()}`));
  for (const ev of extra.evidence ?? []) {
    const quote = (ev.quote ?? '').trim();
    if (!quote) continue;
    const key = `${canonicalEvidenceUrl(ev.url)}\0${quote}`;
    if (seenEvidence.has(key)) continue;
    seenEvidence.add(key);
    evidence.push(ev);
  }

  const baseConfidence = typeof base.confidence === 'number' ? base.confidence : null;
  const extraConfidence = typeof extra.confidence === 'number' ? extra.confidence : null;
  const confidence =
    baseConfidence !== null && extraConfidence !== null
      ? Math.max(baseConfidence, extraConfidence)
      : (baseConfidence ?? extraConfidence);

  return {
    ...base,
    summary: base.summary || extra.summary,
    source_url: base.source_url || extra.source_url,
    api_base_url: base.api_base_url || extra.api_base_url,
    protocol: base.protocol || extra.protocol,
    starts_at: base.starts_at || extra.starts_at,
    ends_at: base.ends_at || extra.ends_at,
    confidence,
    last_verified_at: laterTimestamp(base.last_verified_at, extra.last_verified_at),
    eligibility: Object.keys(base.eligibility ?? {}).length > 0 ? base.eligibility : extra.eligibility,
    rate_limits: Object.keys(base.rate_limits ?? {}).length > 0 ? base.rate_limits : extra.rate_limits,
    free_models: freeModels,
    evidence,
    claim_playbooks: base.claim_playbooks.length > 0 ? base.claim_playbooks : extra.claim_playbooks,
  };
}

export interface DedupedIntelSnapshot {
  snapshot: IntelSnapshot;
  /** 被合并掉的旧活动 id -> 保留的活动 id（包含保留活动自身）。 */
  offerIdMap: Map<number, number>;
}

export function dedupeIntelSnapshot(snapshot: IntelSnapshot): DedupedIntelSnapshot {
  const ranked = [...snapshot.offers].sort(compareOfferRank);
  const count = ranked.length;
  const parent = Array.from({ length: count }, (_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    let current = index;
    while (parent[current] !== root) {
      const next = parent[current]!;
      parent[current] = root;
      current = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const buckets = new Map<string, number[]>();
  for (let index = 0; index < count; index++) {
    const offer = ranked[index]!;
    const key = `${providerSlugOf(offer)}\0${offer.kind}`;
    const bucket = buckets.get(key) ?? [];
    bucket.push(index);
    buckets.set(key, bucket);
  }
  for (const indices of buckets.values()) {
    for (let a = 0; a < indices.length; a++) {
      for (let b = a + 1; b < indices.length; b++) {
        const left = ranked[indices[a]!]!;
        const right = ranked[indices[b]!]!;
        if (isDuplicateIntelOffer(left, right)) union(indices[a]!, indices[b]!);
      }
    }
  }

  // 不同平台但来源链接与标题完全相同时（抽取归属错误）也合并
  const crossProvider = new Map<string, number[]>();
  for (let index = 0; index < count; index++) {
    const offer = ranked[index]!;
    const urlKey = canonicalSourceUrl(offer.source_url);
    const titleKey = normalizeIntelTitle(offer.title);
    if (!urlKey || !titleKey) continue;
    const key = `${urlKey}\0${offer.kind}\0${titleKey}`;
    const list = crossProvider.get(key) ?? [];
    list.push(index);
    crossProvider.set(key, list);
  }
  for (const indices of crossProvider.values()) {
    for (let a = 0; a < indices.length; a++) {
      for (let b = a + 1; b < indices.length; b++) {
        const left = ranked[indices[a]!]!;
        const right = ranked[indices[b]!]!;
        if (providerSlugOf(left) !== providerSlugOf(right) && isDuplicateIntelOffer(left, right)) {
          union(indices[a]!, indices[b]!);
        }
      }
    }
  }

  const groups = new Map<number, Offer[]>();
  for (let index = 0; index < count; index++) {
    const root = find(index);
    const members = groups.get(root) ?? [];
    members.push(ranked[index]!);
    groups.set(root, members);
  }

  const kept: Offer[] = [];
  const offerIdMap = new Map<number, number>();
  for (const members of groups.values()) {
    const first = members[0];
    if (!first) continue;
    let canonical = first;
    for (let index = 1; index < members.length; index++) {
      const other = members[index]!;
      canonical = mergeOffer(canonical, other);
      offerIdMap.set(other.id, canonical.id);
    }
    offerIdMap.set(canonical.id, canonical.id);
    kept.push(canonical);
  }

  kept.sort((a, b) => a.id - b.id);
  return { snapshot: { ...snapshot, offers: kept }, offerIdMap };
}

function formatQuotaNumber(value: number): string {
  return String(value);
}

function quotaSignature(slug: string, kind: string, value: number, unit: unknown, reset: unknown): string {
  return `${slug}\0${kind}\0${formatQuotaNumber(value)}\0${normalizeUnit(unit)}\0${normalizeResetPeriod(reset)}`;
}

function offerQuotaSignature(offer: Offer): string | null {
  const value = quotaValue(offer.quota);
  if (value === null) return null;
  const slug = providerSlugOf(offer);
  if (!slug) return null;
  return quotaSignature(slug, offer.kind, value, offer.quota?.unit, offer.quota?.reset_period);
}

function eventQuotaSignature(payload: Record<string, unknown>): string | null {
  const slug = typeof payload.provider_slug === 'string' ? payload.provider_slug.trim().toLowerCase() : '';
  const kind = typeof payload.kind === 'string' ? payload.kind : '';
  const quota = payload.quota;
  if (!slug || !kind || !quota || typeof quota !== 'object') return null;
  const record = quota as Record<string, unknown>;
  const rawValue = record.value;
  const value = typeof rawValue === 'number' ? rawValue : typeof rawValue === 'string' ? Number(rawValue) : Number.NaN;
  if (!Number.isFinite(value)) return null;
  return quotaSignature(slug, kind, value, record.unit, record.reset_period);
}

/**
 * 合并「最近动态」里的重复事件，输入需按时间倒序（最新在前）。
 * 同一活动同一类型只保留最新一条；被合并活动的事件通过 id 映射或额度签名归并到保留活动。
 */
export function dedupeIntelEvents(
  events: IntelEvent[],
  snapshot: IntelSnapshot | null,
  offerIdMap?: Map<number, number>,
): IntelEvent[] {
  const snapshotOffers = snapshot?.offers ?? [];
  const snapshotIds = new Set(snapshotOffers.map((offer) => offer.id));
  const signatureIds = new Map<string, number | null>();
  for (const offer of snapshotOffers) {
    const signature = offerQuotaSignature(offer);
    if (!signature) continue;
    if (!signatureIds.has(signature)) {
      signatureIds.set(signature, offer.id);
    } else if (signatureIds.get(signature) !== offer.id) {
      signatureIds.set(signature, null);
    }
  }

  const keyFor = (event: IntelEvent): string => {
    if (event.offer_id != null) {
      const mapped = offerIdMap?.get(event.offer_id);
      if (mapped !== undefined) return `${event.type}|offer|${mapped}`;
      if (snapshotIds.has(event.offer_id)) return `${event.type}|offer|${event.offer_id}`;
    }
    const payload = event.payload ?? {};
    const signature = eventQuotaSignature(payload);
    if (signature) {
      const mappedId = signatureIds.get(signature);
      if (mappedId != null) return `${event.type}|offer|${mappedId}`;
      return `${event.type}|sig|${signature}`;
    }
    const title = normalizeIntelTitle(event.title ?? '');
    if (title) return `${event.type}|title|${title}`;
    return `${event.type}|id|${event.id}`;
  };

  const seen = new Set<string>();
  const deduped: IntelEvent[] = [];
  for (const event of events) {
    const key = keyFor(event);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(event);
  }
  return deduped;
}
