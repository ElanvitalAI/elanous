// HQ-CLI-RESIDENT (0.4.5 P0) — scene: HQ callers are answered by the resident gate without starting bun; any miss runs the CLI.
// Real pieces: the launcher fast path (bin/hq-fast.sh sourced by /bin/sh ⊕ real curl), the gate over HTTP (createHqGate on
// 127.0.0.1), the gate thread (worker.ts in a real Worker) running the real ledger door. Stand-ins: the read model's answers
// and the «bun» the launcher would exec (a script that leaves a mark). Expectations are literals (rule 11). No shadow mode.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHqGate, FALLBACK_HQ_GATE_POLICY, hqGatePolicyPath, liveHqGatePolicy, parseHqQuery, type HqQuery } from './index.js';
import { createWorkerRunner } from './worker-client.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../nexus/default-port.js';

const REPO = join(import.meta.dir, '..', '..', '..');
const FAST = join(REPO, 'bin', 'hq-fast.sh');
const T = mkdtempSync(join(tmpdir(), 'hq-cli-resident-'));
const MARK = join(T, 'bun-ran');
const LAUNCHER = join(T, 'eln');
let server: ReturnType<typeof Bun.serve>;
const asked: string[] = [];

beforeAll(() => {
  // The launcher install.sh writes, with «bun» = a stand-in that leaves a mark (the CLI path).
  const fakeBun = join(T, 'fake-bun');
  writeFileSync(fakeBun, `#!/bin/sh\necho "bun $*" >> '${MARK}'\necho 'via bun'\nexit 0\n`);
  chmodSync(fakeBun, 0o755);
  writeFileSync(LAUNCHER, `#!/bin/sh\n# elanous-wrapper\n[ -r '${FAST}' ] && . '${FAST}'\nexec '${fakeBun}' "$@"\n`);
  chmodSync(LAUNCHER, 0o755);
  const gate = createHqGate({
    policy: () => FALLBACK_HQ_GATE_POLICY,
    run: async (q: HqQuery) => {
      asked.push(q.query === 'work-next' ? `work-next ${q.seat} json=${q.json}` : q.query === 'msg-list' ? `msg-list ${q.argv.join(' ')}` : q.query === 'hq-tool' ? `hq-tool ${q.seat}@${q.host} ${q.runtime}` : q.query);
      if (q.query === 'work-next' && q.seat === 'HAND-CLAIM') return { kind: 'needs-cli', why: 'claimable C-1', ageMs: 0 };
      if (q.query === 'hq-tool') return { kind: 'answered', code: 0, stdout: 'ELN-HQ-ANSWER {"ok":true,"result":{"codex-a":{"pace":0.4}}}\n', stderr: '', ageMs: 0, source: 'door' };
      if (q.query === 'msg-list') return { kind: 'answered', code: 0, stdout: 'No messages.\n', stderr: '+2 더 · --after 41\n', ageMs: 0, source: 'ledger' };
      return { kind: 'answered', code: 3, stdout: '{"code":3,"line":"일감 0"}\n', stderr: '', ageMs: 120, source: 'cache' };
    },
  });
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r) => gate.handle(r) });
});
afterAll(() => { server.stop(true); rmSync(T, { recursive: true, force: true }); });

async function eln(args: string[], env: Record<string, string> = {}, cwd = T, gateUrl = `http://127.0.0.1:${server.port}`): Promise<{ rc: number; out: string; err: string; bun: string }> {
  rmSync(MARK, { force: true });
  const p = Bun.spawn(['/bin/sh', LAUNCHER, ...args], {
    cwd, env: { PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin', HOME: T, ELANOUS_HQ_GATE_URL: gateUrl, ...env }, stdout: 'pipe', stderr: 'pipe',
  });
  const [out, err, rc] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { rc, out, err, bun: existsSync(MARK) ? readFileSync(MARK, 'utf8') : '' };
}

describe('lever 1 · the launcher asks the resident gate before bun', () => {
  test('a hand tab\'s `work next --seat HAND-07 --json` is answered by nexus: the CLI text and exit code, bun never starts', async () => {
    const r = await eln(['work', 'next', '--seat', 'HAND-07', '--json']);
    expect([r.rc, r.out, r.bun]).toEqual([3, '{"code":3,"line":"일감 0"}\n', '']);
    expect(asked.at(-1)).toBe('work-next HAND-07 json=true');
  });
  test('a remote hand\'s ssh `work hq-tool` (wrapper marks set) → the door answer line, exit 0, no bun', async () => {
    const r = await eln(['work', 'hq-tool', 'account-pace', '--args-b64', 'e30=', '--surface', 'tui'], { ELANOUS_TRACK: 'HAND-21', ELANOUS_REMOTE_HOST: 'msb1' });
    expect([r.rc, r.out, r.bun]).toEqual([0, 'ELN-HQ-ANSWER {"ok":true,"result":{"codex-a":{"pace":0.4}}}\n', '']);
    expect(asked.at(-1)).toBe('hq-tool HAND-21@msb1 account-pace');
  });
  test('msg list: stdout and the CLI\'s stderr line', async () => {
    const r = await eln(['msg', 'list', '--to', 'HAND-07']);
    expect([r.rc, r.out, r.err, r.bun]).toEqual([0, 'No messages.\n', '+2 더 · --after 41\n', '']);
  });
  test('every miss runs bun with the same argv: a claim · nexus down · not a gate query · hq-tool without the marks', async () => {
    expect((await eln(['work', 'next', '--seat', 'HAND-CLAIM'])).bun).toBe('bun work next --seat HAND-CLAIM\n');
    const dead = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
    const port = dead.port; dead.stop(true);
    expect((await eln(['work', 'next', '--seat', 'HAND-07'], {}, T, `http://127.0.0.1:${port}`)).bun).toBe('bun work next --seat HAND-07\n');
    const before = asked.length;
    expect((await eln(['release', 'checklist', 'status', '--json'])).bun).toBe('bun release checklist status --json\n');
    expect((await eln(['work', 'hq-tool', 'msg_list', '--args-b64', 'e30='], { ELANOUS_TRACK: 'HAND-21' })).bun).toBe('bun work hq-tool msg_list --args-b64 e30=\n');
    expect(asked.length - before).toBe(0);
  });
  test('another universe or a remote hand\'s seat folder never asks the gate', async () => {
    const before = asked.length;
    expect((await eln(['work', 'next', '--seat', 'HAND-07'], { ELANOUS_CONFIG_DIR: join(T, 'cfg') })).out).toBe('via bun\n');
    expect((await eln(['work', 'next', '--seat', 'HAND-07'], { ELANOUS_STATE_DIR: join(T, 'other') })).out).toBe('via bun\n');
    expect((await eln(['work', 'next', '--seat', 'HAND-07'], { ELANOUS_HQ_GATE_OFF: '1' })).out).toBe('via bun\n');
    expect((await eln(['--test', 'work', 'next'])).out).toBe('via bun\n');
    const seat = join(T, 'elanous-hq', 'seats', 'HAND-31');
    mkdirSync(join(seat, '.hq-bin'), { recursive: true });
    writeFileSync(join(seat, '.hq-bin', 'eln'), '#!/bin/sh\n'); chmodSync(join(seat, '.hq-bin', 'eln'), 0o755);
    mkdirSync(join(seat, 'wt'), { recursive: true });
    expect((await eln(['work', 'next', '--seat', 'HAND-31'], {}, join(seat, 'wt'))).out).toBe('via bun\n');
    expect(asked.length - before).toBe(0);
    // A test HOME next to a live nexus: the gate answers its own state root only → bun (the test universe's own CLI).
    const other = createHqGate({ policy: () => FALLBACK_HQ_GATE_POLICY, stateRoot: () => '/home/operator/.elanous', run: async () => { throw new Error('never asked'); } });
    const live = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (q) => other.handle(q) });
    try {
      expect((await eln(['work', 'next', '--seat', 'HAND-07'], {}, T, `http://127.0.0.1:${live.port}`)).out).toBe('via bun\n');
      expect(other.stats()).toMatchObject({ refused: 1, computed: 0 });
    } finally { live.stop(true); }
    // HQ's own seat folder (no .hq-bin) is answered.
    const hq = join(T, 'elanous-hq', 'seats', 'OP'); mkdirSync(hq, { recursive: true });
    expect((await eln(['work', 'next', '--seat', 'HAND-07'], {}, hq)).bun).toBe('');
  });
  test('the numbers the script carries are the product\'s: nexus port · curl budget over the gate budget · install.sh sources it', () => {
    const text = readFileSync(FAST, 'utf8');
    expect(DEFAULT_NEXUS_HTTP_PORT).toBe(31415);
    expect(text).toContain('${ELANOUS_HQ_GATE_URL:-http://127.0.0.1:31415}/hq/q');
    const maxTime = Number(/--max-time (\d+)/.exec(text)?.[1]);
    expect(maxTime * 1000).toBeGreaterThan(liveHqGatePolicy(hqGatePolicyPath()).queryTimeoutMs);
    expect(readFileSync(join(REPO, 'scripts', 'install.sh'), 'utf8')).toContain('node_modules/elanous/bin/hq-fast.sh');
  });
});

describe('lever 1 · the gate answers the ledger door', () => {
  test('parse: the door argv with the wrapper\'s marks · msg_ask stays on the CLI · no marks → CLI', () => {
    expect(parseHqQuery(['work', 'hq-tool', 'seat-mail-receipts', '--args-b64', 'eyJvcHMiOltdfQ==', '--surface', 'tui', '--request-id', 'a1b2c3d4-0000'], 'hand-21', FALLBACK_HQ_GATE_POLICY, 'msb1'))
      .toEqual({ query: 'hq-tool', seat: 'HAND-21', host: 'msb1', runtime: 'seat-mail-receipts', argsB64: 'eyJvcHMiOltdfQ==', surface: 'tui', requestId: 'a1b2c3d4-0000' });
    expect(parseHqQuery(['work', 'hq-tool', 'msg_ask', '--args-b64', 'e30='], 'HAND-21', FALLBACK_HQ_GATE_POLICY, 'msb1')).toEqual({ refuse: 'hq-tool: msg_ask stays on the CLI (hq-query-gate.yaml hqToolRefuse)' });
    expect(parseHqQuery(['work', 'hq-tool', 'msg_list', '--args-b64', 'e30='], 'HAND-21', FALLBACK_HQ_GATE_POLICY, '')).toEqual({ refuse: 'hq-tool: no seat or calling host (the wrapper\'s marks)' });
    expect(parseHqQuery(['work', 'hq-tool', 'msg_list', '--args-b64', 'e30=', '--force'], 'HAND-21', FALLBACK_HQ_GATE_POLICY, 'msb1')).toEqual({ refuse: 'hq-tool: an argument the gate does not read' });
  });
  test('the real gate thread runs the real door under the seat · the daemon\'s own env is untouched · a write is never shared', async () => {
    const before = process.env.ELANOUS_TRACK;
    const runner = createWorkerRunner(() => FALLBACK_HQ_GATE_POLICY);
    try {
      const q = parseHqQuery(['work', 'hq-tool', 'no-such-runtime', '--args-b64', 'e30='], 'HAND-21', FALLBACK_HQ_GATE_POLICY, 'msb1') as HqQuery;
      const a = await runner.run(q, 60_000);
      expect(a).toEqual({ kind: 'answered', code: 2, stdout: 'ELN-HQ-ANSWER {"ok":false,"error":"hq-tool: unknown ledger runtime no-such-runtime"}\n', stderr: '', ageMs: 0, source: 'door' });
      expect(process.env.ELANOUS_TRACK).toBe(before);
      expect(await runner.stats()).toMatchObject({ door: 1, dropped: 0, restarts: 0 });
    } finally { runner.close(); }
    const { hqQueryKey } = await import('./index.js');
    const w = { query: 'hq-tool', seat: 'HAND-21', host: 'msb1', runtime: 'msg_post', argsB64: 'e30=' } as const;
    expect(hqQueryKey(w) === hqQueryKey(w)).toBe(false);
    const r = { ...w, runtime: 'account-pace' } as const;
    expect(hqQueryKey(r)).toBe('hq-tool|HAND-21|account-pace||e30=');
  });
});

describe('lever 1 · a backlog no longer ends a healthy thread', () => {
  test('queued queries past their budget are dropped · queue age is not a wedge · a running query past workerWedgeMs is', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-gate-lane-'));
    const file = join(dir, 'w.ts');
    writeFileSync(file, [
      "import { parentPort } from 'node:worker_threads';",
      'let dropped = 0; let ran = 0;',
      "parentPort!.on('message', (r: any) => {",
      "  if (r.op === 'stats') { parentPort!.postMessage({ id: r.id, ok: true, stats: { dropped, ran } }); return; }",
      "  if (r.deadline !== undefined && Date.now() > r.deadline) { dropped++; parentPort!.postMessage({ id: r.id, ok: false, error: 'dropped' }); return; }",
      "  parentPort!.postMessage({ id: r.id, started: true }); ran++;",
      "  const ms = r.q.seat === 'SLOW' ? 300 : r.q.seat === 'STUCK' ? 900 : 5; const end = Date.now() + ms; while (Date.now() < end) { /* a blocking read */ }",
      "  parentPort!.postMessage({ id: r.id, ok: true, answer: { kind: 'answered', code: 3, stdout: 'ok ' + r.q.seat + '\\n', stderr: '', ageMs: 0, source: 'cache' } });",
      '});',
    ].join('\n'));
    const ended: string[] = [];
    const r = createWorkerRunner(() => ({ ...FALLBACK_HQ_GATE_POLICY, workerWedgeMs: 600 }), { url: new URL(`file://${file}`), log: (e, f) => { if (e !== 'walk-timeout') ended.push(`${e}:${String(f.why)}`); } });
    try {
      const slow = r.run({ query: 'work-next', seat: 'SLOW', json: false }, 2000);
      // Ten hands queue behind the slow walk with a 100 ms budget: all give up (503 → CLI) and none is computed later.
      const queued = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => r.run({ query: 'work-next', seat: `H${i}`, json: false }, 100)));
      expect(queued.every((q) => q.status === 'rejected')).toBe(true);
      expect(await slow).toMatchObject({ stdout: 'ok SLOW\n' });
      expect(await r.run({ query: 'work-next', seat: 'B', json: false }, 2000)).toMatchObject({ stdout: 'ok B\n' });
      expect(await r.stats()).toEqual({ dropped: 10, ran: 2, restarts: 0 });
      expect(ended).toEqual([]);
      // A query that runs past workerWedgeMs is a wedge: the next query gets a new thread.
      await expect(r.run({ query: 'work-next', seat: 'STUCK', json: false }, 100)).rejects.toThrow('no answer in 100 ms');
      await new Promise((res) => setTimeout(res, 650));
      expect(await r.run({ query: 'work-next', seat: 'C', json: false }, 2000)).toMatchObject({ stdout: 'ok C\n' });
      expect(ended).toEqual(['worker-ended:wedged']);
    } finally { r.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});
