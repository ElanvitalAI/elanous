import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-READINESS-LIVE-TIMING-PROOF',
  title: 'Readiness records expire and respond to input changes',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge');
    const policies = lintAgentDir(join(repo, 'graphs/loop-agents/judge-butler'), { triggersDir: join(repo, 'graphs/triggers') }).compiled?.policies;
    if (!policies || policies.refusal_cache_max_age_min !== 180) throw new Error(`C1 age exceeds upper limit: expected policy age limit 180, observed ${policies?.refusal_cache_max_age_min}`);
    const id = 'CACHE-CELL', pr = 43210, head = 'a'.repeat(40), start = Date.parse('2026-12-23T00:00:00Z');
    let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'Complete the change' };
    const fact: PrFacts = { pr, merged: true, landedHead: head, files: ['src/example.ts'], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: 'PREGATE-GREEN/43210-aaaaaaaaaaaa-sim', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, grade: 'L2' } };
    const facts = new Map([[pr, fact]]);
    let reads = 0;
    const ports: ButlerPorts = { memory: fileMemory(root), merged: new Set([pr]), clockMs: () => start,
      readCell: () => cell, freshFacts: () => facts, sign: () => { throw new Error('unexpected signature'); },
      simSummaries: () => { reads++; return []; }, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
    const tick = async (offset: number) => {
      reads = 0;
      await withPolicies(policies, () => runTick({ now: new Date(start + offset), version: '0.4.26', cells: [cell], prFacts: facts,
        holds: [], blocks: [], hands: [], workDeadlineMs: start, signDeadlineMs: start }, ports));
      const row = JSON.parse(readFileSync(join(ports.memory.root, 'readiness.json'), 'utf8'))[id] as { key: string; at: number; reason: string };
      return { ...row, reads };
    };
    const first = await tick(0), unchanged = await tick(60_000), expired = await tick(180 * 60_000);
    cell = { ...cell, doneCriterion: 'Complete the changed input' };
    const changed = await tick(181 * 60_000);
    ctx.recorder.event('judge.readiness', { first, unchanged, expired, changed });
    const failures: string[] = [];
    const format = (value: unknown) => JSON.stringify(value, (_key, entry) => entry === undefined ? '<undefined>' : entry);
    const report = (row: string, part: string, expected: unknown, observed: unknown) => {
      failures.push(`${row} ${part}: expected ${format(expected)}, observed ${format(observed)}`);
    };
    if (first.at !== start || unchanged.at !== start || unchanged.key !== first.key || unchanged.reads >= first.reads)
      report('U1', 'unchanged', { firstAt: start, unchangedAt: start, sameKey: true, fewerReads: true },
        { firstAt: first.at, unchangedAt: unchanged.at, sameKey: unchanged.key === first.key, fewerReads: unchanged.reads < first.reads });
    if (expired.at !== start + 180 * 60_000 || expired.key !== first.key || expired.reads !== first.reads) {
      const expected = { at: start + 180 * 60_000, sameKey: true, reads: first.reads };
      const observed = { at: expired.at, sameKey: expired.key === first.key, reads: expired.reads };
      report('C1', 'age exceeds upper limit', expected, observed);
      report('E1', 'input unchanged, age exceeds', expected, observed);
      report('U1', 'only age passed', expected, observed);
    }
    if (changed.at !== start + 181 * 60_000 || changed.key === expired.key || changed.reads !== first.reads) {
      const expected = { at: start + 181 * 60_000, changedKey: true, reads: first.reads };
      const observed = { at: changed.at, changedKey: changed.key !== expired.key, reads: changed.reads };
      report('C1', 'cell input changes', expected, observed);
      report('U1', 'only input changed', expected, observed);
    }
    if (failures.length) return { ok: false, diff: failures.join('\n') };
    return { ok: true };
  },
}];
