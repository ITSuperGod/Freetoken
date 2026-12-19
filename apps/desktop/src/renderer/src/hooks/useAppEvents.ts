import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  AppUpdateEventPayload,
  ClaimStateEvent,
  GatewayEventPayload,
  IntelUpdatePayload,
  UpdateCheckResult,
  UpdateDownloadState,
} from '@shared/api';
import { api, queryKeys } from '@/lib/api';
import { toast, useUiStore } from '@/stores/ui';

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
          if (payload.captured) {
            const captured = payload.captured;
            const modelText = captured.modelCount
              ? ` · ${captured.modelCount} 个模型 ID`
              : captured.modelsFetched
                ? ` · 自动获取 ${captured.modelsFetched} 个模型 ID`
                : '';
            if (captured.imported) {
              toast.success(
                '已自动保存密钥并导入供应商',
                `${captured.platformSlug} · 尾号 ${captured.keyLast4 ?? '????'}${modelText}${captured.providerName ? `，已同步到「${captured.providerName}」与本地网关` : '，已同步本地网关'}`,
              );
            } else {
              toast.success(
                '已自动保存平台密钥',
                `${captured.platformSlug} · 尾号 ${captured.keyLast4 ?? '????'}，可在右侧一键导入供应商或查询剩余额度`,
              );
            }
            void qc.invalidateQueries({ queryKey: queryKeys.passkeys });
            if (captured.imported) {
              void qc.invalidateQueries({ queryKey: queryKeys.providers });
              void qc.invalidateQueries({ queryKey: queryKeys.gatewayRuntime });
              void qc.invalidateQueries({ queryKey: queryKeys.clients });
            }
          }
        }
      }),
    );

    offs.push(
      api.events.on('app:open-url', (raw) => {
        const payload = raw as { url?: unknown };
        const url = typeof payload?.url === 'string' ? payload.url : '';
        if (/^https?:\/\//i.test(url)) {
          useUiStore.getState().openUrlInClaim(url);
        }
      }),
    );

    offs.push(
      api.events.on('app:update', (raw) => {
        const payload = raw as Partial<AppUpdateEventPayload> | null;
        if (payload && typeof payload === 'object' && payload.type === 'download') {
          const state = (payload as { state?: UpdateDownloadState }).state;
          if (state) qc.setQueryData(queryKeys.updateDownload, state);
          return;
        }
        const result =
          payload && typeof payload === 'object' && payload.type === 'update' && 'result' in payload
            ? (payload as { result?: UpdateCheckResult }).result
            : (raw as UpdateCheckResult);
        if (result && typeof result === 'object' && typeof result.currentVersion === 'string') {
          qc.setQueryData(queryKeys.update, result);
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
