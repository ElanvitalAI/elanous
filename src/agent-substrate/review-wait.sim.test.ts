// REVIEW-WAITS-IN-ONE-PROCESS · the real client (what the loop's process runs), the real shared process, the real placement and the
// real remote job script. Fakes: `ssh` on PATH (runs the command here), the review CLI of the body, the host list. POSIX only (ssh supervisor).
import { afterAll, afterEach, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeHostFacts } from '../guardian-agent/hosts.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { serveReviews, sharedSsh } from './review-wait-serve.js';
import { waiterSocket } from './review-wait.js';
import { createConnection } from 'node:net';
import { pinFixedReviewColumn } from '../kit/review-mix/fixed-column.fixture.js';

afterAll(pinFixedReviewColumn());
const here = import.meta.dir, CLIENT = join(here, 'review-wait.ts');
const cleanup: Array<() => void> = [];
afterEach(() => { for (const f of cleanup.splice(0)) f(); });
const until = async (what: string, ok: () => boolean, ms = 40_000) => {
  for (const end = Date.now() + ms; !ok();) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await Bun.sleep(50); }
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'review-wait-'))), bin = join(root, 'bin'), started = join(root, 'started'), open = join(root, 'open');
  for (const d of [bin, started, open]) mkdirSync(d);
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\nfor last; do :; done\nexec sh -c "$last"\n', { mode: 0o755 });
  const ledgerPath = resourceLedgerPath(root);
  writeHost({ op: 'add', host: 'body-a', by: 'GUARDIAN', health: 'ready', reason: 'Synthetic review body', addTags: ['role:review'] }, { ledgerPath });
  writeHostFacts([{ host: 'body-a', reachable: true, load1: 0, ncpu: 16, memAvailGb: 64, diskFreeMb: 90_000 }], new Date(), ledgerPath);
  // The body's review: it starts, waits until the test opens this PR, saves its result and answers.
  writeFileSync(join(root, 'review.ts'), `
    import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
    import { persistReviewedResult } from '${join(here, 'self-review-cli.ts')}';
    const pr = Number(process.argv.slice(2).find(a => /^\\d+$/.test(a))), head = String(pr % 10).repeat(40);
    appendFileSync('${root}/runs', pr + '\\n');
    writeFileSync('${started}/' + pr, String(process.pid));
    while (!existsSync('${open}/' + pr)) await Bun.sleep(50);
    const row = { pr, headCommit: head, currentHeadCommit: head, reviewed: true, verdict: pr % 2 ? 'fail' : 'warn', mustFix: pr % 2 ? ['틀린 곳 ' + pr] : [] };
    await persistReviewedResult({ enriched: row, pinnedHead: head, pr, lessonSignal: false,
      canonicalResultPath: '${root}/remote/review-results/pr-' + pr + '-' + head.slice(0, 12) + '.json', normalized: { result: row, count: 0 } });
    console.log(JSON.stringify(row)); process.exit(pr % 2);`);
  writeFileSync(join(root, 'cli'), `#!/bin/sh\nexec "${process.execPath}" "${root}/review.ts" "$@"\n`, { mode: 0o755 });
  // The shared process with a synthetic host list. Everything else is what the installed one runs.
  writeFileSync(join(root, 'serve.ts'), `
    import { appendFileSync } from 'node:fs';
    import { serveReviews, sharedRun } from '${join(here, 'review-wait-serve.ts')}';
    import { loadReviewPlacementPolicy } from '${join(here, 'review-placement.ts')}';
    appendFileSync('${root}/servers', process.pid + '\\n');
    appendFileSync('${root}/sources', process.env.ELANOUS_STATE_DIR_SOURCE + '\\n');
    const policy = { ...loadReviewPlacementPolicy(), sshConnectTimeoutSec: 2, loopBodyLimitSec: 120, remoteCwd: '${root}', remoteEntry: '${root}/cli', remoteConfigDir: '${root}/remote' };
    // source: #51754 synthetic host capacity for the concurrent review fixture
    const ports = () => ({ localHost: 'origin', hosts: () => ({ localCap: 0, hosts: [{ host: 'body-a', load1: 0, cap: 9, ncpu: 16 }] }), isHq: () => true, claimLocalAcp: () => null,
      relayFor: () => () => ({ refused: 'no relay' }), brainChoices: () => host => ({ ok: true, role: 'review', host, id: host, account: host, provider: '', model: '', billing: 'subscription', why: 'fixture', skipped: [], failoverLeft: 0 }),
      callId: () => crypto.randomUUID(), now: () => Date.now(), localFiles: () => null, takeFiles: () => {}, seedOutbox: () => null, overCapAllow: () => [],
      recordRetryFailure: (pr, head, reviewer, why) => appendFileSync('${root}/charged', pr + ' ' + why + '\\n'),
      mergeOutbox: async () => ({ appended: {}, jud: [] }), fail: () => {}, log: () => {} });
    console.log(await serveReviews(process.argv[2], sharedRun('${root}', ports, policy), Number(process.env.IDLE_MS)));
    process.exit(0);`);
  writeFileSync(join(root, 'client.ts'), `import { reviewClient } from '${CLIENT}';\nprocess.exitCode = await reviewClient(process.argv.slice(2), '${root}', '${root}/serve.ts');`);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, ELANOUS_STATE_DIR: join(root, 'other'), ELANOUS_STATE_DIR_SOURCE: 'derived', RESOURCE_FACTS_LEDGER: ledgerPath, IDLE_MS: '1500' };
  const servers = () => existsSync(join(root, 'servers')) ? readFileSync(join(root, 'servers'), 'utf8').trim().split('\n').map(Number) : [];
  const review = (pr: number) => {
    const child: ChildProcess = spawn(process.execPath, [join(root, 'client.ts'), 'self', 'review', String(pr), '--json', '--model', 'gpt-6.1-terra'], { env, cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    const r = { child, out: '', err: '', code: undefined as number | null | undefined };
    child.stdout!.setEncoding('utf8').on('data', d => { r.out += d; }); child.stderr!.setEncoding('utf8').on('data', d => { r.err += d; });
    child.on('close', code => { r.code = code; });
    return r;
  };
  const saved = (pr: number) => existsSync(join(root, 'review-results')) && readdirSync(join(root, 'review-results')).some(n => n.startsWith(`pr-${pr}-`));
  cleanup.push(() => { for (const pid of servers()) try { process.kill(pid); } catch { /* ended */ } for (const n of readdirSync(started)) writeFileSync(join(open, n), ''); rmSync(root, { recursive: true, force: true }); });
  const runs = () => readFileSync(join(root, 'runs'), 'utf8').trim().split('\n').map(Number).sort();
  return { bin, runs, review, servers, saved, sources: () => readFileSync(join(root, 'sources'), 'utf8').trim().split('\n'), started: (pr: number) => existsSync(join(started, String(pr))), finish: (pr: number) => writeFileSync(join(open, String(pr)), ''),
    charged: () => existsSync(join(root, 'charged')) ? readFileSync(join(root, 'charged'), 'utf8') : '' };
}

test('reviews started together wait in one process, and each gets its own answer and exit code', async () => {
  const w = world(), a = w.review(51001), b = w.review(51002), c = w.review(51003);
  await until('three reviews run at once', () => [51001, 51002, 51003].every(w.started) || [a, b, c].some(r => r.code !== undefined));
  expect([a, b, c].map(r => [r.code, r.err])).toEqual([[undefined, ''], [undefined, ''], [undefined, '']]);
  w.finish(51002);
  await until('the second answers while the others wait', () => b.code !== undefined);
  expect([a.code, b.code, c.code]).toEqual([undefined, 0, undefined]);
  // The caller of one review leaves (the loop stopped it). The others go on, and nobody is charged for it.
  c.child.kill('SIGTERM');
  await until('the third ends', () => c.code !== undefined);
  await Bun.sleep(3000);
  w.finish(51001);
  await until('the first answers', () => a.code !== undefined);
  expect([a.code, c.code]).toEqual([1, 143]);
  expect(JSON.parse(a.out)[0] ?? JSON.parse(a.out)).toMatchObject({ pr: 51001, verdict: 'fail', mustFix: ['틀린 곳 51001'] });
  expect([w.saved(51001), w.saved(51002), w.saved(51003), w.charged()]).toEqual([true, true, false, '']);
  // Its stopped wait did not count as a lost body: no second review of it began.
  expect(w.runs()).toEqual([51001, 51002, 51003]);
  expect(w.sources().every(source => source === 'explicit')).toBe(true);
  // At most one process is left serving. It ends by itself when nobody asks.
  await until('no shared process is left', () => w.servers().every(pid => !alive(pid)));
  expect(w.servers().length).toBeLessThanOrEqual(3);
}, 90_000);

test('a shared process that dies is a placement answer for its reviews, and the next review starts a new one', async () => {
  const w = world(), a = w.review(51011);
  await until('the review runs', () => w.started(51011) || a.code !== undefined);
  process.kill(w.servers()[0]!, 'SIGKILL');
  await until('the review ends', () => a.code !== undefined);
  expect([a.code, JSON.parse(a.out).refusal]).toEqual([75, 'review-placement-unavailable']);
  const b = w.review(51012);
  w.finish(51012);
  await until('the next review answers', () => b.code !== undefined);
  expect([b.code, w.saved(51012), w.servers().length]).toEqual([0, true, 2]);
}, 90_000);

test('the ssh of a caller that left stops and gives no answer, so nothing after it reads a lost body', async () => {
  const w = world(), path = process.env.PATH, gone = new AbortController();
  process.env.PATH = `${w.bin}:${path}`;
  try {
    const answers: unknown[] = [], ssh = sharedSsh(2, gone.signal, () => {});
    expect(await ssh('body-a', 'exit 3', {})).toMatchObject({ rc: 3 });
    void Promise.resolve(ssh('body-a', 'exec sleep 30', {})).then(r => answers.push(r));
    await Bun.sleep(200);
    gone.abort();
    void Promise.resolve(ssh('body-a', 'exit 0', {})).then(r => answers.push(r));
    await Bun.sleep(1000);
    expect(answers).toEqual([]);
  } finally { process.env.PATH = path; }
});

test('five processes that start at once over a dead socket file: one serves, and an installed build has its own socket', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-wait-one-')), path = join(dir, 's.sock');
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path, '');
  const served: number[] = [];
  const ends = [1, 2, 3, 4, 5].map(n => serveReviews(path, async () => { served.push(n); return 0; }, 1500));
  const ask = () => new Promise<void>((done, fail) => { const s = createConnection(path, () => s.write('{"argv":[],"env":{}}\n')); s.on('error', fail); s.on('data', () => {}); s.on('close', () => done()); });
  await Promise.any(ends);
  for (let i = 0; i < 4; i++) { await ask(); await Bun.sleep(100); }
  expect(new Set(served).size).toBe(1);
  expect((await Promise.all(ends)).sort()).toEqual(['already-served', 'already-served', 'already-served', 'already-served', 'served']);
  // The same files with another build (an install that changed only what they import) = another process.
  expect(waiterSocket(dir, dir, {}, 'a')).not.toBe(waiterSocket(dir, dir, {}, 'b'));
  expect(waiterSocket(dir, dir, {}, 'a')).toBe(waiterSocket(dir, dir, {}, 'a'));
}, 30_000);
