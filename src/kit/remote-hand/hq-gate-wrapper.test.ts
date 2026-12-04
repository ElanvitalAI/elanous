// HQ-QUERY-GATE — the remote hand wrapper's read path, run for real (bash ⊕ curl ⊕ a gate on 127.0.0.1 · ssh is a stand-in).
// Expectations are literals (rule 11).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remoteHandWrapper } from './index.js';
import { createHqGate, FALLBACK_HQ_GATE_POLICY } from '../hq-query-gate/index.js';

const T = mkdtempSync(join(tmpdir(), 'hq-gate-wrapper-'));
const BIN = join(T, 'bin');
const SSH_LOG = join(T, 'ssh.log');
let server: ReturnType<typeof Bun.serve>;
const asked: string[] = [];

beforeAll(() => {
  mkdirSync(BIN, { recursive: true });
  // ssh stand-in: the CLI path — logs its call and answers like the CLI would.
  writeFileSync(join(BIN, 'ssh'), `#!/bin/sh\necho "ssh $*" >> '${SSH_LOG}'\necho 'via ssh'\nexit 0\n`);
  chmodSync(join(BIN, 'ssh'), 0o755);
  const gate = createHqGate({
    policy: () => FALLBACK_HQ_GATE_POLICY,
    run: async (q) => {
      asked.push(q.query === 'work-next' ? `work-next ${q.seat}` : q.query === 'msg-list' ? `msg-list ${q.argv.join(' ')}` : `hq-tool ${q.seat} ${q.runtime}`);
      if (q.query === 'work-next' && q.seat === 'HAND-CLAIM') return { kind: 'needs-cli', why: 'claimable C-1', ageMs: 0 };
      if (q.query === 'msg-list') return { kind: 'answered', code: 0, stdout: '[]\n', stderr: '+2 더 · --after 41\n', ageMs: 0, source: 'ledger' };
      return { kind: 'answered', code: 3, stdout: '일감 0 — HAND-07 claimable 0 (0.4.3)\n', stderr: '', ageMs: 840, source: 'cache' };
    },
  });
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r) => gate.handle(r) });
});
afterAll(() => { server.stop(true); });

async function runWrapper(seat: string, args: string[], gateUrl: string, gateDomain: string | undefined = 'tail00000.ts.net'): Promise<{ rc: number; out: string; err: string; ssh: string }> {
  const file = join(T, `w-${seat}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(file, remoteHandWrapper('mshq', seat, '/Users/x/elanous-hq/seats', gateDomain ? { gateDomain } : {}));
  chmodSync(file, 0o755);
  writeFileSync(SSH_LOG, '');
  const p = Bun.spawn(['bash', file, ...args], {
    env: { PATH: `${BIN}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`, HOME: T, ELANOUS_HQ_HOLDER: 'mshq', ELANOUS_HQ_GATE_URL: gateUrl, ELANOUS_HQ_WAIT_SECONDS: '0' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err, rc] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { rc, out, err, ssh: existsSync(SSH_LOG) ? readFileSync(SSH_LOG, 'utf8') : '' };
}

describe('remote hand wrapper — HQ gate first, ssh on any miss', () => {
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
    expect(r.ssh).toContain('ssh -o BatchMode=yes -o ConnectTimeout=8 mshq');
    expect(r.ssh).toContain('ELANOUS_TRACK=HAND-CLAIM');
  });
  test('nexus down (nothing listening) → the ssh path, rc 0', async () => {
    const dead = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
    const port = dead.port;
    dead.stop(true);
    const r = await runWrapper('HAND-07', ['work', 'next'], `http://127.0.0.1:${port}`);
    expect([r.rc, r.out]).toEqual([0, 'via ssh\n']);
    expect(r.ssh).toContain('ELANOUS_TRACK=HAND-07');
  });
  test('writes never touch the gate', async () => {
    const before = asked.length;
    const r = await runWrapper('HAND-07', ['msg', 'ack', '--to', 'HAND-07', '41'], `http://127.0.0.1:${server.port}`);
    expect([r.rc, r.out, asked.length - before]).toEqual([0, 'via ssh\n', 0]);
  });
  test('no gate domain → the wrapper has no gate path at all (the HQ-FOLLOWS-LEASE wrapper as is)', () => {
    const w = remoteHandWrapper('mshq', 'HAND-07', '/Users/x/elanous-hq/seats');
    expect(w.includes('gate_try')).toBe(false);
    const g = remoteHandWrapper('mshq', 'HAND-07', '/Users/x/elanous-hq/seats', { gateDomain: 'tail00000.ts.net' });
    expect(g).toContain('GATE_DOMAIN=tail00000.ts.net');
    expect(g).toContain('local base="${ELANOUS_HQ_GATE_URL:-https://$hq.$GATE_DOMAIN:31415}" d st e a');
    expect(() => remoteHandWrapper('mshq', 'HAND-07', '/x', { gateDomain: 'a;b' })).toThrow('remote hand: invalid gate domain a;b');
  });
});
