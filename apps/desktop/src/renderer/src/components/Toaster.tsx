import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useUiStore, type ToastItem } from '@/stores/ui';
import { cn } from '@/lib/utils';

const styles: Record<ToastItem['kind'], { icon: React.ReactNode; ring: string }> = {
  success: { icon: <CheckCircle2 className="h-4 w-4 text-ok" />, ring: 'border-ok/35' },
  error: { icon: <XCircle className="h-4 w-4 text-bad" />, ring: 'border-bad/40' },
  info: { icon: <Info className="h-4 w-4 text-accent" />, ring: 'border-accent/35' },
  warn: { icon: <AlertTriangle className="h-4 w-4 text-warn" />, ring: 'border-warn/40' },
};

export function Toaster() {
  const toasts = useUiStore((s) => s.toasts);
  const dismiss = useUiStore((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-[100] flex w-[360px] flex-col gap-2">
      {toasts.map((t) => {
        const s = styles[t.kind];
        return (
          <div
            key={t.id}
            className={cn(
              'animate-in-up pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-panel/95 px-3.5 py-3 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.9)] backdrop-blur',
              s.ring,
            )}
          >
            <div className="mt-0.5 shrink-0">{s.icon}</div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium leading-snug text-fg">{t.title}</p>
              {t.description ? <p className="mt-0.5 break-words text-xs leading-relaxed text-muted">{t.description}</p> : null}
            </div>
            <button type="button" onClick={() => dismiss(t.id)} className="mt-0.5 shrink-0 text-faint transition-colors hover:text-fg">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
