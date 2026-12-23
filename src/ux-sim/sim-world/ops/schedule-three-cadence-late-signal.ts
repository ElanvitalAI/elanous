import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runStewardStage } from '../../../steward/triage.js';
import type { ScheduleRow } from '../../../domains/schedule-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCHEDULE-THREE-CADENCE-LATE-SIGNAL',
  title: 'Overdue interval schedules alert once',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    let current = new Date('2026-10-04T12:00:00Z');
    const entry = (id: string, last_run: string, enabled = 1): ScheduleRow => ({
      id, name: id, last_run, enabled, interval_ms: 600_000, cron: null, run_via: 'elanous',
      source: 'workflow-runtime', command: null, category: 'maintenance', domain: null,
      last_seen: null, note: null, managed_by: 'elanous', raw: null,
    });
    const rows = [entry('first', '2026-10-04T11:29:59Z'), entry('boundary', '2026-10-04T11:30:00Z'),
      entry('stopped', '2026-10-04T11:00:00Z', 0), entry('last', '2026-10-04T11:00:00Z')];
    const fetchFn = (async () => Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) as unknown as typeof fetch;
    const deps = { root, fetch: fetchFn, getSecret: async () => 'fake', now: () => current,
      launchSettings: { mode: 'live' as const }, scheduleInventory: () => [], daemonSchedules: () => rows };
    await runStewardStage('sync', deps);
    current = new Date('2026-10-05T12:00:00Z');
    // Keep the boundary fresh across the second day; the overdue starts remain unchanged.
    rows[1]!.last_run = '2026-10-05T11:30:00Z';
    await runStewardStage('sync', deps);
    const notices = readFileSync(join(root, 'seat-requests', 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { seat: string; text: string });
    ctx.recorder.event('notices', { notices });
    if (notices.length !== 2 || notices[0]?.seat !== 'OP' || notices[1]?.seat !== 'OP' ||
      !notices[0]?.text.includes('first (OP) late') || !notices[1]?.text.includes('last (OP) late'))
      return simWorldFailure(`unexpected notices: ${JSON.stringify(notices)}`, 'incorrect interval alerts');
    return { ok: true };
  },
}];
