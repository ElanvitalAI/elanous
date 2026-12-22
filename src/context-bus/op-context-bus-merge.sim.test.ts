// OP-CONTEXT-BUS-MERGE (0.4.7) — E4 simulation proving zero separate op-context-bus storage/write paths
// and identical OP context window behavior projected as a space='OP' filter view over unified context-bus.
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  busAck,
  busDigest,
  busDir,
  busFile,
  busPost,
  catchUp,
  contextBusAckFile,
  contextBusDir,
  contextBusStreamFile,
  parseContextBusStreamPolicy,
  readAcks,
  readBus,
  readContextBus,
  readOpContextWindow,
  watchBus,
} from './stream.js';
import { ackSeatDigests, seatBusDigests } from '../op-context-bus/seat-turn.js';
import { busSpacesForSeat } from '../op-context-bus/spaces.js';
import { DEFAULT_ORG } from '../org/org-map.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-bus-merge-'));
  dirs.push(dir);
  return dir;
}

const T0 = Date.parse('2026-12-02T01:00:00.000Z');
const ONE_MIN_MS = 60_000;
const ONE_DAY_MS = 24 * 60 * 60_000;

describe('OP-CONTEXT-BUS-MERGE', () => {
  test('zero separate op-context-bus storage or write paths across OP, HQ, TC spaces', () => {
    const root = makeRoot();
    expect(busDir(root)).toBe(contextBusDir(root));
    expect(busFile(root, 'OP')).toBe(contextBusStreamFile(root));
    expect(busFile(root, 'HQ')).toBe(contextBusStreamFile(root));
    expect(busFile(root, 'TC')).toBe(contextBusStreamFile(root));

    const pOp = busPost(root, { type: 'ceo-request', from: 'CEO', body: 'Merge bus storage', source: 'telegram' }, { space: 'OP', now: T0 });
    const pOpAlso = busPost(root, { type: 'ceo-request', from: 'CLAUDE-OP', body: 'merge bus storage', source: 'tui' }, { space: 'OP', now: T0 + ONE_MIN_MS });
    const pHq = busPost(root, { type: 'decision', from: 'TC', body: 'HQ shared ruling', refs: ['cell:OP-CONTEXT-BUS-MERGE'] }, { space: 'HQ', now: T0 + 2 * ONE_MIN_MS });
    const pTc = busPost(root, { type: 'handoff', from: 'OP', body: 'TC own task', owner: 'TC', refs: ['seat:TC'] }, { space: 'TC', now: T0 + 3 * ONE_MIN_MS });

    expect(pOp.kind).toBe('posted');
    expect(pOpAlso.kind).toBe('also');
    expect(pHq.kind).toBe('posted');
    expect(pTc.kind).toBe('posted');

    if (pOp.kind === 'posted') busAck(root, pOp.entry.id, 'OP', { space: 'OP', now: T0 + 4 * ONE_MIN_MS });
    if (pHq.kind === 'posted') busAck(root, pHq.entry.id, 'MK', { space: 'HQ', now: T0 + 4 * ONE_MIN_MS });

    // Separate op-context-bus storage directory is never created.
    expect(existsSync(join(root, 'op-context-bus'))).toBe(false);
    expect(existsSync(contextBusStreamFile(root))).toBe(true);
    expect(existsSync(contextBusAckFile(root))).toBe(true);

    // Unified context-bus holds all 3 entries; OP filter window projects strictly the 1 OP entry with alsoFrom.
    expect(readContextBus(root)).toHaveLength(3);
    const opWindow = readOpContextWindow(root);
    expect(opWindow).toHaveLength(1);
    expect(opWindow[0]!.body).toBe('Merge bus storage');
    expect(opWindow[0]!.alsoFrom).toEqual(['tui']);
    expect(readBus(root, 'OP')).toEqual(opWindow);
    expect(readBus(root, 'HQ').map((i) => i.body)).toEqual(['HQ shared ruling']);
    expect(readBus(root, 'TC').map((i) => i.body)).toEqual(['TC own task']);

    // Acks are scoped per space inside the single ack log.
    expect(readAcks(root, 'OP').map((a) => a.by)).toEqual(['OP']);
    expect(readAcks(root, 'HQ').map((a) => a.by)).toEqual(['MK']);
    expect(readAcks(root, 'TC')).toEqual([]);

    // Static check: src/op-context-bus/bus.ts contains zero fs write primitives and zero op-context-bus storage path.
    const facadePath = resolve(import.meta.dir, '../op-context-bus/bus.ts');
    const facadeSource = readFileSync(facadePath, 'utf8');
    expect(facadeSource.includes('appendFileSync')).toBe(false);
    expect(facadeSource.includes('writeFileSync')).toBe(false);
    expect(facadeSource.includes("'op-context-bus'")).toBe(false);
  });

  test('OP context window digests, ack cursors, watch, and rollup match OP-only behavior without leaking across spaces', () => {
    const root = makeRoot();
    const ceo = busPost(root, { type: 'ceo-request', from: 'CEO', body: 'Cut release cleanly', source: 'telegram' }, { space: 'OP', now: T0 });
    const handoff = busPost(root, {
      type: 'handoff',
      from: 'CLAUDE-OP',
      body: 'Proceed with 0.4.7 bus merge',
      owner: 'OP',
      refs: ['seat:OP', ...(ceo.kind === 'posted' ? [`bus:${ceo.entry.id}`] : [])],
    }, { space: 'OP', now: T0 + ONE_MIN_MS });
    busPost(root, { type: 'decision', from: 'TC', body: 'HQ-only policy note', refs: ['policy:test'] }, { space: 'HQ', now: T0 + 2 * ONE_MIN_MS });

    // OP digest shows only OP space items (handoff in todo, ceo-request collapsed as handled).
    const opDigests = seatBusDigests(root, { seat: 'OP', now: T0 + 3 * ONE_MIN_MS, spaces: busSpacesForSeat('OP', DEFAULT_ORG) });
    const opBlock = opDigests.blocks.find((b) => b.space === 'OP')?.text ?? '';
    expect(opBlock.startsWith('<op_context_bus space="OP" seat="OP" new="2">')).toBe(true);
    expect(opBlock.includes('Proceed with 0.4.7 bus merge')).toBe(true);
    expect(opBlock.includes('HQ-only policy note')).toBe(false);

    // HQ block carries HQ decision independently.
    const hqBlock = opDigests.blocks.find((b) => b.space === 'HQ')?.text ?? '';
    expect(hqBlock.startsWith('<op_context_bus space="HQ" seat="OP" new="1">')).toBe(true);
    expect(hqBlock.includes('HQ-only policy note')).toBe(true);

    // Acking OP advances OP cursor only; catchUp for OP becomes empty while busDigest for CLAUDE-OP still sees OP items.
    const ackedSpaces = ackSeatDigests(root, 'OP', opDigests);
    expect(ackedSpaces).toEqual(['OP', 'HQ']);
    expect(catchUp(root, 'OP', 'OP')).toEqual([]);
    const claudeDigest = busDigest(root, { forSeat: 'CLAUDE-OP' }, 'OP');
    expect(claudeDigest.includes('Cut release cleanly')).toBe(true);
    expect(claudeDigest.includes('Proceed with 0.4.7 bus merge')).toBe(true);

    // Rollup on OP folds old OP status rows without dropping or folding HQ rows.
    const rollRoot = makeRoot();
    busPost(rollRoot, { type: 'status', from: 'TC', body: 'HQ old status must stay' }, { space: 'HQ', now: T0 - ONE_DAY_MS });
    let lastOpId = '';
    for (let i = 0; i < 6; i++) {
      const r = busPost(rollRoot, { type: 'status', from: 'OP', body: `old op ${i}` }, { space: 'OP', now: T0 - ONE_DAY_MS + i * ONE_MIN_MS, maxLines: 5 });
      if (r.kind === 'posted') lastOpId = r.entry.id;
    }
    busAck(rollRoot, lastOpId, 'OP', { space: 'OP', now: T0 - ONE_MIN_MS });
    busAck(rollRoot, lastOpId, 'DIRECTOR', { space: 'OP', now: T0 - ONE_MIN_MS });
    busAck(rollRoot, lastOpId, 'CLAUDE-OP', { space: 'OP', now: T0 - ONE_MIN_MS });
    busPost(rollRoot, { type: 'status', from: 'OP', body: 'today op' }, { space: 'OP', now: T0, maxLines: 5 });

    expect(readOpContextWindow(rollRoot).map((i) => i.type)).toEqual(['rollup', 'status']);
    expect(readBus(rollRoot, 'HQ').map((i) => i.body)).toEqual(['HQ old status must stay']);
    expect(handoff.kind).toBe('posted');
  });

  test('fault path: torn line recovers on unified stream and invalid YAML stream policy fails closed', () => {
    const root = makeRoot();
    busPost(root, { type: 'status', from: 'OP', body: 'before tear' }, { space: 'OP', now: T0 });
    appendFileSync(contextBusStreamFile(root), '{"id":"b-broken","space":"OP"');
    busPost(root, { type: 'status', from: 'TC', body: 'hq after tear' }, { space: 'HQ', now: T0 + ONE_MIN_MS });

    expect(readOpContextWindow(root).map((i) => i.body)).toEqual(['before tear']);
    expect(readBus(root, 'HQ').map((i) => i.body)).toEqual(['hq after tear']);

    // watchBus filters strictly by requested space on initial flush.
    const seen: string[] = [];
    const stop = watchBus(root, (items) => { for (const it of items) seen.push(it.body); }, { space: 'OP', fromId: null });
    stop();
    expect(seen).toEqual(['before tear']);

    // Fail-closed YAML stream policy parser rejects missing/invalid fields.
    expect(() => parseContextBusStreamPolicy('version: 2\nstream:\n  max_lines: 10\n')).toThrow('version must be 1');
    expect(() => parseContextBusStreamPolicy('version: 1\nstream:\n  max_lines: 0\n')).toThrow('stream.max_lines must be a positive integer');
  });
});
