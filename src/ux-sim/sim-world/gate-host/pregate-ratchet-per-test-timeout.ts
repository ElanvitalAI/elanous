import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GATE_DESK_SCHEMA, type Job } from '../../../kit/gate-desk/index.js';
import { loadPregateRatchet, parsePregateLightPolicy, runPregateLightJob, type PregateLightRemoteResult, type PregateRatchet } from '../../../kit/gate-desk/live.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

interface ReceiptShape {
  readonly status?: string;
  readonly failure?: string;
  readonly steps?: ReadonlyArray<{ readonly name: string; readonly exit: number }>;
}

function createSyntheticRepo(repoDir: string): string {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (rel: string, text: string) => {
    mkdirSync(join(repoDir, rel, '..'), { recursive: true });
    writeFileSync(join(repoDir, rel), text, 'utf8');
  };
  mkdirSync(repoDir, { recursive: true });
  git('init', '-qb', 'main');
  git('config', 'user.name', 'SimKit');
  git('config', 'user.email', 'simkit@example.invalid');
  put('package.json', JSON.stringify({ name: 'sim-pregate', private: true, scripts: { 'test:deterministic': 'node scripts/sim-bun-test.cjs' } }));
  put('scripts/sim-bun-test.cjs', [
    "const args = process.argv.slice(2);",
    "let timeoutMs = Number(process.env.SIM_BUN_DEFAULT_TIMEOUT_MS);",
    "for (let i = 0; i < args.length; i += 1) {",
    "  const a = args[i];",
    "  if (a.startsWith('--timeout=')) timeoutMs = Number(a.slice('--timeout='.length));",
    "  else if (a === '--timeout' && args[i + 1] !== undefined) { timeoutMs = Number(args[i + 1]); i += 1; }",
    "}",
    "const durationMs = Number(process.env.SIM_RATCHET_DURATION_MS);",
    "if (!Number.isFinite(timeoutMs) || !Number.isFinite(durationMs) || timeoutMs < durationMs) {",
    "  process.stderr.write(`error: test timed out after ${timeoutMs}ms\\n`);",
    "  process.exit(1);",
    "}",
    "process.stdout.write('1 pass\\n');",
    "process.exit(0);",
    '',
  ].join('\n'));
  put('scripts/ratchets/slow-ratchet.test.ts', "export const synthetic = true;\n");
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
  put('docs/notes.md', 'pr change\n');
  git('add', '-A');
  git('commit', '-qm', 'pr');
  return git('rev-parse', 'HEAD');
}

async function runScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const shipped = loadPregateRatchet();
  if (!shipped || typeof shipped.perTestTimeoutSec !== 'number') {
    return { ok: false, reason: 'shipped policy missing per_test_timeout_sec', diff: JSON.stringify(shipped) };
  }
  const syntheticDurationSec = 6; // 출처: C1 완료 조건 (6s slow ratchet)
  const bunDefaultTimeoutSec = 5; // 출처: bun test --help default per-test timeout (5000ms)
  const host = DEFAULT_HOSTS[0]!.host;
  const repoDir = join(ctx.universeRoot, 'repo');
  const head = createSyntheticRepo(repoDir);
  const stateRoot = join(ctx.universeRoot, 'state');
  const seatState = join(ctx.universeRoot, 'seat');

  const runCase = (label: string, ratchet: PregateRatchet | null, prOffset: number) => {
    const pr = String(ctx.seed * 100 + prOffset);
    const epochIso = new Date(0).toISOString();
    const job: Job = {
      schema: GATE_DESK_SCHEMA,
      key: `pregate-light-${pr}-${label}`,
      kind: 'pregate-light',
      by: 'OP',
      params: { pr, head },
      status: 'running',
      host,
      attempt: 1,
      submittedAt: epochIso,
      queuedAt: epochIso,
      updatedAt: epochIso,
    };
    const outcome = runPregateLightJob(job, {
      stateRoot,
      seatState,
      timeoutMs: shipped.timeoutSec * 1000, // not-policy: unit conversion from YAML policy
      now: () => 0,
      ratchet,
      ensureCommit: () => ({ ok: true }),
      runRemote: (_h, script, ms): PregateLightRemoteResult => {
        try {
          const stdout = execFileSync(process.execPath, ['-e', script], {
            cwd: repoDir,
            encoding: 'utf8',
            timeout: ms,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
              ...process.env,
              SIM_RATCHET_DURATION_MS: String(syntheticDurationSec * 1000), // not-policy: unit conversion
              SIM_BUN_DEFAULT_TIMEOUT_MS: String(bunDefaultTimeoutSec * 1000), // not-policy: unit conversion
            },
          });
          return { kind: 'done', rc: 0, stdout, stderr: '' };
        } catch (err) {
          const e = err as { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer };
          return {
            kind: 'done',
            rc: typeof e.status === 'number' ? e.status : 1,
            stdout: String(e.stdout ?? ''),
            stderr: String(e.stderr ?? ''),
          };
        }
      },
    });
    if ('busy' in outcome || !outcome.receiptPath) {
      return { ok: false as const, label, detail: JSON.stringify(outcome) };
    }
    const receipt = JSON.parse(readFileSync(outcome.receiptPath, 'utf8')) as ReceiptShape;
    // This scene judges the ratchet's time per test. Another step may join the pregate; one that fails still shows in `failure`.
    const steps = (receipt.steps ?? []).filter((s) => s.exit !== 0 || s.name === 'diff-check' || s.name === 'ratchet').map((s) => `${s.name}:${s.exit}`);
    ctx.recorder.event('pregate.ratchet.per_test_timeout', {
      label,
      rc: outcome.rc,
      status: receipt.status ?? null,
      failure: receipt.failure ?? null,
      steps,
    });
    return { ok: true as const, rc: outcome.rc, status: receipt.status ?? null, failure: receipt.failure ?? null, steps };
  };

  const withoutLimit = runCase('without-per-test-limit', {
    tests: ['scripts/ratchets/*.test.ts'],
    timeoutSec: shipped.timeoutSec,
    onMissing: shipped.onMissing,
  }, 1);
  if (!withoutLimit.ok) return { ok: false, reason: 'without-limit run failed', diff: withoutLimit.detail };
  if (withoutLimit.rc !== 1 || withoutLimit.status !== 'RED' || withoutLimit.failure !== 'ratchet' || withoutLimit.steps.join(',') !== 'diff-check:0,ratchet:1') {
    return { ok: false, reason: 'without-limit expected RED ratchet', diff: JSON.stringify(withoutLimit) };
  }

  const withLimit = runCase('with-per-test-limit', {
    ...shipped,
    tests: ['scripts/ratchets/*.test.ts'],
  }, 2);
  if (!withLimit.ok) return { ok: false, reason: 'with-limit run failed', diff: withLimit.detail };
  if (withLimit.rc !== 0 || withLimit.status !== 'LIGHT_PASS_NOT_FULL_GATE' || withLimit.failure !== null || withLimit.steps.join(',') !== 'diff-check:0,ratchet:0') {
    return { ok: false, reason: 'with-limit expected GREEN ratchet', diff: JSON.stringify(withLimit) };
  }

  const noRatchet = runCase('no-ratchet-block', parsePregateLightPolicy('schema: 1\n').ratchet, 3);
  if (!noRatchet.ok) return { ok: false, reason: 'no-ratchet run failed', diff: noRatchet.detail };
  if (noRatchet.rc !== 0 || noRatchet.status !== 'LIGHT_PASS_NOT_FULL_GATE' || noRatchet.failure !== null || noRatchet.steps.join(',') !== 'diff-check:0') {
    return { ok: false, reason: 'no-ratchet expected diff-check only GREEN', diff: JSON.stringify(noRatchet) };
  }

  const missingFail = runCase('on-missing-fail', shipped, 4);
  if (!missingFail.ok) return { ok: false, reason: 'on-missing-fail run failed', diff: missingFail.detail };
  if (missingFail.rc !== 1 || missingFail.status !== 'RED' || missingFail.failure !== 'ratchet-missing') {
    return { ok: false, reason: 'on-missing-fail expected RED ratchet-missing', diff: JSON.stringify(missingFail) };
  }

  const missingRecord = runCase('on-missing-record', { ...shipped, onMissing: 'record' }, 5);
  if (!missingRecord.ok) return { ok: false, reason: 'on-missing-record run failed', diff: missingRecord.detail };
  if (missingRecord.rc !== 0 || missingRecord.status !== 'LIGHT_PASS_NOT_FULL_GATE' || missingRecord.failure !== null || missingRecord.steps.join(',') !== 'diff-check:0,ratchet:0') {
    return { ok: false, reason: 'on-missing-record expected GREEN', diff: JSON.stringify(missingRecord) };
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PREGATE-RATCHET-PER-TEST-TIMEOUT',
    title: 'Slow 6s ratchet is RED without per_test_timeout_sec and GREEN with policy --timeout',
    run: runScenario,
  },
];
