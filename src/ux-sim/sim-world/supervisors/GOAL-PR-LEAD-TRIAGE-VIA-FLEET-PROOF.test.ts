import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { triageCountOnce, triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { parseFleetTriagePolicy, type FleetFacts } from '../../../kit/pr-aging/fleet-triage.js';
import { leadAssignments } from '../../../kit/pr-aging/lead-fleet.js';
import { verdicts, type Park } from '../../../kit/pr-aging/lead-verdict.js';
import { loadFleetConductorPolicy, nodeExecution, nodePlace, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';

test('20 parked heads → capacity-bounded goals → native harvest → protected actions → measured exits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-lead-'));
  try {
    const now = new Date();
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const queue = join(root, 'land-graph', 'train', 'hq-lane.queue');
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    const capacity = (room: number) => writeFileSync(join(dir, 'candidates.json'),
      JSON.stringify({ at: now.toISOString(), capacity: { room, queued: 0 } }));
    const policy = livePrTriagePolicy()!;
    const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const prs: PrInfo[] = Array.from({ length: 20 }, (_, i) => ({
      number: i + 1, head: (i + 1).toString(16).padStart(40, 'a'), base: 'main', state: 'OPEN',
      draft: false, headRef: fleet.agentBranchPrefixes[0] + String(i), author: fleet.agentAuthors[0]!,
      title: 'Change ' + i, files: ['src/change' + i + '.ts'],
    }));
    const deps = { stateRoot: root, now: () => now, listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, +now - 24 * 3600_000])) };
    const src = { board: [], seatRoot: root, cellOf: () => null, reviewFail: () => false, reviewMust: () => null };
    const train = join(root, 'land-graph', 'train.jsonl');
    writeFileSync(train, prs.map(p => JSON.stringify({ event: 'train.parked', pr: p.number, head: p.head,
      why: ['conflict', 'repair failed 3x', 'pretsc-red', 'review FAIL'][p.number % 4] })).join('\n'));
    writeFileSync(queue, prs.map(p => p.number + '|parked: conflict').join('\n'));
    const cells = new Set<string>(), closed = new Set<number>(), jobs: string[] = [];
    const facts = new Map<number, FleetFacts>();
    const run = () => triageRunOnce(deps, policy, now, { force: true, enabled: true, started: Date.now() },
      () => ({ ready: () => ({ ok: false }), alive: () => false, close: n => { closed.add(n); return { ok: true }; },
        incidents: rows => ({ opened: [], open: rows.length }) }),
      { board: [], queue, facts, decide: () => 'keep', leadBoard: { has: id => cells.has(id), add: c => { cells.add(c.id); } },
        jobPorts: { door: argv => {
          jobs.push(argv[1]!);
          if (argv[1] === 'submit') {
            expect(argv).toContain('head=' + 'c'.repeat(40));
            expect(argv).toContain('pregate-light');
            const pr = String(argv.find(arg => arg.startsWith('pr='))?.slice(3));
            expect(['5', '9', '13', '17']).toContain(pr);
            return { ok: true, stdout: JSON.stringify({ key: 'fixture-gate-' + pr, kind: 'pregate-light', status: 'queued', params: { pr, head: 'c'.repeat(40) } }) };
          }
          const pr = Number(argv[argv[1] === 'repair' ? 3 : 2]);
          const target = prs.find(p => p.number === pr)!;
          expect(target.head).toBe(argv[argv.indexOf('--head') + 1]!);
          const newHead = argv[1] === 'smart-merge' ? 'c'.repeat(40) : 'd'.repeat(40);
          target.head = newHead;
          return { ok: true, stdout: JSON.stringify({ pr, head: argv[argv.indexOf('--head') + 1], newHead, result: argv[1] === 'smart-merge' ? 'merged' : 'repaired' }) };
        } } }, src);
    const count = await triageCountOnce(deps, policy, src);
    expect(count.kpi.breaches).toEqual([]);
    expect(count.outcome).toBe('due');
    writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: new Date(0), capacity: { room: 10, queued: 0 } }));
    expect((await run()).r.ledger[0]?.lead?.wait).toBe('No fresh conductor capacity');
    capacity(0);
    await run();
    const goals = () => Object.values(readLedger({ dir }).goals);
    expect(goals()).toHaveLength(0);
    capacity(2);
    expect((await run()).inventory?.open_pr_inventory).toBe(20);
    await run();
    expect(goals()).toHaveLength(2);
    capacity(4);
    await run();
    expect(goals()).toHaveLength(4);
    expect(new Set(goals().flatMap(g => g.triage!.map(p => p.pr))).size).toBe(20);
    const replies = new Map<string, string>();
    const hosts = prs.map(p => 'worker-' + p.number);
    const ports = {
      hosts: () => hosts, missionAvailable: () => ({ door: 'native', why: 'fixture' }),
      launchMission: (_: string, id: string, prompt: string) => {
        expect(prompt).not.toContain('CHILD_RESULT');
        expect(prompt).not.toContain('## CONTRACT');
        const batch = JSON.parse(prompt.split('\n').find(s => s.startsWith('[{'))!) as Park[];
        replies.set(id, JSON.stringify(batch.map(({ pr, head }) => ({ pr, head, reason: 'checked exact patch',
          action: ['close', 'rebase-merge', 'repair', 're-implement'][pr % 4] }))));
        return { ok: true, id };
      },
      readMission: (_: string, id: string) => ({ status: 'done', summary: replies.get(id) }),
    } as unknown as ConductorPorts;
    const d = { dir, now, ports, policy: loadFleetConductorPolicy(), runId: 'lead' };
    nodeExecution(d);
    nodePlace(d);
    expect(replies.size).toBe(4);
    nodeHarvest(d);
    expect(goals().every(g => g.status === 'done')).toBe(true);
    // One new head invalidates its verdict. Only unqueued absorbed heads may close.
    prs[0] = { ...prs[0]!, head: 'b'.repeat(40) };
    writeFileSync(queue, '20|parked: conflict');
    for (const p of prs.filter(p => p.number % 4 === 0)) facts.set(p.number, { pr: p.number, head: p.head,
      inMain: true, patchIdInMain: false, conflict: false, mergeBase: '', nfiles: 1, patchId: '' });
    const result = await run();
    expect(closed).toEqual(new Set([4, 8, 12, 16]));
    expect(result.inventory?.open_pr_inventory).toBe(16);
    expect(cells.size).toBe(5);
    expect(result.r.ledger.filter(row => row.state === 'recarded')).toHaveLength(5);
    for (const p of prs) if (closed.has(p.number)) p.state = 'CLOSED';
    for (let tick = 0; tick < 3; tick++) expect((await run()).inventory?.open_pr_inventory).toBe(16);
    expect(jobs.filter(j => j === 'smart-merge')).toHaveLength(4);
    expect(jobs.filter(j => j === 'submit')).toHaveLength(4);
    expect(jobs.filter(j => j === 'repair')).toHaveLength(5);
    expect(result.r.ledger.find(r => r.pr === 1)?.lead).toBeUndefined();
    expect(result.r.ledger.find(r => r.pr === 4)?.lead?.verdict?.reason).toBe('checked exact patch');
    const batch = goals()[0]!.triage!;
    expect(verdicts('[]', batch)).toBeNull();
    expect(verdicts(JSON.stringify(batch.map(() => goals()[0]!.verdicts![0])), batch)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('while other goals wait, a few PR goals stand in their line; the line never fills with them', () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-lead-line-'));
  try {
    const now = new Date(), dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const reading = (queued: number) => writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: now.toISOString(), capacity: { room: 0, queued } }));
    const parked: Park[] = Array.from({ length: 60 }, (_, i) => ({ pr: i + 1, head: (i + 1).toString(16).padStart(40, 'a'), cause: 'review fail' }));
    const sent = () => Object.values(readLedger({ dir }).goals).filter(g => g.triage).length;
    reading(0);
    expect(leadAssignments(root, parked, now).get(1)?.wait).toBe('No fleet room');
    expect(sent()).toBe(0);
    reading(2_103);
    expect(leadAssignments(root, parked, now).get(1)?.goal).toContain('TRIAGE-');
    const first = sent();
    expect(first).toBeGreaterThan(0); // 출처: #59940 at least one stands in the line
    expect(first).toBeLessThan(12); // 출처: #59940 six goals at the policy default, far from the twelve that all 60 PRs would make
    expect(leadAssignments(root, parked, now).get(60)?.wait).toBe('No fleet room');
    expect(sent()).toBe(first);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
