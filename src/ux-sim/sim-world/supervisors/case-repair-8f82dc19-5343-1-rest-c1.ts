import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { join } from 'node:path';
import { run } from '../fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';
import type { SimWorldScenario } from '../types.js';
import { nodeHarvest, nodeAutopsy, nodeCards, readLedger, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-8F82DC19-5343-1-REST-C1',
  title: 'Repair reports preserve each attempt termination reason',
  async run(ctx) {
    // Drive the actual conductor entry points, with only the body/network supplied by the fixture.
    const drive = (d: ConductorDeps, end: unknown) => {
      nodeHarvest(d);
      if (end === 'agent exited with code 1: max turns') assert.deepEqual([readLedger(d).goals['CUT-CELL']?.status, readLedger(d).goals['CUT-CELL']?.summary], ['autopsy', 'agent exited with code 1: max turns']);
      nodeAutopsy(d);
      if (end === 'agent exited with code 1: max turns') assert.deepEqual([readLedger(d).goals['CUT-CELL']?.summary, readLedger(d).goals['CUT-CELL']?.cuts?.at(-1)?.cut], ['agent exited with code 1: max turns', 'max turns']);
      nodeCards(d);
    };
    const first = await run(join(ctx.universeRoot, 'first'), ['agent exited with code 1: max turns', 'continue cap 3 spent', 'wallclock-cap: 90 min'], 'capsule', 'capsule', {}, 0, drive);
    ctx.recorder.event('repair-report', { why: first.goal.why });
    assert.match(first.goal.why, /cut 3 times, needs a repair: turn or time limit \([^)]*, reason: agent exited with code 1: max turns\) · turn or time limit \([^)]*, reason: continue cap 3 spent\) · turn or time limit \([^)]*, reason: wallclock-cap: 90 min\)/);
    assert.equal(first.repairs, 1);
    const second = await run(join(ctx.universeRoot, 'second'), ['goal timeout', null, 'incomplete blocked · tool budget spent · turns 40']);
    ctx.recorder.event('repair-report', { why: second.goal.why });
    assert.match(second.goal.why, /cut 3 times, needs a repair: turn or time limit: goal timeout \(.* · unknown .* · tool limit /);
    assert.match(`${first.goal.why}\n${second.goal.why}`, /cut 3 times, needs a repair: turn or time limit \([^)]*, reason: agent exited with code 1: max turns\) · turn or time limit \([^)]*, reason: continue cap 3 spent\) · turn or time limit \([^)]*, reason: wallclock-cap: 90 min\)[\s\S]*cut 3 times, needs a repair: turn or time limit: goal timeout \(.* · unknown .* · tool limit /);
    assert.equal(second.repairs, 1);

    // Pinned from the pre-C1 W3 scene: both absent and malformed outcomes keep the
    // observed tool cuts, report unknown in the middle, and make exactly one repair.
    const tools = 'incomplete blocked · tool budget spent · turns 40';
    for (const [name, end] of [['missing', null], ['unreadable', { unreadable: '{broken output' }]] as const) {
      const prior = await run(join(ctx.universeRoot, `prior-${name}`), [tools, end, tools]);
      assert.deepEqual([prior.bodies.length, prior.repairs, prior.goal.cuts?.map(c => c.cut), /cut 3 times, needs a repair: tool limit .* · unknown .* · tool limit/.test(prior.goal.why), prior.goal.why.includes('body died')], [3, 1, ['tool limit', 'unknown', 'tool limit'], true, false]);
    }
    const root = join(ctx.universeRoot, 'limits');
    const priorId = recordFailure('Previously delivered repair piece', { ref: 'EARLIER-CELL', by: 'sim' }, root, Date.parse('2026-12-21T00:00:00Z'));
    const prior = failures(root).find(row => row.id === priorId);
    assert.ok(prior);
    const result = await run(root, ['agent exited with code 1: max turns', 'continue cap 3 spent', 'wallclock-cap']);
    const timeoutRoot = join(ctx.universeRoot, 'timeout');
    const timeout = await run(timeoutRoot, ['goal timeout', 'tool budget spent', 'body process died: lost']);

    // Check the entire final inbox report, not a search across unrelated records. Its ordered
    // entries must name the original attempt's cause and the same brain, host and saved head.
    for (const [dir, outcome, causes] of [
      [root, result, ['turn or time limit: agent exited with code 1: max turns', 'turn or time limit: continue cap 3 spent', 'turn or time limit: wallclock-cap']],
      [timeoutRoot, timeout, ['turn or time limit: goal timeout', 'tool limit tool budget spent', 'body died: lost: body process died: lost']],
    ] as const) {
      const rows = failures(dir).filter(row => row.ref === 'CUT-CELL');
      assert.equal(rows.length, 1, 'exactly one repair report');
      assert.equal(outcome.repairs, 1);
      const report = rows[0]!.line;
      const match = /^CUT-CELL cut 3 times, needs a repair: (.+) · last work refs\/spot-checkpoint\/[^/]+\/CUT-CELL$/.exec(report);
      assert.ok(match, `complete repair report: ${report}`);
      const entries = match[1]!.split(' · ');
      assert.equal(entries.length, 3);
      const parsed = entries.map(entry => {
        if (dir === root) {
          const item = /^(turn or time limit) \(([^()]+) on ([^(),]+), saved ([0-9a-f]{12}), reason: ([^()]+)\)$/.exec(entry);
          assert.ok(item, `invalid attempt entry: ${entry}`);
          return { cause: `${item[1]}: ${item[5]}`, brain: item[2], host: item[3], head: item[4] };
        }
        const item = /^([^(]+) \(([^()]+) on ([^(),]+), saved ([0-9a-f]{12})\)$/.exec(entry);
        assert.ok(item, `invalid attempt entry: ${entry}`);
        return { cause: item[1], brain: item[2], host: item[3], head: item[4] };
      });
      assert.deepEqual(parsed.map(entry => entry.cause), causes, 'each source attempt maps to its own report entry');
      assert.deepEqual(parsed.map(entry => [entry.brain, entry.host, entry.head]), outcome.goal.cuts?.map(cut => [cut.brain ?? 'brain unknown', cut.host, cut.head.slice(0, 12)]), 'each report entry identifies the corresponding saved attempt');
    }

    // The first body's delivered file must survive both subsequent takeovers byte for byte.
    const delivered = readFileSync(join(root, 'body-0', 'part-0.ts'), 'utf8');
    assert.equal(delivered, 'export const part = 0;\n');
    assert.equal(readFileSync(join(root, 'body-1', 'part-0.ts'), 'utf8'), delivered);
    assert.equal(readFileSync(join(root, 'body-2', 'part-0.ts'), 'utf8'), delivered);
    assert.deepEqual(failures(root).find(row => row.id === priorId), prior, 'previously delivered repair record is unchanged');
    ctx.recorder.event('termination-causes', { reports: 2, attempts: 6, delivered: 'part-0.ts' });
    return { ok: true };
  },
}];
