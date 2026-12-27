// Partial evidence: preserve the names omitted by a reduced cheap check for the future post-landing consumer.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cheapResult, cheapScript, noteWideCheck, wideCheckDue } from '../../../kit/gate-desk/cheap-check.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { clearNode } from '../../../land-graph/train/clear-sweep.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CUT-TESTS-RUN-AFTER-LANDING', title: 'Preserve omitted test files for post-landing verification',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), state = join(ctx.universeRoot, 'state');
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => writeFileSync(join(repo, path), text);
    git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    put('hub.ts', 'export const hub = 1;\n');
    put('hub.test.ts', "import {test} from 'bun:test'; test('fixed', () => Bun.sleepSync(50));\n");
    put('omitted.test.ts', "import {test} from 'bun:test'; import {hub} from './hub'; test('omitted', () => { if (!hub) throw Error('bad'); });\n");
    put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');\n");
    git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    git('checkout', '-qb', 'first'); put('hub.ts', 'export const hub = 2;\n'); git('add', '.'); git('commit', '-qm', 'change'); const head = git('rev-parse', 'HEAD');
    const job = { params: { pr: '71', head, main } };
    const r = spawnSync('bun', ['-e', cheapScript(job.params, { tests: [], timeoutSec: 60, perTestTimeoutSec: 60, affectedBudgetSec: 0 })], { cwd: repo, encoding: 'utf8' });
    const outcome = cheapResult(job as any, r.status ?? -1, r.stdout, r.stderr);
    const receipt = (outcome as { receipt?: Record<string, unknown> }).receipt;
    noteWideCheck(liveDeskStore(state), state, job as any, receipt, 0);
    noteWideCheck(liveDeskStore(state), state, job as any, receipt, 1);
    const rows = wideCheckDue(state);
    ctx.recorder.event('cut.receipt', { selection: receipt?.selection, rows: rows.length });
    if (r.status !== 0 || JSON.stringify(receipt?.selection) !== JSON.stringify({ tests: 1, of: 2, cut: true, late: ['omitted.test.ts'] }))
      return simWorldFailure(`expected the omitted test in the real receipt; observed ${JSON.stringify(receipt)} ${r.stderr}`);
    if (rows.length !== 1 || rows[0]?.pr !== 71 || rows[0]?.head !== head || JSON.stringify(rows[0]?.late) !== '["omitted.test.ts"]')
      return simWorldFailure(`expected one PR-head row naming omitted.test.ts; observed ${JSON.stringify(rows)}`);
    if (readFileSync(join(state, 'gate-desk/wide-check-due.jsonl'), 'utf8').trim().split('\n').length !== 1)
      return simWorldFailure('expected exactly one persisted row after a repeated receipt');
    // A real squash commit and landing ledger bind the head to the pinned main under test.
    git('checkout', '-q', 'main'); git('merge', '--squash', head); git('commit', '-qm', 'Change hub (#71)'); const landed = git('rev-parse', 'HEAD');
    const dir = join(state, 'land-graph'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.jsonl'), JSON.stringify({ event: 'landed', mode: 'live', at: '1970-01-01T00:00:01.000Z', pr: 71, head }) + '\n');
    const run = (main: string, status: 'ok' | 'fail' | 'unknown', failing: string[] = []) => writeFileSync(join(dir, 'clear-run.json'), JSON.stringify({
      at: '1970-01-01T00:00:02.000Z', main, batch: { outcome: 'ok' }, pieces: [{ check: 'suite', index: 0, of: 1, state: status, tries: 1, failing }],
    }));
    const oldRepo = process.env.LAND_TRAIN_REPO; process.env.LAND_TRAIN_REPO = repo;
    const tick = () => clearNode('checks', { input: { vars: { stateRoot: state } }, outputs: {} }, {} as never, new Date(3000));
    try {
      run(landed, 'unknown'); await tick();
      if (wideCheckDue(state)[0]?.status) return simWorldFailure('unknown suite closed the row');
      run(landed, 'ok'); const green = await tick();
      const after = wideCheckDue(state)[0];
      if (green.outcome !== 'ok' || after?.status !== 'confirmed' || after.checkedMain !== landed || JSON.stringify(after.failingFiles) !== '[]')
        return simWorldFailure(`green full check did not confirm the landed PR: ${JSON.stringify({ green, after })}`);
      // A second PR and head in the same real main: the full suite is red and names its failing file.
      put('hub.ts', 'export const hub = 3;\n'); git('checkout', '-qb', 'second'); git('add', '.'); git('commit', '-qm', 'second'); const second = git('rev-parse', 'HEAD');
      git('checkout', '-q', 'main'); git('merge', '--squash', second); git('commit', '-qm', 'Second (#72)'); const redMain = git('rev-parse', 'HEAD');
      noteWideCheck(liveDeskStore(state), state, { params: { pr: '72', head: second, main: landed } } as any, { selection: { tests: 1, of: 2, cut: true, late: ['omitted.test.ts'] } }, 0);
      writeFileSync(join(dir, 'ledger.jsonl'), JSON.stringify({ event: 'landed', mode: 'live', at: '1970-01-01T00:00:01.000Z', pr: 72, head: second }) + '\n');
      run(redMain, 'fail', ['omitted.test.ts > fails']); const red = await tick(); const secondRow = wideCheckDue(state).find(row => row.pr === 72);
      if (red.outcome !== 'ok' || secondRow?.status !== 'red' || secondRow.checkedMain !== redMain || JSON.stringify(secondRow.failingFiles) !== '["omitted.test.ts"]')
        return simWorldFailure(`red full check did not close with its failing file: ${JSON.stringify({ red, secondRow })}`);
    } finally { if (oldRepo === undefined) delete process.env.LAND_TRAIN_REPO; else process.env.LAND_TRAIN_REPO = oldRepo; }
    return { ok: true };
  },
}];
