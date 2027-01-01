import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cheapResult, cheapScript, copiesFollowUpPath, noteCopies, type CopyFollowUp } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { GENERATED_FILE_EXCLUSIONS, compareCopiesAndDeadCode } from '../../../kit/quality/copies-and-dead-code.js';
import type { SimWorldScenario } from '../types.js';

function makeBlock(fnName: string, lines: number): string {
  const body = Array.from({ length: lines - 2 }, (_, i) => `  const step_${i} = ${i + 1};`).join('\n');
  return `export function ${fnName}() {\n${body}\n  return step_0;\n}\n`;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-COPIES-AND-DEAD-CODE',
  title: 'New copies of 30 lines or more and new unused exports are named for the PR and written down once, and hold no landing',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(join(repo, 'src/kit/quality'), { recursive: true });
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', timeout: 30_000 });
    const git = (...args: string[]) => {
      const r = run('git', args);
      if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
      return r.stdout.trim();
    };

    git('init', '-qb', 'main');
    git('config', 'user.email', 'sim@example.invalid');
    git('config', 'user.name', 'Sim');
    writeFileSync(join(repo, 'scripts/ci-isolation-hardcode-gate.ts'), "console.log('[isolation-gate] PASS');\n");
    const realQualityMod = resolve(import.meta.dir, '../../../kit/quality/copies-and-dead-code.ts');
    copyFileSync(realQualityMod, join(repo, 'src/kit/quality/copies-and-dead-code.ts'));
    writeFileSync(join(repo, 'src/base.ts'), makeBlock('sharedHelper', 32));
    writeFileSync(join(repo, 'src/dupA.ts'), makeBlock('existingDup', 30));
    writeFileSync(join(repo, 'src/dupB.ts'), makeBlock('existingDup', 30));
    writeFileSync(join(repo, 'src/old.ts'), 'export function oldUnused() { return 1; }\n');
    writeFileSync(
      join(repo, 'src/index.ts'),
      "import * as _qc from './kit/quality/copies-and-dead-code.js';\nimport { sharedHelper } from './base.js';\nimport { existingDup as a } from './dupA.js';\nimport { existingDup as b } from './dupB.js';\nconsole.log(_qc, sharedHelper(), a(), b());\n",
    );
    git('add', '.');
    git('commit', '-qm', 'main');
    const main = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', main);

    // C1: New >=30-line copy + new unused export are named with file locations; 29-line block is not flagged as duplicate.
    const twentyNine = Array.from({ length: 27 }, (_, i) => `  const k_${i} = ${i};`).join('\n');
    writeFileSync(join(repo, 'src/short.ts'), `export function shortFn() {\n${twentyNine}\n  return k_0;\n}\n`);
    writeFileSync(join(repo, 'src/copy.ts'), makeBlock('sharedHelper', 32) + '\nexport function prUnusedExport() { return 99; }\n');
    writeFileSync(
      join(repo, 'src/index.ts'),
      "import * as _qc from './kit/quality/copies-and-dead-code.js';\nimport { sharedHelper } from './base.js';\nimport { existingDup as a } from './dupA.js';\nimport { existingDup as b } from './dupB.js';\nimport { shortFn } from './short.js';\nconsole.log(_qc, sharedHelper(), a(), b(), shortFn());\n",
    );

    const c1 = compareCopiesAndDeadCode(repo);
    if (c1.kind !== 'measured') throw new Error(c1.reason);
    assert.equal(c1.kind, 'measured');
    assert.equal(c1.ok, false);
    assert.equal(c1.totalIncreased, true);
    assert.deepEqual(c1.main, { duplicates: 1, unusedExports: 1, total: 2 });
    assert.deepEqual(c1.head, { duplicates: 2, unusedExports: 3, total: 5 });
    assert.equal(c1.addedDuplicates.length, 1);
    assert.deepEqual(
      {
        name: c1.addedDuplicates[0]!.name,
        file: c1.addedDuplicates[0]!.file,
        startLine: c1.addedDuplicates[0]!.startLine,
        endLine: c1.addedDuplicates[0]!.endLine,
        lines: c1.addedDuplicates[0]!.lines,
        otherFile: c1.addedDuplicates[0]!.otherFile,
        otherStartLine: c1.addedDuplicates[0]!.otherStartLine,
        otherEndLine: c1.addedDuplicates[0]!.otherEndLine,
      },
      {
        name: 'sharedHelper',
        file: 'src/copy.ts',
        startLine: 1,
        endLine: 34,
        lines: 34,
        otherFile: 'src/base.ts',
        otherStartLine: 1,
        otherEndLine: 34,
      },
    );
    assert.deepEqual(c1.addedUnusedExports, [
      { name: 'sharedHelper', file: 'src/copy.ts', line: 1 },
      { name: 'prUnusedExport', file: 'src/copy.ts', line: 35 },
    ]);
    assert.ok(c1.reportLines.some((l) => l.includes('sharedHelper at src/copy.ts:1-34')));
    assert.ok(c1.reportLines.some((l) => l.includes('prUnusedExport at src/copy.ts:35')));

    // Wire through the real PR cheap-check path: a copy and an unused export hold nothing, and are named (CEO 12-25: an edge is a follow-up).
    git('add', 'src/short.ts', 'src/copy.ts', 'src/index.ts');
    git('commit', '-qm', 'PR 801');
    const head = git('rev-parse', 'HEAD');
    const cheapRun = run(process.execPath, ['-e', cheapScript({ head, main }, { tests: [], timeoutSec: 60, perTestTimeoutSec: 60 })]);
    const prJob = { params: { pr: '801', head, main } } as unknown as Job;
    const prResult = cheapResult(prJob, cheapRun.status ?? -1, cheapRun.stdout, cheapRun.stderr);
    if ('busy' in prResult) throw new Error('PR cheap check is busy');
    assert.equal('busy' in prResult, false);
    assert.equal(prResult.rc, 0);
    assert.deepEqual(prResult.receipt?.failures, []);
    assert.ok(prResult.outTail?.includes('New duplicate block (34 lines): sharedHelper at src/copy.ts:1-34'));
    assert.ok(prResult.outTail?.includes('New unused export: prUnusedExport at src/copy.ts:35'));
    assert.ok(prResult.outTail?.includes('Copies and dead code: duplicates 1->2, unusedExports 1->3, total 2->5'));

    // One row per pair of places: another check of the same PR, a newer head with moved lines and a torn row add none.
    const state = join(ctx.universeRoot, 'state'), store = liveDeskStore(state), rows = () => readFileSync(copiesFollowUpPath(state), 'utf8').split('\n').filter((l) => l.startsWith('{"kind"')).map((l) => JSON.parse(l) as CopyFollowUp);
    noteCopies(store, state, prJob, prResult.receipt, Date.UTC(2027, 0, 1));
    assert.deepEqual(rows().map(({ kind, name, here, there, pr }) => ({ kind, name, here, there, pr })), [
      { kind: 'copy', name: 'sharedHelper', here: 'src/copy.ts:1-34', there: 'src/base.ts:1-34', pr: 801 },
      { kind: 'unused export', name: 'sharedHelper', here: 'src/copy.ts:1', there: undefined, pr: 801 },
      { kind: 'unused export', name: 'prUnusedExport', here: 'src/copy.ts:35', there: undefined, pr: 801 },
    ]);
    git('checkout', '-qf', '--detach', head);
    appendFileSync(copiesFollowUpPath(state), '{"na\n');
    writeFileSync(join(repo, 'src/copy.ts'), '// one line more\n' + readFileSync(join(repo, 'src/copy.ts'), 'utf8'));
    const check = (subject: string) => {
      git('add', 'src'); git('commit', '-qm', subject);
      const at = git('rev-parse', 'HEAD'), ran = run(process.execPath, ['-e', cheapScript({ head: at, main }, { tests: [], timeoutSec: 60, perTestTimeoutSec: 60 })]);
      const job = { params: { pr: '801', head: at, main } } as unknown as Job, out = cheapResult(job, ran.status ?? -1, ran.stdout, ran.stderr);
      if ('busy' in out) throw new Error('PR cheap check is busy');
      noteCopies(store, state, job, out.receipt, Date.UTC(2027, 0, 1, 1));
      git('checkout', '-qf', '--detach', at);
      return out;
    };
    assert.equal(check('moved lines').rc, 0);
    assert.equal(rows().length, 3);

    // A real failure beside the copy refuses, and it alone is the reason.
    writeFileSync(join(repo, 'src/copy.test.ts'), "import { expect, test } from 'bun:test';\nimport { prUnusedExport } from './copy.js';\ntest('answers', () => { expect(prUnusedExport()).toBe(1); });\n");
    const failing = check('a failing test beside the copy');
    assert.equal(failing.rc, 1);
    assert.deepEqual(failing.receipt?.failures, ['src/copy.test.ts > answers']);
    rmSync(join(repo, 'src/copy.test.ts'));

    // A file that does not parse refuses, and so does a count that could not be made.
    writeFileSync(join(repo, 'src/broken.ts'), 'export const half = {\n');
    const broken = check('a file that does not parse');
    assert.deepEqual([broken.rc, broken.receipt?.failures], [1, ['src/broken.ts does not parse']]);
    rmSync(join(repo, 'src/broken.ts'));
    writeFileSync(join(repo, 'src/kit/quality/copies-and-dead-code.ts'), "export const compareCopiesAndDeadCode = () => ({ kind: 'unavailable', reason: 'no main to compare with' });\n");
    const uncounted = check('a count that could not be made');
    assert.deepEqual([uncounted.rc, uncounted.receipt?.failures], [1, ['Copies and dead code check unavailable: no main to compare with']]);
    copyFileSync(realQualityMod, join(repo, 'src/kit/quality/copies-and-dead-code.ts'));

    // C2 + E1: Remove PR copy/unused export, reduce main total (remove oldUnused), and add generated files on the exclusion list.
    rmSync(join(repo, 'src/copy.ts'));
    writeFileSync(join(repo, 'src/old.ts'), 'const keptInternal = 1;\nvoid keptInternal;\n');
    mkdirSync(join(repo, 'src/generated'), { recursive: true });
    writeFileSync(join(repo, 'src/generated/client.ts'), makeBlock('sharedHelper', 32) + '\nexport function genDead() { return 0; }\n');
    writeFileSync(join(repo, 'src/api.generated.ts'), makeBlock('sharedHelper', 32) + '\nexport function genDead2() { return 0; }\n');

    const c2 = compareCopiesAndDeadCode(repo);
    if (c2.kind !== 'measured') throw new Error(c2.reason);
    assert.equal(c2.kind, 'measured');
    assert.equal(c2.ok, true);
    assert.equal(c2.totalIncreased, false);
    assert.deepEqual(c2.main, { duplicates: 1, unusedExports: 1, total: 2 });
    assert.deepEqual(c2.head, { duplicates: 1, unusedExports: 0, total: 1 });
    assert.deepEqual(c2.addedDuplicates, []);
    assert.deepEqual(c2.addedUnusedExports, []);

    // Custom explicit exclusion list leaves out a named file, while non-listed files are checked.
    writeFileSync(join(repo, 'src/custom-ignored.ts'), makeBlock('sharedHelper', 32) + '\nexport function customDead() { return 2; }\n');
    const excluded = compareCopiesAndDeadCode(repo, { exclude: [...GENERATED_FILE_EXCLUSIONS, 'src/custom-ignored.ts'] });
    assert.equal(excluded.kind, 'measured');
    if (excluded.kind === 'measured') assert.equal(excluded.ok, true);
    const included = compareCopiesAndDeadCode(repo);
    assert.equal(included.kind, 'measured');
    if (included.kind === 'measured') {
      assert.equal(included.ok, false);
      assert.ok(included.addedUnusedExports.some((e) => e.name === 'customDead' && e.file === 'src/custom-ignored.ts'));
    }

    // Missing origin/main fails closed as unavailable.
    git('update-ref', '-d', 'refs/remotes/origin/main');
    assert.equal(compareCopiesAndDeadCode(repo).kind, 'unavailable');

    ctx.recorder.event('quality.copies-and-dead-code', {
      c1Duplicates: c1.addedDuplicates.length,
      c1UnusedExports: c1.addedUnusedExports.length,
      c2MainTotal: c2.main.total,
      c2HeadTotal: c2.head.total,
    });
    return { ok: true };
  },
}];
