// MAIN-CHECK-OUTLIVES-TRAIN-BLOCK — on 12-23 07:11 the serve's intake did 473 s of synchronous work. The check of main lived in the same
// process: nothing newer was checked, and a check that had passed was read as a timeout, so an install waited 10 min for a green main.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { childMainStatus } from '../../../land-graph/train/main-refresh.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { sh } from '../../../land-graph/train/live.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'main-own-')); dirs.push(d); return d; };
const until = async (ok: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await Bun.sleep(25); return ok(); };
const lines = (f: string) => existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : [];
/** A stand-in bin that proves which command was started and then runs `body`. */
const bin = (d: string, body: string) => {
  const f = join(d, 'bin.ts');
  writeFileSync(f, `import { appendFileSync } from 'node:fs';
const out = ${JSON.stringify(join(d, 'out'))}; const say = (s: string) => appendFileSync(out, s + ' ' + Date.now() + '\\n');
say(process.argv.slice(2).join('-') + ' ' + process.pid);
process.once('disconnect', () => { say('serve-gone'); process.exit(0); });
${body}\n`);
  return f;
};

/** The shipped `eln land train main-status` on an isolated state root and repo. Only the check on the gate host is a stand-in. */
const realBin = (d: string, checkMs: number) => {
  const f = join(d, 'real.ts'), at = (p: string) => JSON.stringify(join(import.meta.dir, '../../../..', p));
  writeFileSync(f, `import { plugin } from 'bun'; import { appendFileSync, readFileSync } from 'node:fs';
plugin({ name: 'gate-host', setup(b) { b.onLoad({ filter: /land-graph\\/train\\/live\\.ts$/ }, ({ path }) => ({ loader: 'ts',
  contents: readFileSync(path, 'utf8').replace('export function mainVerifier(', 'export function shippedVerifier(') + \`
export function mainVerifier(root: string, prs: readonly PrInfo[], repo: string) {
  return { ...shippedVerifier(root, prs, repo), ready: () => true, poll: undefined, web: undefined, check: async (head: string) => {
    require('node:fs').appendFileSync(${JSON.stringify(join(d, 'out'))}, 'check ' + head + '\\\\n');
    await Bun.sleep(${checkMs}); return { rc: 0, out: 'RATCHET_OK' }; } };
}\` })); } });
await import(${at('bin/elanous.mjs')});\n`);
  return f;
};

test('the shipped command writes a green main while the serve is blocked, and finishes the check at work on stop', async () => {
  const d = dir(), repo = join(d, 'repo'), state = join(d, 'state'), file = join(state, 'land-rail', 'main-status.json');
  const git = (...a: string[]) => { const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }); if (r.status) throw Error(r.stderr); return r.stdout.trim(); };
  mkdirSync(repo); mkdirSync(state);
  git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'one'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const first = git('rev-parse', 'HEAD');
  expect((await setOpsValue({ key: 'main-red.yaml#poll_sec', value: 1, by: 'OP', why: 'scene' }, { stateRoot: state })).ok).toBeTrue();
  const keep = { LAND_TRAIN_REPO: process.env.LAND_TRAIN_REPO, ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR };
  let stop: ReturnType<typeof childMainStatus>;
  try {
    Object.assign(process.env, { LAND_TRAIN_REPO: repo, ELANOUS_STATE_DIR: state });
    stop = childMainStatus({ retryMs: 60_000, ledger: r => { throw Error(JSON.stringify(r)); }, bin: realBin(d, 1500) });
  } finally {
    for (const [k, v] of Object.entries(keep)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  const status = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { status: string; head: string } : null;
  let stopped = false;
  try {
    expect(await until(() => lines(join(d, 'out')).length > 0, 40_000)).toBeTrue();
    expect(status()).toBeNull();
    Bun.sleepSync(4000); // the serve's synchronous intake, longer than the check
    expect(status()).toMatchObject({ status: 'green', head: first });
    git('commit', '-q', '--allow-empty', '-m', 'two'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const second = git('rev-parse', 'HEAD');
    expect(await until(() => lines(join(d, 'out')).includes('check ' + second), 20_000)).toBeTrue();
    await stop(); stopped = true; // SIGTERM in the middle of the second check
    expect(status()).toMatchObject({ status: 'green', head: second });
  } finally { if (!stopped) await stop(); }
}, 90_000);

test('a check that dies is started again and leaves a row; stop() ends the restarts', async () => {
  const d = dir(), out = join(d, 'out'), rows: Record<string, unknown>[] = [];
  const stop = childMainStatus({ retryMs: 50, ledger: r => rows.push(r), bin: bin(d, 'setTimeout(() => process.exit(7), 20);') });
  expect(await until(() => lines(out).length >= 2)).toBeTrue();
  await stop();
  expect(rows[0]).toMatchObject({ event: 'train.main-status-child-ended', why: 'code 7' });
  const n = lines(out).length;
  await Bun.sleep(300);
  expect(lines(out).length).toBe(n);
});

test('the check ends when the serve is gone, so a new serve never meets an old one', async () => {
  const d = dir(), out = join(d, 'out');
  const serve = join(d, 'serve.ts');
  writeFileSync(serve, `const { childMainStatus } = await import(${JSON.stringify(join(import.meta.dir, '../../../land-graph/train/main-refresh.ts'))});
childMainStatus({ retryMs: 50, ledger() {}, bin: ${JSON.stringify(bin(d, 'setInterval(() => {}, 1000);'))} }); setInterval(() => {}, 1000);`);
  const p = Bun.spawn([process.execPath, serve], { stdout: 'ignore', stderr: 'ignore' });
  expect(await until(() => lines(out).length > 0)).toBeTrue();
  p.kill('SIGKILL'); // the supervisor's stall rule
  await p.exited;
  expect(await until(() => lines(out).some(l => l.startsWith('serve-gone')))).toBeTrue();
});

test('a check that finished while the loop was blocked keeps its own result, however late the deadline runs', async () => {
  // The child is gone and its whole output is in the pipe. Reading it takes more than one turn, so the overdue deadline runs first.
  // In a process of its own: the test runner's loop orders these turns differently.
  const f = join(dir(), 'late.ts');
  writeFileSync(f, `const { sh } = await import(${JSON.stringify(join(import.meta.dir, '../../../land-graph/train/live.ts'))});
const out = [];
for (const block of [1500, 1500, 1500, 700, 700, 700]) {
  const run = sh('bash', ['-c', 'head -c 60000 /dev/zero | tr "\\\\0" x; exit 0'], { timeoutMs: 600 }); // 출처: #51553 synthetic deadline shorter than the 700/1500 ms loop block
  Bun.sleepSync(block); const r = await run; out.push(r.rc + ':' + r.out.length);
}
console.log(out.join(' ')); process.exit(0);`);
  const p = Bun.spawn([process.execPath, f], { stdout: 'pipe', stderr: 'inherit' });
  expect((await new Response(p.stdout).text()).trim()).toBe(Array(6).fill('0:60000').join(' '));
  const slow = await sh('sleep', ['20'], { timeoutMs: 200, killGraceMs: 200 });
  expect(slow.rc).toBe(124); // a real timeout is still a timeout
}, 30_000);

test('an overdue child that exits 0 at 250ms against timeoutMs=200 is still killed with rc 124', async () => {
  const r = await sh('sleep', ['0.25'], { timeoutMs: 200, killGraceMs: 200 });
  expect(r.rc).toBe(124);
});
