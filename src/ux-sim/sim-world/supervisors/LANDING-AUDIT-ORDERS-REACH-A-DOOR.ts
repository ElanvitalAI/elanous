import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landRepairLaneLever, liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { readAudits, prBranchAt, runAudit } from '../../../kit/landing-audit/live.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDING-AUDIT-ORDERS-REACH-A-DOOR',
  title: 'Landing audit orders reach repair-wake.json and land-repair-lane; failed acts never show done',
  async run({ universeRoot: root }) {
    const nowMs = Date.parse('2026-12-22T09:00:00Z');
    const iso = (minAgo: number) => new Date(nowMs - minAgo * 60_000).toISOString();
    const headA = 'a'.repeat(40);
    const headB = 'b'.repeat(40);
    const headC = 'c'.repeat(40);

    // Seed live receivers so audit doesn't skip them
    for (const [agent, file] of [['run-doctor', 'last-tick.json'], ['gate-desk', 'last-tick.json'], ['train-manager', 'train-supervision.json']] as const) {
      const dir = join(root, 'loop-agents', agent);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, file), '{}');
      utimesSync(join(dir, file), new Date(nowMs), new Date(nowMs));
    }

    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), [
      JSON.stringify({ at: iso(20), event: 'decision', action: 'refuse', cls: 'ratchet-preflight', pr: 501, head: headA, why: 'ratchet=1' }),
      JSON.stringify({ at: iso(15), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 502, head: headB, why: 'stale head' }),
    ].join('\n') + '\n');
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), [
      JSON.stringify({ at: iso(10), event: 'train.parked', pr: 503, head: headC, why: 'needs-merge' }),
    ].join('\n') + '\n');

    const spawned: string[][] = [];
    const runner = (argv: readonly string[]) => {
      spawned.push([...argv]);
      return { rc: null, out: 'simulated timeout' };
    };

    // Audit 1: repair-one queues into repair-wake.json without spawning `land repair one`; stale-head fails with rc=null -> 처방 못 함
    const a1 = runAudit({ stateRoot: root, nowMs, run: runner, branchOf: () => null });
    if ('reason' in a1) return simWorldFailure(a1.reason, `a1 failed: ${a1.reason}`);

    if (spawned.some(c => c[0] === 'land' && c[1] === 'repair'))
      return { ok: false, reason: 'repair-one spawned land repair one instead of repair-wake.json', diff: JSON.stringify(spawned) };

    const wake1 = readRepairWake(root)?.prs ?? [];
    if (!wake1.some(w => w.pr === 501 && w.head === headA))
      return { ok: false, reason: 'repair-one did not write PR #501 to repair-wake.json', diff: JSON.stringify(wake1) };

    const r1 = a1.acts.find(a => a.act === 'repair-one' && a.pr === 501);
    if (r1?.rc !== 0 || r1.result !== 'done')
      return { ok: false, reason: 'repair-one act did not record done', diff: JSON.stringify(r1) };

    const f1 = a1.acts.find(a => a.act === 'pregate-head' && a.pr === 502);
    if (!f1 || f1.rc !== null || f1.result !== '처방 못 함')
      return { ok: false, reason: 'failed act (rc=null) showed done or wrong result', diff: JSON.stringify(f1) };

    // Audit 2 (restart/second tick): repair-wake.json is not duplicated; pregate-head retries and fails again (2nd time)
    const a2 = runAudit({ stateRoot: root, nowMs: nowMs + 60_000, run: runner, branchOf: () => null });
    if ('reason' in a2) return simWorldFailure(a2.reason, `a2 failed: ${a2.reason}`);
    const wake2 = readRepairWake(root)?.prs ?? [];
    if (wake2.filter(w => w.pr === 501).length !== 1)
      return { ok: false, reason: 'second audit duplicated PR #501 in repair-wake.json', diff: JSON.stringify(wake2) };

    // Audit 3: pregate-head fails 3rd consecutive time -> human-readable one-liner escalated
    const a3 = runAudit({ stateRoot: root, nowMs: nowMs + 120_000, run: runner, branchOf: () => null });
    if ('reason' in a3) return simWorldFailure(a3.reason, `a3 failed: ${a3.reason}`);
    const doorAlert = a3.notices?.find(n => n.why.includes('pregate-head') && n.why.includes('3번 연속'));
    if (!doorAlert)
      return { ok: false, reason: '3 consecutive door failures did not escalate human line', diff: JSON.stringify({ notices: a3.notices, escalate: a3.escalate }) };

    if (readAudits(root).length !== 3)
      return { ok: false, reason: 'expected 3 audit rows', diff: String(readAudits(root).length) };

    // TRAIN-MANAGER land-repair-lane lever reads decision/refuse and train.parked (not only refused)
    const leverRes = landRepairLaneLever(liveLandRepairPorts(root))(
      { id: 'rx-test', kpi: 'land_queue_jam', target: 'TRAIN-MANAGER', why: 'jam' } as never,
      new Date(nowMs + 180_000),
    );
    if (!leverRes.ok || !leverRes.why.includes('#503'))
      return { ok: false, reason: 'land-repair-lane missed decision/refuse or train.parked', diff: JSON.stringify(leverRes) };
    const wake3 = readRepairWake(root)?.prs ?? [];
    if (!wake3.some(w => w.pr === 503 && w.head === headC))
      return { ok: false, reason: 'land-repair-lane did not write train PR #503 to repair-wake.json', diff: JSON.stringify(wake3) };

    // prBranchAt (main commit f91b76f159 replaced remoteBranchOf) resolves the PR's named branch when two branches share a commit
    const gitTmp = mkdtempSync(join(root, 'git-archive-'));
    try {
      const bare = join(gitTmp, 'origin.git');
      const work = join(gitTmp, 'work');
      execFileSync('git', ['init', '--bare', bare], { stdio: 'ignore' });
      execFileSync('git', ['clone', bare, work], { stdio: 'ignore' });
      execFileSync('git', ['-C', work, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
      execFileSync('git', ['-C', work, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
      writeFileSync(join(work, 'f.txt'), '1\n');
      execFileSync('git', ['-C', work, 'add', 'f.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', work, 'commit', '-m', 'init'], { stdio: 'ignore' });
      const sha = execFileSync('git', ['-C', work, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      execFileSync('git', ['-C', work, 'push', 'origin', `HEAD:refs/heads/archive/old-copy`, `HEAD:refs/heads/OP/real-branch`, `HEAD:refs/pull/504/head`], { stdio: 'ignore' });
      const resolved = prBranchAt(work, [504], 10_000, pr => (pr === 504 ? 'OP/real-branch' : null))(504, sha);
      if (!('branch' in resolved) || resolved.branch !== 'OP/real-branch')
        return simWorldFailure(JSON.stringify(resolved), `prBranchAt picked ${JSON.stringify(resolved)} instead of OP/real-branch`);
    } finally {
      rmSync(gitTmp, { recursive: true, force: true });
    }

    return { ok: true };
  },
}];
