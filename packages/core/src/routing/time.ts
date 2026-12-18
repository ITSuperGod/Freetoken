import type { ResetPeriod } from '../providers/types';

const MS_DAY = 86_400_000;

/** 计算指定时区在某一时刻相对 UTC 的偏移（分钟）。 */
export function tzOffsetMinutes(nowMs: number, timeZone: string): number {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const parts = dtf.formatToParts(new Date(nowMs));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    const truncatedNow = Math.floor(nowMs / 1000) * 1000;
    return Math.round((asUtc - truncatedNow) / 60_000);
  } catch {
    return 0;
  }
}

/**
 * 计算下一个额度重置时间（epoch ms）。
 * - daily：指定时区下一个 0 点
 * - monthly：指定时区下个月 1 日 0 点
 * - rolling：now + 24h（以 24h 近似滚动窗口）
 * - one_time / permanent / unknown：null（不自动恢复）
 */
export function nextResetAt(period: ResetPeriod | null | undefined, timeZone: string | null | undefined, nowMs: number): number | null {
  const tz = timeZone || 'UTC';
  switch (period) {
    case 'daily': {
      const offset = tzOffsetMinutes(nowMs, tz) * 60_000;
      const local = nowMs + offset;
      const nextLocalDay = Math.floor(local / MS_DAY) * MS_DAY + MS_DAY;
      return nextLocalDay - offset;
    }
    case 'monthly': {
      const offset = tzOffsetMinutes(nowMs, tz) * 60_000;
      const local = new Date(nowMs + offset);
      const nextLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1, 0, 0, 0);
      return nextLocal - offset;
    }
    case 'rolling':
      return nowMs + MS_DAY;
    case 'one_time':
    case 'permanent':
    case 'unknown':
    default:
      return null;
  }
}

export function normalizeResetPeriod(value: string | null | undefined): ResetPeriod {
  switch (value) {
    case 'one_time':
    case 'daily':
    case 'monthly':
    case 'rolling':
    case 'permanent':
      return value;
    default:
      return 'unknown';
  }
}
