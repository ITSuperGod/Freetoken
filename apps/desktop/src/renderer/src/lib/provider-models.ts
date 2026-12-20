/** 供应商模型列表：标签解析、免费状态同步、搜索过滤与折叠默认值等纯函数。 */

export const PROVIDER_AUTO_COLLAPSE_THRESHOLD = 16;
export const PROVIDER_MODEL_PAGE_SIZE = 60;

export type ModelFilter = 'all' | 'free' | 'enabled' | 'disabled';

export interface SearchableModel {
  id: string;
  label?: string;
  /** 模型草稿使用逗号分隔字符串，已保存模型使用字符串数组 */
  tags?: string | string[];
  free?: boolean;
  enabled?: boolean;
}

/** 将逗号/空格分隔的标签文本规范化并去重。 */
export function splitTags(raw: string): string[] {
  return [...new Set(raw.split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean))];
}

/** 勾选/取消「免费」时同步维护标签中的 free，避免 free 布尔与标签互相矛盾。 */
export function withFreeFlag(free: boolean, tagsRaw: string): { free: boolean; tags: string } {
  const tags = splitTags(tagsRaw).filter((t) => t !== 'free');
  if (free) tags.push('free');
  return { free, tags: tags.join(', ') };
}

/** 用户直接编辑标签文本时，只有 free 标签的增删才同步切换复选框，避免编辑其它标签时误改免费状态。 */
export function tagsEditPatch(nextTagsRaw: string, prevTagsRaw: string): { tags: string; free?: boolean } {
  const prevHasFree = splitTags(prevTagsRaw).includes('free');
  const nextHasFree = splitTags(nextTagsRaw).includes('free');
  return prevHasFree !== nextHasFree ? { tags: nextTagsRaw, free: nextHasFree } : { tags: nextTagsRaw };
}

/** 保存模型时的标签规范：以「免费」复选框为唯一事实来源，移除过期 free 标签后再按需补回。 */
export function serializeModelTags(tagsRaw: string, free: boolean): string[] {
  const tags = splitTags(tagsRaw).filter((t) => t !== 'free');
  if (free) tags.push('free');
  return tags;
}

export function matchesModelQuery(model: SearchableModel, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const tags = Array.isArray(model.tags) ? model.tags : splitTags(model.tags ?? '');
  const haystack = [model.id, model.label ?? '', ...tags].join(' ').toLowerCase();
  return q.split(/\s+/).every((part) => haystack.includes(part));
}

export function filterModels<T extends SearchableModel>(
  models: T[],
  options: { query?: string; filter?: ModelFilter } = {},
): T[] {
  const query = options.query ?? '';
  const filter = options.filter ?? 'all';
  return models.filter((model) => {
    if (filter === 'free' && model.free !== true) return false;
    if (filter === 'enabled' && model.enabled === false) return false;
    if (filter === 'disabled' && model.enabled !== false) return false;
    return matchesModelQuery(model, query);
  });
}

export function providerMatchesQuery(
  provider: { name: string; slug?: string; baseUrl: string; notes?: string },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [provider.name, provider.slug ?? '', provider.baseUrl, provider.notes ?? ''].join(' ').toLowerCase();
  return q.split(/\s+/).every((part) => haystack.includes(part));
}

export function defaultProviderExpanded(modelCount: number): boolean {
  return modelCount <= PROVIDER_AUTO_COLLAPSE_THRESHOLD;
}
