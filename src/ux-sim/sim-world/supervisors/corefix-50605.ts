import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

function runRemedyCli(root: string) {
  const scratch = mkdtempSync(join(root, 'remedy-cli-'));
  const repo = join(scratch, 'tree'); mkdirSync(repo);
  const source = resolve(import.meta.dir, '../../../..');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
  const put = (path: string, text: string) => { const file = join(repo, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
  for (const path of ['tsconfig.json', 'tsconfig.gate.json', 'tsconfig.pwa-env.json', 'apps/desktop/src/doctor-remedy.ts']) put(path, readFileSync(join(source, path), 'utf8'));
  put('src/platform/win-node-install.ts', "export { findPartSync } from '../../apps/desktop/src/doctor-remedy.js';\n");
  put('src/cli/doctor-cli.ts', "export const load = () => import('../../apps/desktop/src/doctor-remedy.js');\n");
  const kit = (value: number) => `import '../platform/win-node-install.js';\nimport '../cli/doctor-cli.js';\nimport { findPartSync } from '../../apps/desktop/src/doctor-remedy.js';\nexport const probe = ${value};\nexport { findPartSync };\n`;
  put('src/kit/probe.ts', kit(1)); git('add', '.'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', base);
  put('src/kit/probe.ts', kit(2)); git('add', '.'); git('commit', '-qm', 'kit-only');
  symlinkSync(join(source, 'node_modules'), join(repo, 'node_modules'), 'dir');
  const policies = join(scratch, 'policies'); mkdirSync(policies);
  for (const name of ['tsc-radius.yaml', 'tsc-radius-slots.yaml', 'tsc-radius-compiler.yaml', 'tsc-radius-dts.yaml']) {
    let body = readFileSync(join(source, 'graphs/policies', name), 'utf8');
    if (name === 'tsc-radius-dts.yaml') body = body.replace('~/.cache/elanous-tsc-dts', join(scratch, 'dts'));
    writeFileSync(join(policies, name), body);
  }
  // The fixture has only a few synthetic files; isolate both compiler discovery and slots from the host.
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test', HOME: scratch, ELANOUS_STATE_DIR: join(scratch, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_SLOT_DIR: join(scratch, 'slots'), ELANOUS_TSC_BASE_CACHE_DIR: join(scratch, 'base-cache'), ELANOUS_TSC_RADIUS_POLICY: join(policies, 'tsc-radius.yaml'), TSC_BASE_REF: base };
  const run = () => { const r = spawnSync('bun', ['run', join(source, 'scripts/ci-typecheck-changed.ts'), '--local'], { cwd: repo, env, encoding: 'utf8', timeout: 30000 }); return { status: r.status, output: (r.stdout ?? '') + (r.stderr ?? '') }; };
  const clean = run();
  const remedy = 'apps/desktop/src/doctor-remedy.ts';
  put(remedy, `${readFileSync(join(source, remedy), 'utf8')}\nconst introduced_error: number = "bad";\n`);
  git('add', remedy); git('commit', '-qm', 'remedy-error');
  return { clean, broken: run() };
}

function runCase(root: string, diagnostic: boolean, deltaMode = false) {
  const repo = mkdtempSync(join(root, 'timeout-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
  const put = (path: string, text: string) => { const file = join(repo, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
  put('src/sample.test.ts', "import { test } from 'bun:test'; test('ok', () => {});\n");
  put('scripts/ci-typecheck-changed.ts', "console.error(process.env.SCENE_DIAGNOSTIC === 'yes' ? 'error TS2322: incompatible' : 'checker started'); setInterval(() => {}, 1000);\n");
  git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', base);
  put('src/sample.ts', 'export const sample = 1;\n'); git('add', '.'); git('commit', '-qm', 'parent');
  const parentHead = git('rev-parse', 'HEAD');
  put('src/sample.ts', 'export const sample = 2;\n'); git('add', '.'); git('commit', '-qm', 'change');
  const head = git('rev-parse', 'HEAD');
  if (deltaMode) {
    const scanner = join(repo, 'src/self-implement/pwa-import-graph.ts');
    mkdirSync(dirname(scanner), { recursive: true });
    symlinkSync(resolve(import.meta.dir, '../../../self-implement/pwa-import-graph.ts'), scanner);
  }
  const observed = join(repo, '.git', 'timeout');
  const now = Date.now(), store = fileDeskStore(repo, () => now), kinds = loadJobKinds();
  const submitted = submit(store, kinds, { kind: 'pregate-light', by: 'scene', params: { pr: diagnostic ? '2' : '1', head } }, now).job;
  const launched: string[] = [];
  const tick = () => dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'scene', alive: () => true, kill: () => {}, registryHosts: () => new Set(['one', 'two']), room: () => [{ host: 'one', free: 2 }, { host: 'two', free: 1 }], launch: job => { launched.push(job.host!); return process.pid; } });
  tick();
  const job = store.read(submitted.key)!;
  const delta = deltaMode ? { parentHead, measuredMain: base, files: ['src/sample.ts'], focused: ['src/sample.test.ts'], parentLane: 'PREGATE-GREEN', parentDigest: 'a'.repeat(64) } : null;
  let payload: { steps?: Array<{ name: string; timedOut?: boolean }>; changedTscRaw?: string; failure?: string | null; deltaParent?: string } | undefined;
  const outcome = runPregateLightJob(job, { stateRoot: repo, seatState: repo, timeoutMs: 30000, ratchet: null, ensureCommit: () => ({ ok: true }), delta: () => delta, runRemote: (_head, script) => {
    // Shorten only the clock at the subprocess boundary; retain and record the product's chosen budget.
    const prefix = `const cp = require('node:child_process'); const original = cp.spawnSync; cp.spawnSync = (cmd, args, opts) => { if (args?.includes('scripts/ci-typecheck-changed.ts')) { require('node:fs').writeFileSync(${JSON.stringify(observed)}, String(opts.timeout ?? 'missing')); opts = { ...opts, timeout: 200 }; } return original(cmd, args, opts); };\n`;
    const child = spawnSync(process.execPath, ['-e', prefix + script], { cwd: repo, encoding: 'utf8', timeout: 30000, env: { ...process.env, SCENE_DIAGNOSTIC: diagnostic ? 'yes' : 'no' } });
    const match = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(child.stdout ?? '');
    if (match) payload = JSON.parse(match[1]!);
    return { kind: 'done', rc: child.status ?? 1, stdout: child.stdout ?? '', stderr: child.stderr ?? '' };
  } });
  if ('busy' in outcome) throw new Error(`Pregate was busy: ${outcome.busy}`);
  const finished = finish(store, job.key, job.attempt, outcome, now);
  if (!diagnostic) tick();
  return { budget: readFileSync(observed, 'utf8'), step: payload?.steps?.find(s => s.name === 'changed-tsc'), raw: payload?.changedTscRaw, failure: payload?.failure, deltaParent: payload?.deltaParent, expectedParent: parentHead, outcome, finished, launched, job: store.read(job.key) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50605', title: 'Changed-tsc timeout is classified from the real pregate receipt',
  async run(ctx) {
    const plain = runCase(ctx.universeRoot, false), diagnostic = runCase(ctx.universeRoot, true);
    const delta = runCase(ctx.universeRoot, false, true), deltaDiagnostic = runCase(ctx.universeRoot, true, true);
    ctx.recorder.event('timeout', { plain, diagnostic, delta, deltaDiagnostic });
    const failures: string[] = [];
    if (plain.budget !== '900000' || plain.step?.timedOut !== true) failures.push(`C1 expected 900000ms and timedOut=true, observed budget=${plain.budget} timedOut=${plain.step?.timedOut}`);
    if (!String(plain.raw).includes('checker started') || !String(plain.outcome.why).includes('infra pregate-unmeasured') || !String(plain.outcome.outTail).includes('checker started')) failures.push(`E1 expected output retained in infra retry, observed raw=${plain.raw} outcome=${plain.outcome.why} outTail=${plain.outcome.outTail}`);
    if (!String(diagnostic.raw).includes('error TS2322') || !('receiptPath' in diagnostic.outcome) || diagnostic.failure !== 'changed-tsc') failures.push(`U1 expected diagnostic and RED receipt from shipped job, observed raw=${diagnostic.raw} outcome=${diagnostic.outcome.why}`);
    if (plain.budget !== '900000' || plain.step?.timedOut !== true || plain.launched.join(',') !== 'one,two' || plain.job?.infraAttempts !== 1) failures.push(`U1 expected 900000ms timeout and retry launched one,two with infraAttempts=1, observed budget=${plain.budget} timedOut=${plain.step?.timedOut} launched=${plain.launched} infraAttempts=${plain.job?.infraAttempts}`);
    if (diagnostic.budget !== '900000' || diagnostic.step?.timedOut !== true) failures.push(`E1 expected diagnostic case timed out at 900000ms, observed budget=${diagnostic.budget} timedOut=${diagnostic.step?.timedOut}`);
    if (delta.deltaParent !== delta.expectedParent || delta.budget !== '900000' || delta.step?.timedOut !== true || !String(delta.outcome.why).includes('infra pregate-unmeasured')) failures.push(`C1-delta expected delta parent and 900000ms timeout with infra retry, observed parent=${delta.deltaParent} budget=${delta.budget} timedOut=${delta.step?.timedOut} outcome=${delta.outcome.why}`);
    if (deltaDiagnostic.deltaParent !== deltaDiagnostic.expectedParent || !String(deltaDiagnostic.raw).includes('error TS2322') || !('receiptPath' in deltaDiagnostic.outcome)) failures.push(`E1-delta expected delta diagnostic and RED receipt, observed parent=${deltaDiagnostic.deltaParent} raw=${deltaDiagnostic.raw} outcome=${deltaDiagnostic.outcome.why}`);
    if (delta.budget !== '900000' || delta.step?.timedOut !== true || delta.launched.join(',') !== 'one,two' || delta.job?.infraAttempts !== 1) failures.push(`U1-delta expected 900000ms timeout and retry launched one,two with infraAttempts=1, observed budget=${delta.budget} timedOut=${delta.step?.timedOut} launched=${delta.launched} infraAttempts=${delta.job?.infraAttempts}`);
    if (deltaDiagnostic.budget !== '900000' || deltaDiagnostic.step?.timedOut !== true) failures.push(`E1-delta expected diagnostic case timed out at 900000ms, observed budget=${deltaDiagnostic.budget} timedOut=${deltaDiagnostic.step?.timedOut}`);
    if (!String(diagnostic.raw).includes('error TS2322') || !('receiptPath' in diagnostic.outcome) || !String(plain.outcome.why).includes('infra pregate-unmeasured')) failures.push(`E1 expected diagnostic RED and diagnostic-free infra retry, observed diagnostic=${JSON.stringify(diagnostic.outcome)} plain=${JSON.stringify(plain.outcome)}`);
    const remedy = runRemedyCli(ctx.universeRoot);
    const cleanCli = remedy.clean.status === 0 && remedy.clean.output.includes('변경 .ts 1개 관측') && remedy.clean.output.includes('[tsc-gate] PASS') && remedy.clean.output.includes('PWA env') && remedy.clean.output.includes('overlay dts=');
    if (!cleanCli) failures.push(`C1-remedy expected real kit-only changed-tsc PASS with PWA env, observed exit=${remedy.clean.status} output=${remedy.clean.output}`);
    if (remedy.broken.status !== 1 || !/apps\/desktop\/src\/doctor-remedy\.ts\(\d+,\d+\): error TS2322/.test(remedy.broken.output)) failures.push(`E2-remedy expected changed doctor-remedy TS2322 RED, observed exit=${remedy.broken.status} output=${remedy.broken.output}`);
    if (!cleanCli || !remedy.clean.output.includes('판정 = tsgo PASS')) failures.push(`U1-remedy expected real CLI kit-only compiler PASS without shadow, observed exit=${remedy.clean.status} output=${remedy.clean.output}`);
    const line = failures.map(f => f.replaceAll('\n', '\\n').replaceAll('\r', '\\r')).join('\u2028');
    return failures.length ? { ok: false, reason: line, diff: line } : { ok: true };
  },
}];
