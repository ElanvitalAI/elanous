import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { runOpDecide } from '../../../kit/op-decide/live.js';
import { buildLiveTick, runCeoTick, verifyTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

const nowMs = Date.parse('2026-12-18T06:00:00Z');
const old = Date.parse('2026-12-15T06:00:00Z');
const graphPath = resolve(import.meta.dir, '../../../../graphs/triggers/op-ceo-tick.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-CEO-TICK-TIMEOUT-1218',
  title: 'CEO tick persists both ledgers within 150 seconds',
  async run(ctx) {
    for (const mode of ['hang', 'spent', 'remove', 'defer', 'probe'] as const) {
      const root = mkdtempSync(join(ctx.universeRoot, mode));
      const op = join(root, 'elan/organs/op');
      mkdirSync(op, { recursive: true });
      writeFileSync(join(op, 'decide-inbox.jsonl'), JSON.stringify({
        at: '2026-12-18T05:59:00.000Z', from: 'TC', key: 'breach:JUDGE-BUTLER', body: 'JUDGE-BUTLER silent',
        ref: 'super-cover:TC:breach:JUDGE-BUTLER:2026-12-17T18:00:00.000Z',
      }) + '\n');
      const dir = join(root, 'seats/OP/.claude/wt/old');
      mkdirSync(dir, { recursive: true });
      for (const file of ['HEAD', 'index']) {
        writeFileSync(join(dir, file), '');
        utimesSync(join(dir, file), old / 1000, old / 1000);
      }
      utimesSync(dir, old / 1000, old / 1000);
      let elapsed = 0;
      const calls: string[] = [];
      function call(name: string, ms: number) {
        assert.ok(ms >= 2_000 && elapsed + ms <= 150_000, `${mode}: ${name} at ${elapsed} for ${ms}`);
        calls.push(name);
        if (mode === 'hang') elapsed += ms;
      }
      const live = await buildLiveTick({
        root, hqRoot: root, nowMs, clock: () => elapsed, loadPerCpu: () => 100, readbackMs: 3_000,
        spawn(argv, ms) {
          call(argv.join(' '), ms);
          return { status: null, stdout: '', stderr: '' };
        },
        ps(ms) { call('ps', ms); return null; },
        cwds(ms) { call('lsof', ms); if (mode === 'probe') elapsed += 1; return []; },
        git(_cwd, args, ms) {
          call('git', ms);
          return args.includes('status') ? '' : args.includes('rev-parse') ? dir : 'OP/old';
        },
        start() {
          calls.push('revive');
          return { pid: 42, exited: Promise.resolve(0), unref() {}, tail: () => '' };
        },
      });
      assert.equal(live.calls.remaining(), 150_000);
      if (mode === 'remove' || mode === 'defer') {
        elapsed = mode === 'remove' ? 130_000 : 130_001;
        const result = runOpDecide({ root, nowMs, ports: live.decide, door: live.door,
          heal: { symptom: 'hq-overload', key: 'hq-overload:worktrees', owner: 'OP', door: 'order',
            orders: [{ cause: 'worktrees', owner: 'OP', order: 'cleanup', decide: true, subject: 'OP', value: 114 }] } });
        assert.equal(calls.filter(c => c.includes('worktree remove')).length, mode === 'remove' ? 1 : 0);
        if (mode === 'defer') assert.ok(result.rows.some(r => r.reason.includes('act-budget')));
      } else {
        if (mode === 'probe') {
          elapsed = 148_000;
          live.decide.worktrees('OP');
          assert.deepEqual(calls, ['lsof']);
        } else if (mode === 'spent') {
          elapsed = 148_001;
          await live.detach(['loop', 'agent', 'test', 'tick'], { address: 'TC', tickFile: null });
          live.decide.worktrees('OP');
          assert.deepEqual(calls, []);
        }
        const graphState = await runGraph(graphPath, { madeByUs: true,
          quiet: true,
          deps: {
            root,
            runBash: async (command) => {
              if (command.includes(' verify')) {
                const judge = verifyTick(root, live.mandate, nowMs + elapsed, 15);
                return { stdout: JSON.stringify(judge), stderr: '', exitCode: 0 };
              }
              const row = await runCeoTick({ ...live, root, nowMs, version: '0.4.19' });
              return { stdout: JSON.stringify({ outcome: 'ok', result: row }), stderr: '', exitCode: 0 };
            },
          },
        });
        assert.ok(elapsed <= 150_000);
        if (mode === 'hang') assert.ok(calls.length > 0);
        if (mode === 'spent') assert.deepEqual(calls, []);
        const rows = readFileSync(join(op, 'ceo-ticks.jsonl'), 'utf8').trim().split('\n');
        assert.equal(rows.length, 1);
        assert.equal(JSON.parse(rows[0]!).at, '2026-12-18T06:00:00.000Z');
        const decisions = readFileSync(join(op, 'decisions.jsonl'), 'utf8').trim().split('\n');
        assert.ok(decisions.some(line => JSON.parse(line).key === 'breach:JUDGE-BUTLER'));
        const expectedStatus = mode === 'hang' ? 'done' : 'failed';
        assert.equal(graphState.status, expectedStatus);
        assert.deepEqual(graphState.path, ['run', 'verify', expectedStatus]);
        ctx.recorder.event('op-ceo-tick', { mode, status: graphState.status, path: graphState.path, elapsed, rows: rows.length, decisions: decisions.length });
      }
      ctx.recorder.event('op-ceo-tick.calls', { mode, calls });
    }
    return { ok: true };
  },
}];
