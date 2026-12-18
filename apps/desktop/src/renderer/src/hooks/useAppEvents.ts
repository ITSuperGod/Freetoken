import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  ClaimStateEvent,
  GatewayEventPayload,
  IntelUpdatePayload,
} from '@shared/api';
import { api, queryKeys } from '@/lib/api';
import { toast } from '@/stores/ui';

/**
 * 订阅主进程事件，把变更同步到 TanStack Query 缓存。
 * 只在 App 根组件调用一次。
 */
export function useAppEvents(): void {
  const qc = useQueryClient();

  useEffect(() => {
    const offs: Array<() => void> = [];

    offs.push(
      api.events.on('gateway:event', (raw) => {
        const payload = raw as GatewayEventPayload;
        if (!payload || typeof payload !== 'object') return;
        switch (payload.type) {
          case 'status': {
            qc.setQueryData(queryKeys.gatewayStatus, payload.status);
            break;
          }
          case 'state': {
            qc.setQueryData(queryKeys.gatewayRuntime, payload.snapshot);
            break;
          }
          case 'usage': {
            void qc.invalidateQueries({ queryKey: ['usage'] });
            break;
          }
          case 'log': {
            qc.setQueryData<unknown[]>(queryKeys.gatewayLogs, (prev) => {
              const list = Array.isArray(prev) ? prev : [];
              return [...list, payload.entry].slice(-300);
            });
            break;
          }
          default:
            break;
        }
      }),
    );

    offs.push(
      api.events.on('intel:update', (raw) => {
        const payload = raw as IntelUpdatePayload;
        if (payload?.type === 'state' && payload.state) {
          qc.setQueryData(queryKeys.intel, payload.state);
        } else {
          void qc.invalidateQueries({ queryKey: queryKeys.intel });
        }
      }),
    );

    offs.push(
      api.events.on('usage:changed', () => {
        void qc.invalidateQueries({ queryKey: ['usage'] });
      }),
    );

    offs.push(
      api.events.on('claim:event', (raw) => {
        const payload = raw as ClaimStateEvent;
        if (payload?.type === 'state') {
          qc.setQueryData(queryKeys.claimSession, payload.session);
          if (payload.step?.status === 'error' && payload.step.message) {
            toast.error('领取步骤失败', payload.step.message);
          }
        }
      }),
    );

    return () => {
      for (const off of offs) {
        try {
          off();
        } catch {
          // ignore
        }
      }
    };
  }, [qc]);
}
