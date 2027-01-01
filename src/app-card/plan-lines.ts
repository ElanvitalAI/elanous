import policy from '../../graphs/policies/member-app-plan.yaml';

export type PlanUsageSource = 'server' | 'this computer';

export interface PlanUsage {
  /** The server was attempted but did not answer; local facts remain usable and say so. */
  readonly serverUnavailable?: boolean;
  readonly appSlotsUsed?: number;
  readonly storageBytes?: number;
  readonly monthlyDownloadBytes?: number;
  readonly appSlotsMax?: number;
  readonly storageBytesMax?: number;
  readonly monthlyDownloadBytesMax?: number;
  readonly shareRatio?: number;
}

export interface PlanLine {
  readonly id: 'app-slots' | 'storage' | 'monthly-downloads' | 'share-warning' | 'publication-choice';
  readonly text: string;
  readonly source: PlanUsageSource;
  readonly limit?: number;
}

const finiteNonNegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const choose = (server: unknown, local: unknown, fallback: number): { value: number; source: PlanUsageSource } =>
  finiteNonNegative(server) ? { value: server, source: 'server' } : finiteNonNegative(local) ? { value: local, source: 'this computer' } : { value: fallback, source: 'this computer' };
const bytes = (value: number): string => value === 0 ? '0 B' : value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1).replace(/\.0$/, '')} GB` : `${Math.round(value / 1024 ** 2)} MB`;
const sourceLabel = (source: PlanUsageSource, unavailable = false): string => `출처: ${source === 'server' ? '서버' : unavailable ? '이 컴퓨터 · 서버 확인하지 못함' : '이 컴퓨터'}`;
const validServer = (server: PlanUsage | null | undefined): PlanUsage => server ?? {};

/**
 * Read-only publication facts. Server answers win per value; local observations fill a missing answer.
 * Limits come from the plan answer when supplied, otherwise from the checked-in policy seam.
 */
export function planLines(server: PlanUsage | null | undefined, local: PlanUsage, publishingAppSlots = false): readonly PlanLine[] {
  const s = validServer(server);
  const appSlots = choose(s.appSlotsUsed, local.appSlotsUsed, 0);
  const storage = choose(s.storageBytes, local.storageBytes, 0);
  const downloads = choose(s.monthlyDownloadBytes, local.monthlyDownloadBytes, 0);
  const appLimit = choose(s.appSlotsMax, local.appSlotsMax, policy.free_apps_max);
  const storageLimit = choose(s.storageBytesMax, local.storageBytesMax, policy.free_storage_bytes);
  const downloadLimit = choose(s.monthlyDownloadBytesMax, local.monthlyDownloadBytesMax, policy.free_monthly_download_bytes);
  const threshold = finiteNonNegative(s.shareRatio) ? s.shareRatio : finiteNonNegative(local.shareRatio) ? local.shareRatio : policy.share_warning_ratio;
  const unavailable = server === null || s.serverUnavailable === true;
  const lines: PlanLine[] = [
    { id: 'app-slots', text: `공개 앱 ${appLimit.value}개 중 ${appSlots.value}개 사용 · ${sourceLabel(appSlots.source, unavailable)} · 한도: ${appLimit.value}개`, source: appSlots.source, limit: appLimit.value },
    { id: 'storage', text: `내 공간 ${bytes(storage.value)} / ${bytes(storageLimit.value)} · ${sourceLabel(storage.source, unavailable)} · 한도: ${bytes(storageLimit.value)}`, source: storage.source, limit: storageLimit.value },
    { id: 'monthly-downloads', text: `이번 달 방문자에게 보낸 양 ${bytes(downloads.value)} / ${bytes(downloadLimit.value)} · ${sourceLabel(downloads.source, unavailable)} · 한도: ${bytes(downloadLimit.value)}`, source: downloads.source, limit: downloadLimit.value },
  ];
  if (publishingAppSlots && appSlots.value >= appLimit.value) {
    lines.push({ id: 'publication-choice', text: '두 슬롯이 사용되었습니다. 선택지: 기존 앱을 비공개로 바꾸거나, 이 앱을 링크로 게시하거나, 유료로 이어 쓰기.', source: appSlots.source, limit: appLimit.value });
  }
  const ratio = Math.max(storage.value / storageLimit.value, downloads.value / downloadLimit.value);
  if (ratio >= threshold) {
    lines.push({ id: 'share-warning', text: `한도 ${Math.round(threshold * 100)}%에 가까워졌습니다. 이번 달은 링크가 멈출 수 있습니다 / 유료로 이어 쓰기.`, source: storage.source, limit: threshold });
  }
  return lines;
}

export function planUsageFromLocal(input: PlanUsage): PlanUsage {
  return { ...input };
}
