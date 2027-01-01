import { commandNeedsFinger } from '../../graph-runner/needs-finger.js';
import { fingerGap, gapWords } from './finger-of-request.js';
import { basename, join } from 'node:path';
import { lstat } from 'node:fs/promises';
import { requestEls } from '../../els/client.js';
import { elsSocketPath } from '../../els/protocol.js';
import { projectMissionWorkbench, type MissionWorkbenchListing } from '../../els/mission-workbench.js';
import type { WorkerRegistrySnapshot } from '../worker-registry/types.js';
import { approvalCardDir, FileApprovalCardStore } from '../../hitl/store.js';

export async function handleMissionWorkbench(req: Request, stateRoot: string, workerSnapshot?: () => WorkerRegistrySnapshot): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed.' }, { status: 405 });
  }
  try {
    const listed = await requestEls(elsSocketPath(stateRoot), { op: 'ls' });
    if (listed.exitCode !== 0) throw new Error('Could not list missions');
    const listing = JSON.parse(listed.message) as MissionWorkbenchListing;
    const missions = projectMissionWorkbench(listing);
    if (req.method === 'GET') {
      const query = new URL(req.url).searchParams;
      if (!query.has('pane')) {
        const workers = workerSnapshot?.().workers ?? [];
        return Response.json({ missions: missions.map(mission => ({
          ...mission, workerKind: workers.find(worker => worker.paneId === mission.pane)?.kind,
        })) }, { headers: { 'cache-control': 'no-store' } });
      }
      const mission = missions.find(row => row.pane === query.get('pane') && String(row.startedAt) === query.get('startedAt'));
      if (!mission) return Response.json({ error: 'Mission is no longer available.' }, { status: 404 });
      const artifact = query.get('artifact');
      if (artifact !== null) {
        if (!mission.artifacts?.includes(artifact) || basename(artifact) !== artifact || !/\.(md|cast|mp4)$/.test(artifact)) {
          return Response.json({ error: 'Artifact is unavailable.' }, { status: 404 });
        }
        const directory = artifact.endsWith('.md') ? ['artifacts', 'side-shell'] : ['artifacts'];
        const path = join(stateRoot, ...directory, artifact);
        if (!(await lstat(path)).isFile()) return Response.json({ error: 'Artifact is unavailable.' }, { status: 404 });
        return new Response(Bun.file(path), { headers: {
          'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'cache-control': 'no-store',
        } });
      }
      const screen = await requestEls(elsSocketPath(stateRoot), { op: 'read', pane: mission.pane, ansi: true });
      if (screen.exitCode !== 0) return Response.json({ error: 'Mission terminal is unavailable.' }, { status: 503 });
      return Response.json({ screen: screen.message }, { headers: { 'cache-control': 'no-store' } });
    }

    const input = await req.json().catch(() => null);
    if (!input || typeof input.pane !== 'string' || typeof input.approvalId !== 'string'
      || typeof input.approved !== 'boolean') {
      return Response.json({ error: 'Invalid approval response.' }, { status: 400 });
    }
    const mission = missions.find(row => row.pane === input.pane);
    if (!mission?.approvals.some(card => card.id === input.approvalId)) {
      return Response.json({ error: 'This mission approval is no longer waiting.' }, { status: 409 });
    }
    const cards = new FileApprovalCardStore(approvalCardDir(stateRoot));
    const command = cards.card(input.approvalId)?.title ?? '';
    const { gap } = input.approved && commandNeedsFinger(command) ? fingerGap(req, input, { kind: 'mission', id: input.approvalId, answer: 'approve', text: command }) : { gap: null };
    if (gap) { const words = gapWords(gap); return Response.json({ ...words, error: words.message }, { status: 403 }); }
    const result = cards.answer({
      approvalId: input.approvalId, approved: input.approved, surface: 'desktop', by: 'desktop:bearer-match',
    });
    return result.accepted ? Response.json({ ok: true })
      : Response.json({ error: 'This approval could not be answered.', reason: result.reason }, { status: 409 });
  } catch {
    return Response.json({ error: 'Mission workbench is unavailable.' }, { status: 503 });
  }
}
