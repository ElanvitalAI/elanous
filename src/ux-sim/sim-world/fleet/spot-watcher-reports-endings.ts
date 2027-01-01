// Partial evidence: a failed handoff cannot be marked parked.
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { rig, git } from './spot-edge-conductor.js';
import { nodePull, readCheckpointState } from '../../../kit/fleet-conductor/graph-nodes.js';
import { acknowledgeRunReports, publishPendingRunReports, runReportOutbox, writeRunReport, type RunReport } from '../../../worker/run-report-outbox.js';
import type { SimWorldScenario } from '../types.js';
import { run } from './SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath, startCapsuleCheckpointer } from '../../../worker/spot-checkpoint.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-WATCHER-REPORTS-ENDINGS',
  title: 'A failed handoff never parks a server',
  async run(ctx) {
    const got = await run(join(ctx.universeRoot, 'failed-handoff'), { parks: 'now', tool: true });
    const want = { outcome: 'some-stay', why: 'Work has not been saved on HQ for every body', placed: [], waiting: [], stay: ['WORK-CELL'] };
    if (JSON.stringify(got.parked) !== JSON.stringify(want) || got.to.length !== 0)
      return { ok: false as const, reason: 'failed handoff must remain draining with a reason', diff: JSON.stringify(got) };
    const callbacks: Array<() => void> = [], calls: string[] = [];
    const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd())).capsule;
    const loop = startCapsuleCheckpointer({ policy, timers: { every: (_ms, fn) => { callbacks.push(fn); return () => {}; } },
      poll: async () => ({ action: 'terminate', time: '2026-12-27T00:00:30Z' }), emit: () => {},
      onNotice: () => { calls.push('stop'); },
      snapshot: () => { calls.push('snapshot'); return { ref: 'ref', head: 'head', line: 'saved' }; } });
    callbacks[1]!(); await Promise.resolve(); await Promise.resolve(); loop.stop();
    const evidence = endings(join(ctx.universeRoot, 'endings'), ctx.seed);
    if (evidence) return { ok: false as const, reason: evidence, diff: evidence };
    return calls.join(',') === 'stop,snapshot'
      ? { ok: true as const }
      : { ok: false as const, reason: 'reclaim must start stopping before checkpoint', diff: JSON.stringify(calls) };
  },
}];

// The cloud and transport are boundaries; checkpoint ingestion and the watcher are the real HQ node.
function endings(root: string, seed: number): string | undefined {
  const server = join(root, 'server'), repo = join(root, 'repo'), hq = join(root, 'hq');
  mkdirSync(repo, { recursive: true });
  const head = String(seed).repeat(40), goals = ['FIRST', 'SECOND'];
  const offline = writeRunReport(server, { endingId: 'offline/FIRST', source: 'run', phase: 'end', status: 'failed', checkpoint: head });
  const pending = join(runReportOutbox(server), `${offline.eventId}.json`);
  const failed = publishPendingRunReports(server, join(root, 'unreachable'));
  if (failed.failed !== 1 || !existsSync(pending)) return `offline: expected one retained report; observed ${JSON.stringify(failed)}, exists=${existsSync(pending)}`;
  execFileSync('git', ['init', '-q', repo]);
  const retry = publishPendingRunReports(server, repo);
  if (retry.published !== 1 || !existsSync(pending)) return `retry: expected published and retained until HQ ack; observed ${JSON.stringify(retry)}, exists=${existsSync(pending)}`;
  const published = JSON.parse(git(repo, ['show', '-s', '--format=%B', `refs/elanous-report/${offline.eventId}`])) as RunReport;
  let acknowledgements = 0, ended = false;
  const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd()));
  const r = rig(hq, goals[0]!, () => true, {
    goingAway: () => true,
    fetchCheckpoints: () => ({ ok: true, refs: goals.map(goal => ({ goal, head, base: null, reason: 'interruption-notice action=terminate time=2026-12-27T00:00:30Z' })), reports: [published] }),
    endedBodies: () => ended ? 'batch' : '',
    acknowledgeEndingReports: (_host, reports) => { acknowledgements += acknowledgeRunReports(server, reports).length; return true; },
  }, policy);
  const ledger = JSON.parse(readFileSync(join(hq, 'ledger.json'), 'utf8'));
  ledger.goals.SECOND = { ...ledger.goals.FIRST, id: 'SECOND' };
  for (const goal of goals) ledger.goals[goal] = { ...ledger.goals[goal], status: 'placed', host: 'spot', batch: 'batch' };
  ledger.batches.batch = { id: 'batch', host: 'spot', state: 'placed', ship: true, goals, at: '2026-12-27T00:00:00Z' };
  writeFileSync(join(hq, 'ledger.json'), JSON.stringify(ledger));
  nodePull(r.d(new Date('2026-12-27T00:00:00Z')), 'spot');
  ended = true; // The cloud reclaims the server at the deadline; neither body wrote an ending.
  nodePull(r.d(new Date('2026-12-27T00:00:30Z')), 'spot');
  nodePull(r.d(new Date('2026-12-27T00:05:00Z')), 'spot');
  const rows = readCheckpointState(r.d(new Date())).endings ?? [];
  for (const goal of goals) {
    const id = `batch/${goal}`, matches = rows.filter(row => row.endingId === id);
    if (matches.length !== 1 || matches[0]!.events.length !== 1 || matches[0]!.events[0]!.checkpoint !== head || matches[0]!.events[0]!.status !== 'failed')
      return `watcher: expected one failed ending ${id} with checkpoint ${head}; observed ${JSON.stringify(matches)}`;
  }
  const received = rows.filter(row => row.endingId === offline.endingId);
  if (received.length !== 1 || received[0]!.events.length !== 1 || received[0]!.events[0]!.checkpoint !== head || acknowledgements !== 1 || existsSync(pending))
    return `retry: expected one HQ ending ${offline.endingId} with checkpoint ${head} and acknowledged outbox; observed ${JSON.stringify(received)}, acknowledgements=${acknowledgements}, exists=${existsSync(pending)}`;
}
