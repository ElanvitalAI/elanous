// HQ-QUERY-GATE — expectations are literals (independent of the product's own formatters · rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHqGate, FALLBACK_HQ_GATE_POLICY, hqGatePolicyPath, hqQueryKey, liveHqGatePolicy, parseHqGatePolicy, parseHqQuery, tailnetOrLoopback, type HqAnswer, type HqQuery } from './index.js';
import { createReadModel, formatWorkNextAnswer, heldBoards, type ReadModelDeps } from './read-model.js';
import { createWorkerRunner } from './worker-client.js';
import { hubRead } from './client.js';
import type { WorkNextContext } from '../work-pull/board-walk-live.js';
import type { BoardWorkNextResult, WorkNextBoards } from '../work-pull/board-walk.js';
import type { WorkNextDeps } from '../../steward/space/work-next.js';

test('caller deadline leaves time for fallback and never raises the worker policy limit', async () => {
  const budgets: number[] = [];
  const gate = createHqGate({ policy: () => FALLBACK_HQ_GATE_POLICY, run: async (_q, ms) => {
    budgets.push(ms);
    return { kind: 'answered', code: 3, stdout: '{}', stderr: '', ageMs: 0, source: 'test' };
  } });
  const url = 'http://local/hq/q?seat=HAND-07&a=work&a=next';
  await gate.handle(new Request(url, { headers: { 'x-eln-deadline-ms': String(Date.now() + 3000) } }));
  await gate.handle(new Request(url));
  // 출처: #54164 — a positive remainder must still give the worker a chance to run.
  expect(budgets[0]!).toBeGreaterThan(0);
  // 출처: #54164 — 3000ms caller deadline less the 2000ms fallback reserve leaves at most 1000ms.
  expect(budgets[0]!).toBeLessThanOrEqual(1000);
  expect(budgets[1]).toBe(5000);
});

test('nested gate read uses the remaining caller deadline', async () => {
  let received = false;
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => { received = true; return new Promise<Response>(() => {}); } });
  try {
    const start = Date.now();
    const answer = await Promise.race([Promise.resolve(hubRead(['work', 'next', '--seat', 'HAND-07'], {
      ELANOUS_STATE_DIR: '/test', ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_HQ_GATE_URL: `http://127.0.0.1:${server.port}`, ELANOUS_HQ_DEADLINE_MS: String(start + 150),
    })).then(() => 'completed'), Bun.sleep(1000).then(() => 'still waiting')]);
    expect(answer).toBe('completed');
    expect(received).toBe(true);
    expect(Date.now() - start).toBeLessThan(1000);
  } finally { server.stop(true); }
});

describe('policy', () => {
  test('the shipped YAML parses to the documented numbers', () => {
    const p = liveHqGatePolicy(hqGatePolicyPath());
    expect(p.slowTtlMs).toBe(60000);
    expect(p.ledgerMaxAgeMs).toBe(30000);
    expect(p.queryTimeoutMs).toBe(5000);
    expect(p.workerWedgeMs).toBe(120000);
    expect([...p.queries].sort()).toEqual(['checklist-status', 'hq-tool', 'msg-list', 'side-ls', 'work-next']);
    expect([...p.hqToolRefuse]).toEqual(['msg_ask']);
  });
  test('an unknown query or a bad number is refused · an unreadable file keeps the guard numbers', () => {
    expect(() => parseHqGatePolicy('version: 1\nslowTtlSeconds: 30\nledgerMaxAgeSeconds: 30\nqueryTimeoutMs: 5000\nworkerWedgeMs: 1\nqueries: [release-list]\n')).toThrow('unknown query release-list');
    expect(() => parseHqGatePolicy('version: 1\nslowTtlSeconds: 0\n')).toThrow('slowTtlSeconds');
    expect(liveHqGatePolicy('/nonexistent/hq-query-gate.yaml')).toBe(FALLBACK_HQ_GATE_POLICY);
  });
});

describe('parseHqQuery — the hand argv the gate answers', () => {
  test('work next: the seat from the wrapper, flags in both spellings', () => {
    expect(parseHqQuery(['work', 'next'], 'hand-07')).toEqual({ query: 'work-next', seat: 'HAND-07', json: false });
    expect(parseHqQuery(['work', 'next', '--json', '--version', '0.4.3', '--scope=TC'], 'HAND-07'))
      .toEqual({ query: 'work-next', seat: 'HAND-07', json: true, version: '0.4.3', scope: 'TC' });
    expect(parseHqQuery(['work', 'next', '--seat', 'HAND-09'], 'HAND-07')).toEqual({ query: 'work-next', seat: 'HAND-09', json: false });
  });
  test('work next carries each hand model without sharing answers across models', () => {
    const a = parseHqQuery(['work', 'next'], 'HAND-07', FALLBACK_HQ_GATE_POLICY, '', 'sim-a');
    const b = parseHqQuery(['work', 'next'], 'HAND-07', FALLBACK_HQ_GATE_POLICY, '', 'sim-b');
    expect(a).toEqual({ query: 'work-next', seat: 'HAND-07', json: false, handModel: 'sim-a' });
    if ('refuse' in a || 'refuse' in b) throw new Error('model transport was refused');
    expect(hqQueryKey(a)).not.toBe(hqQueryKey(b));
  });
  test('msg list: --to / --thread with the documented flags', () => {
    expect(parseHqQuery(['msg', 'list', '--to', 'HAND-07', '--json'], 'HAND-07')).toEqual({ query: 'msg-list', argv: ['--to=HAND-07', '--json'] });
    expect(parseHqQuery(['msg', 'list', '--thread=4410', '--limit', '20'], 'X')).toEqual({ query: 'msg-list', argv: ['--thread=4410', '--limit=20'] });
  });
  test('everything else goes to the CLI', () => {
    expect(parseHqQuery(['work', 'claim', 'CELL-1'], 'HAND-07')).toEqual({ refuse: 'not a gate query: work claim' });
    expect(parseHqQuery(['msg', 'ack', '--to', 'HAND-07', '12'], 'HAND-07')).toEqual({ refuse: 'not a gate query: msg ack' });
    expect(parseHqQuery(['work', 'next', '--force'], 'HAND-07')).toEqual({ refuse: 'work next: an argument the gate does not read' });
    expect(parseHqQuery(['work', 'next', 'extra'], 'HAND-07')).toEqual({ refuse: 'work next: an argument the gate does not read' });
    expect(parseHqQuery(['msg', 'list', '--thread', 'msb1:3440'], 'X')).toEqual({ refuse: 'msg list: a remote thread (host:id) is the CLI\'s' });
    expect(parseHqQuery(['msg', 'list'], 'X')).toEqual({ refuse: 'msg list: --to or --thread' });
    expect(parseHqQuery(['msg', 'list', '--to', 'A;rm -rf'], 'X')).toEqual({ refuse: 'msg list: an argument the gate does not read' });
    expect(parseHqQuery(['work', 'next'], '')).toEqual({ refuse: 'work next: no seat' });
  });
});

describe('peer rule (the ops-board rule)', () => {
  test('tailscale serve (loopback peer · ts.net host) and loopback pass · a LAN peer does not', () => {
    expect(tailnetOrLoopback('127.0.0.1', 'mshq.tail42c899.ts.net:31415')).toBe(true);
    expect(tailnetOrLoopback('100.94.110.47', '100.94.110.47:31415')).toBe(true);
    expect(tailnetOrLoopback('::1', 'localhost:31415')).toBe(true);
    expect(tailnetOrLoopback('192.168.0.12', 'mshq.tail42c899.ts.net:31415')).toBe(false);
    expect(tailnetOrLoopback('127.0.0.1', 'evil.example.com')).toBe(false);
    expect(tailnetOrLoopback(undefined, 'localhost')).toBe(false);
  });
});

const answered = (stdout: string, code = 3): HqAnswer => ({ kind: 'answered', code, stdout, stderr: '', ageMs: 12, source: 'cache' });
const req = (seat: string, ...a: string[]): Request => new Request(`http://127.0.0.1:31415/hq/q?seat=${seat}${a.map((x) => `&a=${encodeURIComponent(x)}`).join('')}`);

describe('createHqGate — one computation per identical question', () => {
  test('30 identical questions at once → run once · 29 shares · every caller gets the answer and its exit code', async () => {
    let runs = 0;
    let release: () => void = () => undefined;
    const gate = createHqGate({ policy: () => FALLBACK_HQ_GATE_POLICY, run: async () => { runs++; await new Promise<void>((r) => { release = r; }); return answered('일감 0\n'); } });
    const all = Array.from({ length: 30 }, () => gate.handle(req('HAND-07', 'work', 'next')));
    await new Promise((r) => setTimeout(r, 10));
    release();
    const res = await Promise.all(all);
    expect(runs).toBe(1);
    expect(gate.stats()).toMatchObject({ computed: 1, shared: 29, answered: 30, inflight: 0 });
    for (const r of res) {
      expect(r.status).toBe(200);
      expect(r.headers.get('x-eln-exit')).toBe('3');
      expect(r.headers.get('x-eln-age-ms')).toBe('12');
      expect(await r.text()).toBe('일감 0\n');
    }
  });
  test('stderr travels base64 · claim → 409 · writes → 409 · a failed run → 503', async () => {
    const gate = createHqGate({
      policy: () => FALLBACK_HQ_GATE_POLICY,
      run: async (q: HqQuery) => {
        if (q.query === 'msg-list') return { kind: 'answered', code: 0, stdout: '[]\n', stderr: '+3 더 · --after 9\n', ageMs: 0, source: 'ledger' };
        if (q.query === 'work-next' && q.seat === 'HAND-01') return { kind: 'needs-cli', why: 'work next: claimable C-1 — the claim runs in the CLI', ageMs: 5 };
        throw new Error('no answer in 5000 ms');
      },
    });
    const m = await gate.handle(req('X', 'msg', 'list', '--to', 'HAND-07', '--json'));
    expect(m.status).toBe(200);
    expect(Buffer.from(m.headers.get('x-eln-stderr-b64') ?? '', 'base64').toString('utf8')).toBe('+3 더 · --after 9\n');
    expect((await gate.handle(req('HAND-01', 'work', 'next'))).status).toBe(409);
    expect((await gate.handle(req('HAND-01', 'work', 'claim', 'C-1'))).status).toBe(409);
    const busy = await gate.handle(req('HAND-02', 'work', 'next'));
    expect(busy.status).toBe(503);
    expect(await busy.text()).toBe('hq gate: no answer in 5000 ms\n');
  });
});

// ── read model ──────────────────────────────────────────────────────────────────────────────────────────────────────────

function fakeCtx(now: number, reads: { slow: number }): WorkNextContext {
  return {
    now, ladder: {} as never, roles: {} as never, pull: {} as never,
    active: () => { reads.slow++; return new Map(); },
    openPrs: () => [], waitFacts: () => null, parkFacts: () => null,
    cells: () => [], lanes: () => undefined, blocks: () => ({}) as never, knownSeats: () => new Set(),
    priority: () => ({ order: [] }), roster: () => undefined, working: () => ({ version: '0.4.3' }) as never,
  };
}

function modelDeps(over: Partial<Omit<ReadModelDeps, 'stamp'>> & { clock: { t: number }; stamp: { v: string }; result: (seat: string) => BoardWorkNextResult; facts: string[]; rows: string[] }): ReadModelDeps {
  const reads = { slow: 0 };
  const { clock: _c, stamp: _s, result: _r, facts: _f, rows: _w, ...rest } = over;
  return {
    now: () => over.clock.t,
    policy: () => FALLBACK_HQ_GATE_POLICY,
    makeCtx: (now) => fakeCtx(now, reads),
    stamp: () => over.stamp.v,
    boards: (q, ctx) => ({ versions: ['0.4.3'], depsFor: () => ({ record: (row: Record<string, unknown>) => { over.rows.push(`${q.seat}:${String(row.outcome)}`); }, ctxNow: ctx.now } as unknown as WorkNextDeps) }),
    walk: (seat, boards) => { const d = boards.depsFor('0.4.3'); d.record?.({ outcome: 'empty' }); d.swap('C', { expectedOwner: null, to: seat, actor: seat, reason: 't' }); return over.result(seat); },
    fact: (seat, r) => { over.facts.push(`${seat}:${r.code}`); },
    recipeLine: () => '(막히면 eln recipe find)',
    msgList: () => ({ code: 0, stdout: 'No messages.\n', stderr: '' }),
    ...rest,
  };
}

const empty = (): BoardWorkNextResult => ({ code: 3, line: '일감 0 — HAND claimable 0 (0.4.3)', breakdown: 'ready 0', version: '0.4.3', tried: ['0.4.3'] });

describe('createReadModel — shared context · ledger stamp · held writes', () => {
  test('the caller model reaches its own walk, including the unknown case', () => {
    const seen: Array<string | null | undefined> = [];
    const clock = { t: 1 }; const stamp = { v: 'a' }; const facts: string[] = []; const rows: string[] = [];
    const m = createReadModel(modelDeps({ clock, stamp, facts, rows, result: empty,
      boards: (_q, ctx) => { seen.push(ctx.handPool?.model); return { versions: ['0.4.3'], depsFor: () => ({ record: () => {} } as unknown as WorkNextDeps) }; },
      walk: () => empty(),
    }));
    m.run({ query: 'work-next', seat: 'HAND-07', json: true, handModel: 'sim-a' });
    m.run({ query: 'work-next', seat: 'HAND-07', json: true, handModel: '-' });
    expect(seen).toEqual(['sim-a', null]);
  });
  test('30 seats → 1 slow build · 1 ledger build; a ledger change → a new ledger view, same slow part; TTL → a new slow part', () => {
    const clock = { t: 1_000_000 }; const stamp = { v: 'a' }; const facts: string[] = []; const rows: string[] = [];
    const m = createReadModel(modelDeps({ clock, stamp, facts, rows, result: empty }));
    for (let i = 0; i < 30; i++) expect(m.run({ query: 'work-next', seat: `HAND-${i}`, json: false }).kind).toBe('answered');
    expect(m.stats()).toMatchObject({ slowBuilds: 1, ledgerBuilds: 1, workNext: 30 });
    clock.t += 1500; stamp.v = 'b';
    const a = m.run({ query: 'work-next', seat: 'HAND-0', json: false });
    expect(m.stats()).toMatchObject({ slowBuilds: 1, ledgerBuilds: 2 });
    expect(a.kind === 'answered' ? [a.ageMs, a.source] : null).toEqual([1500, 'cache']);
    clock.t += 60_000;
    const b = m.run({ query: 'work-next', seat: 'HAND-0', json: false });
    expect(m.stats()).toMatchObject({ slowBuilds: 2, ledgerBuilds: 3 });
    expect(b.kind === 'answered' ? [b.ageMs, b.source] : null).toEqual([0, 'computed']);
  });
  test('«일감 0» writes the CLI rows and fact and prints the CLI lines · a claim writes nothing and needs the CLI', () => {
    const clock = { t: 5 }; const stamp = { v: 'a' }; const facts: string[] = []; const rows: string[] = [];
    let next: BoardWorkNextResult = empty();
    const m = createReadModel(modelDeps({ clock, stamp, facts, rows, result: () => next }));
    const a = m.run({ query: 'work-next', seat: 'HAND-07', json: false });
    expect(a).toEqual({ kind: 'answered', code: 3, stdout: '일감 0 — HAND claimable 0 (0.4.3)\n(ready 0)\n(막히면 eln recipe find)\n', stderr: '', ageMs: 0, source: 'computed' });
    expect(rows).toEqual(['HAND-07:empty']);
    expect(facts).toEqual(['HAND-07:3']);
    next = { code: 0, cell: { id: 'C-9' } as never, from: null, line: 'claimed C-9', version: '0.4.3', tried: ['0.4.3'] };
    const b = m.run({ query: 'work-next', seat: 'HAND-08', json: false });
    expect(b).toEqual({ kind: 'needs-cli', why: 'work next: claimable C-9 — the claim runs in the CLI', ageMs: 0 });
    expect(rows).toEqual(['HAND-07:empty']);
    expect(facts).toEqual(['HAND-07:3']);
  });
  test('heldBoards: swap and writer set succeed on paper, rows wait, lend/resume are gone', () => {
    const real: string[] = [];
    const base: WorkNextBoards = { versions: ['v'], depsFor: () => ({
      swap: () => { real.push('swap'); return { outcome: 'lost' as const }; },
      setWriter: () => { real.push('setWriter'); return { outcome: 'lost' as const }; },
      record: () => { real.push('record'); }, lend: () => { real.push('lend'); }, resume: () => { real.push('resume'); },
    } as unknown as WorkNextDeps) };
    const held: Array<() => void> = [];
    const d = heldBoards(base, held).depsFor('v');
    expect(d.swap('C', { expectedOwner: null, to: 'H', actor: 'H', reason: 'r' })).toEqual({ outcome: 'swapped' });
    expect(d.setWriter?.('C', { expectedOwner: null, expectedWriter: null, to: 'H', actor: 'H', reason: 'r' })).toEqual({ outcome: 'swapped' });
    d.record?.({ outcome: 'empty' });
    expect(d.lend).toBeUndefined();
    expect(d.resume).toBeUndefined();
    expect(real).toEqual([]);
    for (const w of held) w();
    expect(real).toEqual(['record']);
  });
  test('formatWorkNextAnswer — the CLI\'s line order for continue on a later board · JSON as one line', () => {
    const cont: BoardWorkNextResult = { code: 4, cell: { id: 'C-2' } as never, line: 'WIP 1 — continue your own cell C-2', version: '0.4.4', versionReason: 'fallthrough: 0.4.3 claimable 0', versionLine: 'working board 0.4.3', tried: ['0.4.3', '0.4.4'] };
    expect(formatWorkNextAnswer(cont, false, 'R')).toBe('WIP 1 — continue your own cell C-2\n(working board 0.4.3)\n(board 0.4.4 — fallthrough: 0.4.3 claimable 0)\nR\n');
    expect(formatWorkNextAnswer(empty(), true, 'R')).toBe('{"code":3,"line":"일감 0 — HAND claimable 0 (0.4.3)","breakdown":"ready 0","version":"0.4.3","tried":["0.4.3"]}\n');
  });
});

describe('worker-client — budget and wedge rule (a stand-in worker file)', () => {
  test('an answer comes back · a slow answer → rejected at the budget · a wedged thread is replaced on the next query', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-gate-worker-'));
    const file = join(dir, 'w.ts');
    writeFileSync(file, [
      "import { parentPort } from 'node:worker_threads';",
      "parentPort!.on('message', (r: any) => {",
      "  if (r.op === 'stats') { parentPort!.postMessage({ id: r.id, ok: true, stats: { slowBuilds: 1 } }); return; }",
      "  parentPort!.postMessage({ id: r.id, started: true });",
      "  if (r.q.seat === 'SLOW') { const end = Date.now() + 400; while (Date.now() < end) { /* a blocking read */ } }",
      "  parentPort!.postMessage({ id: r.id, ok: true, answer: { kind: 'answered', code: 3, stdout: 'ok ' + r.q.seat + '\\n', stderr: '', ageMs: 0, source: 'cache' } });",
      '});',
    ].join('\n'));
    const policy = { ...FALLBACK_HQ_GATE_POLICY, workerWedgeMs: 150 };
    const ended: string[] = [];
    const r = createWorkerRunner(() => policy, { url: new URL(`file://${file}`), log: (e, f) => { if (e !== 'walk-timeout') ended.push(`${e}:${String(f.why)}`); } });
    try {
      expect(await r.run({ query: 'work-next', seat: 'A', json: false }, 3000)).toMatchObject({ code: 3, stdout: 'ok A\n' });
      await expect(r.run({ query: 'work-next', seat: 'SLOW', json: false }, 50)).rejects.toThrow('no answer in 50 ms');
      await new Promise((res) => setTimeout(res, 200));
      expect(await r.run({ query: 'work-next', seat: 'B', json: false }, 3000)).toMatchObject({ stdout: 'ok B\n' });
      expect(ended).toEqual(['worker-ended:wedged']);
      expect(await r.stats()).toEqual({ slowBuilds: 1, restarts: 1 });
    } finally { r.close(); }
  });
  test('queued work-next fails immediately when the running walk times out and is not executed when the walk finishes before its deadline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-gate-queued-'));
    const file = join(dir, 'slow-walk.cjs');
    writeFileSync(file, [
      "const { parentPort } = require('node:worker_threads');",
      'let chain = Promise.resolve();',
      'const cancelled = new Set();',
      'let dropped = 0;',
      'let ran = 0;',
      'const seats = [];',
      "parentPort.on('message', (m) => {",
      "  if (m.op === 'cancel') { cancelled.add(m.id); return; }",
      "  if (m.op === 'stats') { parentPort.postMessage({ id: m.id, ok: true, stats: { dropped, ran, queuedRan: seats.includes('QUEUED') ? 1 : 0 } }); return; }",
      '  chain = chain.then(() => new Promise((resolve) => {',
      '    if (cancelled.delete(m.id) || (m.deadline !== undefined && Date.now() > m.deadline)) {',
      "      dropped++; parentPort.postMessage({ id: m.id, ok: false, error: 'dropped' }); resolve(); return;",
      '    }',
      '    parentPort.postMessage({ id: m.id, started: true });',
      '    ran++;',
      '    seats.push(m.q.seat);',
      '    setTimeout(() => {',
      "      parentPort.postMessage({ id: m.id, ok: true, answer: { kind: 'answered', code: 0, stdout: 'ok\\n', stderr: '', ageMs: 0, source: 'cache' } });",
      '      resolve();',
      "    }, m.q.seat === 'SLOW' ? 300 : 0);",
      '  }));',
      '});',
    ].join('\n'));
    const events: string[] = [];
    const r = createWorkerRunner(() => FALLBACK_HQ_GATE_POLICY, { url: new URL(`file://${file}`), log: (e) => { events.push(e); } });
    try {
      await expect(r.run({ query: 'work-next', seat: 'WARM', json: false }, 1000)).resolves.toMatchObject({ stdout: 'ok\n' });
      const t0 = Date.now();
      const first = r.run({ query: 'work-next', seat: 'SLOW', json: false }, 120).then(() => 'answered', (e: unknown) => (e instanceof Error ? e.message : String(e)));
      await new Promise((res) => setTimeout(res, 30));
      // Original deadline (2000 ms) is still far in the future when SLOW finishes at ~300 ms.
      const second = r.run({ query: 'work-next', seat: 'QUEUED', json: false }, 2000).then(() => ({ msg: 'answered', at: Date.now() - t0 }), (e: unknown) => ({ msg: e instanceof Error ? e.message : String(e), at: Date.now() - t0 }));
      const [r1, r2] = await Promise.all([first, second]);
      expect(r1).toContain('no answer');
      expect(r2.msg).toContain('walk busy');
      expect(r2.at).toBeLessThan(400);
      expect(events).toEqual(['walk-timeout', 'walk-busy']);
      await new Promise((res) => setTimeout(res, 250));
      expect(await r.run({ query: 'work-next', seat: 'NORMAL', json: false }, 500)).toMatchObject({ stdout: 'ok\n' });
      expect(await r.stats()).toMatchObject({ dropped: 1, ran: 3, queuedRan: 0 });
    } finally { r.close(); }
  });
  test('worker.ts drops a cancelled request without executing it', async () => {
    const { Worker } = await import('node:worker_threads');
    const w = new Worker(new URL('./worker.ts', import.meta.url));
    try {
      const reply = (id: number) => new Promise<Record<string, unknown>>((resolve, reject) => {
        const onMsg = (m: Record<string, unknown>) => {
          if (m.id !== id) return;
          if ('started' in m) { w.off('message', onMsg); reject(new Error('cancelled request started')); return; }
          w.off('message', onMsg);
          resolve(m);
        };
        w.on('message', onMsg);
      });
      const p1 = reply(1);
      w.postMessage({ id: 1, op: 'cancel' });
      w.postMessage({ id: 1, op: 'query', q: { query: 'work-next', seat: 'HAND-CANCEL', json: false }, deadline: Date.now() + 5000 });
      expect(await p1).toMatchObject({ id: 1, ok: false, error: expect.stringContaining('dropped') });
      const p2 = reply(2);
      w.postMessage({ id: 2, op: 'stats' });
      expect(await p2).toMatchObject({ id: 2, ok: true, stats: { dropped: 1 } });
    } finally { await w.terminate(); }
  });
});

describe('end to end over HTTP — 30 hands at once (a stand-in read model)', () => {
  test('30 different seats → every answer 200 · one shared slow build · p95 under 1 s', async () => {
    const clock = { t: 0 }; const stamp = { v: 'a' }; const facts: string[] = []; const rows: string[] = [];
    const model = createReadModel({ ...modelDeps({ clock, stamp, facts, rows, result: empty }), now: () => Date.now() });
    const gate = createHqGate({ policy: () => FALLBACK_HQ_GATE_POLICY, run: async (q) => model.run(q) });
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r) => gate.handle(r) });
    try {
      const times: number[] = [];
      const res = await Promise.all(Array.from({ length: 30 }, async (_, i) => {
        const t0 = performance.now();
        const r = await fetch(`http://127.0.0.1:${server.port}/hq/q?seat=HAND-${i}&a=work&a=next`);
        const body = await r.text();
        times.push(performance.now() - t0);
        return [r.status, r.headers.get('x-eln-exit'), body.split('\n')[0]];
      }));
      for (const r of res) expect(r).toEqual([200, '3', '일감 0 — HAND claimable 0 (0.4.3)']);
      expect(model.stats()).toMatchObject({ slowBuilds: 1, workNext: 30 });
      times.sort((a, b) => a - b);
      expect(times[Math.ceil(times.length * 0.95) - 1]!).toBeLessThan(1000);
    } finally { server.stop(true); }
  });
});
