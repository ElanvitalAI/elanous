// JUDGE-RECEIPT-SKIPS-RATCHET — 12-23: 171 landed PRs waited up to 76 minutes for a receipt while each run spent 76–108 s on the ratchet
// list main's regular check already runs, and the types after it. Real: the desk's pregate runner, the script it sends, git over a small repository, the
// policy file, the receipt files. Replaced: the ssh trip (the script runs here), the type checker (red while src/part.ts says «wrong type»).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RATCHET = 'scripts/ratchets/rule.test.ts';
interface Receipt { status: string; failure?: string; notMeasured?: string[]; steps: { name: string; exit: number }[] }

export const omitsStep = (steps: string, name: string) => !steps.split(' ').some(step => step.startsWith(`${name}:`));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-RECEIPT-SKIPS-RATCHET',
  title: "A landed PR's receipt leaves the ratchet and the types to main's own checks and says so",
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'landed-')), repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
    const commit = (say: string) => { git('add', '-A'); git('commit', '-qm', say); return git('rev-parse', 'HEAD'); };
    const test = (name: string, ok: boolean) => `import { test, expect } from 'bun:test';\ntest('${name}', () => { expect(${ok}).toBe(true); });\n`;
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    put('package.json', JSON.stringify({ scripts: { 'test:deterministic': 'bun test' } }));
    put('scripts/ci-typecheck-changed.ts', "process.exit(require('node:fs').readFileSync('src/part.ts', 'utf8').includes('wrong type') ? 1 : 0);\n");
    put('src/part.ts', 'export const part = 1;\n'); put('src/part.test.ts', test('part', true)); put(RATCHET, `import { test, expect } from 'bun:test';\nimport { readFileSync } from 'node:fs';\ntest('rule', () => { const source = readFileSync('src/part.ts', 'utf8'); expect(source).not.toContain('part = 3'); expect(Number(source.match(/part = (\\d+)/)[1])).toBeLessThan(3); });\n`);
    // A differently named test imports the changed file: PR 57753 selects it for an open PR.
    put('src/importer.test.ts', "import { test, expect } from 'bun:test';\nimport { part } from './part.js';\ntest('importer', () => { expect(part).toBeLessThan(4); });\n");
    git('update-ref', 'refs/remotes/origin/main', commit('base'));
    git('checkout', '-qb', 'pr');
    put('src/part.ts', 'export const part = 2;\n');
    const good = commit('works');
    put('src/part.test.ts', test('part', false));
    const bad = commit('breaks its own test');
    put('src/part.test.ts', test('part', true)); put('src/part.ts', 'export const part = 3;\n');
    const breaksRule = commit('breaks a rule');
    put('src/part.ts', 'export const part = 2; // wrong type\n');
    const breaksTypes = commit('breaks the types');

    // the head's own scene list cannot be read: the run ends before its first check
    put('scripts/ratchets/path-required-scenes.ts', "throw new Error('scene list broken');\n");
    const noScenes = commit('breaks the scene list');
    unlinkSync(join(repo, 'scripts/ratchets/path-required-scenes.ts'));
    put('src/part.ts', 'export const part = 4;\n');
    const breaksImporter = commit('breaks the importing test');

    const receipt = (pr: string, head: string, merged: boolean): Receipt => {
      git('checkout', '-q', '--detach', head);
      const out = runPregateLightJob({ schema: 1, key: `${pr}-${merged}`, kind: 'pregate-light', by: 'judge', params: { pr, head, ...(merged ? { merged: 'true' } : {}) },
        status: 'running', attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: merged ? 'landed' : 'open' }, {
        stateRoot: root, seatState: root, timeoutMs: 60_000, ratchet: { tests: [RATCHET], timeoutSec: 60 }, ensureCommit: () => ({ ok: true }),
        runRemote: (_head, script) => { const r = spawnSync(process.execPath, ['-e', script], { cwd: repo, encoding: 'utf8' }); return { kind: 'done', rc: r.status ?? 1, stdout: r.stdout, stderr: r.stderr }; },
      });
      if (!('receiptPath' in out) || !out.receiptPath) throw new Error(JSON.stringify(out));
      return JSON.parse(readFileSync(out.receiptPath, 'utf8')) as Receipt;
    };
    const say = (r: Receipt) => ({ status: r.status, failure: r.failure ?? null, notMeasured: r.notMeasured ?? null, steps: r.steps.map(s => `${s.name}:${s.exit}`).join(' ') });
    const got = { landed: say(receipt('1', good, true)), landedBad: say(receipt('2', bad, true)), landedNoScenes: say(receipt('4', noScenes, true)), open: say(receipt('1', good, false)), openBreaksRule: say(receipt('3', breaksRule, false)),
      landedTypes: say(receipt('5', breaksTypes, true)), openBreaksTypes: say(receipt('5', breaksTypes, false)),
      openBreaksImporter: say(receipt('6', breaksImporter, false)) };
    ctx.recorder.event('receipts', got);
    // Keep the cell's single done-when claim as two independently literal checks: the landed receipt is green,
    // and the earlier receipt coverage remains visible. Both are observations of the real desk path above.
    const doneWhenChecks = {
      sceneGreenOnMain: got.landed.status === 'LIGHT_PASS_NOT_FULL_GATE' && got.landed.notMeasured?.join() === 'ratchet,changed-tsc',
      priorCoverageRetained: got.landed.steps.includes('focused:0') && got.landed.steps.includes('public-imports:0'),
    };
    ctx.recorder.event('done-when', doneWhenChecks);
    const ok = doneWhenChecks.sceneGreenOnMain && doneWhenChecks.priorCoverageRetained
      && got.landed.steps.includes('focused:0') && got.landed.steps.includes('public-imports:0')
      && omitsStep(got.landed.steps, 'ratchet') && omitsStep(got.landed.steps, 'changed-tsc')
      // main's own check finds what this head does to the types: its receipt is about its tests
      && got.landedTypes.status === 'LIGHT_PASS_NOT_FULL_GATE' && omitsStep(got.landedTypes.steps, 'ratchet') && omitsStep(got.landedTypes.steps, 'changed-tsc')
      && got.landed.notMeasured?.join() === 'ratchet,changed-tsc' && got.landedTypes.notMeasured?.join() === 'ratchet,changed-tsc'
      // the cell's own tests still decide
      && got.landedBad.status === 'RED' && got.landedBad.failure === 'focused'
      // a run that ends early says it too
      && got.landedNoScenes.failure === 'required-scenes' && got.landedNoScenes.notMeasured?.join() === 'ratchet,changed-tsc'
      // an open PR runs every step
      && got.open.steps.includes('changed-tsc:0') && got.open.steps.includes('ratchet:0') && got.open.notMeasured === null
      && got.openBreaksTypes.failure === 'changed-tsc' && got.openBreaksRule.failure === 'ratchet'
      // PR 57753 keeps running a differently named test that imports the changed file.
      && got.openBreaksImporter.status === 'RED' && got.openBreaksImporter.failure === 'focused';
    return ok ? { ok: true } : simWorldFailure(JSON.stringify(got));
  },
}];
