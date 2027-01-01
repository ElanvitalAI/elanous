// The HTTP list and store operate on a synthetic run tree; only the worker is a fake device.
import { chmodSync, existsSync, mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { debug } from '../../../debug/log.js';
import { createApprovalScanner } from '../../../nexus/api/graph-approvals-scan.js';
import { createApprovalStore } from '../../../nexus/api/graph-approvals-store.js';
import { handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPROVAL-WALK-FOLLOWUPS', title: 'Approval walks continue and cancel safely',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'approval-walk'), runs = join(root, 'graph-runs'), folder = join(root, 'field', 'event');
    mkdirSync(join(runs, 'good'), { recursive: true });
    mkdirSync(join(root, 'hidden', 'child'), { recursive: true });
    mkdirSync(join(folder, 'feed'), { recursive: true });
    writeFileSync(join(folder, 'feed', 'feed-draft.json'), JSON.stringify({ kind: 'feed-draft', version: 1, slides: [], caption: { hook: 'hello', body: '' } }));
    const graphId = 'good', nodeId = 'ask';
    const file = join(runs, graphId, 'waiting.json');
    writeFileSync(file, JSON.stringify({ graphId, runId: 'waiting', status: 'awaiting-approval', path: ['ask'], nodes: [], input: { folder }, pending: { nodeId, message: '{"kind":"feed-preview"}', since: '2026-12-25T00:00:00Z' } }));
    symlinkSync(join(root, 'hidden', 'child'), join(runs, 'bad'));
    chmodSync(join(root, 'hidden'), 0);
    try {
      const response = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals'), { root, configDir: root, authorize: () => true, federation: false });
      const body = await response.json() as { counting?: boolean; unreadable?: number; items: Array<{ runId: string; feed?: { caption?: { hook?: string } } }> };
      if (response.status !== 200 || body.counting || body.unreadable !== 1 || !body.items.some(item => item.runId === 'waiting')) return simWorldFailure(`C1: ${JSON.stringify(body)}`);
      if (body.items.find(item => item.runId === 'waiting')?.feed?.caption?.hook !== 'hello') return simWorldFailure(`E3: ${JSON.stringify(body)}`);
      const index = join(runs, '.list-index'); mkdirSync(index);
      const s = statSync(file);
      writeFileSync(join(index, 'good'), JSON.stringify({ payload: JSON.stringify({ rows: [{ file: 'waiting.json', ino: s.ino, size: s.size, mtime: s.mtimeMs, row: { status: 'running' } }] }) }));
      const scan = await createApprovalScanner(root).scan();
      if (scan.read !== 1 || scan.runs.map(r => r.runId).join(',') !== 'waiting') return simWorldFailure(`E2: ${JSON.stringify(scan)}`);
      const marker = join(root, 'worker-started'), worker = join(root, 'worker.ts');
      writeFileSync(worker, `import { writeFileSync } from 'node:fs'; import { parentPort } from 'node:worker_threads'; parentPort.on('message', () => writeFileSync(${JSON.stringify(marker)}, 'started'));`);
      const before = debug.events(1000).filter(e => e.event === 'worker-failed' || e.event === 'walk-failed' || e.event === 'walked').length;
      const store = createApprovalStore(root, { workerUrl: pathToFileURL(worker) });
      store.ask();
      // source: 내부 문서 `SIMKIT` — bound waiting for the fake worker to receive its first scan.
      const end = Date.now() + 10000;
      while (!existsSync(marker) && Date.now() < end) {
        // source: 내부 문서 `SIMKIT` — allow the worker and store timer to run before cancellation.
        await Bun.sleep(10);
      }
      if (!existsSync(marker)) { store.stop(); return simWorldFailure('E1: worker did not start'); }
      store.stop();
      // source: 내부 문서 `SIMKIT` — allow worker termination and any erroneous fallback to surface.
      await Bun.sleep(100);
      const after = debug.events(1000).filter(e => e.event === 'worker-failed' || e.event === 'walk-failed' || e.event === 'walked').length;
      if (after !== before) return simWorldFailure(`E1: logged walk or failure: ${after - before}`);
      ctx.recorder.event('approval-walk', { core: 'passed', edges: 'passed' });
      return { ok: true };
    } finally { chmodSync(join(root, 'hidden'), 0o700); }
  },
}];
