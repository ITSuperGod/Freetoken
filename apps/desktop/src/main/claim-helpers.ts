import type { ClaimPlaybook } from '@freetoken/core';

/** 只有文字指引、没有结构化 steps 的攻略 */
export function isGuideOnlyPlaybook(playbook: ClaimPlaybook | null | undefined): boolean {
  if (!playbook) return false;
  const steps = Array.isArray(playbook.steps) ? playbook.steps : [];
  if (steps.length > 0) return false;
  return (playbook.guide ?? []).some((line) => String(line ?? '').trim() !== '');
}

/** 常见平台 API Key 的严格格式（sk-... / gsk_... / AIza... 等） */
export const STRICT_API_KEY_RE =
  /^(?:sk-(?:proj-|or-v1-|ant-|live-)?[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{25,}|hf_[A-Za-z0-9]{16,}|napi_[A-Za-z0-9_-]{16,}|pplx-[A-Za-z0-9_-]{16,})$/;

const PLACEHOLDER_RE = /(x{6,}|example|placeholder|your[_-]?key|changeme|sample|dummy)/i;
const REPEATED_RE = /(.)\1{7,}/;

/** 校验来自页面的自动识别候选，避免把普通文本/占位符误当 API Key 自动导入 */
export function looksLikeAutoCapturedKey(value: string): boolean {
  const v = value.trim();
  if (v.length < 12 || v.length > 512 || /\s/.test(v)) return false;
  if (PLACEHOLDER_RE.test(v) || REPEATED_RE.test(v)) return false;
  if (STRICT_API_KEY_RE.test(v)) return true;
  if (v.length < 24) return false;
  if (/^https?:\/\//i.test(v) || /^[0-9]+$/.test(v)) return false;
  if (!/^[A-Za-z0-9._~+/=-]+$/.test(v)) return false;
  return true;
}
export function claimUrl(raw: string): string {
  const value = raw.trim();
  if (!value) throw new Error('请输入网址');
  const withPort = /^[\w.-]+:\d+(?:[/?#]|$)/.test(value);
  if (!withPort && /^[a-z][a-z0-9+.-]*:/i.test(value) && !/^https?:\/\//i.test(value)) throw new Error('只能打开 http/https 链接');
  const target = URL.parse(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  if (!target || target.username || target.password) throw new Error('网址格式不正确');
  return target.href;
}

