// OWN-TEST-HAS-A-LIMIT — S: the light check runs the PR's own tests and the required scenes in one process without a limit.
// C: 12-28 and 12-29, checks stood in one of these files until their 15 minutes were over; the answer was «out of time», without the file's name.
// Q: which file was it, and what of the others? A: each file runs alone with a limit; one that stands still is named «not measured», the others go on, and the
// same file on a second server is the PR's answer. Real: the check's script, git, bun test, the receipt. Replaced: the type checker and the server.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Job } from '../../../kit/gate-desk/index.js';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OWN-TEST-HAS-A-LIMIT', title: 'One own test that stands still is named and does not keep the others from running',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), log = join(ctx.universeRoot, 'ran.log'), seat = join(ctx.universeRoot, 'seat'), red: string[] = [];
    mkdirSync(repo, { recursive: true });
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text); };
    const own = (name: string, body = '') => put(`src/${name}.test.ts`, `import { appendFileSync } from 'node:fs'; import { expect, test } from 'bun:test';
test('${name}', async () => { appendFileSync(${JSON.stringify(log)}, '${name}\\n'); expect(1).toBe(1); ${body} }, 600_000);\n`);
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n'); put('notes.md', 'x\n');
    git('add', '-A'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const check = (host: string, stoppedHosts?: Job['stoppedHosts']) => {
      const head = git('rev-parse', 'HEAD'), at = new Date().toISOString(); git('checkout', '-q', '--detach'); writeFileSync(log, '');
      const job = { schema: 1, key: `pregate-light-${host}`, kind: 'pregate-light', by: 'OP', params: { pr: '7', head }, status: 'running', attempt: stoppedHosts ? 2 : 1, host, submittedAt: at, queuedAt: at, updatedAt: at, ...(stoppedHosts ? { stoppedHosts } : {}) } as Job;
      const out = runPregateLightJob(job, { stateRoot: join(ctx.universeRoot, 'state'), seatState: seat, timeoutMs: 60_000, ratchet: null, ensureCommit: () => ({ ok: true }), delta: () => null,
        runRemote: (_head, script) => {
          const short = script.replace(/ownMs = \d+/u, 'ownMs = 3000');
          const r = spawnSync(process.execPath, ['-e', short], { cwd: repo, encoding: 'utf8', timeout: 45_000, env: { ...process.env, CLAUDECODE: undefined, AGENT: undefined, REPL_ID: undefined } });
          return r.error ? { kind: 'infra', reason: 'remote-run-timeout', stage: 'run-timeout' } : { kind: 'done', rc: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
        } });
      const path = 'receiptPath' in out ? out.receiptPath : undefined;
      return { out: out as { rc: number | null; why?: string; stoppedWhy?: string }, ran: readFileSync(log, 'utf8').trim().split('\n').sort().join(' '), receipt: path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as { status?: string; failure?: string } : null };
    };
    own('a'); own('b', 'await Bun.sleep(300_000);'); own('c'); git('add', '-A'); git('commit', '-qm', 'one of three stands still');
    const first = check('one');
    ctx.recorder.event('own-limit.first', { rc: first.out.rc, ran: first.ran, status: first.receipt?.status });
    if (first.ran !== 'a b c') red.push(`C1: the files beside one that stands still did not run: ${first.ran}`);
    if (first.out.rc !== null || !first.out.stoppedWhy?.endsWith('stood longer than its limit: src/b.test.ts')) red.push(`C1: the file that stands still is not named as «not measured»: ${JSON.stringify(first.out).slice(0, 400)}`);
    const second = check('two', { [first.out.stoppedWhy ?? '']: ['one'] });
    ctx.recorder.event('own-limit.second', { rc: second.out.rc, status: second.receipt?.status });
    if (second.out.rc !== 1 || second.receipt?.status !== 'RED') red.push(`U1: the same file on two servers is not the PR's answer: ${JSON.stringify(second.out).slice(0, 400)}`);
    git('checkout', '-q', 'main'); own('b'); git('add', '-A'); git('commit', '-qm', 'repaired');
    const good = check('one');
    ctx.recorder.event('own-limit.repaired', { rc: good.out.rc, ran: good.ran });
    if (good.out.rc !== 0 || good.ran !== 'a b c') red.push(`E1: three files that end are not a pass: ${JSON.stringify(good.out).slice(0, 400)}`);
    return red.length ? simWorldFailure(red.join(' · ')) : { ok: true };
  },
}];
