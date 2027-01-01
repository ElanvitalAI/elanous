// Repeated cuts enter the real fleet conductor with real local checkpoint repositories.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { run } from '../fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-8F82DC19-5343-1-REST-W1',
  title: 'Repeated saved cuts report each end reason',
  async run(ctx) {
    {
    const root = join(ctx.universeRoot, 'cuts');
    const result = await run(root, ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: elapsed', 'agent exited with code 1: max turns']);
    const report = failures(root).find(row => row.ref === 'CUT-CELL')?.line ?? '';
    ctx.recorder.event('repair-report', { report, cuts: result.goal.cuts });
    assert.equal(result.bodies.length, 3, `bodies: ${result.bodies.length}`);
    assert.equal(result.repairs, 1, `repairs: ${result.repairs}; report: ${report}`);
    assert.equal(result.goal.status, 'carded', `status: ${result.goal.status}`);
    assert.equal(result.goal.cuts?.length, 3, `cuts: ${result.goal.cuts?.length}`);
    assert.match(report, /turn or time limit \([^)]*saved [0-9a-f]{12}, reason: agent exited with code 1: max turns\)/);
    assert.match(report, /turn or time limit \([^)]*saved [0-9a-f]{12}, reason: stopped: goal timeout: wallclock-cap: elapsed\)/);
    assert.ok(report.includes(`saved ${result.goal.cuts![0]!.head.slice(0, 12)}, reason: agent exited with code 1: max turns`));
    assert.ok(report.includes(`saved ${result.goal.cuts![1]!.head.slice(0, 12)}, reason: stopped: goal timeout: wallclock-cap: elapsed`));
    assert.ok(report.includes(`saved ${result.goal.cuts![2]!.head.slice(0, 12)}, reason: agent exited with code 1: max turns`));
    const entries = report.split('cut 3 times, needs a repair: ')[1]?.split(' · last work ')[0]?.split(' · ') ?? [];
    assert.deepEqual(entries.map(entry => entry.match(/^(turn or time limit) \([^)]* on [^,]+, saved ([0-9a-f]{12}), reason: ([^)]+)\)$/)?.slice(1)), [
      ['turn or time limit', result.goal.cuts![0]!.head.slice(0, 12), 'agent exited with code 1: max turns'],
      ['turn or time limit', result.goal.cuts![1]!.head.slice(0, 12), 'stopped: goal timeout: wallclock-cap: elapsed'],
      ['turn or time limit', result.goal.cuts![2]!.head.slice(0, 12), 'agent exited with code 1: max turns'],
    ]);
    assert.deepEqual(result.goal.cuts!.map(c => [c.cut, c.reason]), [
      ['max turns', 'agent exited with code 1: max turns'],
      ['goal timeout', 'stopped: goal timeout: wallclock-cap: elapsed'],
      ['max turns', 'agent exited with code 1: max turns'],
    ]);
    assert.equal(new Set(result.goal.cuts!.map(c => c.head)).size, 3);
    assert.deepEqual(result.files, ['part-0.ts', 'part-1.ts', 'part-2.ts']);
    const previous = await run(join(ctx.universeRoot, 'previous'), ['incomplete blocked · tool budget spent · turns 40', { dead: '' }, 'incomplete blocked · tool budget spent · turns 40']);
    assert.deepEqual([previous.bodies.length, previous.files, previous.goal.status, previous.repairs, previous.goal.cuts?.map(c => c.cut)],
      [3, ['part-0.ts', 'part-1.ts', 'part-2.ts'], 'carded', 1, ['tool limit', 'body died', 'tool limit']]);
    assert.notEqual(previous.bodies[0]!.brain, previous.bodies[1]!.brain);
    assert.notEqual(previous.bodies[1]!.brain, previous.bodies[2]!.brain);
    }
    {
    const root = join(ctx.universeRoot, 'ends');
    const result = await run(root, ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: 90 min', 'agent exited with code 1: max turns']);
    const report = failures(root).find(row => row.ref === 'CUT-CELL');
    assert.ok(report, 'C1: failure inbox contains the repair report');
    assert.equal(result.goal.cuts?.length, 3, 'U1: three saved cuts reached the conductor');
    assert.equal(new Set(result.goal.cuts!.map(c => c.head)).size, 3, 'U1: the three cuts have distinct checkpoint commits');
    const cuts: NonNullable<GoalRow['cuts']> = result.goal.cuts!;
    for (let i = 0; i < 3; i++) {
      const saved: NonNullable<GoalRow['cuts']>[number] = cuts[i]!;
      const file: string = execFileSync('git', ['show', `${saved.head}:part-${i}.ts`], { cwd: join(root, 'spot-fleet-repo'), encoding: 'utf8' });
      assert.equal(file, `export const part = ${i};\n`, `U1: checkpoint ${i + 1} contains the work written by that body`);
      if (i < 2) assert.ok(result.bodies[i + 1]!.text.includes(saved.head), `E1: next body resumes from checkpoint ${i + 1}`);
    }
    assert.deepEqual(result.files, ['part-0.ts', 'part-1.ts', 'part-2.ts'], 'E1: resumed bodies retain all previous work');
    const parts = report.line.split(' · ');
    assert.match(parts[0]!, /turn or time limit: agent exited with code 1: max turns \(agy on worker-a, saved [0-9a-f]{12}\)$/);
    assert.match(parts[1]!, /^turn or time limit: stopped: goal timeout: wallclock-cap: 90 min \(claude on worker-a, saved [0-9a-f]{12}\)$/);
    assert.match(parts[2]!, /^turn or time limit: agent exited with code 1: max turns \(zai on worker-a, saved [0-9a-f]{12}\)$/);
    for (let i = 0; i < 3; i++) assert.ok(parts[i]!.includes(`saved ${result.goal.cuts![i]!.head.slice(0, 12)}`), `C1: cut ${i + 1} retains its own saved checkpoint`);
    assert.deepEqual(result.placed, [2, 3, 3], 'E1: after two continuations the third cut cards the work without a fourth body');
    assert.equal(result.repairs, 1, 'E1: repeated cuts still produce exactly one repair report');
    // A persisted cut from before W1 has no reason field. Its original category,
    // brain, host and checkpoint must remain visible beside the newer cuts.
    const legacyRoot = join(ctx.universeRoot, 'legacy');
    const legacy = await run(legacyRoot, ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: 90 min'], 'capsule', 'capsule', {
      cuts: [{ cut: 'tool limit', brain: 'old-brain', host: 'old-host', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }],
    });
    const legacyReport = failures(legacyRoot).find(row => row.ref === 'CUT-CELL');
    assert.equal(legacy.goal.cuts?.length, 3);
    assert.ok(legacyReport?.line.includes('tool limit (old-brain on old-host, saved aaaaaaaaaaaa)'), 'E1: a legacy cut without a reason keeps its existing report fields');
    }
    return { ok: true };
  },
}, {
  id: 'CASE-REPAIR-8F82DC19-5343-1-REST-W1-SAVED-CUTS',
  title: 'Saved cuts retain their own reason and checkpoint',
  async run(ctx) {
    {
      const root = join(ctx.universeRoot, 'saved-cuts');
      const r = await run(root, ['max-turns: first body', 'wallclock-cap: second body', 'max-turns: third body']);
      assert.equal(r.goal.cuts?.length, 3, 'three cuts were not recorded');
      const report = failures(root).find(f => f.ref === 'CUT-CELL');
      assert.ok(report, 'failure-inbox repair report missing');
      for (const [i, reason] of ['max-turns: first body', 'wallclock-cap: second body', 'max-turns: third body'].entries()) {
        const head: string = r.goal.cuts![i]!.head;
        const part: string = execFileSync('git', ['--git-dir', join(root, 'store'), 'show', `${head}:part-${i}.ts`], { encoding: 'utf8' });
        assert.equal(part, `export const part = ${i};\n`, `checkpoint ${i} is not the corresponding body`);
        assert.match(report.line, new RegExp(`turn or time limit \\([^·]*reason: ${reason}, saved ${head.slice(0, 12)}`), `reason/checkpoint pairing ${i}`);
      }
      assert.deepEqual(r.placed, [2, 3, 3], 'a third takeover started or an earlier one was lost');
      assert.deepEqual(r.files, ['part-0.ts', 'part-1.ts', 'part-2.ts'], 'the next bodies did not continue from the saved files');
      assert.equal(r.repairs, 1, 'repeated cuts did not make exactly one repair');
      ctx.recorder.event('saved-cut-reasons', { cuts: 3, repair: 1 });
    }
    {
      const root = join(ctx.universeRoot, 'ends');
      const result = await run(root, ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: 90 min', 'agent exited with code 1: max turns']);
      const report = failures(root).find(row => row.ref === 'CUT-CELL');
      assert.ok(report, 'C1: failure inbox contains the repair report');
      assert.equal(result.goal.cuts?.length, 3, 'U1: three saved cuts reached the conductor');
      assert.equal(new Set(result.goal.cuts!.map(c => c.head)).size, 3, 'U1: the three cuts have distinct checkpoint commits');
      const cuts: NonNullable<GoalRow['cuts']> = result.goal.cuts!;
      for (let i = 0; i < 3; i++) {
        const saved: NonNullable<GoalRow['cuts']>[number] = cuts[i]!;
        const file: string = execFileSync('git', ['show', `${saved.head}:part-${i}.ts`], { cwd: join(root, 'spot-fleet-repo'), encoding: 'utf8' });
        assert.equal(file, `export const part = ${i};\n`, `U1: checkpoint ${i + 1} contains the work written by that body`);
        if (i < 2) assert.ok(result.bodies[i + 1]!.text.includes(saved.head), `E1: next body resumes from checkpoint ${i + 1}`);
      }
      assert.deepEqual(result.files, ['part-0.ts', 'part-1.ts', 'part-2.ts'], 'E1: resumed bodies retain all previous work');
      const parts = report.line.split(' · ');
      assert.match(parts[0]!, /turn or time limit: agent exited with code 1: max turns \(agy on worker-a, saved [0-9a-f]{12}\)$/);
      assert.match(parts[1]!, /^turn or time limit: stopped: goal timeout: wallclock-cap: 90 min \(claude on worker-a, saved [0-9a-f]{12}\)$/);
      assert.match(parts[2]!, /^turn or time limit: agent exited with code 1: max turns \(zai on worker-a, saved [0-9a-f]{12}\)$/);
      for (let i = 0; i < 3; i++) assert.ok(parts[i]!.includes(`saved ${result.goal.cuts![i]!.head.slice(0, 12)}`), `C1: cut ${i + 1} retains its own saved checkpoint`);
      assert.deepEqual(result.placed, [2, 3, 3], 'E1: after two continuations the third cut cards the work without a fourth body');
      assert.equal(result.repairs, 1, 'E1: repeated cuts still produce exactly one repair report');
      // A persisted cut from before W1 has no reason field. Its original category,
      // brain, host and checkpoint must remain visible beside the newer cuts.
      const legacyRoot = join(ctx.universeRoot, 'legacy');
      const legacy = await run(legacyRoot, ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: 90 min'], 'capsule', 'capsule', {
        cuts: [{ cut: 'tool limit', brain: 'old-brain', host: 'old-host', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }],
      });
      const legacyReport = failures(legacyRoot).find(row => row.ref === 'CUT-CELL');
      assert.equal(legacy.goal.cuts?.length, 3);
      assert.ok(legacyReport?.line.includes('tool limit (old-brain on old-host, saved aaaaaaaaaaaa)'), 'E1: a legacy cut without a reason keeps its existing report fields');
    }
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-61477-PROOF',
  title: 'Cut reasons reach the repair inbox',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'repair-61477');
    const result = await run(root, ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: 90 min', 'agent exited with code 1: max turns']);
    const report = failures(root).find(row => row.ref === 'CUT-CELL');
    assert.ok(report, 'repair report exists');
    assert.match(report.line, /turn or time limit: agent exited with code 1: max turns \(agy on worker-a, saved [0-9a-f]{12}\)/);
    assert.match(report.line, /turn or time limit: stopped: goal timeout: wallclock-cap: 90 min \(claude on worker-a, saved [0-9a-f]{12}\)/);
    assert.match(report.line, /turn or time limit: agent exited with code 1: max turns \(zai on worker-a, saved [0-9a-f]{12}\)/);
    assert.deepEqual(result.placed, [2, 3, 3]);
    assert.equal(result.repairs, 1);
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-61553-PROOF',
  title: 'A saved cut keeps its bounded machine end',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'repair-61553');
    const reason = `agent exited with code 1: max turns ${'detail '.repeat(30)}END-OF-REASON`;
    const result = await run(root, [reason, reason, reason]);
    const report = failures(root).find(row => row.ref === 'CUT-CELL');
    assert.equal(result.goal.cuts?.length, 3);
    assert.equal(result.goal.cuts?.[0]?.reason, 'agent exited with code 1: max turns detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail END-OF-REASON');
    assert.ok(report?.line.includes('END-OF-REASON'));
    assert.equal(result.repairs, 1);
    assert.deepEqual(result.files, ['part-0.ts', 'part-1.ts', 'part-2.ts']);
    return { ok: true };
  },
}];
