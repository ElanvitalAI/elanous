// GOAL-CASE-REPAIR-B044D247-4867-1-PROOF — Baseline compiler format-mismatch output survives into pre-push unmeasured refusal
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { join, resolve } from 'node:path';
import { capsulePushSetup } from '../../../worker/capsule-pre-push.js';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function filelessBaselinePushProof(root: string) {
  const dir = mkdtempSync(join(root, 'fileless-baseline-push-'));
  const cwd = join(dir, 'tree');
  const remote = join(dir, 'remote.git');
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    ELANOUS_TSC_BASE_CACHE_DIR: join(dir, 'base-cache'),
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    mkdirSync(join(cwd, 'src'), { recursive: true });
    mkdirSync(join(cwd, 'apps/pwa/node_modules'), { recursive: true });
    mkdirSync(join(cwd, 'scripts'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Sim');
    git('config', 'user.email', 'sim@example.invalid');
    git('init', '-q', '--bare', remote);
    git('config', `url.${remote}.insteadOf`, loadRemoteUniversePolicy().repoUrl);
    git('remote', 'add', 'origin', loadRemoteUniversePolicy().repoUrl);
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\nscripts\napps/pwa/node_modules\n');
    writeFileSync(join(cwd, 'apps/pwa/.keep'), 'fixture');
    symlinkSync(resolve(import.meta.dir, '../../../../node_modules'), join(cwd, 'node_modules'));
    for (const name of ['tsconfig', 'tsconfig.gate', 'tsconfig.pwa-env']) {
      writeFileSync(join(cwd, name + '.json'), JSON.stringify({ compilerOptions: { types: [], skipLibCheck: true }, include: ['src/**/*.ts'] }));
    }
    writeFileSync(join(cwd, 'src/model.ts'), 'export interface Model {}\n');
    writeFileSync(join(cwd, 'src/consumer.ts'), "import type { Model } from './model';\nexport const legacy: Model = {};\n");
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    git('push', '-q', 'origin', 'HEAD:refs/heads/main', 'HEAD:refs/heads/repair');

    const gate = resolve(import.meta.dir, '../../../../scripts/ci-typecheck-changed.ts');
    writeFileSync(
      join(cwd, 'scripts/ci-typecheck-changed.ts'),
      `import { readMergeBaseDiagnostics, runGate, runTsc } from ${JSON.stringify(gate)};
import { appendFileSync } from 'node:fs';
const log = (m) => { appendFileSync(${JSON.stringify(join(dir, 'gate.log'))}, m + '\\n'); console.error(m); };
const mode = process.env.SIM_MODE ?? 'ts5058';
runGate({
  log,
  warn: log,
  error: log,
  readBaselineDiagnostics: mode === 'slot'
    ? () => ({ unavailable: 'baseline compiler slot refused: ledger full' })
    : (b, command) => readMergeBaseDiagnostics(b, command, process.cwd(), (cmd) =>
        runTsc(cmd, (() => {
          throw Object.assign(new Error('tsc failed'), {
            status: 1,
            stdout: "error TS5058: The specified path does not exist: 'tsconfig.gate.json'.\\n",
            stderr: '',
          });
        }) as never),
      ),
  runTscCmd: () => ({
    ran: true,
    out: mode === 'red'
      ? 'src/model.ts(1,1): error TS2322: new error\\n'
      : 'src/consumer.ts(1,1): error TS2741: existing error\\n',
  }),
});
`,
    );

    execFileSync('sh', ['-c', capsulePushSetup()], { cwd, env });
    writeFileSync(join(cwd, 'src/model.ts'), 'export interface Model { value: string }\n');
    git('add', 'src/model.ts');
    git('commit', '-qm', 'change model');

    const push = (mode: string) =>
      spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/repair'], {
        cwd,
        env: { ...env, SIM_MODE: mode },
        encoding: 'utf8',
        timeout: 60_000,
      });

    const hooks = git('config', 'core.hooksPath');
    const ts5058 = push('ts5058');
    if (!existsSync(join(hooks, 'feedback'))) {
      throw new Error(`No push feedback: status=${ts5058.status} stderr=${ts5058.stderr}`);
    }
    const ts5058Feedback = JSON.parse(readFileSync(join(hooks, 'feedback'), 'utf8')) as { message: string; retry: boolean };
    const afterTs5058 = git('--git-dir', remote, 'rev-parse', 'refs/heads/repair');

    const slot = push('slot');
    const afterSlot = git('--git-dir', remote, 'rev-parse', 'refs/heads/repair');

    const red = push('red');
    const afterRed = git('--git-dir', remote, 'rev-parse', 'refs/heads/repair');

    return {
      base,
      ts5058: {
        status: ts5058.status,
        stderr: ts5058.stderr,
        feedback: ts5058Feedback,
        remoteUnchanged: afterTs5058 === base,
      },
      slot: {
        status: slot.status,
        stderr: slot.stderr,
        remoteUnchanged: afterSlot === base,
      },
      red: {
        status: red.status,
        stderr: red.stderr,
        remoteUnchanged: afterRed === base,
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-B044D247-4867-1-PROOF',
    title: 'Baseline compiler format-mismatch output survives into pre-push unmeasured refusal',
    async run(ctx) {
      const seen = filelessBaselinePushProof(ctx.universeRoot);
      ctx.recorder.event('fileless-baseline-push', seen);
      const t = seen.ts5058;
      const s = seen.slot;
      const r = seen.red;

      if (
        t.status !== 1
        || !t.remoteUnchanged
        || !t.stderr.includes('pre-push-tsc-unmeasured')
        || !t.stderr.includes('tsc-baseline-unmeasured')
        || !t.stderr.includes('파서가 한 건도')
        || !t.stderr.includes("error TS5058: The specified path does not exist: 'tsconfig.gate.json'.")
        || t.stderr.includes('compiler resources are available')
        || t.stderr.includes('Fix these errors')
        || t.feedback.retry !== false
        || !t.feedback.message.includes("error TS5058: The specified path does not exist: 'tsconfig.gate.json'.")
      ) {
        return simWorldFailure(
          'C1: fileless baseline diagnostic must survive into pre-push-tsc-unmeasured without claiming resource shortage',
          JSON.stringify(t),
        );
      }

      if (s.status !== 1 || !s.remoteUnchanged || !s.stderr.includes('compiler resources are available')) {
        return simWorldFailure(
          'C1: resource shortage unmeasured refusal must retain compiler-resources guidance',
          JSON.stringify(s),
        );
      }

      if (r.status !== 1 || !r.remoteUnchanged || !r.stderr.includes('pre-push-tsc-red') || !r.stderr.includes('TS2322')) {
        return simWorldFailure(
          'C1: confirmed changed-file diagnostic must remain red',
          JSON.stringify(r),
        );
      }

      return { ok: true };
    },
  },
];
