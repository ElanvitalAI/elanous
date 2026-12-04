// SI-POD-STAGES-SPLIT (0.4.12 P1): mechanical split of Pod image observation and digest checks
// from self-implement-pod.ts.
export {
  podImageDigestGate,
  requestedImageDigest,
  verifyPodImageDigest,
  type PodImageDigestVerdict,
} from '../pod-image-digest-check.js';

export type PodKubectl = (args: readonly string[], input?: string) => { status: number | null; stdout: string; stderr: string };

export type PodImageObservation = {
  podName: string | null;
  podUid: string | null;
  podCreatedAt: string | null;
  imageID: string | null;
  digest: string | null;
  digestUnavailable: string | null;
};

/** Read the newest Pod owned by this Job. A stale replacement must never be named as the final Pod. */
export function readJobPodImage(kubectl: PodKubectl, namespace: string, job: string, jobUid?: string): PodImageObservation {
  const unavailable = (reason: string, podName: string | null = null, imageID: string | null = null,
    podUid: string | null = null, podCreatedAt: string | null = null): PodImageObservation =>
    ({ podName, podUid, podCreatedAt, imageID, digest: null, digestUnavailable: reason });
  let result: ReturnType<PodKubectl>;
  try { result = kubectl(['-n', namespace, 'get', 'pods', '-l', `job-name=${job}`, '-o', 'json', '--request-timeout=5s']); }
  catch { return unavailable('pod-status-threw'); }
  if (result.status !== 0) return unavailable(`pod-status-rc-${result.status ?? 'null'}`);
  let rows: unknown;
  try { rows = (JSON.parse(result.stdout) as { items?: unknown }).items; }
  catch { return unavailable('pod-status-invalid-json'); }
  if (!Array.isArray(rows)) return unavailable('pod-status-invalid-items');
  const owned = rows.filter((row): row is {
    metadata: { name: string; uid?: string; creationTimestamp?: string; ownerReferences: Array<{ kind: string; name: string; uid?: string }> };
    status?: { containerStatuses?: Array<{ name?: string; imageID?: string }> };
  } => {
    if (!row || typeof row !== 'object') return false;
    const meta = (row as { metadata?: unknown }).metadata;
    if (!meta || typeof meta !== 'object') return false;
    const m = meta as { name?: unknown; ownerReferences?: unknown };
    if (typeof m.name !== 'string' || !Array.isArray(m.ownerReferences)) return false;
    return m.ownerReferences.some((owner: unknown) => !!owner && typeof owner === 'object'
      && (owner as { kind?: unknown }).kind === 'Job' && (owner as { name?: unknown }).name === job
      && (!jobUid || (owner as { uid?: unknown }).uid === jobUid));
  }).sort((a, b) => {
    const at = Date.parse(a.metadata.creationTimestamp ?? '') || 0;
    const bt = Date.parse(b.metadata.creationTimestamp ?? '') || 0;
    return bt - at || b.metadata.name.localeCompare(a.metadata.name);
  });
  const pod = owned[0];
  if (!pod) return unavailable(rows.length ? 'no-job-owned-pod' : 'pod-not-created');
  const podUid = typeof pod.metadata.uid === 'string' ? pod.metadata.uid : null;
  const podCreatedAt = typeof pod.metadata.creationTimestamp === 'string' ? pod.metadata.creationTimestamp : null;
  const child = pod.status?.containerStatuses?.find((entry) => entry.name === 'child');
  if (!child) return unavailable('child-container-not-started', pod.metadata.name, null, podUid, podCreatedAt);
  const imageID = typeof child.imageID === 'string' ? child.imageID : null;
  if (!imageID?.trim()) return unavailable('image-id-missing', pod.metadata.name, imageID, podUid, podCreatedAt);
  const digest = /(?:^|[@/])(sha256:[0-9a-f]{64})$/iu.exec(imageID.trim())?.[1]?.toLowerCase() ?? null;
  return { podName: pod.metadata.name, podUid, podCreatedAt, imageID, digest, digestUnavailable: digest ? null : 'nonstandard-image-id' };
}
