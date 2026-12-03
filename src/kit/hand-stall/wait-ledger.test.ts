import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyHand,
  extractAwaitedCell,
  extractAwaitedPr,
  parseLedgerBoundPolicy,
  readHandStallPolicy,
  resolveLedgerWait,
  retargetTextFor,
  stallStep,
  type HandView,
} from './index.js';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../loop-agent/runtime.js';
import { createBody, type HandStallRow, type RunDoctorDeps } from '../../loop-agent/bodies/run-doctor.js';

const P = readHandStallPolicy();
const T0 = Date.parse('2026-12-01T12:00:00Z');
const min = (m: number): number => T0 - m * 60_000;

const customPolicy = parseLedgerBoundPolicy({
  unblock_min: 0,
  pregate_lookback_min: 360,
  reply_lookback_min: 360,
  remote_idle_retarget_min: 0,
  idle_reminder_min: 10,
  unblock_receipt_green_text: 'PR #{pr} GREEN {id}',
  unblock_receipt_red_text: 'PR #{pr} RED {id}',
  unblock_reply_text: 'reply #{answerId} by {by} {closedBy}: {excerpt}',
  unblock_cell_unowned_text: 'cell {cell} unowned owner={owner} writer={writer}',
  unblock_cell_green_text: 'cell {cell} {status}',
  unblock_cell_owner_changed_text: 'cell {cell}: {awaited}->{actual}',
  remote_wip_text: 'HQ WIP: {cells}',
});

describe('HAND-WAIT-LEDGER-BOUND — pure verdicts', () => {
  test('binds structured PR and cell references before reason/screen text', () => {
    expect(extractAwaitedPr({ block: { refs: ['pr:41561'], reason: 'await PR #40000' }, screen: 'pregate 40111' })).toBe(41561);
    expect(extractAwaitedPr({ screen: 'Waiting for process shell-1 (pregate 41532 node-b)\n' })).toBe(41532);
    expect(extractAwaitedCell({ block: { cell: 'LOCAL', on: 'HAND-18', dependsOn: 'cell:LIBGHOSTTY-WASM-BUILD' } }))
      .toEqual({ cell: 'LIBGHOSTTY-WASM-BUILD', awaitedSeat: 'HAND-18' });
    expect(extractAwaitedCell({ block: { cell: 'LOCAL', on: 'HAND-18', refs: ['cell:LOCAL', 'cell:OTHER-CELL'] } }))
      .toEqual({ cell: 'OTHER-CELL', awaitedSeat: 'HAND-18' });
  });

  test('already-arrived reply and pregate receipts release a wait immediately (reply > receipt)', () => {
    expect(resolveLedgerWait(
      { kind: 'decision', sinceMs: min(1), seat: 'HAND-22' },
      {
        reply: { answerId: 262703, by: 'TC', closedBy: 'resolved', text: 'proceed on PR #41500', atMs: min(0) },
        receipt: { pr: 41500, lane: 'green', id: 'PREGATE-GREEN/41500-abc-node-b', atMs: min(0) },
      },
      customPolicy,
    )).toMatchObject({ kind: 'mail-reply', ref: 'msg:262703', unblockText: 'reply #262703 by TC resolved: proceed on PR #41500' });

    expect(resolveLedgerWait(
      { kind: 'pregate', sinceMs: min(1), seat: 'HAND-05' },
      { receipt: { pr: 41532, lane: 'green', id: 'PREGATE-GREEN/41532-head-node-b', atMs: min(0) } },
      customPolicy,
    )).toMatchObject({ kind: 'pregate-receipt', subkind: 'green', unblockText: 'PR #41532 GREEN PREGATE-GREEN/41532-head-node-b' });

    expect(resolveLedgerWait(
      { kind: 'pregate', sinceMs: min(1), seat: 'HAND-06' },
      { receipt: { pr: 41547, lane: 'red', id: 'PREGATE-RED/41547-head-node-a', atMs: min(0) } },
      customPolicy,
    )).toMatchObject({ kind: 'pregate-receipt', subkind: 'red', unblockText: 'PR #41547 RED PREGATE-RED/41547-head-node-a' });
  });

  test('work who frees unowned (including coordinator-only without writer), green, and owner-changed cells; keeps active awaited hand', () => {
    expect(resolveLedgerWait(
      { kind: 'dependency', sinceMs: min(5), seat: 'HAND-02' },
      { cellWho: { cell: 'CELL-A', status: 'yellow', owner: null, writer: null, awaitedSeat: 'HAND-18' } },
      customPolicy,
    )?.subkind).toBe('unowned');

    // HAND-02→HAND-18 real incident: coordinator owns the cell, writer is empty → HAND-18 is not working on it
    expect(resolveLedgerWait(
      { kind: 'dependency', sinceMs: min(5), seat: 'HAND-02' },
      { cellWho: { cell: 'LIBGHOSTTY-WASM-BUILD', status: 'yellow', owner: 'TC', writer: null, awaitedSeat: 'HAND-18' } },
      customPolicy,
    )).toMatchObject({ kind: 'work-who', subkind: 'unowned', unblockText: 'cell LIBGHOSTTY-WASM-BUILD unowned owner=TC writer=none' });

    expect(resolveLedgerWait(
      { kind: 'dependency', sinceMs: min(5), seat: 'HAND-02' },
      { cellWho: { cell: 'CELL-A', status: 'green', owner: 'TC', writer: null, awaitedSeat: 'HAND-18' } },
      customPolicy,
    )?.subkind).toBe('already-green');

    expect(resolveLedgerWait(
      { kind: 'dependency', sinceMs: min(5), seat: 'HAND-02' },
      { cellWho: { cell: 'LIBGHOSTTY-WASM-BUILD', status: 'yellow', owner: 'TC', writer: 'HAND-CC-1', awaitedSeat: 'HAND-18' } },
      customPolicy,
    )?.unblockText).toBe('cell LIBGHOSTTY-WASM-BUILD: HAND-18->HAND-CC-1');

    // Active awaited hand IS the writer → keep waiting (no false unblock)
    expect(resolveLedgerWait(
      { kind: 'dependency', sinceMs: min(5), seat: 'HAND-02' },
      { cellWho: { cell: 'LIBGHOSTTY-WASM-BUILD', status: 'yellow', owner: 'TC', writer: 'HAND-18', awaitedSeat: 'HAND-18' } },
      customPolicy,
    )).toBeNull();
  });

  test('remote NO_WORK with HQ heldCells overrides hasWork=false and schedules immediate retarget; approval/working untouched', () => {
    const remoteIdle = classifyHand({
      seat: 'HAND-26',
      address: 'node-a:w/t/p26',
      host: 'node-a',
      status: { state: 'BLOCKED', reason: 'NO_WORK', since: min(1) },
      activity: 'blocked',
      ledger: { heldCells: ['CROWN-A', 'MEMORY-B'] },
    }, T0, P)!;
    expect(remoteIdle.kind).toBe('idle');
    expect(remoteIdle.hasWork).toBe(true);
    expect(remoteIdle.heldCells).toEqual(['CROWN-A', 'MEMORY-B']);
    expect(stallStep(remoteIdle, T0, P, {})?.action).toBe('retarget-hand');
    expect(retargetTextFor(remoteIdle, { retargetText: 'next', ledgerBound: customPolicy })).toBe('HQ WIP: CROWN-A, MEMORY-B');

    expect(resolveLedgerWait({ kind: 'approval', sinceMs: 0, seat: 'HAND-07' }, { receipt: { pr: 1, lane: 'green', id: 'x', atMs: 1 } }, customPolicy)).toBeNull();
    expect(resolveLedgerWait({ kind: 'working', sinceMs: 0, seat: 'HAND-07' }, { receipt: { pr: 1, lane: 'green', id: 'x', atMs: 1 } }, customPolicy)).toBeNull();
  });
});

describe('HAND-WAIT-LEDGER-BOUND — run-doctor end-to-end sim (quick-surgery-2355 Top 3)', () => {
  test('frees pregate-landed · reply-arrived · unowned-cell · remote-NO_WORK hands in one tick without repeat', async () => {
    const root = mkdtempSync(join(tmpdir(), 'rd-wait-ledger-'));
    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };

    const views: HandView[] = [
      // ① HAND-05: waiting on pregate #41532 (only 2 min old — below retarget_min 10), but PREGATE-GREEN already landed
      {
        seat: 'HAND-05', address: 'node-hq:w/t/p05', host: 'node-hq',
        status: { state: 'WORKING', since: min(2) }, activity: 'working', lastOutputAtMs: min(0),
        screen: 'Waiting for process shell-1 (pregate 41532 node-b)\n',
        ledger: { receipt: { pr: 41532, lane: 'green', id: '41532-abcdef123456-node-b', head: 'abcdef123456', atMs: min(1) } },
      },
      // ② HAND-22 (remote node-b): BLOCKED waiting on TC answer (only 2 min old), reply #262703 already in HQ msg ledger
      {
        seat: 'HAND-22', address: 'node-b:w/t/p22', host: 'node-b',
        status: { state: 'BLOCKED', reason: 'HUMAN_DECISION', since: min(2) }, activity: 'blocked',
        ledger: { reply: { handId: 262670, answerId: 262703, by: 'TC', closedBy: 'resolved', text: 'continue with option 1', atMs: min(1) } },
      },
      // ③ HAND-02: blocked on HAND-18 for LIBGHOSTTY-WASM-BUILD (3 min old), but work who shows owner=TC writer=null
      {
        seat: 'HAND-02', address: 'node-hq:w/t/p02', host: 'node-hq',
        activity: 'idle',
        block: { cell: 'LOCAL-CELL', on: 'HAND-18', kind: 'dependency', sinceMs: min(3), dependsOn: 'cell:LIBGHOSTTY-WASM-BUILD' },
        ledger: { cellWho: { cell: 'LIBGHOSTTY-WASM-BUILD', version: '0.4.3', status: 'yellow', owner: 'TC', writer: null, awaitedSeat: 'HAND-18' } },
      },
      // ④ HAND-26 (remote node-a): reports local NO_WORK while holding HQ WIP cell PLUGIN-FIRST-RENAME
      {
        seat: 'HAND-26', address: 'node-a:w/t/p26', host: 'node-a',
        status: { state: 'BLOCKED', reason: 'NO_WORK', since: min(2) }, activity: 'blocked',
        ledger: { heldCells: ['PLUGIN-FIRST-RENAME'] },
      },
    ];

    const typed: Array<{ address: string; text: string }> = [];
    const ledgerRows: HandStallRow[] = [];
    const cards: Array<{ to: string; body: string }> = [];
    const deps: RunDoctorDeps = {
      redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => ['node-b'], inflight: () => false,
      diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {},
      continueHand: async (address, text) => { typed.push({ address, text }); return { ok: true, line: 'sent' }; },
      handStall: {
        policy: () => P,
        views: async () => views,
        recheck: async () => ({ ok: false, why: 'none' }),
        approve: async () => ({ ok: false, line: 'none' }),
        post: (_key, to, body) => { cards.push({ to, body }); return 1; },
        record: row => { ledgerRows.push(row); },
      },
    };

    const body = createBody({ stateRoot: root, card }, deps);
    const first = await tickAgent(card, body, ports, new Date(T0));
    expect(first.acted.length).toBe(4);
    expect(typed).toEqual([
      { address: 'node-hq:w/t/p05', text: '[RUN-DOCTOR · 원장 해제] PR #41532 PREGATE-GREEN 영수(41532-abcdef123456-node-b)가 이미 발행됐다 — 대기를 끝내고 영수 반영·착지 또는 eln work next 로 진행하라' },
      { address: 'node-b:w/t/p22', text: '[RUN-DOCTOR · 원장 해제] #262703 답 도착(TC · resolved) — 막힘이 풀렸다 · 이 답대로 이어 간다: continue with option 1' },
      { address: 'node-hq:w/t/p02', text: '[RUN-DOCTOR · 원장 해제] 기다리는 칸 LIBGHOSTTY-WASM-BUILD 은 원장(work who)상 주인이 비어 있다(기대 HAND-18 · 현재 owner=TC writer=none) — 대기를 끝내고 직접 맡거나 eln work next 로 진행하라' },
      { address: 'node-a:w/t/p26', text: '[RUN-DOCTOR · 원장 동기화] 본부 원장에 네 WIP 칸이 있다(PLUGIN-FIRST-RENAME) — 로컬 빈 원장 NO_WORK 를 무시하고 해당 칸을 바로 이어 가라(막혔으면 eln work block 뒤 eln work next)' },
    ]);
    expect(ledgerRows.map(r => `${r.seat}:${r.action}:${r.ok}`)).toEqual([
      'HAND-05:retarget-hand:true',
      'HAND-22:retarget-hand:true',
      'HAND-02:retarget-hand:true',
      'HAND-26:retarget-hand:true',
    ]);

    // Next tick must not repeat any retarget for the same waits
    const second = await tickAgent(card, body, ports, new Date(T0 + 60_000));
    expect(second.acted.length).toBe(0);
    expect(typed.length).toBe(4);
    for (const minute of [10, 20, 30]) {
      await tickAgent(card, body, ports, new Date(T0 + minute * 60_000));
      expect(typed.filter(t => t.address === 'node-a:w/t/p26').length).toBe(1 + minute / 10);
    }
    await tickAgent(card, body, ports, new Date(T0 + 40 * 60_000));
    expect(cards.filter(c => c.to === 'DSP' && c.body.includes('PLUGIN-FIRST-RENAME'))).toHaveLength(1);
    await tickAgent(card, body, ports, new Date(T0 + 50 * 60_000));
    expect(cards.filter(c => c.to === 'DSP' && c.body.includes('PLUGIN-FIRST-RENAME'))).toHaveLength(1);
  });
});
