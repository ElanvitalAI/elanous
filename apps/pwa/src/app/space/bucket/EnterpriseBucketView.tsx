'use client';

// ENT-BUCKET-UI (0.4.14 P0 · accelerator · ENTERPRISE-SPACE.md):
// Enterprise Shared Bucket screen with drag-and-drop upload, live capacity meter,
// and synthesized 90% / 100% quota alerts.

import { useCallback, useEffect, useState, type ChangeEvent, type DragEvent } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { NexusApiError } from '@/nexus/client';
import {
  computeBucketQuotaStatus,
  formatBucketBytes,
  validateUploadCandidate,
  type BucketFileRow,
  type BucketQuota,
} from './bucket-ui-model';

interface BucketListResponse {
  readonly orgId: string;
  readonly usedBytes: number;
  readonly usedFiles: number;
  readonly quota: BucketQuota;
  readonly files: BucketFileRow[];
}

interface BucketPutResponse {
  readonly file: BucketFileRow;
  readonly usedBytes: number;
  readonly usedFiles: number;
}

/** The server keeps the company file space closed for now: not a broken connection. */
const isPausedFeature = (err: unknown): boolean => err instanceof NexusApiError && (err.body as { error?: unknown } | null)?.error === 'company-feature-paused';

export interface EnterpriseBucketViewProps {
  readonly orgId?: string;
}

export function EnterpriseBucketView({ orgId = 'org-default' }: EnterpriseBucketViewProps) {
  const { client } = useDaemon();
  const [state, setState] = useState<'loading' | 'ready' | 'offline' | 'paused'>('loading');
  const [files, setFiles] = useState<BucketFileRow[]>([]);
  const [usedBytes, setUsedBytes] = useState(0);
  const [usedFiles, setUsedFiles] = useState(0);
  const [quota, setQuota] = useState<BucketQuota>({ maxBytes: 1, maxFiles: 1, maxFileBytes: 1 });
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadBucket = useCallback(async () => {
    setState('loading');
    try {
      const res = await client.fetchJson<BucketListResponse>(`/v1/orgs/${encodeURIComponent(orgId)}/bucket/files`);
      setFiles(res.files);
      setUsedBytes(res.usedBytes);
      setUsedFiles(res.usedFiles);
      setQuota(res.quota);
      setState('ready');
    } catch (err) {
      setFiles([]);
      setState(isPausedFeature(err) ? 'paused' : 'offline');
    }
  }, [client, orgId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!active) return;
      await loadBucket();
    })();
    return () => { active = false; };
  }, [loadBucket]);

  const uploadSingleFile = useCallback(async (file: { name: string; size: number; type?: string; text?: () => Promise<string> }) => {
    setErrorMessage(null);
    setStatusMessage(null);
    const check = validateUploadCandidate(
      { name: file.name, size: file.size, contentType: file.type || 'application/octet-stream' },
      usedBytes,
      usedFiles,
      quota,
    );
    if (!check.ok) {
      setErrorMessage(check.reason);
      return;
    }

    setUploading(true);
    try {
      const body = file.text ? await file.text() : '';
      const putRes = await client.fetchJson<BucketPutResponse>(
        `/v1/orgs/${encodeURIComponent(orgId)}/bucket/files/${encodeURIComponent(check.key)}`,
        {
          method: 'PUT',
          headers: { 'content-type': file.type || 'application/octet-stream' },
          body,
        },
      );
      setFiles((prev) => {
        const without = prev.filter((item) => item.key !== putRes.file.key);
        return [...without, putRes.file].sort((a, b) => a.key.localeCompare(b.key));
      });
      setUsedBytes(putRes.usedBytes);
      setUsedFiles(putRes.usedFiles);
      setStatusMessage(`업로드 완료: ${putRes.file.key}`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '업로드에 실패했습니다.');
    } finally {
      setUploading(false);
    }
  }, [client, orgId, quota, usedBytes, usedFiles]);

  const handleDrop = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer?.files?.[0];
    if (dropped) {
      void uploadSingleFile(dropped);
    }
  }, [uploadSingleFile]);

  const handleFileChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    if (picked) {
      void uploadSingleFile(picked);
    }
  }, [uploadSingleFile]);

  const quotaStatus = computeBucketQuotaStatus(usedBytes, quota.maxBytes);

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 px-5 py-10">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-[0.18em] text-primary">Elanous · Enterprise Space</p>
        <h1 className="text-2xl font-semibold tracking-tight">기업 공용 버킷</h1>
        <p className="text-sm text-muted-foreground">조직 구성원이 공용 자료를 끌어 놓기로 올리고 용량을 확인합니다.</p>
      </header>

      {state === 'loading' && <p role="status" className="text-sm text-muted-foreground">버킷 정보를 불러오는 중…</p>}

      {state === 'paused' && <p role="status" className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">지금은 준비 중이에요.</p>}

      {state === 'offline' && (
        <section role="status" className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
          <h2 className="font-semibold text-foreground">버킷 서버에 연결되지 않았습니다</h2>
          <p className="mt-1">데몬 및 기업 공간 연결을 확인한 뒤 다시 시도하세요.</p>
        </section>
      )}

      {state === 'ready' && (
        <>
          <section aria-label="버킷 용량" className="space-y-2 rounded-xl border border-border bg-card p-5">
            <div className="flex items-center justify-between text-sm">
              <span className="font-medium">사용 용량</span>
              <span>
                {formatBucketBytes(usedBytes)} / {formatBucketBytes(quota.maxBytes)} ({quotaStatus.percent}%)
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="기업 공용 버킷 사용률"
              aria-valuenow={quotaStatus.percent}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-2.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                style={{ width: `${quotaStatus.percent}%` }}
                className={quotaStatus.level === 'ok' ? 'h-full bg-primary' : 'h-full bg-destructive'}
              />
            </div>
            {quotaStatus.alertMessage && (
              <div role="alert" data-alert-level={quotaStatus.level} className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
                {quotaStatus.alertMessage}
              </div>
            )}
          </section>

          <section aria-label="파일 업로드">
            <div
              data-testid="bucket-dropzone"
              data-dragging={dragging ? 'true' : 'false'}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              className="flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-border bg-card/50 p-8 text-center"
            >
              <p className="text-sm font-medium">파일을 여기에 끌어 놓거나 직접 선택하세요</p>
              <p className="text-xs text-muted-foreground">
                단일 파일 최대 {formatBucketBytes(quota.maxFileBytes)} · 최대 {quota.maxFiles}개
              </p>
              <label className="cursor-pointer rounded-lg border border-border bg-card px-4 py-2 text-sm font-medium hover:bg-muted">
                <span>{uploading ? '업로드 중…' : '파일 선택'}</span>
                <input
                  type="file"
                  aria-label="버킷 파일 선택"
                  className="sr-only"
                  disabled={uploading}
                  onChange={handleFileChange}
                />
              </label>
            </div>
            {statusMessage && <p role="status" className="mt-2 text-sm text-primary">{statusMessage}</p>}
            {errorMessage && <p role="alert" className="mt-2 text-sm text-destructive">{errorMessage}</p>}
          </section>

          <section aria-label="버킷 파일 목록" className="space-y-3">
            <h2 className="text-base font-semibold">공용 파일 ({files.length})</h2>
            {files.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                아직 업로드된 공용 파일이 없습니다.
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border bg-card">
                {files.map((file) => (
                  <li key={file.key} className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{file.key}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatBucketBytes(file.sizeBytes)} · 올린 사람 {file.uploadedBy}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs text-muted-foreground">{file.contentType}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}
