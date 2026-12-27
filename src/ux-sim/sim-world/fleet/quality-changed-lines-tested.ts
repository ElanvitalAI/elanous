import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cheapResult, cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-CHANGED-LINES-TESTED', title: 'Measure changed executable lines beside the check',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'); mkdirSync(join(repo, 'scripts'), { recursive: true });
    const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', timeout: 30000 });
    const git = (...args: string[]) => { const r = run('git', args); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
    git('init', '-qb', 'main'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'Sim');
    writeFileSync(join(repo, 'code.ts'), 'export function used() { return 1; }\n');
    writeFileSync(join(repo, 'code.test.ts'), "import {test,expect} from 'bun:test'; import {used} from './code'; test('used',()=>expect(used()).toBe(1));\n");
    writeFileSync(join(repo, 'scripts/ci-isolation-hardcode-gate.ts'), "console.log('[isolation-gate] PASS');\n");
    git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    writeFileSync(join(repo, 'code.ts'), 'export function used() { return 1; }\nexport function untouched() {\n  return 9;\n}\n');
    git('add', '.'); git('commit', '-qm', 'PR 731'); const head = git('rev-parse', 'HEAD');
    const r = run(process.execPath, ['-e', cheapScript({ head, main }, { tests: [], timeoutSec: 60, perTestTimeoutSec: 60 })]);
    const job = { params: { pr: '731', head, main } } as unknown as Job;
    const result = cheapResult(job, r.status ?? -1, r.stdout, r.stderr);
    if ('busy' in result || result.rc !== 0 || !result.outTail?.includes('Changed executable lines tested: 0% (0/2)')) return simWorldFailure(`check did not display measured 0%: ${JSON.stringify(result)} ${r.stderr}`);
    if (JSON.stringify(result.receipt?.changedLines) !== '{"covered":0,"total":2,"percent":0}') return simWorldFailure('check did not record the measured 0%');
    const store = liveDeskStore(ctx.universeRoot), kinds = loadJobKinds();
    const queued = submit(store, kinds, { kind: 'cheap-check', by: 'sim', params: { pr: '731', head, main } }, Date.now()).job;
    const running = { ...queued, status: 'running' as const, host: 'sim', startedAt: new Date().toISOString() };
    store.write(running);
    const completed = runJobOnce(ctx.universeRoot, queued.key, Date.now, { execPregateLight: () => result });
    if (completed?.status !== 'done' || completed.result?.rc !== 0 || !completed.result.outTail?.includes('Changed executable lines tested: 0% (0/2)')) return simWorldFailure(`advisory coverage held check or missing display: ${JSON.stringify(completed)}`);
    const saved = JSON.parse(readFileSync(completed.result.receiptPath!, 'utf8'));
    if (JSON.stringify(saved.changedLines) !== '{\"covered\":0,\"total\":2,\"percent\":0}') return simWorldFailure('persisted receipt did not record 0%');
    const ledger = readFileSync(join(ctx.universeRoot, 'loop-agents/fleet-conductor/ledger.json'), 'utf8');
    if (!ledger.includes('PR #731') || !ledger.includes('changed lines tested 0%') || !ledger.includes('does not hold landing')) return simWorldFailure('repair goal did not name PR #731, 0%, and its advisory nature');
    // A part run of the same PR also reads 0 %: written down, no repair goal.
    const part = submit(store, kinds, { kind: 'cheap-check', by: 'sim', params: { pr: '732', head, main, only: 'near code.test.ts' } }, Date.now()).job;
    store.write({ ...part, status: 'running' as const, host: 'sim', startedAt: new Date().toISOString() });
    const partDone = runJobOnce(ctx.universeRoot, part.key, Date.now, { execPregateLight: () => result });
    const partSaved = JSON.parse(readFileSync(partDone!.result!.receiptPath!, 'utf8'));
    if (partSaved.changedLines?.percent !== 0) return simWorldFailure('the part run did not write its number');
    if (readFileSync(join(ctx.universeRoot, 'loop-agents/fleet-conductor/ledger.json'), 'utf8').includes('PR #732')) return simWorldFailure('a part run opened a repair goal');
    ctx.recorder.event('changed-lines.check', { pr: 731, rc: result.rc, outTail: result.outTail });
    return { ok: true };
  },
}];
