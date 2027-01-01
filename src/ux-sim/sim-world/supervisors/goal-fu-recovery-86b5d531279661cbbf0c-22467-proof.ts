import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-86B5D531279661CBBF0C-22467-PROOF',
  title: 'Deadline cancellation records active reply and status cause instead of unknown',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'deadline-cause');
    mkdirSync(dir, { recursive: true });
    const placedAt = '2026-12-31T08:18:01.357Z';
    const recentReplyAt = '2026-12-31T09:47:19.146Z';
    const staleReplyAt = '2026-12-31T08:19:00.000Z';
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, missionDeadlineMin: 90, noReplyMin: 40 } }; // source: graphs/policies/fleet-conductor.yaml
    const goals: Ledger['goals'] = {};
    const batches: Ledger['batches'] = {};
    const cases = [
      { id: 'CAUSE-ELSEWHERE-4938390DDA-2', batch: 'fc-202612310818-116634', host: 'minim5' },
      { id: 'WITH-REPLY', batch: 'batch-with-reply', host: 'host-reply' },
      { id: 'NEVER-STARTED', batch: 'batch-never-started', host: 'host-nothing' },
      { id: 'STALE-UNKNOWN', batch: 'batch-stale-unknown', host: 'host-stale' },
    ] as const;
    for (const c of cases) {
      goals[c.id] = { id: c.id, kind: 'implement', title: c.id, version: 'test', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', batch: c.batch, host: c.host, attempts: 0, at: placedAt, triedHosts: [] };
      batches[c.batch] = { id: c.batch, at: placedAt, host: c.host, executionPath: 'mission', state: 'placed', goals: [c.id], account: null };
    }
    const ports = {
      hosts: () => cases.map(c => c.host),
      readMission: (_host: string, batchId: string) => {
        if (batchId === 'fc-202612310818-116634') return { status: 'running', id: '9737646d-5c91-46c8-b5ea-8d168a1b191e', lastReplyAt: recentReplyAt };
        if (batchId === 'batch-with-reply') return { status: 'running', id: 'mission-reply', lastReplyAt: recentReplyAt, lastReply: 'running bun test on graph-nodes\nline2;extra' };
        if (batchId === 'batch-never-started') return { status: 'running', id: 'mission-nothing', nothing: true };
        return { status: 'running', id: 'mission-stale', lastReplyAt: staleReplyAt };
      },
      cancelMission: () => true,
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-31T09:48:02.000Z'), policy, runId: 'sim-22467', ports };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    nodeHarvest(d);

    const ledger = readLedger(d);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);

    const activeSummary = ledger.goals['CAUSE-ELSEWHERE-4938390DDA-2']?.summary ?? '';
    if (activeSummary.includes('cause=unknown') || !activeSummary.includes('cause=still-replying')) {
      return simWorldFailure(`active mission before deadline must not be cause=unknown: ${activeSummary}`);
    }
    const activeEvent = events.find(e => e.kind === 'mission-cancelled' && e.batch === 'fc-202612310818-116634');
    if (activeEvent?.cause !== 'still-replying') {
      return simWorldFailure(`mission-cancelled event missing still-replying cause: ${JSON.stringify(activeEvent)}`);
    }

    const replySummary = ledger.goals['WITH-REPLY']?.summary ?? '';
    if (!replySummary.includes('cause=still-replying (running bun test on graph-nodes line2 extra)')) {
      return simWorldFailure(`reply snippet missing or unsanitized in summary: ${replySummary}`);
    }

    const nothingSummary = ledger.goals['NEVER-STARTED']?.summary ?? '';
    if (!nothingSummary.includes('cause=never-started')) {
      return simWorldFailure(`never-started mission missing cause=never-started: ${nothingSummary}`);
    }

    const staleSummary = ledger.goals['STALE-UNKNOWN']?.summary ?? '';
    if (!staleSummary.includes('cause=unknown')) {
      return simWorldFailure(`stale mission without reply detail must remain cause=unknown: ${staleSummary}`);
    }

    ctx.recorder.event('deadline-cause.checked', { active: true, withReply: true, neverStarted: true, staleFallback: true });
    return { ok: true };
  },
}];
