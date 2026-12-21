import { randomBytes } from 'node:crypto';
import type { ProviderConfig } from '@freetoken/core';
import type { BenefitAction, BenefitItem, BenefitState } from '@shared/api';
import { INTEL_BASE_URL } from '@shared/config';
import type { SecretStore } from './secrets';

const endpoint = new URL('/api/v1/benefits', INTEL_BASE_URL);
endpoint.protocol = 'https:';
const empty = (): BenefitState => ({ username: '', items: [] });
type RemoteItem = BenefitItem & { apiKey?: string; baseUrl?: string };

export class BenefitService {
  private queue = Promise.resolve();
  private expiry?: NodeJS.Timeout;

  constructor(private secrets: SecretStore, private publish: (rows: ProviderConfig[]) => void) {}

  run(action: BenefitAction): Promise<BenefitState> {
    const task = this.queue.then(() => this.execute(action));
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  private async request(body: object) {
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).catch(() => null);
    if (response?.status === 401) {
      this.clear();
      return null;
    }
    if (response?.status === 429) throw new Error('操作过于频繁，请稍后再试');
    if (!response?.ok) {
      const message = await response?.json().catch(() => null) as { message?: string } | null;
      const allowed = ['本期已领取或正在核对', '福利暂不可领', '设备数量已达上限', '登录失败', '用户名已占用', '账号或密码格式不正确'];
      throw new Error(message?.message && allowed.includes(message.message) ? message.message : '福利服务暂不可用，请稍后刷新核对');
    }
    return response.json().catch(() => null) as Promise<{ username: string; session?: string; items: RemoteItem[] } | null>;
  }

  private clear() {
    clearTimeout(this.expiry);
    this.publish([]);
    this.secrets.set('benefits.session', null);
  }

  private async execute(action: BenefitAction): Promise<BenefitState> {
    let session = this.secrets.get('benefits.session');
    if (action.op === 'logout') {
      this.clear();
      if (session) await this.request({ op: 'logout', session }).catch(() => null);
      return empty();
    }
    if (action.op === 'login' || action.op === 'register') {
      let device = this.secrets.get('benefits.device');
      if (!device) {
        device = randomBytes(16).toString('hex');
        this.secrets.setSecure('benefits.device', device);
      }
      const auth = await this.request({ op: action.op, username: action.username, password: action.password, device });
      if (!auth?.session || !/^[a-f\d]{64}$/.test(auth.session)) throw new Error('登录未完成');
      session = auth.session;
      this.clear();
      this.secrets.setSecure('benefits.session', session);
    }
    if (!session) return empty();
    const data = await this.request(action.op === 'claim' ? { op: 'claim', id: action.id, session } : { op: 'list', session });
    if (!data) return empty();
    const rows: { provider: ProviderConfig; expires: number }[] = [];
    const items = data.items.map(({ apiKey, baseUrl, ...item }) => {
      if (apiKey && baseUrl && /^https:\/\/[a-z0-9.-]+(:\d+)?\/v1$/.test(baseUrl) && item.status === 'active') {
        rows.push({ expires: item.expires * 1000, provider: {
          id: `benefit-${item.id}`, name: `福利 · ${item.title}`, apiKey, baseUrl, enabled: true,
          priority: 0, protocol: 'openai', models: item.models.map((id) => ({ id, free: true, tags: ['free'] })),
        } });
      }
      return item;
    });
    clearTimeout(this.expiry);
    const refresh = () => {
      const live = rows.filter((row) => row.expires > Date.now());
      this.publish(live.map((row) => row.provider));
      if (live.length) this.expiry = setTimeout(refresh, Math.min(2_000_000_000, ...live.map((r) => r.expires - Date.now() + 10)));
    };
    refresh();
    return { username: data.username, items };
  }
}
