import { useEffect, useState } from 'react';
import { Gift } from 'lucide-react';
import type { BenefitAction, BenefitState } from '@shared/api';
import { api } from '@/lib/api';

const button = 'rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50';
const field = 'mt-1 w-full rounded-lg border border-slate-200 bg-transparent px-3 py-2';
const labels = { available: '一键领取并启用', pending: '等待上游核对', active: '已加入本地网关', revoking: '撤销中', revoked: '已结束' };

export function BenefitsPage() {
  const [data, setData] = useState<BenefitState>();
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: BenefitAction) {
    setBusy(true);
    setError('');
    try { setData(await api.benefits(action)); }
    catch (e) { setError(e instanceof Error ? e.message : '请稍后重试'); }
    finally { setBusy(false); }
  }
  useEffect(() => { void run({ op: 'list' }); }, []);
  return <div className="space-y-5">
    <div className="flex items-center justify-between gap-3">
      <h1 className="flex items-center gap-2 text-xl font-semibold"><Gift className="text-blue-600" />福利中心</h1>
      <div className="flex items-center gap-4 text-sm">{data?.username}
        <button disabled={busy} onClick={() => run({ op: 'list' })}>{busy ? '处理中…' : '刷新'}</button>
        {data?.username && <button disabled={busy} onClick={() => run({ op: 'logout' })}>退出登录</button>}
      </div>
    </div>
    <p className="text-sm text-slate-500">领取后，匹配的模型将优先使用福利额度。模型请求会直接发给活动标明的第三方站点。退出登录会移除本机福利路由。</p>
    {error && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-800">{error}</p>}
    {!data?.username && (!busy || data) && <form className="mx-auto mt-12 max-w-md space-y-5 rounded-2xl border border-slate-200 p-7 shadow-sm" onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      void run({ op: register ? 'register' : 'login', username: String(form.get('username')), password: String(form.get('password')) });
    }}>
      <h2 className="text-lg font-semibold">{register ? '注册' : '登录'} Ftoken</h2>
      <label className="block text-sm">用户名<input className={field} autoComplete="username" name="username" required pattern="[A-Za-z0-9_\-]{4,32}" placeholder="4–32 位字母、数字、下划线或短横线" /></label>
      <label className="block text-sm">密码<input className={field} name="password" autoComplete={register ? 'new-password' : 'current-password'} type="password" required minLength={10} maxLength={72} placeholder="至少 10 位，最多 72 字节" /></label>
      <div className="flex items-center justify-between"><button disabled={busy} className={button}>{register ? '注册并登录' : '登录'}</button><button type="button" className="text-sm text-blue-600" onClick={() => setRegister(!register)}>{register ? '已有账号，去登录' : '创建账号'}</button></div>
      <p className="text-xs text-slate-500">仅领取福利需要登录。免费情报与个人供应商仍可直接使用。</p>
    </form>}
    {data?.username && !data.items.length && <p className="rounded-xl border border-dashed border-slate-300 p-10 text-center">暂无可领取的活动</p>}
    {data?.items.map((item) => <section key={item.id} className="space-y-4 rounded-2xl border border-slate-200 p-5 shadow-sm">
      <div className="flex justify-between gap-4"><div><h2 className="font-semibold">{item.title}</h2><p className="text-sm text-slate-500">{item.pool} · {({ daily: '每日领取', once: '限量领取', new: '新人福利' })[item.kind]}</p></div>
        <button className={button} disabled={busy || item.status !== 'available'} onClick={() => run({ op: 'claim', id: item.id })}>{item.remaining === 0 ? '额度已用完' : item.expires * 1000 <= Date.now() ? '已到期' : labels[item.status]}</button></div>
      <div className="text-sm">{item.remaining === null ? '每人' : `剩余 ${item.remaining.toLocaleString()} /`} {item.amount.toLocaleString()} 站点额度</div>
      {item.remaining !== null && <progress className="w-full accent-blue-600" max={item.amount} value={item.remaining} />}
      <div className="flex flex-wrap gap-2">{item.models.map((m) => <span key={m} className="rounded bg-blue-50 px-2 py-1 text-xs text-blue-800">{m}</span>)}</div>
      <p className="text-xs text-slate-500">有效至 {new Date(item.expires * 1000).toLocaleString()} {item.synced && ` · 上次核对 ${new Date(item.synced * 1000).toLocaleString()}`}</p>
    </section>)}
  </div>;
}
