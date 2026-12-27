// LAND-RUN-NO-RESULT-VERSION-DIR-SWAP — the scene (12-17 21:19~21:20 KST: land-run ×3 ⊕ land-finisher died «no land result (exit 1)»).
// Cause (logs · stat): the rail reinstalled the same name versions/0.4.18-dev.0-75c7796884b8 at 21:20:03 (folder made 21:08) and
// `bun add` rewrote node_modules/elanous inside the live folder → running jobs hit ENOENT (land-desk.ts · uv_cwd · a missing module).
// U1/C1: the shipped scripts/install.sh installs a package into a temp prefix · a fake land-run job starts from that folder
// (cwd inside it · reads its land-desk.ts by absolute and by relative path in a loop) · the same name is installed again
// mid-run → the job sees no ENOENT and no lost cwd, the folder now carries the new copy, and the running copy sits aside
// under versions/.retired-* for prune. No shadow mode: the real installer and a real child process.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveDeskStore, liveLaunch, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const VERSION = '9.9.9-sim.0';
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });

function packageTarball(root: string, mark: string): string {
  const dir = join(root, `pkg-${mark}`, 'package');
  mkdirSync(join(dir, 'bin'), { recursive: true });
  mkdirSync(join(dir, 'src', 'land'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'elanous', version: VERSION, bin: { elanous: 'bin/elanous.mjs' } }));
  // The installer calls `elanous bootstrap` and `elanous doctor --json` through the installed wrapper.
  writeFileSync(join(dir, 'bin', 'elanous.mjs'), `const a = process.argv.slice(2);\nif (a[0] === 'doctor') console.log(JSON.stringify({ ok: true, readiness: { items: [] } }));\n`);
  writeFileSync(join(dir, 'src', 'land', 'land-desk.ts'), `export const mark = '${mark}';\n`);
  const tgz = join(root, `elanous-${mark}.tgz`);
  const packed = spawnSync('tar', ['-czf', tgz, '-C', dirname(dir), 'package'], { encoding: 'utf8' });
  if (packed.status !== 0) throw new Error(`tar: ${packed.stderr}`);
  return tgz;
}

function install(root: string, prefix: string, tgz: string, installer: string): { status: number | null; stderr: string } {
  const home = join(root, 'home'); mkdirSync(home, { recursive: true });
  const fakeBin = join(root, 'fake-bin'); mkdirSync(fakeBin, { recursive: true });
  // The installer's final auth hint must not consult the host's GitHub account.
  writeFileSync(join(fakeBin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const r = spawnSync('bash', [installer, '--yes', '--no-modify-path', '--prefix', prefix, '--source', tgz], {
    encoding: 'utf8', timeout: 120_000,
    env: { PATH: `${fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, TMPDIR: root, NODE_ENV: 'test', ELANOUS_SHELL_STARTUP: join(home, '.bashrc'), ELANOUS_INSTALL_SOURCE: '' },
  });
  return { status: r.status, stderr: `${r.stderr ?? ''}${r.error ? String(r.error) : ''}` };
}

/** A land-run stand-in: cwd inside the version folder, reading land-desk.ts until told to stop. */
const JOB = `
const { readFileSync, existsSync, writeFileSync } = require('node:fs');
const [abs, stop, ready, out] = process.argv.slice(-4);
const errors = []; let reads = 0;
writeFileSync(ready, '1');
const tick = () => {
  try { process.cwd(); } catch (e) { errors.push('cwd ' + e.code); }
  for (const p of [abs, 'src/land/land-desk.ts']) { try {
    const source = readFileSync(p, 'utf8');
    if (p !== abs && !source.includes("'A'")) errors.push('cwd switched versions');
    reads++;
  } catch (e) { errors.push(p + ' ' + e.code); } }
  if (existsSync(stop)) { writeFileSync(out, JSON.stringify({ reads, errors: [...new Set(errors)] })); process.exit(0); }
  setTimeout(tick, 5);
};
tick();
`;

export async function runVersionDirSwap(root: string, installer = join(REPO, 'scripts', 'install.sh')): Promise<SimWorldScenarioOutcome & { observed?: Record<string, unknown> }> {
  mkdirSync(root, { recursive: true });
  const prefix = join(root, 'prefix');
  const first = install(root, prefix, packageTarball(root, 'A'), installer);
  if (first.status !== 0) return fail('first install', first);
  const pkgDir = join(prefix, 'versions', VERSION, 'node_modules', 'elanous');
  const abs = join(pkgDir, 'src', 'land', 'land-desk.ts');
  const stop = join(root, 'stop'); const ready = join(root, 'ready'); const out = join(root, 'job.json');
  const job = spawn(process.execPath, ['-e', JOB, abs, stop, ready, out], { cwd: pkgDir, stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise<number | null>((done) => job.once('exit', done));
  for (let i = 0; i < 400 && !existsSync(ready); i++) await new Promise((r) => setTimeout(r, 10));
  if (!existsSync(ready)) { job.kill(); return fail('fake land-run job did not start', {}); }
  // The same name again, mid-run (rail reinstall of one commit · a repair · a re-run release).
  const second = install(root, prefix, packageTarball(root, 'B'), installer);
  writeFileSync(stop, '1');
  const code = await Promise.race([exited, new Promise<null>((r) => setTimeout(() => r(null), 10_000))]);
  if (code === null) job.kill();
  const result = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { reads: number; errors: string[] } : { reads: 0, errors: [`job exit ${code}`] };
  const current = existsSync(abs) ? readFileSync(abs, 'utf8') : 'missing';
  const versions = existsSync(join(prefix, 'versions')) ? readdirSync(join(prefix, 'versions')).sort() : [];
  const observed = { secondInstall: second.status, jobErrors: result.errors, reads: result.reads, currentMark: current.trim(), versions };
  if (second.status !== 0) return { ...fail('second install', { ...observed, stderr: second.stderr.slice(-600) }), observed };
  if (code !== 0 || !result.reads || result.errors.length) return { ...fail('running job lost its version folder', observed), observed };
  if (!current.includes("'B'")) return { ...fail('folder does not carry the new copy', observed), observed };
  if (!versions.some((v) => v.startsWith(`.retired-${VERSION}-`)) || versions.some((v) => v.startsWith('.stage-'))) return { ...fail('running copy not set aside for prune', observed), observed };
  return { ok: true, observed };
}

// Force the fallback too: a running child switches current and loses its own version before its lazy read.
function forcedRemoval(ctx: SimWorldScenarioContext, kind: 'land-run' | 'land-finisher'): SimWorldScenarioOutcome {
  const root = join(ctx.universeRoot, kind);
  const entry = 'node_modules/elanous/bin/elanous.mjs';
  const old = join(root, 'versions', 'A');
  const bin = join(old, entry);
  const replacement = join(root, 'versions', 'B', entry);
  mkdirSync(dirname(bin), { recursive: true });
  mkdirSync(dirname(replacement), { recursive: true });
  const current = join(root, 'current');
  symlinkSync(old, current);
  writeFileSync(bin, `
    import { unlinkSync, symlinkSync, rmSync, readFileSync } from 'node:fs';
    unlinkSync(${JSON.stringify(current)});
    symlinkSync('versions/B', ${JSON.stringify(current)});
    rmSync(${JSON.stringify(old)}, { recursive: true });
    readFileSync(new URL('../src/land-graph/land-desk.ts', import.meta.url));
  `);
  writeFileSync(replacement, `
    console.log(JSON.stringify(process.argv[4] === 'land-one'
      ? { rc: 0, text: 'B' } : { result: { jobs: {}, outcomes: [], mark: 'B' } }));
  `);
  const store = liveDeskStore(root);
  const { job } = submit(store, loadJobKinds(), { kind, by: 'sim', params: {
    pr: '42', head: 'a'.repeat(40), n: '1', retry: '0', batch: 'batch-1',
  } }, Date.now());
  store.write({ ...job, status: 'running', host: 'sim' });
  const retry = runJobOnce(root, job.key, Date.now, { landBin: bin });
  const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8');
  ctx.recorder.event('version-loss', { kind, status: retry?.status, infraAttempts: retry?.infraAttempts });
  if (existsSync(old) || retry?.status !== 'queued' || retry.attempt !== 2 || retry.infraAttempts !== 1
      || !events.includes('"why":"infra version-swap"') || events.includes('no land result (exit 1)')) {
    return fail('version loss did not requeue as infrastructure', { retry, events });
  }
  let selected: string | undefined;
  liveLaunch(retry, (_args, opts) => {
    selected = opts?.bin;
    return { pid: 42, on() {}, unref() {} } as unknown as ReturnType<typeof spawn>;
  }, bin);
  if (selected !== join(current, entry)) return fail('retry missed current install', { selected });
  store.write({ ...retry, status: 'running', host: 'sim' });
  const done = runJobOnce(root, job.key, Date.now, { landBin: selected });
  if (done?.status !== 'done' || done.result?.rc !== 0 || !done.result.receiptPath) return fail('retry failed', done);
  const receipt = JSON.parse(readFileSync(done.result.receiptPath, 'utf8'));
  if (receipt.attempt !== 2 || (kind === 'land-run' ? receipt.text : receipt.result?.mark) !== 'B') return fail('wrong retry receipt', receipt);
  return { ok: true };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const r = await runVersionDirSwap(join(ctx.universeRoot, 'version-dir-swap'));
  ctx.recorder.event('version-dir-swap', ((r as { observed?: Record<string, unknown> }).observed ?? {}) as Record<string, unknown>);
  if (!r.ok) return { ok: false, reason: r.reason, diff: r.diff };
  const land = forcedRemoval(ctx, 'land-run');
  return land.ok ? forcedRemoval(ctx, 'land-finisher') : land;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LAND-RUN-NO-RESULT-VERSION-DIR-SWAP', title: 'LAND-RUN-NO-RESULT-VERSION-DIR-SWAP: reinstalling the same version name mid-run never pulls the folder out from under a running land job', run },
];
