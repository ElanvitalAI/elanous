import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMergeBaseDiagnostics, runGate, runTsc } from '../../../../scripts/ci-typecheck-changed.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-051F826F-18938-1-PROOF',
  title: 'Baseline failure preserves compiler diagnostics',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'baseline-repo');
    mkdirSync(join(repo, 'node_modules'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '--initial-branch=main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test User');
    writeFileSync(join(repo, 'fixture'), 'base');
    git('add', 'fixture'); git('commit', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    const diagnostic = 'error TS5058: The specified path does not exist: nope.json';
    const baseline = readMergeBaseDiagnostics(base, 'tsc', repo, () => runTsc('tsc', (() => {
      throw Object.assign(new Error('compiler failed'), { status: 1, stdout: diagnostic });
    }) as never), { env: { NODE_ENV: process.env.NODE_ENV ?? 'test', TMPDIR: ctx.universeRoot } });
    const messages: string[] = []; const exits: number[] = [];
    runGate({
      changedTsFiles: () => ({ files: new Set(['src/model.ts']), base, baseSource: 'test' }),
      requiredExportFields: () => [{ typeName: 'Model', fieldName: 'required' }],
      literalUnionMembers: () => [],
      readBaselineDiagnostics: () => baseline,
      runTscCmd: () => ({ ran: true, out: 'src/consumer.ts(1,1): error TS2741: missing required\n' }),
      log: (m) => messages.push(m), warn: (m) => messages.push(m), error: (m) => messages.push(m),
      exit: ((code: number) => { exits.push(code); return undefined as never; }) as never,
    });
    const handoff = messages.join('\n');
    if (!handoff.includes('tsc-baseline-unmeasured') || !exits.includes(1)) return simWorldFailure('Unmeasured baseline did not refuse the gate', 'fail-closed');
    if (!handoff.includes('error TS5058: The specified path does not exist: nope.json')) return simWorldFailure('Unmeasured baseline handoff lost compiler diagnostic TS5058', 'missing-diagnostic');
    ctx.recorder.event('baseline-handoff', { refused: true, diagnostic: 'TS5058' });
    return { ok: true };
  },
}];
