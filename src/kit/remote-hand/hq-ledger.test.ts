// REMOTE-HAND-HQ-STATE — a remote hand's ledger tools run on HQ (unit seams ⊕ one real-process chain in test universes).
// Literal expectations (OPS-RULES 11) · placeholder seats and hosts only.
import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ToolRuntime } from '../../tool-runtime/types.js';
import { ALL_OPS_LEDGER_RUNTIMES } from '../../tool-runtime/ops-ledger-runtimes.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { callHqTool, formatHqDoorAnswer, hqAccountPaceSync, hqAccountPaceMemoMs, hqLlmStateSync, isHqWrite, hqBackedRuntime, hqCallTimeoutMs, hqToolArgv, HqLedgerIndeterminate, HqLedgerUnreachable, parseHqDoorAnswer, remoteHandHqEln, type HqDoorRun } from './hq-ledger.js';
import { hqChecklistCells } from '../../tui/seat-work-pull.js';
import { runHqToolDoor } from './hq-tool-door.js';
import { remoteHandCliForward } from './cli-forward.js';
import { simCli } from '../../ux-sim/in-process-cli.js';

const fakeRuntime = (calls: string[]): ToolRuntime<Record<string, unknown>, { ok: true; where: string }> => ({
  id: 'msg_list',
  spec: { name: 'MsgList', description: 'fake', parameters: { type: 'object', properties: {} } } as never,
  async run(req) { calls.push(`local ${JSON.stringify(req)}`); return { ok: true, where: 'local' }; },
});

describe('remoteHandHqEln — who is a remote hand', () => {
  const yes = () => true;
  test('only the wrapper mark in the operating universe', () => {
    expect(remoteHandHqEln({}, yes)).toBeNull();
    expect(remoteHandHqEln({ ELANOUS_HQ_ELN: ' /s/HAND-07/.hq-bin/eln ' }, yes)).toBe('/s/HAND-07/.hq-bin/eln');
    expect(remoteHandHqEln({ ELANOUS_HQ_ELN: '/s/HAND-07/.hq-bin/eln', ELANOUS_REMOTE_HOST: 'hostb' }, yes)).toBeNull();
    expect(remoteHandHqEln({ ELANOUS_HQ_ELN: '/s/HAND-07/.hq-bin/eln', ELANOUS_HQ_FORWARDED: '1' }, yes)).toBeNull();
    expect(remoteHandHqEln({ ELANOUS_HQ_ELN: '/s/HAND-07/.hq-bin/eln' }, () => false)).toBeNull();
    expect(remoteHandHqEln({ ELANOUS_HQ_ELN: '/s/HAND-07/.hq-bin/eln' }, () => { throw new Error('resolver down'); })).toBeNull();
  });
});

describe('the forwarded call', () => {
  test('argv: the wrapper · work hq-tool · base64 args · surface', () => {
    expect(hqToolArgv('/s/HAND-07/.hq-bin/eln', 'msg_list', { to: 'OP' })).toEqual(['/s/HAND-07/.hq-bin/eln', 'work', 'hq-tool', 'msg_list', '--args-b64', 'eyJ0byI6Ik9QIn0=', '--surface', 'tui']);
  });
  test('answer line: the last JSON answer line wins · noise and non-answers are skipped', () => {
    expect(parseHqDoorAnswer('booting\nELN-HQ-ANSWER {"ok":true,"result":{"count":2}}\n')).toEqual({ ok: true, result: { count: 2 } });
    expect(parseHqDoorAnswer('ELN-HQ-ANSWER {"ok":false,"error":"no such cell"}')).toEqual({ ok: false, error: 'no such cell' });
    // Boot noise shaped like an answer is not an answer (Terra #40930 ⑤) · a damaged frame is none either.
    expect(parseHqDoorAnswer('{"ok":true,"result":{"count":2}}\n')).toBeNull();
    expect(parseHqDoorAnswer('ELN-HQ-ANSWER {"ok":tr')).toBeNull();
    expect(formatHqDoorAnswer({ ok: true, result: 1 })).toBe('ELN-HQ-ANSWER {"ok":true,"result":1}\n');
    expect(parseHqDoorAnswer('{"code":3}\nssh: connect to host hq-host: timed out')).toBeNull();
    expect(parseHqDoorAnswer('')).toBeNull();
  });
  test('timeouts: MsgAsk waits its own seconds on HQ · every other call 60 s', () => {
    expect(hqCallTimeoutMs('msg_post', {})).toBe(60000);
    expect(hqCallTimeoutMs('msg_ask', {})).toBe(120000);
    expect(hqCallTimeoutMs('msg_ask', { waitSeconds: 900 })).toBe(360000);
  });
  test('HQ silent → HqLedgerUnreachable (never «0») ⊕ one unreachable line · HQ tool error → rethrown as HQ:', async () => {
    const logs: string[] = [];
    const silent: HqDoorRun = async () => ({ status: 255, stdout: '', stderr: 'ssh: connect to host hq-host: timed out' });
    const err = await callHqTool('/s/HAND-07/.hq-bin/eln', 'msg_list', { to: 'HAND-07' }, { surface: 'tui' }, { run: silent, log: (e, d) => logs.push(`${e} ${d.tool}`) }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(HqLedgerUnreachable);
    expect((err as Error).message).toBe('HQ 원장 연결 실패 (msg_list) — 이 호스트의 우편·판에는 읽지도 쓰지도 않았다 (원격 손의 원장 = HQ 하나): exit 255: ssh: connect to host hq-host: timed out');
    expect(logs).toEqual(['unreachable msg_list']);
    const toolErr: HqDoorRun = async () => ({ status: 0, stdout: 'ELN-HQ-ANSWER {"ok":false,"error":"\'to\' is required"}\n', stderr: '' });
    expect(await callHqTool('/w', 'msg_list', {}, { surface: 'tui' }, { run: toolErr, log: () => {} }).catch((e: Error) => e.message)).toBe("HQ: 'to' is required");
  });
});

describe('writes: exit code ⊕ frame · lost answer = indeterminate · same args = same request id (Terra #40930 ①③)', () => {
  const ok = 'ELN-HQ-ANSWER {"ok":true,"result":{"ok":true,"id":7}}\n';
  test('a framed answer with a failing exit is not a success · a framed refusal (exit 2) is the tool error', async () => {
    const log = () => {};
    const ids = ['req-aaaa-0001', 'req-aaaa-0002'];
    const bad = await callHqTool('/w', 'msg_post', { body: 'x' }, { surface: 'tui' }, { run: async () => ({ status: 1, stdout: ok, stderr: 'remote shell died' }), log, mintId: () => ids.shift()! }).catch((e: Error) => e.name);
    expect(bad).toBe('HqLedgerIndeterminate');
    const refused = await callHqTool('/w', 'msg_post', { body: 'y' }, { surface: 'tui' }, { run: async () => ({ status: 2, stdout: 'ELN-HQ-ANSWER {"ok":false,"error":"hq-tool: refused"}\n', stderr: '' }), log, mintId: () => ids.shift()! }).catch((e: Error) => e.message);
    expect(refused).toBe('HQ: hq-tool: refused');
  });
  test('timeout of a write → indeterminate with its id · the retry with the same args sends the same id · then a fresh id', async () => {
    const argvs: string[] = [];
    let n = 0;
    const mint = () => `req-bbbb-${String(++n).padStart(4, '0')}`;
    const lost: HqDoorRun = async (argv) => { argvs.push(argv.slice(-1)[0]!); return { status: null, stdout: '', stderr: ' · no answer in 60 s' }; };
    const back: HqDoorRun = async (argv) => { argvs.push(argv.slice(-1)[0]!); return { status: 0, stdout: ok, stderr: '' }; };
    const deps = { log: () => {}, mintId: mint, now: () => 1_000 };
    const err = await callHqTool('/w', 'checklist_set', { id: 'C1', status: 'green' }, { surface: 'tui' }, { ...deps, run: lost }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(HqLedgerIndeterminate);
    expect((err as Error).message).toBe('HQ 쓰기 결과 미확정 (checklist_set · 요청 req-bbbb-0001) — HQ 에서 됐을 수 있다. 같은 인자로 다시 부르면 HQ 가 첫 결과를 돌려준다(중복 쓰기 없음) · 또는 MsgList/ChecklistList 로 먼저 확인: exit none: · no answer in 60 s');
    expect(await callHqTool('/w', 'checklist_set', { id: 'C1', status: 'green' }, { surface: 'tui' }, { ...deps, run: back })).toEqual({ ok: true, id: 7 });
    expect(await callHqTool('/w', 'checklist_set', { id: 'C1', status: 'green' }, { surface: 'tui' }, { ...deps, run: back })).toEqual({ ok: true, id: 7 });
    expect(argvs).toEqual(['req-bbbb-0001', 'req-bbbb-0001', 'req-bbbb-0002']);
  });
  test('ssh never connected → unreachable, not indeterminate · a read never carries a request id', async () => {
    const argvs: string[][] = [];
    const deps = { log: () => {}, mintId: () => 'req-cccc-0001' };
    const never = await callHqTool('/w', 'msg_post', { body: 'z' }, { surface: 'tui' }, { ...deps, run: async () => ({ status: 255, stdout: '', stderr: 'ssh: Could not resolve hostname hq-host' }) }).catch((e: Error) => e.name);
    expect(never).toBe('HqLedgerUnreachable');
    const spawnFail = await callHqTool('/w', 'msg_post', { body: 'z' }, { surface: 'tui' }, { ...deps, run: async () => ({ status: null, stdout: '', stderr: ' · spawn /w ENOENT', notStarted: true }) }).catch((e: Error) => e.name);
    expect(spawnFail).toBe('HqLedgerUnreachable');
    await callHqTool('/w', 'msg_list', { to: 'TC' }, { surface: 'tui' }, { ...deps, run: async (argv) => { argvs.push([...argv]); return { status: 0, stdout: ok, stderr: '' }; } });
    expect(argvs[0]!.includes('--request-id')).toBe(false);
  });
});

describe('goal-drive cells: an HQ outage backs off (Terra #40930 ②)', () => {
  test('fail → no ssh for 60 s · fail again → 120 s · success → back to 60 s · the last HQ read is kept', () => {
    const hq = '/s/HAND-07/.hq-bin/eln#backoff';
    let up = true; const asked: number[] = [];
    const run = (now: number) => () => { asked.push(now); return up ? { status: 0, stdout: 'ELN-HQ-ANSWER {"ok":true,"result":[{"id":"C1","title":"t","status":"yellow","owner":"HAND-07","priority":"P1"}]}\n', stderr: '' } : { status: 255, stdout: '', stderr: 'ssh: connect to host hq-host: timed out' }; };
    const read = (now: number) => hqChecklistCells(hq, now, run(now)).map((c) => c.id).join(',');
    expect(read(0)).toBe('C1');
    up = false;
    expect([read(30_000), read(60_000), read(90_000), read(119_999), read(120_000), read(239_999), read(240_000)]).toEqual(['C1', 'C1', 'C1', 'C1', 'C1', 'C1', 'C1']);
    up = true;
    expect([read(480_000), read(500_000), read(540_000)]).toEqual(['C1', 'C1', 'C1']);
    expect(asked).toEqual([0, 60_000, 120_000, 240_000, 480_000, 540_000]);
  });
});

describe('hqBackedRuntime', () => {
  test('not a remote hand → the runtime unchanged (no door call)', async () => {
    const calls: string[] = [];
    const rt = hqBackedRuntime(fakeRuntime(calls), { hqEln: () => null, run: async () => { calls.push('door'); return { status: 0, stdout: '', stderr: '' }; } });
    expect(await rt.run({ to: 'OP' }, { surface: 'tui' })).toEqual({ ok: true, where: 'local' });
    expect(calls).toEqual(['local {"to":"OP"}']);
  });
  test('a remote hand → HQ answers · this host is never touched · HQ cut → refusal', async () => {
    const calls: string[] = [];
    let up = true;
    const run: HqDoorRun = async (argv) => {
      calls.push(`door ${argv.slice(1, 4).join(' ')}`);
      return up ? { status: 0, stdout: 'ELN-HQ-ANSWER {"ok":true,"result":{"ok":true,"where":"hq"}}\n', stderr: '' } : { status: 255, stdout: '', stderr: 'ssh: connect to host hq-host: timed out' };
    };
    const rt = hqBackedRuntime(fakeRuntime(calls), { hqEln: () => '/s/HAND-07/.hq-bin/eln', run, log: () => {} });
    expect(await rt.run({ to: 'HAND-07' }, { surface: 'tui' })).toEqual({ ok: true, where: 'hq' });
    up = false;
    expect(await rt.run({ to: 'HAND-07' }, { surface: 'tui' }).catch((e: Error) => e.name)).toBe('HqLedgerUnreachable');
    expect(calls).toEqual(['door work hq-tool msg_list', 'door work hq-tool msg_list']);
    expect(await rt.localRun({ to: 'OP' }, { surface: 'tui' })).toEqual({ ok: true, where: 'local' });
  });
  test('MCP forwards only for the hand\'s own seat', async () => {
    const calls: string[] = [];
    const rt = hqBackedRuntime(fakeRuntime(calls), { hqEln: () => '/w', seat: () => 'HAND-07', log: () => {},
      run: async (argv) => { calls.push(argv.slice(-2).join(' ')); return { status: 0, stdout: 'ELN-HQ-ANSWER {"ok":true,"result":{"ok":true,"where":"hq"}}', stderr: '' }; } });
    expect(await rt.run({}, { surface: 'mcp', authenticatedSeat: 'hand-07' })).toEqual({ ok: true, where: 'hq' });
    expect(await rt.run({}, { surface: 'mcp', authenticatedSeat: 'HAND-08' }).catch((e: Error) => e.message)).toBe('msg_list: a remote hand forwards MCP ledger calls only for its own seat (HAND-07) — this host keeps no ledger');
    expect(calls).toEqual(['--surface mcp']);
  });
  test('every ledger runtime is HQ-backed (13 · same ids)', () => {
    expect(ALL_OPS_LEDGER_RUNTIMES.map((r) => r.id)).toEqual(['msg_list', 'msg_post', 'msg_ask', 'msg_ack', 'msg_inbox', 'checklist_list', 'checklist_add', 'checklist_set', 'checklist_edit', 'checklist_move', 'commitment_close', 'hand_raise', 'seat_assign']);
    expect(ALL_OPS_LEDGER_RUNTIMES.every((r) => typeof (r as { localRun?: unknown }).localRun === 'function')).toBe(true);
  });
});

describe('the HQ door', () => {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64');
  const env = { ELANOUS_REMOTE_HOST: 'hostb', ELANOUS_TRACK: 'HAND-07' };
  test('refuses without the wrapper mark · bad args · an unknown runtime', async () => {
    expect(await runHqToolDoor('msg_list', { argsB64: b64({}) }, { env: { ELANOUS_TRACK: 'HAND-07' }, runtimes: () => [] }))
      .toEqual({ answer: { ok: false, error: 'hq-tool: not reached through a remote-hand wrapper (ELANOUS_REMOTE_HOST · ELANOUS_TRACK) — refused' }, exit: 2 });
    expect((await runHqToolDoor('msg_list', { argsB64: b64([1]) }, { env, runtimes: () => [] })).exit).toBe(2);
    expect(await runHqToolDoor('rm_rf', { argsB64: b64({}) }, { env, runtimes: () => [] })).toEqual({ answer: { ok: false, error: 'hq-tool: unknown ledger runtime rm_rf' }, exit: 2 });
  });
  test('reads the latest guardian state from the HQ resource ledger', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-guardian-state-'));
    const ledger = join(dir, 'events.jsonl');
    const previous = process.env.RESOURCE_FACTS_LEDGER;
    try {
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      const at = '2026-12-01T00:00:00Z';
      const state = { event: 'llm-state', at, by: 'GUARDIAN', revision: null, phase: 'normal', phaseSince: at, levels: {} };
      writeFileSync(ledger, JSON.stringify(state) + '\n');
      expect(await runHqToolDoor('llm-state', { argsB64: b64({}) }, { env }))
        .toEqual({ answer: { ok: true, result: state }, exit: 0 });
    } finally {
      if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('guardian snapshot uses the injected clock at override expiry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-guardian-expiry-'));
    const previous = process.env.RESOURCE_FACTS_LEDGER;
    try {
      process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl');
      const override = { event: 'llm-override', op: 'set', at: '2026-12-22T00:00:00.000Z', by: 'GUARDIAN', id: 'ovr-clock', scope: 'openai-codex:paid', action: 'skip', why: 'credit burn', until: '2026-12-22T01:00:00.000Z' };
      writeFileSync(process.env.RESOURCE_FACTS_LEDGER, JSON.stringify(override) + '\n');
      const call = (now: string) => runHqToolDoor('llm-state', { argsB64: b64({}) }, { env, now: () => Date.parse(now) });
      expect(await call('2026-12-22T00:59:59.999Z')).toEqual({ answer: { ok: true, result: { state: null, overrides: [override] } }, exit: 0 });
      expect(await call('2026-12-22T01:00:00.000Z')).toEqual({ answer: { ok: true, result: null }, exit: 0 });
    } finally {
      if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('runs the unwrapped runtime · MCP binds the wrapper\'s seat · a tool error is an answer · work-cells', async () => {
    const seen: string[] = [];
    const rt = { id: 'msg_ack', spec: {} as never, async run() { throw new Error('wrapped run must not be used'); },
      async localRun(req: Record<string, unknown>, ctx: { surface: string; authenticatedSeat?: string }) { seen.push(`${ctx.surface}:${ctx.authenticatedSeat ?? '-'}:${JSON.stringify(req)}`); if (req.bad) throw new Error('MsgAck needs ids'); return { ok: true }; } };
    expect(await runHqToolDoor('msg_ack', { argsB64: b64({ id: 3 }), surface: 'mcp' }, { env, runtimes: () => [rt as never] })).toEqual({ answer: { ok: true, result: { ok: true } }, exit: 0 });
    expect(await runHqToolDoor('msg_ack', { argsB64: b64({ bad: 1 }), surface: 'bogus' }, { env, runtimes: () => [rt as never] })).toEqual({ answer: { ok: false, error: 'MsgAck needs ids' }, exit: 0 });
    expect(seen).toEqual(['mcp:HAND-07:{"id":3}', 'tui:-:{"bad":1}']);
    expect(await runHqToolDoor('work-cells', { argsB64: b64({}) }, { env, workCells: () => [{ id: 'CELL-A', status: 'yellow', owner: 'HAND-07', priority: 'P1', title: 'a' }] }))
      .toEqual({ answer: { ok: true, result: [{ id: 'CELL-A', status: 'yellow', owner: 'HAND-07', priority: 'P1', title: 'a' }] }, exit: 0 });
  });
});

describe('the HQ door keeps a write\'s first answer by request id (Terra #40930 ③)', () => {
  test('same id → the runtime runs once · a live lock → refused · a bad id → refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-requests-'));
    try {
      let runs = 0;
      const rt = { id: 'msg_post', spec: {} as never, async run() { throw new Error('wrapped'); }, async localRun() { runs++; return { ok: true, n: runs }; } };
      const env = { ELANOUS_REMOTE_HOST: 'hostb', ELANOUS_TRACK: 'HAND-07' };
      const b64 = Buffer.from('{"body":"x"}').toString('base64');
      const door = (requestId: string) => runHqToolDoor('msg_post', { argsB64: b64, requestId }, { env, runtimes: () => [rt as never], requestsDir: dir });
      expect(await door('req-dddd-0001')).toEqual({ answer: { ok: true, result: { ok: true, n: 1 } }, exit: 0 });
      expect(await door('req-dddd-0001')).toEqual({ answer: { ok: true, result: { ok: true, n: 1 } }, exit: 0 });
      expect(await door('req-dddd-0002')).toEqual({ answer: { ok: true, result: { ok: true, n: 2 } }, exit: 0 });
      writeFileSync(join(dir, 'req-dddd-0003.lock'), '');
      expect(await door('req-dddd-0003')).toEqual({ answer: { ok: false, error: 'hq-tool: request req-dddd-0003 is still running on HQ — read the ledger (MsgList / ChecklistList) before writing again' }, exit: 2 });
      expect((await door('../x')).exit).toBe(2);
      expect(runs).toBe(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('kept answers go in one pass every ten minutes, not on each write (12-23: 44,000 files dated per write)', () => {
  test('a second write leaves an old answer alone · ten minutes later it goes · one a retry may still ask for stays', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-requests-'));
    try {
      const rt = { id: 'msg_post', spec: {} as never, async localRun() { return { ok: true }; } };
      const b64 = Buffer.from('{"body":"x"}').toString('base64');
      let now = Date.now();
      const door = (requestId: string) => runHqToolDoor('msg_post', { argsB64: b64, requestId },
        { env: { ELANOUS_REMOTE_HOST: 'hostb', ELANOUS_TRACK: 'HAND-07' }, runtimes: () => [rt as never], requestsDir: dir, now: () => now });
      const kept = (name: string, ageMin: number) => {
        writeFileSync(join(dir, name), '{"ok":true}');
        utimesSync(join(dir, name), now / 1000 - ageMin * 60, now / 1000 - ageMin * 60);
      };
      await door('req-prune-0001');
      kept('req-old-00001.json', 300);
      kept('req-retry-0001.json', 20); // Source: a lost write's id is used again for 15 min (hq-ledger writeRequestId)
      await door('req-prune-0002');
      expect(existsSync(join(dir, 'req-old-00001.json'))).toBe(true);
      now += 11 * 60_000;
      await door('req-prune-0003');
      expect(existsSync(join(dir, 'req-old-00001.json'))).toBe(false);
      expect(existsSync(join(dir, 'req-retry-0001.json'))).toBe(true);
      expect(existsSync(join(dir, 'req-prune-0001.json'))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('the installed eln hands federation words to the wrapper (zshenv shadow)', () => {
  test('pure', () => {
    const env = { ELANOUS_HQ_ELN: '/s/HAND-07/.hq-bin/eln' };
    expect(remoteHandCliForward(['work', 'next', '--json'], env)).toEqual(['/s/HAND-07/.hq-bin/eln', 'work', 'next', '--json']);
    expect(remoteHandCliForward(['msg', 'post', '--to', 'OP'], env)).toEqual(['/s/HAND-07/.hq-bin/eln', 'msg', 'post', '--to', 'OP']);
    expect(remoteHandCliForward(['pr', 'land', '1'], env)).toBeNull();
    expect(remoteHandCliForward([], env)).toBeNull();
    expect(remoteHandCliForward(['--test', 'msg', 'list'], env)).toBeNull();
    expect(remoteHandCliForward(['msg', 'list'], { ...env, ELANOUS_REMOTE_HOST: 'hostb' })).toBeNull();
    expect(remoteHandCliForward(['msg', 'list'], { ...env, ELANOUS_HQ_FORWARDED: '1' })).toBeNull();
    expect(remoteHandCliForward(['msg', 'list'], { ...env, ELANOUS_CONFIG_DIR: '/tmp/u' }, '/h')).toBeNull();
    expect(remoteHandCliForward(['msg', 'list'], { ...env, ELANOUS_STATE_DIR: '/h/.elanous/' }, '/h')).toEqual(['/s/HAND-07/.hq-bin/eln', 'msg', 'list']);
    expect(remoteHandCliForward(['msg', 'list'], {})).toBeNull();
  });
});

// ── real processes: a remote hand → its wrapper → `eln work hq-tool` in an HQ test universe ──
const cli = resolve(import.meta.dir, '../../../bin/elanous.mjs');
const root = mkdtempSync(join(tmpdir(), 'remote-hand-hq-'));
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

function script(path: string, body: string): string {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

describe('real processes (HQ test universe)', () => {
  const hq = join(root, 'hq');
  const seatDir = join(root, 'seats', 'HAND-77');
  mkdirSync(hq, { recursive: true });
  mkdirSync(seatDir, { recursive: true });
  // The wrapper's shape (src/kit/remote-hand remoteHandWrapper) with the ssh hop replaced by the HQ test universe.
  const wrapper = script(join(seatDir, '.hq-bin', 'eln'),
    `cd '${seatDir}' && exec env -u NODE_ENV ELANOUS_TRACK=HAND-77 ELANOUS_REMOTE_HOST=sim-remote ELANOUS_STATE_DIR='${hq}' ELANOUS_CONFIG_DIR='${hq}' bun '${cli}' --test='${hq}' "$@"`);
  const cut = script(join(root, 'cut', 'eln'), `echo 'ssh: connect to host hq-host port 22: Operation timed out' >&2\nexit 255`);
  // The answer is lost after HQ ran the call (a mid-run drop): the real door runs, its output never comes back.
  const lossy = script(join(root, 'lossy', 'eln'), `'${wrapper}' "$@" >/dev/null 2>&1\necho 'Connection to hq-host closed by remote host.' >&2\nexit 255`);
  const byId = (id: string) => ALL_OPS_LEDGER_RUNTIMES.find((r) => r.id === id)!;
  const remote = (id: string, hqEln: string) => hqBackedRuntime(byId(id), { hqEln: () => hqEln, log: () => {} });

  test('MsgPost · MsgList · ChecklistAdd · ChecklistList land on HQ · this process\'s universe stays empty · HQ cut → refused', async () => {
    // A synthetic mailbox keeps this transport test independent of live reader forwarding.
    const recipient = 'SIM-READER';
    const posted = await remote('msg_post', wrapper).run({ from: 'HAND-77', to: recipient, body: 'remote hand reached HQ (sim)' }, { surface: 'tui' }) as { ok: boolean; message?: { id: number; from: string } };
    expect(posted.ok).toBe(true);
    expect(posted.message?.from).toBe('HAND-77');
    const listed = await remote('msg_list', wrapper).run({ to: recipient }, { surface: 'tui' }) as { count: number; messages: { from: string; body: string }[] };
    expect(listed.messages.map((m) => `${m.from}: ${m.body}`)).toEqual(['HAND-77: remote hand reached HQ (sim)']);
    const added = await remote('checklist_add', wrapper).run({ id: 'REMOTE-HQ-CELL', title: 'a cell on HQ', version: '9.9.1', owner: 'HAND-77', dispatchKind: 'ops' }, { surface: 'tui' }) as { ok: boolean };
    expect(added.ok).toBe(true);
    const board = await remote('checklist_list', wrapper).run({ version: '9.9.1' }, { surface: 'tui' }) as { items: { id: string; owner?: string }[] };
    expect(board.items.map((i) => `${i.id}:${i.owner}`)).toEqual(['REMOTE-HQ-CELL:HAND-77']);
    // On disk: the HQ universe holds the mail · this (remote) process's own mailbox does not.
    const hqStore = openMsgStore(join(hq, 'msg', 'messages.db'));
    try { expect(hqStore.list(recipient, 0, 10).map((m) => m.body)).toEqual(['remote hand reached HQ (sim)']); } finally { hqStore.close(); }
    const own = openMsgStore();
    try { expect(own.list(recipient, 0, 1000).some((m) => m.body === 'remote hand reached HQ (sim)')).toBe(false); } finally { own.close(); }
    // HQ cut: the write is refused, nothing lands here or there.
    const refused = await remote('msg_post', cut).run({ from: 'HAND-77', to: recipient, body: 'during the cut' }, { surface: 'tui' }).catch((e: Error) => e.message);
    expect(refused).toBe('HQ 원장 연결 실패 (msg_post) — 이 호스트의 우편·판에는 읽지도 쓰지도 않았다 (원격 손의 원장 = HQ 하나): exit 255: ssh: connect to host hq-host port 22: Operation timed out');
    const read = await remote('msg_list', cut).run({ to: recipient }, { surface: 'tui' }).catch((e: Error) => e.name);
    expect(read).toBe('HqLedgerUnreachable');
    const after = openMsgStore(join(hq, 'msg', 'messages.db'));
    try { expect(after.list(recipient, 0, 10).length).toBe(1); } finally { after.close(); }
    // Lost answer: indeterminate (it did land) · the same write again returns HQ's first result — one row, not two.
    const lostPost = { from: 'HAND-77', to: recipient, body: 'answer lost on the way back' };
    const lost = await remote('msg_post', lossy).run(lostPost, { surface: 'tui' }).catch((e: Error) => e);
    expect((lost as Error).name).toBe('HqLedgerIndeterminate');
    const retried = await remote('msg_post', wrapper).run(lostPost, { surface: 'tui' }) as { message?: { body: string } };
    expect(retried.message?.body).toBe('answer lost on the way back');
    const once = openMsgStore(join(hq, 'msg', 'messages.db'));
    try { expect(once.list(recipient, 0, 10).map((m) => m.body)).toEqual(['remote hand reached HQ (sim)', 'answer lost on the way back']); } finally { once.close(); }
    expect(existsSync(join(hq, 'remote-hand', 'hq-requests', `${(lost as HqLedgerIndeterminate).requestId}.json`))).toBe(true);
  }, 300_000);

  test('the installed entry forwards `msg list` to the wrapper (no store opened here)', async () => {
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    const argsFile = join(root, 'forwarded-args.txt');
    const echo = script(join(root, 'echo-bin', 'eln'), `printf '%s\\n' "$@" > '${argsFile}'\necho 'ELN-HQ-ANSWER {"ok":true,"result":"forwarded"}'`);
    // The operating universe of a fresh HOME (its own ~/.elanous) · no leading --test (a leading flag stays local by design).
    const r = await simCli(['msg', 'list', '--to', 'OP', '--json'], { mode: 'spawn', injectTestFlag: false, stateRoot: join(home, '.elanous'), allowPaths: [['msg', 'list']],
      env: { HOME: home, ELANOUS_HQ_ELN: echo, NODE_ENV: undefined }, timeoutMs: 120_000 });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('ELN-HQ-ANSWER {"ok":true,"result":"forwarded"}');
    expect(readFileSync(argsFile, 'utf8')).toBe('msg\nlist\n--to\nOP\n--json\n');
    expect(existsSync(join(home, '.elanous', 'msg'))).toBe(false);
  }, 180_000);
});

test('HQ account pace uses framed remote response and rejects failures', () => {
  const pace = { team: { pace: 21.9, state: 'hot', why: 'pace exceeds budget' } };
  expect(hqAccountPaceSync('/hq/eln', (argv) => {
    expect(argv).toEqual(hqToolArgv('/hq/eln', 'account-pace', {}));
    return { status: 0, stdout: formatHqDoorAnswer({ ok: true, result: pace }), stderr: '' };
  })).toEqual(pace);
  expect(() => hqAccountPaceSync('/hq/eln', () => ({ status: 1, stdout: '', stderr: 'unreachable' }))).toThrow('HQ account pace unavailable');
});

test('guardian state is a read and has a separate memo from account pace', () => {
  const calls: string[] = [];
  const run = (argv: readonly string[]) => {
    const tool = argv[3]!;
    calls.push(tool);
    expect(argv).toEqual(hqToolArgv('/hq/eln', tool, {}));
    return { status: 0, stdout: formatHqDoorAnswer({ ok: true, result: tool === 'llm-state' ? null : {} }), stderr: '' };
  };
  expect(isHqWrite('llm-state')).toBe(false);
  expect(hqAccountPaceSync('/hq/eln', run)).toEqual({});
  expect(hqLlmStateSync('/hq/eln', run)).toBeNull();
  expect(hqLlmStateSync('/hq/eln', run)).toBeNull();
  expect(calls).toEqual(['account-pace', 'llm-state']);
});

test('ACCOUNT-PACE-REMOTE-MEMO: one HQ call per memo window — an answer and a failure both keep for the window', () => {
  const pace = { team: { pace: 1.2, state: 'ok', why: 'on budget' } };
  let t = 1_000;
  const clock = () => t;
  let calls = 0;
  const ok = () => { calls++; return { status: 0, stdout: formatHqDoorAnswer({ ok: true, result: pace }), stderr: '' }; };
  expect(hqAccountPaceSync('/hq/eln', ok, clock)).toEqual(pace);
  t = 1_000 + hqAccountPaceMemoMs() - 1;
  expect(hqAccountPaceSync('/hq/eln', ok, clock)).toEqual(pace);
  expect(calls).toBe(1);
  t = 1_000 + hqAccountPaceMemoMs();
  expect(hqAccountPaceSync('/hq/eln', ok, clock)).toEqual(pace);
  expect(calls).toBe(2);
  expect(hqAccountPaceSync('/other/eln', ok, clock)).toEqual(pace);
  expect(calls).toBe(3);
});

test('ACCOUNT-PACE-REMOTE-MEMO: a slow failure keeps the full window from when it came back · a throwing run is a failure', () => {
  let t = 0;
  const clock = () => t;
  let down = 0;
  const slowFail = () => { down++; t += 20_000; return { status: null, stdout: '', stderr: 'no answer in 20 s' }; };
  expect(() => hqAccountPaceSync('/hq/eln', slowFail, clock)).toThrow('HQ account pace unavailable');
  t = 20_000 + hqAccountPaceMemoMs() - 1;
  expect(() => hqAccountPaceSync('/hq/eln', slowFail, clock)).toThrow('HQ account pace unavailable');
  expect(down).toBe(1);
  let thrown = 0;
  const boom = () => { thrown++; throw new Error('spawn failed'); };
  expect(() => hqAccountPaceSync('/hq/eln', boom, clock)).toThrow('HQ account pace unavailable');
  expect(() => hqAccountPaceSync('/hq/eln', boom, clock)).toThrow('HQ account pace unavailable');
  expect(thrown).toBe(1);
});
