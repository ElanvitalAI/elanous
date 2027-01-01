// Related decision evidence: the real conductor write node reads a test-universe decision ledger.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveDeps, loadFleetConductorPolicy, nodeWrite, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const proof: SimWorldScenario = {
  id: 'GOAL-CARRIES-ITS-DECISIONS-PROOF', title: 'A fleet goal carries its related decisions',
  async run(ctx) {
    try {
      const root = ctx.universeRoot, dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true }); mkdirSync(join(root, 'decisions'), { recursive: true });
      const at = '2026-12-22T00:00:00.000Z', cell = 'SIM-RELATED-CELL';
      const records = Array.from({ length: 8 }, (_, i) => {
        const id = `decision-${i + 1}`;
        const entry = { id, title: i === 6 ? `${cell} customer Sim Customer` : i === 7 ? `${cell} secret ghp_${'a1B2'.repeat(9)}` : `${cell} decision ${i + 1}`,
          category: 'scope', scqa: { s: 's', c: 'c' }, options: [{ key: 'yes', label: 'Yes', consequence: 'Keep it' }], recommendation: { skipped: true, reason: 'none' }, raisedBy: { agent: 'sim' }, status: 'open', history: [] };
        return [JSON.stringify({ type: 'raised', entry }), JSON.stringify({ type: 'decided', id, at, by: { kind: 'auto', agent: 'sim', delegation: 'sim' }, choice: 'yes' })].join('\n');
      });
      const fileEntry = { id: 'file-decision', title: 'Decision by shared file', category: 'scope', scqa: { s: 's', c: 'c' }, options: [{ key: 'yes', label: 'Yes', consequence: 'Keep it' }], recommendation: { skipped: true, reason: 'none' }, raisedBy: { agent: 'sim' }, status: 'open', history: [], refs: ['src/by-file.ts'] };
      records.push(JSON.stringify({ type: 'raised', entry: fileEntry }), JSON.stringify({ type: 'decided', id: 'file-decision', at, by: { kind: 'auto', agent: 'sim', delegation: 'sim' }, choice: 'yes' }));
      writeFileSync(join(root, 'decisions', 'decisions.jsonl'), records.join('\n') + '\n');
      const goal = (id: string) => ({ id, title: 'Implement the cell', done: 'It is done', version: '0.0.7', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'routed', at, attempts: 0, triedHosts: [], contract: simCellContract(id) });
      mkdirSync(join(dir, 'body-ends'), { recursive: true });
      writeFileSync(join(dir, 'body-ends', `${cell}.txt`), 'The focused check failed: expected a receipt.');
      writeFileSync(join(dir, 'body-ends', 'SIM-MISSION.txt'), 'Mission timed out before it could verify.');
      writeFileSync(join(dir, 'body-ends', 'SIM-BRAIN.txt'), 'Brain failed to start on the previous host.');
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [cell]: { ...goal(cell), files: ['src/shared.ts'], attempts: 1 }, 'SIM-NONE': goal('SIM-NONE'), 'SIM-BY-FILE': { ...goal('SIM-BY-FILE'), files: ['src/by-file.ts'] }, 'SIM-MISSION': { ...goal('SIM-MISSION'), attempts: 1 }, 'SIM-BRAIN': { ...goal('SIM-BRAIN'), attempts: 2 } }, batches: {}, pregates: {} }));
      // The actual HQ governor snapshot is the external boundary: the conductor reads it through its live port.
      const snapshot = snapshotPath(root, { slug: null, cwd: process.cwd() });
      mkdirSync(join(root, 'gh-governor'), { recursive: true });
      writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, fetchedAt: Date.parse(at), prs: [
        { number: 42, headRefOid: 'a'.repeat(40), files: [{ path: 'src/shared.ts' }] },
        { number: 91, headRefOid: 'b'.repeat(40), files: [{ path: 'other/file.ts' }] },
      ] }));
      const seatState = join(root, 'seat-state'), plans = join(seatState, 'OP', 'plans');
      mkdirSync(plans, { recursive: true });
      writeFileSync(join(plans, 'PLAN-0.0.7.md'), '---\nrelease: 2027-01-01 06:00 KST\nland_per_hour: 7\ngreen_per_hour: 8\nidle_max: 2\n---\n# PLAN-0.0.7 — This theme is not the release goal\n');
      writeSchedule('0.0.7', { cutAt: '2027-01-02T01:00:00.000Z', publishAt: '2027-01-02T03:00:00.000Z' }, 'sim', root);
      const base = loadFleetConductorPolicy();
      const policy = { ...base, write: { ...base.write, decisionsMax: 6 } };
      const livePorts = liveDeps({ input: { vars: { stateRoot: root, seatState } } }, { policy }).ports;
      const realReleaseGoal = livePorts.releaseGoal!;
      writeFileSync(join(plans, 'PLAN-0.0.8.md'), '---\nrelease: 2027-01-03 06:00 KST\n---\n# PLAN-0.0.8 — another release\n');
      assert.equal(realReleaseGoal('0.0.8'), '0.0.8 publish 2027-01-02T21:00:00.000Z · land 10/h · green 10/h · idle ≤0 · targets default', 'the requested version uses its own plan and marked defaults');
      writeFileSync(join(plans, 'PLAN-0.0.10.md'), '---\n---\n# PLAN-0.0.10 — another release\n');
      writeSchedule('0.0.10', { cutAt: 'Sim Customer' }, 'sim', root);
      assert.throws(() => realReleaseGoal('0.0.10'), /release schedule time unreadable/, 'invalid schedule text is refused, not exposed');
      const ports = { customerNames: () => ['Sim Customer'], decidedDecisions: () => new DecisionLedger({ stateDir: root }).list({ status: 'decided' }), cellBodies: () => new Map(),
        releaseGoal: realReleaseGoal, openPrsStrict: livePorts.openPrsStrict,
        author: async () => null } as unknown as ConductorPorts;
      const d = { dir, runId: 'sim', now: new Date(at), policy, ports } as ConductorDeps;
      await nodeWrite(d);
      const goals = readLedger(d).goals, text = goals[cell]!.goal!, empty = goals['SIM-NONE']!.goal!;
      assert.ok(text.includes('Release goal: 0.0.7 publish 2027-01-02T03:00:00.000Z · cut 2027-01-02T01:00:00.000Z · land 7/h · green 8/h · idle ≤2 · targets plan'), 'the release goal is written');
      assert.ok(!text.includes('This theme is not the release goal'), 'the plan theme is not mistaken for its goal');
      assert.ok(text.includes('Open pull requests touching these files: #42') && !text.includes('#91'), 'only overlapping open pull requests are written');
      assert.ok(text.includes('Last attempt: The focused check failed: expected a receipt.'), 'the last attempt failure reason is written');
      assert.ok(goals['SIM-MISSION']!.goal!.includes('Last attempt: Mission timed out before it could verify.'), 'a mission failure record is carried to its own goal');
      assert.ok(goals['SIM-BRAIN']!.goal!.includes('Last attempt: Brain failed to start on the previous host.'), 'a brain failure record is carried to its own goal');
      assert.ok(!goals['SIM-MISSION']!.goal!.includes('Brain failed') && !goals['SIM-BRAIN']!.goal!.includes('Mission timed out'), 'failure records are not mixed across cells');
      assert.ok(text.includes('Implement the cell') && text.includes('It is done') && text.includes('## CONTRACT'), 'title done-when and contract remain');
      assert.ok(text.includes('SIM-RELATED-CELL decision 1'), 'a decided decision naming the cell is written');
      assert.ok(goals['SIM-BY-FILE']!.goal!.includes('Decision by shared file'), 'a decision sharing a file is written');
      assert.ok(!empty.includes('Decision by shared file'), 'an unrelated file decision is not written');
      const beforeReplay = goals[cell]!.goal;
      await nodeWrite(d);
      assert.equal(readLedger(d).goals[cell]!.goal, beforeReplay, 'a second write keeps the saved goal unchanged');
      assert.ok(text.includes('SIM-RELATED-CELL decision 5') && !text.includes('SIM-RELATED-CELL decision 6'), 'the sixth related decision is omitted');
      assert.ok(text.includes('3 decision(s) omitted.'), 'the cap and sensitive decisions are counted');
      assert.ok(!text.includes('Sim Customer') && !text.includes('a1B2'), 'a customer name and secret are never included');
      assert.ok(!empty.includes('Related decisions') && !empty.includes('Open pull requests touching these files:') && !empty.includes('Last attempt:'), 'no empty related sections are written');
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'SIM-UNREAD': { ...goal('SIM-UNREAD'), version: '0.0.9', files: ['src/shared.ts'] } }, batches: {}, pregates: {} }));
      await nodeWrite({ ...d, now: new Date('2026-12-23T00:00:00.000Z') });
      const after = readLedger(d).goals['SIM-UNREAD']!;
      assert.equal(after.status, 'written', 'an unread context source does not stop other goals');
      assert.ok(!after.goal!.includes('#42'), 'a stale open PR snapshot is not presented as current');
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'SIM-FAIL': goal('SIM-FAIL') }, batches: {}, pregates: {} }));
      await nodeWrite({ ...d, ports: { ...ports, decidedDecisions: () => { throw new Error('unread'); }, releaseGoal: () => { throw new Error('unread'); }, openPrsStrict: () => { throw new Error('unread'); } } });
      const failed = readLedger(d).goals['SIM-FAIL']!;
      assert.equal(failed.status, 'written', 'failed sources do not block the write');
      assert.ok(!failed.goal!.includes('Related decisions') && !failed.goal!.includes('Release goal:') && !failed.goal!.includes('Open pull requests touching these files:'), 'failed sources do not become empty successful sections');
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
      assert.ok(events.includes('decisions or customer names'), 'decision read failure is recorded');
      assert.ok(events.includes('"source":"release goal"') && events.includes('"source":"open PRs"'), 'unread and stale sources are recorded');
      ctx.recorder.event('written', { cell, count: 5 });
      return { ok: true };
    } catch (e) { return { ok: false, diff: e instanceof Error ? e.message : String(e) }; }
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [proof,
  { ...proof, id: 'GOAL-CARRIES-ITS-DECISIONS-PROOF-NOTHING-RELATED', title: 'No empty context sections' },
  { ...proof, id: 'GOAL-CARRIES-ITS-DECISIONS-PROOF-SECRET', title: 'Sensitive decisions are omitted and counted' },
];