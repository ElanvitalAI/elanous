// HQ-QUERY-GATE — the remote hand wrapper's read path, run for real (bash ⊕ curl ⊕ a gate on 127.0.0.1 · ssh is a stand-in).
// Expectations are literals (rule 11).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkerRunner } from '../hq-query-gate/worker-client.js';
import { remoteHandWrapper } from './index.js';
import { createHqGate, FALLBACK_HQ_GATE_POLICY } from '../hq-query-gate/index.js';

const T = mkdtempSync(join(tmpdir(), 'hq-gate-wrapper-'));
const BIN = join(T, 'bin');
const SSH_LOG = join(T, 'ssh.log');
let server: ReturnType<typeof Bun.serve>;
const seenClientVersions: Array<string | null> = [];
const asked: string[] = [];
const models: Array<string | undefined> = [];

beforeAll(() => {
  mkdirSync(BIN, { recursive: true });
  // ssh stand-in: the CLI path — logs its call and answers like the CLI would.
  writeFileSync(join(BIN, 'ssh'), `#!/bin/sh\necho "ssh $*" >> '${SSH_LOG}'\ncase "$*" in *"msg post"*) cat ;; esac\necho 'via ssh'\nexit "\${FIXTURE_SSH_EXIT:-0}"\n`);
  chmodSync(join(BIN, 'ssh'), 0o755);
  const gate = createHqGate({
    policy: () => FALLBACK_HQ_GATE_POLICY,
    run: async (q) => {
      if (q.query === 'work-next') models.push(q.handModel);
      asked.push(q.query === 'work-next' ? `work-next ${q.seat}` : q.query === 'msg-list' ? `msg-list ${q.argv.join(' ')}` : q.query === 'hq-tool' ? `hq-tool ${q.seat} ${q.runtime}` : q.query);
      if (q.query === 'work-next' && q.seat === 'HAND-CLAIM') return { kind: 'needs-cli', why: 'claimable C-1', ageMs: 0 };
      if (q.query === 'msg-list') return { kind: 'answered', code: 0, stdout: '[]\n', stderr: '+2 더 · --after 41\n', ageMs: 0, source: 'ledger' };
      return { kind: 'answered', code: 3, stdout: '일감 0 — HAND-07 claimable 0 (0.4.3)\n', stderr: '', ageMs: 840, source: 'cache' };
    },
  });
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r) => { seenClientVersions.push(r.headers.get('x-eln-version')); return gate.handle(r); } });
});
afterAll(() => { server.stop(true); });

async function runWrapper(seat: string, args: string[], gateUrl: string, gateDomain: string | undefined = 'tail00000.ts.net', sshExit = 0): Promise<{ rc: number; out: string; err: string; ssh: string }> {
  const file = join(T, `w-${seat}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(file, remoteHandWrapper('mshq', seat, '/Users/x/elanous-hq/seats', gateDomain ? { gateDomain } : {}));
  chmodSync(file, 0o755);
  writeFileSync(SSH_LOG, '');
  const p = Bun.spawn(['bash', file, ...args], {
    env: { PATH: `${BIN}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`, HOME: T, ELANOUS_HQ_HOLDER: 'mshq', ELANOUS_HQ_GATE_URL: gateUrl, ELANOUS_HQ_WAIT_SECONDS: '0', FIXTURE_SSH_EXIT: String(sshExit) },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err, rc] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { rc, out, err, ssh: existsSync(SSH_LOG) ? readFileSync(SSH_LOG, 'utf8') : '' };
}

describe('remote hand wrapper — HQ gate first, ssh on any miss', () => {
  test('the locally observed model reaches both the gate and the CLI fallback', async () => {
    const bin = join(T, '.local/share/elanous/bin/eln');
    mkdirSync(join(T, '.local/share/elanous/bin'), { recursive: true });
    writeFileSync(bin, '#!/bin/sh\nprintf "sim-model\\n"\n', { mode: 0o755 });
    try {
      await runWrapper('HAND-07', ['work', 'next'], `http://127.0.0.1:${server.port}`);
      expect(models.at(-1)).toBe('sim-model');
      const claim = await runWrapper('HAND-CLAIM', ['work', 'next'], `http://127.0.0.1:${server.port}`);
      expect(claim.ssh).toContain('ELANOUS_HAND_MODEL=sim-model');
    } finally { rmSync(bin, { force: true }); }
  });
  test('work next answered by the gate: the CLI text, its exit code, no ssh', async () => {
    const r = await runWrapper('HAND-07', ['work', 'next'], `http://127.0.0.1:${server.port}`);
    expect([r.rc, r.out, r.ssh]).toEqual([3, '일감 0 — HAND-07 claimable 0 (0.4.3)\n', '']);
    expect(asked.at(-1)).toBe('work-next HAND-07');
  });
  test('msg list: stdout and the CLI\'s stderr line, exit 0, no ssh', async () => {
    const r = await runWrapper('HAND-07', ['msg', 'list', '--to', 'HAND-07', '--json'], `http://127.0.0.1:${server.port}`);
    expect([r.rc, r.out, r.err, r.ssh]).toEqual([0, '[]\n', '+2 더 · --after 41\n', '']);
    expect(asked.at(-1)).toBe('msg-list --to=HAND-07 --json');
  });
  test('a claim (409) → the ssh path runs the CLI', async () => {
    const r = await runWrapper('HAND-CLAIM', ['work', 'next'], `http://127.0.0.1:${server.port}`);
    expect([r.rc, r.out]).toEqual([0, 'via ssh\n']);
    expect(r.ssh).toMatch(/ssh .*-o BatchMode=yes -o ConnectTimeout=8 mshq/);
    expect(r.ssh).toContain('ELANOUS_TRACK=HAND-CLAIM');
  });
  test('timed-out walk → real 503 → wrapper falls back to ssh CLI', async () => {
    const worker = join(T, 'slow-walk.cjs');
    writeFileSync(worker, `const {parentPort}=require('node:worker_threads'); parentPort.on('message', m => { parentPort.postMessage({id:m.id,started:true}); setTimeout(() => parentPort.postMessage({id:m.id,ok:true,answer:{kind:'answered',code:0,stdout:'late',stderr:'',ageMs:0,source:'cache'}}), 3000); });`);
    const policy = { ...FALLBACK_HQ_GATE_POLICY, queryTimeoutMs: 250 };
    const runner = createWorkerRunner(() => policy, { url: pathToFileURL(worker) });
    const gate = createHqGate({ policy: () => policy, run: (q, ms) => runner.run(q, ms) });
    const statuses: number[] = [];
    const live = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async req => { const res = await gate.handle(req); statuses.push(res.status); return res; } });
    try {
      const url = `http://127.0.0.1:${live.port}`;
      const first = await fetch(`${url}/hq/q?a=work&a=next&seat=HAND-07`);
      expect(first.status).toBe(503);
      expect(await first.text()).toContain('no answer');
      const started = Date.now();
      const r = await runWrapper('HAND-07', ['work', 'next'], url);
      expect(statuses).toEqual([503, 503]);
      expect([r.rc, r.out]).toEqual([0, 'via ssh\n']);
      expect(r.ssh).toContain('ELANOUS_TRACK=HAND-07');
      expect(Date.now() - started).toBeLessThan(2000);
    } finally { live.stop(true); runner.close(); }
  });
  test('nexus down (nothing listening) → the ssh path, rc 0', async () => {
    const dead = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
    const port = dead.port;
    dead.stop(true);
    const r = await runWrapper('HAND-07', ['work', 'next'], `http://127.0.0.1:${port}`);
    expect([r.rc, r.out]).toEqual([0, 'via ssh\n']);
    expect(r.ssh).toContain('ELANOUS_TRACK=HAND-07');
  });
  test('ledger write uses the REST gate and never SSH', async () => {
    const r = await runWrapper('HAND-07', ['work', 'hq-tool', 'msg_post', '--args-b64', 'e30='], `http://127.0.0.1:${server.port}`);
    expect([r.rc, r.ssh, asked.at(-1)]).toEqual([3, '', 'hq-tool HAND-07 msg_post']);
  });
  test('ledger write with unavailable gate fails without SSH', async () => {
    const dead = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
    const port = dead.port;
    dead.stop(true);
    const r = await runWrapper('HAND-07', ['work', 'hq-tool', 'msg_post', '--args-b64', 'e30='], `http://127.0.0.1:${port}`);
    expect([r.rc, r.ssh]).toEqual([255, '']);
    expect(r.err).toContain('request may not have completed');
  });
  test('writes never touch the gate', async () => {
    const before = asked.length;
    const r = await runWrapper('HAND-07', ['msg', 'ack', '--to', 'HAND-07', '41'], `http://127.0.0.1:${server.port}`);
    expect([r.rc, r.out, asked.length - before]).toEqual([0, 'via ssh\n', 0]);
  });
  test('a forwarded URL works even without a provisioned domain', () => {
    const w = remoteHandWrapper('mshq', 'HAND-07', '/Users/x/elanous-hq/seats');
    expect(w.includes('gate_try')).toBe(true);
    const g = remoteHandWrapper('mshq', 'HAND-07', '/Users/x/elanous-hq/seats', { gateDomain: 'tail00000.ts.net' });
    expect(g).toContain('GATE_DOMAIN=tail00000.ts.net');
    expect(g).toContain('local base="${ledger_gate_url:-${ELANOUS_HQ_GATE_URL:-${GATE_DOMAIN:+https://$hq.$GATE_DOMAIN:31415}}}" d st e a');
    expect(() => remoteHandWrapper('mshq', 'HAND-07', '/x', { gateDomain: 'a;b' })).toThrow('remote hand: invalid gate domain a;b');
  });
});

test('a loopback gate reached over SSH is audited as SSH', async () => {
  const home = mkdtempSync(join(tmpdir(), 'hq-gate-ssh-audit-'));
  try {
    const wrapper = join(home, 'eln');
    writeFileSync(wrapper, remoteHandWrapper('fixture', 'HAND-AUDIT', home), { mode: 0o700 });
    writeFileSync(join(home, 'ssh'), '#!/bin/sh\necho hop >> "$HOME/hops"\nprintf "HTTP/1.1 200 OK\\r\\nx-eln-exit: 0\\r\\n\\r\\nanswer\\n"\n', { mode: 0o700 });
    const p = Bun.spawnSync(['bash', wrapper, 'work', 'next'], {
      env: { HOME: home, PATH: home + ':/usr/bin:/bin', ELANOUS_HQ_HOLDER: 'fixture', ELANOUS_HQ_WAIT_SECONDS: '0' },
    });
    expect(p.exitCode).toBe(0);
    expect(readFileSync(join(home, 'hops'), 'utf8')).toBe('hop\n');
    const audit = JSON.parse(readFileSync(join(home, '.elanous/hq-binding/forward.jsonl'), 'utf8'));
    expect(audit.transport).toBe('ssh-gate');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('forward audit preserves the local client version and an unreadable version is unknown', async () => {
  const pkg = join(T, '.local/share/elanous/current/node_modules/elanous/package.json');
  mkdirSync(join(T, '.local/share/elanous/current/node_modules/elanous'), { recursive: true });
  const auditPath = join(T, '.elanous/hq-binding/forward.jsonl');
  try {
    writeFileSync(pkg, '{"version":"0.4.27"}\n');
    await runWrapper('HAND-VERSION', ['work', 'next'], `http://127.0.0.1:${server.port}`);
    expect(seenClientVersions.at(-1)).toBe('0.4.27');
    writeFileSync(pkg, '{"version":"0.4.27"');
    await runWrapper('HAND-VERSION', ['fed', 'status'], `http://127.0.0.1:${server.port}`);
    rmSync(pkg);
    await runWrapper('HAND-VERSION', ['fed', 'status'], `http://127.0.0.1:${server.port}`);
    const rows = readFileSync(auditPath, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.seat === 'HAND-VERSION');
    expect(rows.map(row => [row.transport, row.clientVersion])).toEqual([['gate', '0.4.27'], ['ssh', 'unknown'], ['ssh', 'unknown']]);
  } finally { rmSync(pkg, { force: true }); }
});

test('PR-40171: wrapper forwards federation CLI calls, streams body files, and audits terminal failures once', async () => {
  const auditPath = join(T, '.elanous', 'hq-binding', 'forward.jsonl');
  const body = join(T, 'body with spaces.txt');
  writeFileSync(body, 'Synthetic message\n');
  const gate = `http://127.0.0.1:${server.port}`;
  const seat = 'HAND-COVERAGE';
  const fed = await runWrapper(seat, ['fed', 'status'], gate);
  expect(fed.ssh).toContain('fed status');
  expect(fed.ssh).toContain('ELANOUS_REMOTE_HOST=');
  const steward = await runWrapper(seat, ['steward', 'status'], gate, undefined, 255);
  expect(steward.rc).toBe(255);
  expect(steward.out).toBe('via ssh\n');
  const post = await runWrapper(seat, ['msg', 'post', '--body-file', body], gate, undefined, 7);
  expect(post.ssh).toContain('msg post --body-file -');
  expect([post.rc, post.out]).toEqual([7, 'Synthetic message\nvia ssh\n']);
  const audits = readFileSync(auditPath, 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).filter(row => row.seat === seat);
  expect(audits.map(({ command, exit, transport }) => [command, exit, transport])).toEqual([
    ['fed', 0, 'ssh'], ['steward', 255, 'ssh'], ['msg', 7, 'ssh'],
  ]);
});
