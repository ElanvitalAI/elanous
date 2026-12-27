import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageInputs } from '../../../cli/land-graph-cli.js';
import { applyTriageWithSmartMerge, livePrTriagePolicy, triageRows } from '../../../kit/pr-aging/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-19T12:00:00Z');
const snapshot = 'drafts.json';
interface Draft { info: PrInfo; must: string | null; pushed: number; done: boolean; conflict: boolean; green: boolean }

export function seedDrafts(root: string) {
  const policy = livePrTriagePolicy()!;
  const h = policy.harvest!;
  const drafts: Draft[] = [1, 2, 3, 4, 5, 6].map(number => {
    const done = number <= 3;
    const conflict = number === 4 || number === 5;
    return {
      info: {
        number, author: '', state: 'OPEN', draft: true, title: `Change ${number}`, base: policy.readyBase,
        head: number.toString().repeat(40), headRef: h.agentBranchPrefixes[0] + String(number),
        labels: [h.agentKeepLabels[0]!], body: number === 1 ? '[hold] owner decision pending' : '',
        files: [number === 5 ? 'src/change.ts' : 'src/change.test.ts'],
      },
      must: number === 2 ? 'unresolved finding' : null,
      pushed: now.getTime() - (done ? h.abandonedHours : h.idleHours) * 3_600_000,
      done, conflict, green: number >= 5,
    };
  });
  writeFileSync(join(root, snapshot), JSON.stringify(drafts));
}

// Reconstruct the CLI snapshot and decisions from disk in each process. Only external effects are recorded.
export async function replayDrafts(root: string) {
  const drafts: Draft[] = JSON.parse(readFileSync(join(root, snapshot), 'utf8'));
  const policy = livePrTriagePolicy()!;
  const byHead = new Map(drafts.map(d => [d.info.head, d]));
  const { inputs } = await triageInputs({
    stateRoot: root, listPrs: async () => drafts.map(d => d.info),
    headTimes: () => new Map(drafts.map(d => [d.info.head, d.pushed])),
  }, {
    seatRoot: root,
    cellOf: p => byHead.get(p.head)!.done ? { id: `DONE-${p.number}`, status: policy.closeCellStatuses[0]! } : null,
    reviewMust: p => byHead.get(p.head)!.must,
  }, p => ({
    olderReceipt: false, green: byHead.get(p.head)!.green ? policy.greenStatuses[0]! : null,
    redSteps: byHead.get(p.head)!.conflict ? [policy.incidentSignals.pregateRedStages[0]!] : [],
  }));
  const rows = triageRows(inputs, policy, now.getTime());
  const calls: string[] = [];
  const record = (action: string) => (pr: number) => { calls.push(`${action} ${pr}`); return { ok: true }; };
  const result = await applyTriageWithSmartMerge(rows, policy, {
    ready: record('ready'), close: record('close'), launchPregate: record('pregate'),
    alive: () => false, incidents: () => null,
    smartMergeRefresh: row => { record('refresh')(row.pr); return { result: 'up-to-date' }; },
  }, {}, now);
  return {
    classes: rows.map(r => r.cls),
    reasons: [rows[0]?.why.includes('hold marker'), rows[1]?.why.includes('unresolved finding')],
    calls, refreshed: result.acts.filter(a => a.state === 'refreshed').map(a => a.pr),
    jobs: Object.keys(result.jobs),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PR-TRIAGE-HARVEST-FU-PROOF',
  title: 'Held abandoned drafts stay kept and up-to-date conflicts cannot bypass harvest eligibility',
  async run(ctx) {
    seedDrafts(ctx.universeRoot);
    const got = await replayDrafts(ctx.universeRoot);
    const module = new URL(import.meta.url);
    const child = Bun.spawnSync([process.execPath, '-e',
      `import { replayDrafts } from ${JSON.stringify(module.href)}; console.log(JSON.stringify(await replayDrafts(process.argv[1])))`, ctx.universeRoot]);
    const fresh = child.exitCode === 0 && child.stderr.toString() === ''
      ? JSON.parse(child.stdout.toString())
      : { process: { exitCode: child.exitCode, stderr: child.stderr.toString() } };
    const want = {
      classes: ['keep', 'keep', 'candidate', 'incident', 'incident', 'ready'],
      reasons: [true, true], calls: ['ready 6', 'refresh 4', 'refresh 5'], refreshed: [4, 5], jobs: [],
    };
    ctx.recorder.event('triage.harvest.guards', got);
    ctx.recorder.event('triage.harvest.fresh-process', fresh);
    if (JSON.stringify(fresh) !== JSON.stringify(got)) {
      return { ok: false, reason: 'Fresh-process harvest replay differed', diff: JSON.stringify({ want: got, got: fresh }) };
    }
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true }
      : { ok: false, reason: 'Harvest decisions or effects changed', diff: JSON.stringify({ got, want }) };
  },
}];
