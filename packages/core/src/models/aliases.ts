export const BUILTIN_MODEL_NAMES = ['auto', 'free', 'normal', 'fast', 'smart', 'reasoning'] as const;
export type BuiltinModelName = (typeof BUILTIN_MODEL_NAMES)[number];

const VIRTUAL_RE = /^ft-(auto|free|normal|fast|smart|reasoning)$/;
const CUSTOM_VIRTUAL_RE = /^ft-x-[a-z0-9][a-z0-9_-]*$/;

export interface NormalizedModelRequest {
  /** 客户端原始请求的 model 字段 */
  requested: string;
  /** 规范化后的虚拟模型 ID 或直通模型 ID / 强制供应商时的 model ID */
  canonical: string;
  kind: 'virtual' | 'provider' | 'passthrough';
  /** kind=provider 时：被强制指定的 provider id */
  providerId?: string;
  /** kind=provider/passthrough 时：上游模型 ID */
  modelId?: string;
}

interface ProviderLookup {
  id: string;
  slug?: string;
  name: string;
}

/**
 * 兼容客户端可能传来的各种写法：
 *  - `auto` / `ft-auto` / `freetoken/auto` / `ft/auto` → `ft-auto`
 *  - `x-coding` / `ft-x-coding` / `freetoken/x-coding` → `ft-x-coding`
 *  - `<provider>/<model>`（provider 为已配置供应商的 id / slug / name）→ 强制指定供应商
 *  - 其它 → 直通模型 ID（按供应商顺序查找同名模型）
 */
export function normalizeModelId(
  requested: string,
  providers: ProviderLookup[] = [],
): NormalizedModelRequest {
  const raw = (requested ?? '').trim();
  const lower = raw.toLowerCase();

  let stripped = lower;
  let hadGatewayPrefix = false;
  for (const prefix of ['freetoken/', 'free-token/', 'ft/']) {
    if (lower.startsWith(prefix)) {
      stripped = lower.slice(prefix.length);
      hadGatewayPrefix = true;
      break;
    }
  }

  const toVirtual = (name: string): string | null => {
    if (VIRTUAL_RE.test(name)) return name;
    if ((BUILTIN_MODEL_NAMES as readonly string[]).includes(name)) return `ft-${name}`;
    const custom = name.startsWith('x-') ? `ft-${name}` : name;
    if (CUSTOM_VIRTUAL_RE.test(custom)) return custom;
    return null;
  };

  if (hadGatewayPrefix) {
    const virtual = toVirtual(stripped);
    if (virtual) {
      return { requested: raw, canonical: virtual, kind: 'virtual' };
    }
    // `freetoken/<model>`：走 FreeToken 网关的直通模型，不再找同名供应商
    return { requested: raw, canonical: raw, kind: 'passthrough', modelId: stripped || raw };
  }

  const virtual = toVirtual(lower);
  if (virtual) {
    return { requested: raw, canonical: virtual, kind: 'virtual' };
  }

  const slash = raw.indexOf('/');
  if (slash > 0 && slash < raw.length - 1) {
    const prefix = raw.slice(0, slash).toLowerCase();
    const rest = raw.slice(slash + 1);
    const match = providers.find(
      (p) =>
        p.id.toLowerCase() === prefix ||
        (p.slug && p.slug.toLowerCase() === prefix) ||
        p.name.toLowerCase() === prefix,
    );
    if (match) {
      return {
        requested: raw,
        canonical: rest,
        kind: 'provider',
        providerId: match.id,
        modelId: rest,
      };
    }
  }

  return { requested: raw, canonical: raw, kind: 'passthrough', modelId: raw };
}

export function isVirtualModelId(id: string): boolean {
  return VIRTUAL_RE.test(id) || CUSTOM_VIRTUAL_RE.test(id);
}
