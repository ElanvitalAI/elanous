import { execFileSync } from 'node:child_process';
// BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C2 — The BROWSER-TEN-JOBS-BESIDE-ASIDE comparison table shows both bodies side by side and says not measured for a missing body
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { recordMovedJob } from '../../../browser-world/moved-jobs.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C2',
    title: 'The BROWSER-TEN-JOBS-BESIDE-ASIDE comparison table shows both bodies side by side and says not measured for a missing body',
    async run(ctx) {
      const root = join(ctx.universeRoot, `ten-jobs-compare-${ctx.seed}`);
      mkdirSync(root, { recursive: true });

      const bothPath = join(root, 'both.json');
      const missingAsidePath = join(root, 'missing-aside.json');
      const missingElanousPath = join(root, 'missing-elanous.json');
      const brokenPath = join(root, 'broken.json');

      writeFileSync(bothPath, JSON.stringify({
        rows: [
          { job: 'job1', title: '1. Signed-in summary', elanous: { ok: true, ms: 42 }, aside: { ok: true, ms: 38 } },
          { job: 'job2', title: '2. Download table', elanous: { ok: true, ms: 88 }, aside: { ok: false, ms: 120, detail: 'timeout' } },
        ],
      }));
      writeFileSync(missingAsidePath, JSON.stringify({
        rows: [
          { job: 'job1', title: '1. Signed-in summary', elanous: { ok: true, ms: 42 }, aside: null },
          { job: 'job2', title: '2. Download table', elanous: { ok: true, ms: 88 } },
        ],
      }));
      writeFileSync(missingElanousPath, JSON.stringify({
        rows: [
          { job: 'job1', title: '1. Signed-in summary', aside: { ok: true, ms: 38 } },
          { job: 'job2', title: '2. Download table', elanous: null, aside: { ok: false, detail: 'blocked' } },
        ],
      }));
      writeFileSync(brokenPath, '{"rows": [{"job": "job1", "elanous": {"ok": "bad"}}]}');

      recordMovedJob(root, { jobId: 'moved-1', reason: 'missing-verb', at: '2026-12-27T10:00:00Z' });

      const runDoor = async (...args: string[]): Promise<{ lines: string[]; exits: number[] }> => {
        const lines: string[] = [];
        const exits: number[] = [];
        const program = new Command();
        const browser = program.command('browser');
        registerDesktopVerbs(browser, line => lines.push(line), code => exits.push(code), { movedJobsRoot: root });
        await program.parseAsync(['node', 'eln', 'browser', ...args], { from: 'node' });
        return { lines, exits };
      };

      try {
        await mainScenarios[0]!.run(ctx);
        // C1: Both bodies side by side
        const bothRes = await runDoor('jobs', 'compare', bothPath);
        assert.deepEqual(bothRes.exits, []);
        const bothTable = bothRes.lines[0] ?? '';
        assert.ok(bothTable.includes('| Job | Elanous | Aside |'));
        assert.ok(bothTable.includes('| 1. Signed-in summary | pass (42 ms) | pass (38 ms) |'));
        assert.ok(bothTable.includes('| 2. Download table | pass (88 ms) | fail (120 ms) · timeout |'));
        ctx.recorder.event('browser-ten-jobs-compare.both', { pass: true });

        // C1: Missing Aside -> "not measured" while Elanous stays visible
        const missingAsideRes = await runDoor('jobs', 'compare', missingAsidePath);
        assert.deepEqual(missingAsideRes.exits, []);
        const missingAsideTable = missingAsideRes.lines[0] ?? '';
        assert.ok(missingAsideTable.includes('| 1. Signed-in summary | pass (42 ms) | not measured |'));
        assert.ok(missingAsideTable.includes('| 2. Download table | pass (88 ms) | not measured |'));
        assert.ok(missingAsideTable.includes('Elanous: 2/2 passed'));
        assert.ok(missingAsideTable.includes('Aside: not measured (0/2)'));
        ctx.recorder.event('browser-ten-jobs-compare.missing-aside', { pass: true });

        // C1: Missing Elanous -> "not measured" while Aside stays visible
        const missingElanousRes = await runDoor('jobs', 'compare', missingElanousPath);
        assert.deepEqual(missingElanousRes.exits, []);
        const missingElanousTable = missingElanousRes.lines[0] ?? '';
        assert.ok(missingElanousTable.includes('| 1. Signed-in summary | not measured | pass (38 ms) |'));
        assert.ok(missingElanousTable.includes('| 2. Download table | not measured | fail · blocked |'));
        assert.ok(missingElanousTable.includes('Elanous: not measured (0/2)'));
        assert.ok(missingElanousTable.includes('Aside: 1/2 passed'));
        ctx.recorder.event('browser-ten-jobs-compare.missing-elanous', { pass: true });

        // U1: --json output at the real entry point + repeated call determinism
        const jsonRes1 = await runDoor('jobs', 'compare', missingAsidePath, '--json');
        const jsonRes2 = await runDoor('jobs', 'compare', missingAsidePath, '--json');
        assert.equal(jsonRes1.lines[0], jsonRes2.lines[0]);
        const parsed = JSON.parse(jsonRes1.lines[0] ?? '{}') as {
          schema: string;
          bodies: string[];
          rows: Array<{ elanous: { measured: boolean; text: string }; aside: { measured: boolean; text: string } }>;
        };
        assert.equal(parsed.schema, 'browser-ten-jobs-compare@1');
        assert.deepEqual(parsed.bodies, ['Elanous', 'Aside']);
        assert.equal(parsed.rows[0]?.elanous.measured, true);
        assert.equal(parsed.rows[0]?.elanous.text, 'pass (42 ms)');
        assert.equal(parsed.rows[0]?.aside.measured, false);
        assert.equal(parsed.rows[0]?.aside.text, 'not measured');
        ctx.recorder.event('browser-ten-jobs-compare.json', { pass: true });

        // Failure is not a success: malformed input exits non-zero
        const brokenRes = await runDoor('jobs', 'compare', brokenPath, '--json');
        assert.deepEqual(brokenRes.exits, [1]);
        const brokenJson = JSON.parse(brokenRes.lines[0] ?? '{}') as { ok: boolean; code: string };
        assert.equal(brokenJson.ok, false);
        assert.equal(brokenJson.code, 'invalid-compare-input');
        ctx.recorder.event('browser-ten-jobs-compare.broken-rejected', { pass: true });

        // E1: existing `browser jobs moved` stays as it is
        const movedRes = await runDoor('jobs', 'moved', '--json');
        assert.deepEqual(movedRes.exits, []);
        const movedRows = JSON.parse(movedRes.lines[0] ?? '[]') as Array<{ reason: string; count: number }>;
        assert.equal(movedRows[0]?.reason, 'missing-verb');
        assert.equal(movedRows[0]?.count, 1);
        ctx.recorder.event('browser-ten-jobs-compare.e1-moved-pinned', { pass: true });

        return { ok: true };
      } catch (error) {
        if (error instanceof assert.AssertionError) return simWorldFailure(error.message, error.message);
        throw error;
      }
    },
  },
];

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C2',
  title: 'Both browser bodies appear side by side with missing measurements named',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'browser-receipts.json');
    writeFileSync(file, JSON.stringify({ source: 'synthetic', context: 'comparison fixture', receipts: [
      { arm: 'Elanous', task: 'navigate', completed: true, elapsedMs: 1200, tokens: 0, evidence: 'elanous observed' },
      { arm: 'Aside', task: 'navigate', completed: false, elapsedMs: 2200, tokens: 12, evidence: 'aside observed' },
      { arm: 'Elanous', task: 'search', completed: true, elapsedMs: 1300, tokens: null, evidence: 'search observed' },
      { arm: 'Aside', task: 'extract', completed: true, elapsedMs: 2400, tokens: 14, evidence: 'extract observed' },
      { arm: 'Aside', task: 'form', completed: false, elapsedMs: 0, tokens: null, evidence: 'site down', unmeasuredReason: 'site unavailable' },
    ] }));
    const report = execFileSync(process.execPath, [join(import.meta.dir, '../../../../scripts/browser-parity-bench.ts'), file], { encoding: 'utf8' });
    const rows = report.split('\n').filter(line => line.startsWith('| '));
    const cells = (index: number) => rows[index]!.split('|').map(s => s.trim());
    assert.deepEqual(cells(0).slice(1, 6), ['Task', 'Goal / final-state check', 'Elanous', 'Aside', 'ego']);
    assert.equal(rows.length, 12, 'ten task rows and two headers');
    assert.deepEqual([cells(2)[1], cells(2)[3], cells(2)[4]], ['navigate', '100%; 1200; 0', '0%; 2200; 12']);
    assert.deepEqual([cells(3)[1], cells(3)[3], cells(3)[4]], ['search', '100%; 1300; unknown', 'not measured (no receipt)']);
    assert.deepEqual([cells(4)[1], cells(4)[3], cells(4)[4]], ['extract', 'not measured (no receipt)', '100%; 2400; 14']);
    assert.equal(cells(5)[4], 'not measured (site unavailable)');
    assert.ok(report.includes('Aside: completion unmeasured (incomplete cohort); coverage 2/10.'));
    assert.ok(report.includes('- Elanous/navigate: elanous observed'));
    ctx.recorder.event('browser-comparison', { taskRows: 10, bothMissingCases: true });
    return { ok: true };
  },
}];
