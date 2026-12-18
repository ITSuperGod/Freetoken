export function formatNumber(n: number | null | undefined): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return '0';
  if (Math.abs(v) >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (Math.abs(v) >= 10_000) return `${(v / 1000).toFixed(1)}K`;
  return v.toLocaleString('zh-CN');
}

export function formatTokens(n: number | null | undefined): string {
  return `${formatNumber(n)} tokens`;
}

export function formatMoney(value: number | null | undefined, currency = 'CNY'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const symbol = currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : `${currency} `;
  if (value === 0) return `${symbol}0`;
  if (Math.abs(value) < 0.01) return `${symbol}${value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
  if (Math.abs(value) < 1) return `${symbol}${value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;
  return `${symbol}${value.toFixed(2)}`;
}

/** 同时展示 CNY 与 USD 费用（0 也展示） */
export function formatCostPair(cny: number | null | undefined, usd?: number | null, other?: number | null): string {
  const parts: string[] = [];
  if (usd && usd > 0) parts.push(formatMoney(usd, 'USD'));
  if (cny !== null && cny !== undefined && (cny > 0 || parts.length === 0)) parts.push(formatMoney(cny, 'CNY'));
  if (other && other > 0) parts.push(formatMoney(other, ''));
  return parts.join(' + ') || '¥0';
}

export function formatRelativeTime(ts: number | string | null | undefined): string {
  if (!ts) return '—';
  const time = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(time)) return '—';
  const diff = Date.now() - time;
  if (diff < 0) {
    const future = Math.abs(diff);
    if (future < 60_000) return `${Math.max(1, Math.round(future / 1000))} 秒后`;
    if (future < 3_600_000) return `${Math.round(future / 60_000)} 分钟后`;
    if (future < 86_400_000) return `${Math.round(future / 3_600_000)} 小时后`;
    return `${Math.round(future / 86_400_000)} 天后`;
  }
  if (diff < 15_000) return '刚刚';
  if (diff < 60_000) return `${Math.round(diff / 1000)} 秒前`;
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.round(diff / 86_400_000)} 天前`;
  return new Date(time).toLocaleDateString('zh-CN');
}

export function formatDateTime(ts: number | string | null | undefined): string {
  if (!ts) return '—';
  const time = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(time)) return '—';
  return new Date(time).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatClock(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

export function formatPercent(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return '0%';
  return `${(value * 100).toFixed(digits)}%`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
