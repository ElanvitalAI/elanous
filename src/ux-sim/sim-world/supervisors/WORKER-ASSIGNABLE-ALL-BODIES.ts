import { mkdtempSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileLeaseStore, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { assignWork, assignmentsNow, loadAssignPolicy } from '../../../worker/assign.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy, type RegistryFacts } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKER-ASSIGNABLE-ALL-BODIES',
  title: 'Idle subagents, missions, Elans and Codex harness children each lease one cell',
  async run(ctx) {
    const policy = loadAssignPolicy();
    const model = policy?.spawnBrains.find(b => b.family === 'codex')?.model;
    if (!policy || !model) return { ok: false, diff: 'Expected the shipped assignment policy and Codex spawn brain' };
    const now = Date.now();
    const host = hostname();
    const row = (id: string, facts: Partial<RegistryFacts>): RegistryFacts => ({
      id, kind: 'pane-agent', actualState: 'idle', updatedAt: new Date(now).toISOString(),
      host, owner: null, parent: null, capabilitiesJson: null, ...facts,
    });
    const registry = [
      row('occupied', { kind: 'inline-agent', capabilitiesJson: JSON.stringify({ cellId: 'OTHER' }) }),
      row('running', { kind: 'elan', actualState: 'working' }),
      row('parked', { kind: 'shell' }),
      row('sub', { kind: 'inline-agent' }),
      row('job', { paneId: 'mission-example' }),
      row('resident', { kind: 'elan' }),
      row('child', { capabilitiesJson: JSON.stringify({ fleet: { driver: 'child-harness' }, model }) }),
    ];
    const census = buildWorkerCensus({ hands: [], discovery: null, registry, now,
      policy: loadWorkerProfilePolicy(), census: loadCensusPolicy() });
    const dir = mkdtempSync(join(tmpdir(), 'worker-assign-'));
    try {
      const path = join(dir, 'leases.jsonl');
      const leases = fileLeaseStore(path);
      const silenceMin = writerLeaseSilenceMin();
      const delivered = new Map<string, string>();
      const issue = (id: string) => assignWork({
        target: { cell: { id, version: 'sim' } }, door: 'door', via: 'wake', owner: 'DSP',
      }, {
        policy, leases, silenceMin, census: () => census, now: () => now,
        backends: { wake(worker, target) {
          if (!('cell' in target)) throw new Error('Expected a board cell');
          delivered.set(target.cell.id, worker.id);
          return { ok: true, worker: worker.id };
        } },
      });
      const cells = ['A', 'B', 'C', 'D'];
      for (const cell of cells) await issue(cell);
      const held = await issue('A');
      const extra = await issue('E');
      const rows = assignmentsNow(fileLeaseStore(path).read(), now, silenceMin);
      ctx.recorder.event('worker.assignments', { rows, delivered: Object.fromEntries(delivered), held, extra });
      const expected = new Map([
        ['sub', 'subagent'], ['job', 'mission'], ['resident', 'elan'], ['child', 'harness-child'],
      ]);
      const valid = rows.length === cells.length && delivered.size === cells.length && cells.every(cell => {
        const lease = rows.find(r => r.cell === cell);
        const a = lease?.assignment;
        return a && a.worker === delivered.get(cell) && expected.get(a.worker) === census.assignable.find(w => w.id === a.worker)?.body
          && expected.delete(a.worker)
          && lease?.seat === a.worker.toUpperCase() && a.host === host && a.door === 'door'
          && a.brain === (a.worker === 'child' ? model : null);
      });
      if (!valid || held.ok || held.why !== 'lease-held' || extra.ok || extra.why !== 'no-worker') {
        return { ok: false, reason: 'Expected four distinct deliveries and leases, then lease-held and no-worker',
          diff: JSON.stringify({ delivered: Object.fromEntries(delivered), rows, held, extra }) };
      }
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
