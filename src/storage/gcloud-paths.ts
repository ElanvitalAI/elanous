import { join } from 'node:path';

const SYSTEM_GCLOUD_PATHS: readonly string[] = ['/opt/homebrew/bin/gcloud', '/usr/local/bin/gcloud', '/snap/bin/gcloud'];
let systemGcloudPaths: readonly string[] = SYSTEM_GCLOUD_PATHS;
/** 시험 전용 — 시스템 고정 경로를 바꾼다(`null` = 되돌림). 진짜 gcloud 가 깔린 맥에서 가짜 gcloud 시험이 진짜를 부르지 않게. */
export function _setSystemGcloudPathsForTesting(paths: readonly string[] | null): void {
  systemGcloudPaths = paths ?? SYSTEM_GCLOUD_PATHS;
}

export function gcloudSearchPaths(): string[] {
  return [...systemGcloudPaths, `${process.env.HOME}/google-cloud-sdk/bin/gcloud`,
    ...(process.env.PATH ?? '').split(':').filter(Boolean).map(dir => join(dir, 'gcloud'))];
}
