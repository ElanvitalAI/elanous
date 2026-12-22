import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { redactSecretText } from '../../debug/secret-redaction.js';
import type { WorkerRow, WorkerWatchEvent } from '../worker-registry/types.js';
import type { CapsuleDetail } from './desktop-capsule-detail-contract.js';

/** In-flight workspace producers can supply the observed layer without changing placement. */
export type CapsuleDetailSource = (id: string, limit: number) => {
  worker: WorkerRow | undefined; events: readonly WorkerWatchEvent[]; workspaceLayer?: string | null;
};
const layers = new Set(['L0', 'L1', 'L2a', 'L2b', 'L3']);
function policy() {
  const raw = parse(readFileSync(new URL('../../../graphs/policies/desktop-capsule-detail.yaml', import.meta.url), 'utf8'));
  const clamp = (n: unknown, max: number) => typeof n === 'number' && Number.isFinite(n) ? Math.max(1, Math.min(max, Math.floor(n))) : 1;
  return { maxReceipts: clamp(raw?.maxReceipts, 100), previewChars: clamp(raw?.previewChars, 4000) };
}

export function handleCapsuleDetail(req: Request, authorized: boolean, source?: CapsuleDetailSource): Response {
  if (!authorized) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  const id = new URL(req.url).searchParams.get('id');
  if (!id?.trim()) return Response.json({ error: 'capsule-id-required' }, { status: 400 });
  if (!source) return Response.json({ error: 'capsule-source-unavailable' }, { status: 503 });
  try {
    const limits = policy();
    const { worker, events, workspaceLayer } = source(id, limits.maxReceipts);
    const layer = workspaceLayer ?? worker?.isolation;
    const body: CapsuleDetail = {
      status: worker ? 'present' : 'gone',
      layer: layer && layers.has(layer) ? layer : null,
      isolation: worker?.isolation ? redactSecretText(worker.isolation) : null,
      receipts: events.filter(e => e.workerId === id).slice(0, limits.maxReceipts).map(e => ({
        seq: e.seq, at: e.at, kind: e.type,
        // Mask BEFORE shortening: truncating a credential first can defeat pattern recognition.
        preview: redactSecretText(e.detail ?? '').slice(0, limits.previewChars),
      })),
    };
    return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return Response.json({ error: 'capsule-source-unavailable' }, { status: 503 }); }
}
