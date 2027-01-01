import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { join, resolve } from 'node:path';
import { capsulePushSetup } from '../../../worker/capsule-pre-push.js';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Git, the installed hook, the gate and baseline slot admission are real. Only the
// compiler's output and the remote repository are synthetic, within this universe.
export function baselinePushProof(root: string) {
  const dir = mkdtempSync(join(root, 'baseline-push-'));
  const cwd = join(dir, 'tree'), remote = join(dir, 'remote.git');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    ELANOUS_TSC_SLOTS: '1', ELANOUS_TSC_RADIUS_POLICY: join(dir, 'tsc-radius.yaml'),
    ELANOUS_TSC_SLOT_DIR: join(dir, 'slots'), ELANOUS_TSC_BASE_CACHE_DIR: join(dir, 'base-cache') };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    mkdirSync(join(dir, 'slots'));
    for (const name of ['tsc-radius.yaml', 'tsc-radius-compiler.yaml', 'tsc-radius-dts.yaml', 'tsc-radius-slots.yaml']) {
      const policy = readFileSync(resolve(import.meta.dir, '../../../../graphs/policies', name), 'utf8');
      writeFileSync(join(dir, name), name === 'tsc-radius-slots.yaml'
        ? policy.replace(/^poll_sec:.*$/m, 'poll_sec: 0.01').replace(/^wait_sec:.*$/m, 'wait_sec: 0.001') : policy);
    }
    writeFileSync(join(dir, 'slots/ledger.json'), JSON.stringify([{ id: 'other', pid: process.pid, kind: 'land-full', gb: 1000000, owner: 'other', startedAt: Date.now() }]));
    mkdirSync(join(cwd, 'src'), { recursive: true });
    mkdirSync(join(cwd, 'apps/pwa/node_modules'), { recursive: true });
    mkdirSync(join(cwd, 'scripts'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    git('init', '-q', '--bare', remote);
    git('config', `url.${remote}.insteadOf`, loadRemoteUniversePolicy().repoUrl);
    git('remote', 'add', 'origin', loadRemoteUniversePolicy().repoUrl);
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\nscripts\napps/pwa/node_modules\n');
    writeFileSync(join(cwd, 'apps/pwa/.keep'), 'fixture');
    symlinkSync(resolve(import.meta.dir, '../../../../node_modules'), join(cwd, 'node_modules'));
    for (const name of ['tsconfig', 'tsconfig.gate', 'tsconfig.pwa-env'])
      writeFileSync(join(cwd, name + '.json'), JSON.stringify({ compilerOptions: { types: [], skipLibCheck: true }, include: ['src/**/*.ts'] }));
    writeFileSync(join(cwd, 'src/model.ts'), 'export interface Model {}\n');
    writeFileSync(join(cwd, 'src/consumer.ts'), "import type { Model } from './model';\nexport const legacy: Model = {};\n");
    git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    git('push', '-q', 'origin', 'HEAD:refs/heads/main', 'HEAD:refs/heads/repair');
    // Use the gate's compiler injection seam; readMergeBaseDiagnostics and slot
    // admission remain their production implementations, with a refused policy device.
    const gate = resolve(import.meta.dir, '../../../../scripts/ci-typecheck-changed.ts');
    writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), `import { runGate } from ${JSON.stringify(gate)};\nimport { appendFileSync } from 'node:fs';\nconst log = (m) => { appendFileSync(${JSON.stringify(join(dir, 'gate.log'))}, m + '\\n'); console.error(m); };\nrunGate({ log, warn: log, error: log, runTscCmd: () => ({ ran: true, out: process.env.SIM_DIAGNOSTIC === 'red' ? 'src/model.ts(1,1): error TS2322: new error\\n' : 'src/consumer.ts(1,1): error TS2741: existing error\\n' }) });\n`);
    execFileSync('sh', ['-c', capsulePushSetup()], { cwd, env });
    writeFileSync(join(cwd, 'src/model.ts'), 'export interface Model { value: string }\n');
    git('add', 'src/model.ts'); git('commit', '-qm', 'change model');
    const push = (diagnostic: string) => spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/repair'], { cwd, env: { ...env, SIM_DIAGNOSTIC: diagnostic }, encoding: 'utf8', timeout: 60_000 });
    const unmeasured = push('unchanged');
    const hooks = git('config', 'core.hooksPath');
    if (!existsSync(join(hooks, 'feedback'))) throw new Error(`No push feedback: status=${unmeasured.status} stdout=${unmeasured.stdout} stderr=${unmeasured.stderr} error=${unmeasured.error} gate=${existsSync(join(dir, 'gate.log')) ? readFileSync(join(dir, 'gate.log'), 'utf8') : 'not invoked'}`);
    const feedback = JSON.parse(readFileSync(join(hooks, 'feedback'), 'utf8')) as { message: string; retry: boolean };
    const afterUnmeasured = git('--git-dir', remote, 'rev-parse', 'refs/heads/repair');
    const red = push('red');
    const afterRed = git('--git-dir', remote, 'rev-parse', 'refs/heads/repair');
    return { base, unmeasured: { status: unmeasured.status, stderr: unmeasured.stderr, feedback, remoteUnchanged: afterUnmeasured === base }, red: { status: red.status, stderr: red.stderr, remoteUnchanged: afterRed === base } };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-171DE6BE-6642-1-PROOF',
  title: 'A refused baseline slot is unmeasured, not a new TypeScript error',
  async run(ctx) {
    const seen = baselinePushProof(ctx.universeRoot);
    ctx.recorder.event('baseline-push', seen);
    const u = seen.unmeasured, r = seen.red;
    if (u.status !== 1 || !u.remoteUnchanged || !u.stderr.includes('pre-push-tsc-unmeasured')
      || !u.stderr.includes('baseline compiler slot') || !u.stderr.includes('ledger full')
      || u.stderr.includes('Fix these errors') || u.feedback.retry !== false || !u.feedback.message.includes('baseline compiler slot'))
      return simWorldFailure('C1: refused baseline slot must block as unmeasured with its reason, without repair instructions', JSON.stringify(u));
    if (r.status !== 1 || !r.remoteUnchanged || !r.stderr.includes('pre-push-tsc-red') || !r.stderr.includes('TS2322'))
      return simWorldFailure('C1: a confirmed changed-file diagnostic must remain red', JSON.stringify(r));
    return { ok: true };
  },
}];
