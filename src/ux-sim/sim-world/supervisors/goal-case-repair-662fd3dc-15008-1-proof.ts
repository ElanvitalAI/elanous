import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-662FD3DC-15008-1-PROOF',
  title: 'Unmeasured public export refuses without invented violations',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'); const hook = join(ctx.universeRoot, 'hook');
    mkdirSync(join(repo, 'scripts'), { recursive: true }); mkdirSync(join(repo, 'release')); mkdirSync(hook);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.com');
    writeFileSync(join(repo, 'release/public-export.yaml'), 'include: ["scripts/**"]\n');
    writeFileSync(join(repo, 'scripts/public-export-identifier-gate.ts'), `export const identifierGate = () => ({ files: 1, hits: [], measured: true }); export const formatIdentifierHit = String;\n`);
    writeFileSync(join(repo, 'scripts/public-export.ts'), '// fake exporter\n');
    const gateUrl = pathToFileURL(resolve('scripts/ci-public-export-leak-gate.ts')).href;
    writeFileSync(join(repo, 'scripts/ci-public-export-leak-gate.ts'), `import { exportLeakCheck as real } from ${JSON.stringify(gateUrl)};\nexport const exportLeakCheck = (files, root) => real(files, root, () => process.env.SCENE_RESULT === 'leak' ? {status: 1, signal: null, stdout: JSON.stringify({hits:[{file:'scripts/changed.ts',line:7,marker:'ceo-mark'}]}), stderr:''} : {status:null, signal:'SIGTERM', stdout:'', stderr:'', ...(process.env.SCENE_RESULT === 'timeout' ? {error:Object.assign(new Error('spawn ETIMEDOUT'), {code:'ETIMEDOUT'})} : {})});\n`);
    git('add', '.'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    writeFileSync(join(repo, 'scripts/changed.ts'), '// changed\n'); git('add', '.'); git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD');
    copyFileSync(resolve('src/worker/pre-push-hook.ts'), join(hook, 'hook.ts'));
    writeFileSync(join(hook, 'settings.json'), JSON.stringify({ errors: 30, repairs: 2, ratchetGuides: {}, repairRemote: 'origin', gitLocationEnvKeys: [] }));
    const run = (mode: string) => spawnSync('bun', [join(hook, 'hook.ts')], { cwd: repo, encoding: 'utf8', input: `refs/heads/test ${head} refs/heads/test ${'0'.repeat(40)}\n`, env: { ...process.env, SCENE_RESULT: mode } });
    for (const mode of ['signal', 'timeout', 'leak']) {
      rmSync(join(hook, 'events.jsonl'), { force: true });
      const result = run(mode); const output = result.stderr;
      if (result.status !== 1) return simWorldFailure(`${mode} did not refuse push`, 'fail-closed');
      if (mode !== 'leak') {
        if (!output.includes('pre-push-PUBLIC-EXPORT-unmeasured') || !output.includes('SIGTERM') || !output.includes('Retry the push or hand off') || output.includes('Fix these errors, commit')) return simWorldFailure(`${mode} unmeasured diagnostics wrong: ${output}`, 'unmeasured');
        if (mode === 'timeout' && !output.includes('spawn ETIMEDOUT')) return simWorldFailure('timeout error lost', 'timeout');
        const feedback = JSON.parse(readFileSync(join(hook, 'feedback'), 'utf8'));
        if (feedback.retry !== false) return simWorldFailure('unmeasured result requested repair', 'feedback');
      } else if (!output.includes('pre-push-PUBLIC-EXPORT-red') || !output.includes('scripts/changed.ts:7 ceo-mark') || !output.includes('Fix these errors, commit')) return simWorldFailure(`measured leak diagnostics wrong: ${output}`, 'leak');
    }
    ctx.recorder.event('export-refusals', { signal: 'unmeasured', timeout: 'ETIMEDOUT', leak: 'ceo-mark' });
    return { ok: true };
  },
}];
