// PRE-PR-SELF-TRIAGE (GOAL-CONTRACT §4.2 · §7) — the live open-pr step `runSelfTriage` on replayed diffs.
// Core: #43204 · #43182 — the review edges they actually received (review-over-strict comments, mapped to catalogue keys) are
//       predicted from the diff alone and are in the goal contract before the PR opens · one receipt row per triage (ledger.row).
// Edge: an edge outside the contract is appended with a planned scene (and only once) · a security-4 core outside the contract
//       sends the work back · a goal without a contract is recorded as such.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { contractDocumentBlock, contractFromDocument, type GoalContract } from '../../../kit/goal-contract/index.js';
import { predictedOverlap, runSelfTriage } from '../../../kit/goal-contract/self-triage.js';
import type { SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/PRINCIPLES-DOOR', status: 'exists' } as const;
const authored = (goal: string, claim: string): GoalContract => ({
  contract: 'goal-contract@1', goal,
  core: [{ id: 'C1', claim, security4: 'none', proof }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Repeated request', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Submit a synthetic request', proof }],
});
// The real diffs (fixtures from `git diff <base> <head>` · every changed path ⊕ the added lines a policy pattern hits — the other
// added lines cannot change a prediction) and the review edges each PR actually got (#43204 r1..r7 · #43182 r1..r4 review-over-strict).
const FIXTURES = resolve(import.meta.dir, '../../worlds/fixtures/pre-pr-self-triage');
const realDiff = (pr: number): { diff: string; source: { base: string; head: string } } => {
  const f = JSON.parse(readFileSync(join(FIXTURES, `${pr}.json`), 'utf8')) as { source: { base: string; head: string }; files: Record<string, string[]> };
  return { source: f.source, diff: Object.entries(f.files).map(([path, lines]) => [`diff --git a/${path} b/${path}`, `+++ b/${path}`, ...lines.map((l) => `+${l}`)].join('\n')).join('\n') };
};
const replays = [
  { pr: 43204, goal: 'LAND-REPAIR-43204', claim: 'Fix watchdog tick pileups', actual: ['proc-lifecycle/sync-busy', 'proc-lifecycle/reaper', 'proc-lifecycle/windows'] },
  { pr: 43182, goal: 'MISSION-ACP-RELAY-BRAIN', claim: 'Run spot hands through the HQ ACP relay', actual: ['proc-lifecycle/setsid', 'proc-lifecycle/double-fork', 'proc-lifecycle/inherited-fd'] },
] as const;
const fail = (reason: string, diff: string) => ({ ok: false as const, reason, diff });
const rows = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRE-PR-SELF-TRIAGE',
  title: 'Self-triage predicts the real review edges of #43204 and #43182 and puts them in the contract before the PR',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'land-graph', 'receipts.jsonl');
    for (const r of replays) {
      const dir = join(ctx.universeRoot, `goal-${r.pr}`); mkdirSync(dir, { recursive: true });
      const goalFile = join(dir, 'GOAL.md');
      writeFileSync(goalFile, `# ${r.goal}\n\n${contractDocumentBlock(authored(r.goal, r.claim))}\n`);
      const { diff, source } = realDiff(r.pr);
      const t = await runSelfTriage({ cwd: dir, goalFile, ledgerPath, diff, pr: r.pr });
      const overlap = predictedOverlap(t.predicted, r.actual);
      const after = contractFromDocument(readFileSync(goalFile, 'utf8'));
      const listed = 'value' in after ? after.value.edges.map((e) => e.from_catalogue) : [];
      const missing = r.actual.filter((k) => !listed.includes(k));
      ctx.recorder.event('pre-pr-self-triage', { pr: r.pr, head: source.head, outcome: t.outcome, overlap, appended: t.newEdges.length, cores: t.newCore.map((f) => f.key), missing });
      if (overlap !== 1) return fail('overlap', `#${r.pr} predicted ${t.predicted.map((f) => f.key).join(', ')} vs actual ${r.actual.join(', ')}`);
      // a security-4 core the diff touches (#43182: line authorize) is reported too — the edges are appended either way
      if (missing.length || !['amend', 'implement'].includes(t.outcome) || !t.goalFileAmended) return fail('contract-before-pr', `#${r.pr} missing ${missing.join(', ')} · ${t.outcome}`);
    }
    const written = rows(ledgerPath);
    if (written.length !== 2 || written.some((row) => row.kind !== 'self-triage' || !['amend', 'implement'].includes(String(row.outcome)))) return fail('ledger-row', JSON.stringify(written));
    return { ok: true };
  },
}, {
  id: 'PRE-PR-SELF-TRIAGE-EDGE',
  title: 'Out-of-list edge appended once with a planned scene · a security-4 hit is post-land (never sent back) · no contract is recorded',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'land-graph', 'receipts.jsonl');
    const dir = join(ctx.universeRoot, 'goal-edge'); mkdirSync(dir, { recursive: true });
    const goalFile = join(dir, 'GOAL.md');
    writeFileSync(goalFile, `# EDGE\n\n${contractDocumentBlock(authored('EDGE-GOAL', 'Reap stale children'))}\n`);
    const diff = '+++ b/src/kit/reap/x.ts\n+  reaper.reap(pid);';
    const first = await runSelfTriage({ cwd: dir, goalFile, ledgerPath, diff });
    const amended = contractFromDocument(readFileSync(goalFile, 'utf8'));
    const planned = 'value' in amended ? amended.value.edges.filter((e) => e.proof.status === 'new') : [];
    if (first.outcome !== 'amend' || !planned.length || planned.some((e) => !/^supervisors\/EDGE-GOAL-EDGE-[A-Z0-9-]+$/.test(e.proof.ref))) return fail('append', JSON.stringify(planned));
    const second = await runSelfTriage({ cwd: dir, goalFile, ledgerPath, diff });
    if (second.outcome !== 'ready' || second.goalFileAmended) return fail('idempotent', JSON.stringify(second.newEdges));
    const core = await runSelfTriage({ cwd: dir, goalFile, ledgerPath, diff: 'diff --git a/src/kit/reap/x.ts b/src/kit/reap/x.ts\n+  db.run("DELETE FROM runs");' });
    // REVIEW-TRIAGE-AT-HAND-DOOR (대표 12-14 18:5x «보안은 사후»): a security-4 hit is named for the post-land window — never sent back.
    if (core.outcome === 'implement' || core.newCore.length || core.postLand[0]?.key !== 'security4/data-loss' || !core.section.includes('post-land security review')) return fail('security-post', JSON.stringify({ outcome: core.outcome, newCore: core.newCore, postLand: core.postLand }));
    const bare = join(dir, 'BARE.md'); writeFileSync(bare, '# no contract\n');
    const none = await runSelfTriage({ cwd: dir, goalFile: bare, ledgerPath, diff });
    if (none.outcome !== 'no-contract' || none.section.includes('Appended to the goal contract') || readFileSync(bare, 'utf8') !== '# no contract\n') return fail('no-contract', JSON.stringify(none));
    const written = rows(ledgerPath).map((row) => [row.outcome, row.contract]);
    if (JSON.stringify(written) !== JSON.stringify([['amend', 'present'], ['ready', 'present'], ['ready', 'present'], ['no-contract', 'absent']])) return fail('ledger-row', JSON.stringify(written));
    ctx.recorder.event('pre-pr-self-triage-edge', { appended: planned.length });
    return { ok: true };
  },
}];
