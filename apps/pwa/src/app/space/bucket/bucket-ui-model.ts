// ENT-BUCKET-UI (0.4.14 P0 · accelerator · ENTERPRISE-SPACE.md):
// Pure capacity-alert & drag-and-drop upload state model for the Enterprise Shared Bucket page.

export interface BucketFileRow {
  readonly orgId: string;
  readonly key: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256?: string;
  readonly uploadedBy: string;
  readonly updatedAt: string;
}

export interface BucketQuota {
  readonly maxBytes: number;
  readonly maxFiles: number;
  readonly maxFileBytes: number;
}

export type BucketAlertLevel = 'ok' | 'warning-90' | 'full';

export interface BucketQuotaStatus {
  readonly usedBytes: number;
  readonly maxBytes: number;
  readonly percent: number;
  readonly level: BucketAlertLevel;
  readonly alertMessage: string | null;
}

export function computeBucketQuotaStatus(usedBytes: number, maxBytes: number): BucketQuotaStatus {
  if (maxBytes <= 0) {
    return {
      usedBytes,
      maxBytes,
      percent: 100,
      level: 'full',
      alertMessage: '용량 한도가 0으로 설정되어 업로드를 진행할 수 없습니다.',
    };
  }
  const rawPercent = Math.round((usedBytes / maxBytes) * 100);
  const percent = Math.min(100, Math.max(0, rawPercent));
  const fullThreshold = 100; // Source: 내부 문서 `CONDUCTOR` (ENT-BUCKET-UI 100% full boundary)
  const warnThreshold = 90; // Source: 내부 문서 `CONDUCTOR` (ENT-BUCKET-UI doneCriterion: 90% 알림 합성)

  if (usedBytes >= maxBytes || percent >= fullThreshold) {
    return {
      usedBytes,
      maxBytes,
      percent: 100,
      level: 'full',
      alertMessage: `용량 한도 도달 (${percent}%) — 기존 파일을 정리하거나 용량을 확장하세요.`,
    };
  }
  if (percent >= warnThreshold) {
    return {
      usedBytes,
      maxBytes,
      percent,
      level: 'warning-90',
      alertMessage: `용량 경고 (${percent}%) — 기업 공용 버킷이 90% 이상 사용되었습니다.`,
    };
  }
  return {
    usedBytes,
    maxBytes,
    percent,
    level: 'ok',
    alertMessage: null,
  };
}

export function formatBucketBytes(bytes: number): string {
  const kb = 1024; // Source: IEC/SI binary byte unit
  const mb = kb * kb;
  const gb = mb * kb;
  if (bytes >= gb) return `${(bytes / gb).toFixed(1)} GB`;
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MB`;
  if (bytes >= kb) return `${(bytes / kb).toFixed(1)} KB`;
  return `${bytes} B`;
}

export interface UploadCandidate {
  readonly name: string;
  readonly size: number;
  readonly contentType: string;
}

export type UploadPreflightResult =
  | { readonly ok: true; readonly key: string }
  | { readonly ok: false; readonly reason: string };

export function validateUploadCandidate(
  candidate: UploadCandidate,
  usedBytes: number,
  usedFiles: number,
  quota: BucketQuota,
): UploadPreflightResult {
  const key = candidate.name.trim().replace(/^\/+/, '');
  if (!key || key.includes('..') || key.includes('\\')) {
    return { ok: false, reason: '허용되지 않는 파일 이름입니다.' };
  }
  if (candidate.size > quota.maxFileBytes) {
    return { ok: false, reason: `단일 파일 한도(${formatBucketBytes(quota.maxFileBytes)})를 초과했습니다.` };
  }
  if (usedBytes + candidate.size > quota.maxBytes) {
    return { ok: false, reason: `기업 버킷 총 용량 한도(${formatBucketBytes(quota.maxBytes)})를 초과합니다.` };
  }
  if (usedFiles + 1 > quota.maxFiles) {
    return { ok: false, reason: `최대 파일 개수 한도(${quota.maxFiles}개)에 도달했습니다.` };
  }
  return { ok: true, key };
}
